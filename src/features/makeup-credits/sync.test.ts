import { beforeEach, describe, expect, it, vi } from "vitest";

const writeAudit = vi.fn<(...args: unknown[]) => Promise<undefined>>(async () => undefined);
vi.mock("@/lib/audit/write", () => ({ writeAudit: (...a: unknown[]) => writeAudit(...a) }));

import { auditMakeupExpiry, auditMakeupSync, syncMakeupMarks, type MakeupSyncRow } from "./sync";

const session = { sessionId: "s1", classId: "c1", branchId: "b1", missedOn: "2026-03-02" };
const row = (over: Partial<MakeupSyncRow>): MakeupSyncRow => ({
  studentId: "st",
  enrolmentId: "en",
  attendanceId: "at",
  creditId: "cr",
  outcome: "created",
  kind: "excused",
  validUntil: "2026-05-31",
  withheldReason: null,
  ...over,
});

describe("make-up sync audit mapping (#125)", () => {
  beforeEach(() => writeAudit.mockClear());

  it("writes one entry per outcome with the contract's metadata, and none for existing or not_eligible", async () => {
    await auditMakeupSync({} as never, session, [
      row({ outcome: "created" }),
      row({ outcome: "withheld", creditId: null, kind: null, validUntil: null, withheldReason: "limit_reached" }),
      row({ outcome: "cancelled" }),
      row({ outcome: "existing" }),
      row({ outcome: "not_eligible", creditId: null }),
    ]);
    expect(writeAudit.mock.calls.map((c) => c[1])).toEqual([
      expect.objectContaining({
        action: "makeup_credit.created",
        entityType: "makeup_credit",
        entityId: "cr",
        branchId: "b1",
        metadata: { enrolmentId: "en", studentId: "st", classId: "c1", missedOn: "2026-03-02", validUntil: "2026-05-31" },
      }),
      expect.objectContaining({
        action: "makeup_credit.withheld",
        entityType: "attendance",
        entityId: "at",
        metadata: { enrolmentId: "en", studentId: "st", classId: "c1", missedOn: "2026-03-02", reason: "limit_reached" },
      }),
      expect.objectContaining({
        action: "makeup_credit.cancelled",
        entityId: "cr",
        metadata: { enrolmentId: "en", studentId: "st", classId: "c1", missedOn: "2026-03-02", kind: "excused" },
      }),
    ]);
  });

  it("does not call the database for an empty list", async () => {
    const tx = { execute: vi.fn() };
    expect(await syncMakeupMarks(tx as never, session, [])).toEqual([]);
    expect(tx.execute).not.toHaveBeenCalled();
  });

  it("writes one expired entry per credit as the given actor", async () => {
    await auditMakeupExpiry({} as never, [{ creditId: "cr", branchId: "b1", enrolmentId: "en", studentId: "st", kind: "excused", validUntil: "2026-05-31" }], {
      actor: { type: "system" },
    });
    expect(writeAudit.mock.calls[0][1]).toEqual({
      action: "makeup_credit.expired",
      entityType: "makeup_credit",
      entityId: "cr",
      branchId: "b1",
      actor: { type: "system" },
      metadata: { enrolmentId: "en", studentId: "st", kind: "excused", validUntil: "2026-05-31" },
    });
  });
});
