import { describe, expect, it } from "vitest";
import { decideRefundSchema, differsFromProposal, markStudentLeftSchema, parseRefundDraft, requestRefundSchema, type RefundDraft } from "./form";

const TODAY = "2026-12-08";
const draft = (over: Partial<RefundDraft> = {}): RefundDraft => ({
  endsEnrolment: true,
  effectiveOn: "08/12/2026",
  sessions: "12",
  released: "1.200.000",
  amount: "1.200.000",
  method: "",
  paidOn: "",
  reason: "Gia đình chuyển nhà",
  ...over,
});
const rules = { today: TODAY, requireMethod: false, hasSessions: true };

describe("parseRefundDraft", () => {
  it("parses amounts, sessions and dates as typed", () => {
    expect(parseRefundDraft(draft(), rules)).toEqual({
      ok: true,
      endsEnrolment: true,
      effectiveOn: "2026-12-08",
      sessionsReturned: 12,
      priceReleasedVnd: 1_200_000,
      amountVnd: 1_200_000,
      method: null,
      paidOn: null,
      reason: "Gia đình chuyển nhà",
    });
  });

  it("method and date go together (a request may leave both out)", () => {
    expect(parseRefundDraft(draft({ method: "cash", paidOn: "07/12/2026" }), rules)).toMatchObject({ ok: true, method: "cash", paidOn: "2026-12-07" });
    expect(parseRefundDraft(draft({ method: "cash" }), rules)).toMatchObject({ ok: false, fields: { paidOn: { code: "validation.required" } } });
    expect(parseRefundDraft(draft({ paidOn: "07/12/2026" }), rules)).toMatchObject({ ok: false, fields: { method: { code: "validation.required" } } });
  });

  it("an immediate recording needs both", () => {
    const r = parseRefundDraft(draft(), { ...rules, requireMethod: true });
    expect(r).toMatchObject({ ok: false, fields: { method: { code: "validation.required" }, paidOn: { code: "validation.required" } } });
  });

  it("refuses a refund date in the future, bad amounts and an empty reason", () => {
    expect(parseRefundDraft(draft({ method: "cash", paidOn: "09/12/2026" }), rules)).toMatchObject({ ok: false, fields: { paidOn: { code: "refunds.date_in_future" } } });
    expect(parseRefundDraft(draft({ amount: "abc", released: "-5" }), rules)).toMatchObject({ ok: false, fields: { amount: { code: "refunds.invalid_amount" }, released: { code: "refunds.invalid_amount" } } });
    expect(parseRefundDraft(draft({ reason: "   " }), rules)).toMatchObject({ ok: false, fields: { reason: { code: "refunds.reason_required" } } });
    expect(parseRefundDraft(draft({ reason: "x".repeat(501) }), rules)).toMatchObject({ ok: false, fields: { reason: { code: "validation.too_long" } } });
  });

  it("refuses an effective date later than today", () => {
    expect(parseRefundDraft(draft({ effectiveOn: "09/12/2026" }), rules)).toMatchObject({ ok: false, fields: { effectiveOn: { code: "refunds.effective_in_future" } } });
    expect(parseRefundDraft(draft({ effectiveOn: "08/12/2026" }), rules)).toMatchObject({ ok: true });
  });

  it("needs a number of sessions only for courses sold by sessions", () => {
    expect(parseRefundDraft(draft({ sessions: "" }), rules)).toMatchObject({ ok: false, fields: { sessions: { code: "validation.required" } } });
    expect(parseRefundDraft(draft({ sessions: "" }), { ...rules, hasSessions: false })).toMatchObject({ ok: true, sessionsReturned: null });
  });

  it("a partial refund with nothing to pay or release does nothing", () => {
    expect(parseRefundDraft(draft({ endsEnrolment: false, amount: "0", released: "0" }), rules)).toMatchObject({ ok: false, fields: { amount: { code: "refunds.no_effect" } } });
    expect(parseRefundDraft(draft({ endsEnrolment: true, amount: "0", released: "0" }), rules)).toMatchObject({ ok: true, amountVnd: 0 });
  });
});

describe("differsFromProposal", () => {
  it("is true when either figure differs from the proposal", () => {
    const proposal = { amountVnd: 1_200_000, releasedVnd: 1_200_000 };
    expect(differsFromProposal({ amountVnd: 1_200_000, priceReleasedVnd: 1_200_000 }, proposal)).toBe(false);
    expect(differsFromProposal({ amountVnd: 1_000_000, priceReleasedVnd: 1_200_000 }, proposal)).toBe(true);
    expect(differsFromProposal({ amountVnd: 1_200_000, priceReleasedVnd: 1_000_000 }, proposal)).toBe(true);
    expect(differsFromProposal({ amountVnd: 1, priceReleasedVnd: 1 }, null)).toBe(false);
  });
});

describe("the action schemas", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const valid = { enrolmentId: id, amountVnd: 100, priceReleasedVnd: 100, sessionsReturned: 1, endsEnrolment: true, effectiveOn: "2026-12-08", reason: "x", idempotencyKey: id };

  it("accepts a request and refuses extra keys, floats, negatives and bad dates", () => {
    expect(requestRefundSchema.safeParse(valid).success).toBe(true);
    expect(requestRefundSchema.safeParse({ ...valid, extra: 1 }).success).toBe(false);
    expect(requestRefundSchema.safeParse({ ...valid, amountVnd: 1.5 }).success).toBe(false);
    expect(requestRefundSchema.safeParse({ ...valid, amountVnd: -1 }).success).toBe(false);
    expect(requestRefundSchema.safeParse({ ...valid, amountVnd: 10 ** 12 }).success).toBe(false);
    expect(requestRefundSchema.safeParse({ ...valid, effectiveOn: "08/12/2026" }).success).toBe(false);
    expect(requestRefundSchema.safeParse({ ...valid, method: "bitcoin" }).success).toBe(false);
  });

  it("decide and leave schemas", () => {
    expect(decideRefundSchema.safeParse({ refundId: id, approve: true }).success).toBe(true);
    expect(decideRefundSchema.safeParse({ refundId: id, approve: "yes" }).success).toBe(false);
    expect(markStudentLeftSchema.safeParse({ studentId: id, version: 1, leavingReason: "moved" }).success).toBe(true);
    expect(markStudentLeftSchema.safeParse({ studentId: id, version: 1, leavingReason: "boredom" }).success).toBe(false);
  });
});
