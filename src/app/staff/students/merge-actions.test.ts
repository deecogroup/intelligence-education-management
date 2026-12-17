// Merging duplicate records (#171) behind FEATURE_RECORD_MERGE: with the flag off the merge actions answer
// not_found before any tenant transaction or service call (architecture.md "Migrated: merging duplicate
// records", contract); with it on they reach the service. The flag is read through the real
// recordMergeEnabled() from the parsed environment (mocked here).
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ flag: "off" as "on" | "off", calls: [] as string[], tx: 0 }));

vi.mock("@/lib/env", () => ({ env: () => ({ FEATURE_RECORD_MERGE: m.flag }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/audit", () => ({ auditRequestFromHeaders: () => ({ ip: null, userAgent: null }) }));
vi.mock("@/lib/auth", () => ({ requireStaff: async () => ({ ctx: { tenantId: "t1" }, tenantId: "t1", role: "owner" }) }));
vi.mock("@/lib/permissions", () => ({ handleStaffAction: (fn: () => Promise<unknown>) => fn() }));
vi.mock("@/db", () => ({
  withTenant: (_ctx: unknown, fn: (tx: unknown) => Promise<unknown>) => {
    m.tx += 1;
    return fn({});
  },
}));
vi.mock("@/features/record-merge/service", () => ({
  mergeStudents: async () => {
    m.calls.push("mergeStudents");
    return { ok: true, data: { mergeId: "x", keptId: "k", fieldsFromMerged: [], moved: {} } };
  },
  mergeGuardians: async () => {
    m.calls.push("mergeGuardians");
    return { ok: true, data: { mergeId: "x", keptId: "k", fieldsFromMerged: [], moved: {} } };
  },
}));

import { mergeGuardiansAction, mergeStudentsAction } from "./merge-actions";

const input = { keptId: "a1000000-0000-4000-8000-000000000001", mergedId: "a2000000-0000-4000-8000-000000000002", keptVersion: 1, mergedVersion: 1, choices: {} };

beforeEach(() => {
  m.calls = [];
  m.tx = 0;
});

describe("FEATURE_RECORD_MERGE", () => {
  it("off: both merge actions answer not_found without opening a transaction or calling the service", async () => {
    m.flag = "off";
    expect(await mergeStudentsAction(input)).toEqual({ ok: false, error: { code: "not_found" } });
    expect(await mergeGuardiansAction({ ...input, choices: { phone: "kept" } })).toEqual({ ok: false, error: { code: "not_found" } });
    expect(m.calls).toEqual([]);
    expect(m.tx).toBe(0);
  });

  it("on: the actions reach the service", async () => {
    m.flag = "on";
    expect((await mergeStudentsAction(input)).ok).toBe(true);
    expect((await mergeGuardiansAction({ ...input, choices: { phone: "kept" } })).ok).toBe(true);
    expect(m.calls).toEqual(["mergeStudents", "mergeGuardians"]);
  });
});
