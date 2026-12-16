import { describe, expect, it, vi } from "vitest";
import type { Tx } from "@/db";
import { STAFF_ROLES } from "@/db/schema";
import { isForbiddenError } from "@/lib/permissions/map";
import { listDataExports, requestDataExport } from "./service";

// #181 AC4 at the service: every role but the owner is refused before anything is read or written.

vi.mock("@/lib/audit", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/audit")>()), writeAudit: async () => undefined }));

const ctx = (role: (typeof STAFF_ROLES)[number]) => ({ actorType: "user" as const, tenantId: "t", userId: "u", role, branchIds: ["b"], fullName: "x", expiresAt: new Date() });
const touching = () => {
  const calls: string[] = [];
  const handler = (name: string) => () => {
    calls.push(name);
    throw new Error("must not be reached");
  };
  const tx = { select: handler("select"), insert: handler("insert"), transaction: handler("transaction"), execute: handler("execute") } as unknown as Tx;
  return { tx, calls };
};

describe("data export service permissions (#181 AC4)", () => {
  for (const role of STAFF_ROLES.filter((r) => r !== "owner")) {
    it(`${role} is refused (403) on request and on list, touching nothing`, async () => {
      const { tx, calls } = touching();
      const sent: unknown[] = [];
      const jobs = { sendBuild: async (...a: unknown[]) => void sent.push(a) };
      await expect(requestDataExport({ tx, jobs }, ctx(role))).rejects.toSatisfy(isForbiddenError);
      await expect(listDataExports({ tx }, ctx(role))).rejects.toSatisfy(isForbiddenError);
      expect(calls).toEqual([]);
      expect(sent).toEqual([]);
    });
  }

  it("the refusal names the data_export permission and entity", async () => {
    const { tx } = touching();
    const err = await requestDataExport({ tx }, ctx("branch_manager")).catch((e) => e);
    expect(isForbiddenError(err)).toBe(true);
    expect(err).toMatchObject({ permission: "data_export.write", entity: { type: "data_export" } });
  });
});

describe("requestDataExport", () => {
  /** A tx whose insert returns an id, or throws the given Postgres error. */
  const fakeTx = (insert: () => Promise<{ id: string }[]>, existing: { id: string }[] = []) =>
    ({
      transaction: async (fn: (sp: unknown) => Promise<unknown>) =>
        fn({ insert: () => ({ values: () => ({ returning: insert }) }) }),
      select: () => ({ from: () => ({ where: () => ({ limit: async () => existing }) }) }),
    }) as unknown as Tx;

  it("files the row and its job with the requester, and answers the new id", async () => {
    const sent: { tenantId: string; exportId: string; requestedBy: string }[] = [];
    const tx = fakeTx(async () => [{ id: "e1" }]);
    const r = await requestDataExport({ tx, jobs: { sendBuild: async (_tx, p) => void sent.push(p) } }, ctx("owner"));
    expect(r).toEqual({ ok: true, data: { exportId: "e1" } });
    expect(sent).toEqual([{ tenantId: "t", exportId: "e1", requestedBy: "u" }]);
  });

  it("answers 409 data_export.in_progress with the running export's id on a unique violation, and files no job", async () => {
    const dup = Object.assign(new Error("failed query"), { cause: { code: "23505", constraint_name: "data_export_tenant_in_progress_key" } });
    const tx = fakeTx(async () => {
      throw dup;
    }, [{ id: "running-1" }]);
    const sent: unknown[] = [];
    const r = await requestDataExport({ tx, jobs: { sendBuild: async (...a) => void sent.push(a) } }, ctx("owner"));
    expect(r).toEqual({ ok: false, error: { code: "data_export.in_progress", meta: { exportId: "running-1" } } });
    expect(sent).toEqual([]);
  });

  it("rethrows any other database error", async () => {
    const tx = fakeTx(async () => {
      throw Object.assign(new Error("boom"), { cause: { code: "23505", constraint_name: "something_else" } });
    });
    await expect(requestDataExport({ tx, jobs: { sendBuild: async () => undefined } }, ctx("owner"))).rejects.toThrow("boom");
  });
});

describe("listDataExports", () => {
  const row = (over: Record<string, unknown>) => ({
    id: "e",
    status: "ready",
    requestedBy: "u",
    createdAt: new Date("2026-12-15T01:00:00Z"),
    finishedAt: new Date("2026-12-15T01:05:00Z"),
    expiresAt: new Date("2026-12-16T01:05:00Z"),
    byteSize: 10,
    tableCount: 3,
    fileCount: 0,
    errorCode: null,
    storageKey: "tenants/t/exports/e",
    ...over,
  });
  const tx = (rows: unknown[]) =>
    ({ select: () => ({ from: () => ({ where: () => ({ orderBy: () => ({ limit: async () => rows }) }) }) }) }) as unknown as Tx;

  it("marks only a ready export before its expiry as downloadable, and never returns the storage key", async () => {
    const now = new Date("2026-12-16T00:00:00Z");
    const r = await listDataExports(
      { tx: tx([row({ id: "a" }), row({ id: "b", expiresAt: new Date("2026-12-15T23:00:00Z") }), row({ id: "c", status: "queued", expiresAt: null }), row({ id: "d", status: "expired", storageKey: null })]) },
      ctx("owner"),
      now,
    );
    if (!r.ok) throw new Error("expected ok");
    expect(r.data.map((x) => [x.id, x.downloadable])).toEqual([["a", true], ["b", false], ["c", false], ["d", false]]);
    expect(JSON.stringify(r.data)).not.toContain("storage");
    expect(JSON.stringify(r.data)).not.toContain("tenants/");
  });
});
