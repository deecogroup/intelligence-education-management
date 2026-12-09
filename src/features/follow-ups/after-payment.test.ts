// Unit tests of the post-command overdue sync helpers (issue #257): the input's enrolment id, and
// that the sync runs only after a successful command and never undoes it.
import { describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ sync: vi.fn() }));
vi.mock("./service", () => ({ syncOverdueAfterPayment: m.sync }));

import type { Tx } from "@/db";
import type { PermissionContext } from "@/lib/permissions";
import { inputEnrolment, runThenSyncOverdue, syncOverdueSafely } from "./after-payment";

const E = "3F2504E0-4F89-41D3-9A0C-0305E82C3301";
const session = {} as PermissionContext;
const fakeTx = () => {
  const executed: string[] = [];
  const tx = {
    transaction: async (fn: (sp: unknown) => Promise<unknown>) => fn({ execute: async (q: { queryChunks?: unknown }) => executed.push(JSON.stringify(q)) }),
  } as unknown as Tx;
  return { tx, executed };
};
const request = { ip: null, userAgent: null };

describe("inputEnrolment", () => {
  it("returns the lower-cased enrolmentId of the input when it is a UUID, else nothing", () => {
    expect(inputEnrolment({ enrolmentId: E })).toEqual([E.toLowerCase()]);
    expect(inputEnrolment({ enrolmentId: "nope" })).toEqual([]);
    expect(inputEnrolment({ enrolmentId: 5 })).toEqual([]);
    expect(inputEnrolment(null)).toEqual([]);
    expect(inputEnrolment("x")).toEqual([]);
  });
});

describe("runThenSyncOverdue", () => {
  it("syncs the enrolments named by a successful result", async () => {
    m.sync.mockReset().mockResolvedValue(1);
    const { tx } = fakeTx();
    const r = await runThenSyncOverdue({ tx, request }, session, async () => ({ ok: true as const, data: { enrolmentId: "e1" } }), (v) => [v.enrolmentId]);
    expect(r).toEqual({ ok: true, data: { enrolmentId: "e1" } });
    expect(m.sync).toHaveBeenCalledTimes(1);
    expect(m.sync.mock.calls[0][2]).toEqual(["e1"]);
  });

  it("does not sync after a refused command", async () => {
    m.sync.mockReset();
    const { tx } = fakeTx();
    const failed = { ok: false as const, error: { code: "conflict.stale" } } as never;
    const r = await runThenSyncOverdue({ tx, request }, session, async () => failed, () => ["e1"]);
    expect(r).toBe(failed);
    expect(m.sync).not.toHaveBeenCalled();
  });

  it("keeps the command's result when the sync fails, and reports only the error class", async () => {
    m.sync.mockReset().mockRejectedValue(new TypeError("boom"));
    const { tx } = fakeTx();
    const seen: string[] = [];
    const r = await runThenSyncOverdue({ tx, request }, session, async () => ({ ok: true as const, data: 1 }), () => ["e1"], { onSyncError: (n) => seen.push(n) });
    expect(r).toEqual({ ok: true, data: 1 });
    expect(seen).toEqual(["TypeError"]);
  });
});

describe("syncOverdueSafely", () => {
  it("does nothing for no enrolments and refuses a malformed lock timeout", async () => {
    m.sync.mockReset();
    const { tx } = fakeTx();
    expect(await syncOverdueSafely({ tx }, session, [])).toBe(0);
    expect(m.sync).not.toHaveBeenCalled();
    await expect(syncOverdueSafely({ tx }, session, ["e1"], { lockTimeout: "1; drop" })).rejects.toThrow(RangeError);
  });
});
