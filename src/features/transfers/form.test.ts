import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { ERROR_CODES } from "@/lib/errors";
import {
  differsFromTransferProposal,
  parseTransferDraft,
  placementJoinDate,
  transferEnrolmentSchema,
  type TransferDraft,
  type TransferRules,
} from "./form";

const rules: TransferRules = { today: "2026-12-08", oldHasSessions: true, newHasSessions: true, canSetPrice: false, feeVnd: 3_000_000, carryLimitVnd: 1_200_000, dueVnd: 2_000_000, paidVnd: 2_000_000 };
const draft: TransferDraft = {
  courseId: "c1",
  toBranchId: "b1",
  transferOn: "08/12/2026",
  startDate: "08/12/2026",
  sessionsPurchased: "24",
  price: "",
  released: "1.200.000",
  carried: "1.200.000",
  sessionsCarried: "12",
  reason: "",
  confirmBalance: false,
};
const fieldsOf = (d: Partial<TransferDraft>, r: Partial<TransferRules> = {}) => {
  const p = parseTransferDraft({ ...draft, ...d }, { ...rules, ...r });
  return p.ok ? null : Object.fromEntries(Object.entries(p.fields).map(([k, v]) => [k, v.code]));
};

describe("parseTransferDraft", () => {
  it("accepts the proposal as typed: dates as ISO, whole VND, fee as the price", () => {
    expect(parseTransferDraft(draft, rules)).toMatchObject({
      ok: true,
      transferOn: "2026-12-08",
      startDate: "2026-12-08",
      amountCarriedVnd: 1_200_000,
      priceReleasedVnd: 1_200_000,
      sessionsCarried: 12,
      sessionsPurchased: 24,
      agreedPriceVnd: null,
      priceVnd: 3_000_000,
      fromBalanceVnd: 0,
      toBalanceVnd: 1_800_000,
      needsConfirmation: false,
      reason: null,
    });
  });

  it("refuses a transfer date after today (database: transfer_on_check; defaults row 134)", () => {
    expect(fieldsOf({ transferOn: "09/12/2026", startDate: "09/12/2026" })).toEqual({ transferOn: "transfers.date_in_future" });
    expect(parseTransferDraft({ ...draft, transferOn: "07/12/2026", startDate: "07/12/2026" }, rules).ok).toBe(true);
  });

  it("requires the new start on or after the transfer date (defaults row 135)", () => {
    expect(fieldsOf({ transferOn: "08/12/2026", startDate: "07/12/2026" })).toEqual({ startDate: "transfers.start_before_transfer" });
    expect(fieldsOf({ transferOn: "01/12/2026", startDate: "08/12/2026" })).toBeNull();
  });

  it("rejects bad dates and empty required fields", () => {
    expect(fieldsOf({ transferOn: "31/02/2026" })).toMatchObject({ transferOn: "transfers.invalid_date" });
    expect(fieldsOf({ startDate: "" })).toEqual({ startDate: "validation.required" });
    expect(fieldsOf({ courseId: "" })).toEqual({ courseId: "transfers.course_required" });
    expect(fieldsOf({ carried: "", released: "" })).toEqual({ carried: "validation.required", released: "validation.required" });
  });

  it("caps the carried amount at the carry limit and the release at what is due", () => {
    const e = parseTransferDraft({ ...draft, carried: "1.200.001" }, rules);
    expect(e).toMatchObject({ ok: false, fields: { carried: { code: "transfers.carried_exceeds_paid", meta: { paidVnd: 1_200_000 } } } });
    const r = parseTransferDraft({ ...draft, released: "2.000.001" }, rules);
    expect(r).toMatchObject({ ok: false, fields: { released: { code: "transfers.release_exceeds_due", meta: { dueVnd: 2_000_000 } } } });
    expect(fieldsOf({ released: "1" }, { dueVnd: null })).toEqual({ released: "transfers.release_exceeds_due_plain" });
  });

  it("only the owner sets another price than the fee; the fee itself is fine for anyone", () => {
    expect(fieldsOf({ price: "2.500.000" })).toEqual({ price: "transfers.price_owner_only" });
    expect(parseTransferDraft({ ...draft, price: "3.000.000" }, rules)).toMatchObject({ ok: true, agreedPriceVnd: null });
    expect(parseTransferDraft({ ...draft, price: "2.500.000" }, { ...rules, canSetPrice: true })).toMatchObject({ ok: true, agreedPriceVnd: 2_500_000, priceVnd: 2_500_000, toBalanceVnd: 1_300_000 });
    expect(fieldsOf({ price: "abc" }, { canSetPrice: true })).toEqual({ price: "transfers.invalid_price" });
  });

  it("a course without a fee needs a price typed by the owner", () => {
    expect(fieldsOf({ price: "" }, { feeVnd: null })).toEqual({ price: "transfers.price_required" });
    expect(parseTransferDraft({ ...draft, price: "2.000.000" }, { ...rules, feeVnd: null, canSetPrice: true })).toMatchObject({ ok: true, agreedPriceVnd: 2_000_000 });
    // A branch manager cannot type one (the price is not the fee, which is absent).
    expect(fieldsOf({ price: "2.000.000" }, { feeVnd: null })).toEqual({ price: "transfers.price_owner_only" });
  });

  it("sessions fields only for courses sold by sessions", () => {
    expect(parseTransferDraft({ ...draft, sessionsCarried: "", sessionsPurchased: "" }, { ...rules, oldHasSessions: false, newHasSessions: false })).toMatchObject({ ok: true, sessionsCarried: null, sessionsPurchased: null });
    expect(fieldsOf({ sessionsCarried: "" })).toEqual({ sessionsCarried: "validation.required" });
    expect(fieldsOf({ sessionsPurchased: "0" })).toEqual({ sessionsPurchased: "transfers.invalid_amount" });
  });

  it("a balance left on the old enrolment needs the tick (defaults row 123)", () => {
    // Carrying less than proposed leaves the old enrolment 200 000 in credit.
    expect(fieldsOf({ carried: "1.000.000" })).toEqual({ confirm: "transfers.confirm_balance" });
    expect(parseTransferDraft({ ...draft, carried: "1.000.000", confirmBalance: true }, rules)).toMatchObject({ ok: true, fromBalanceVnd: -200_000, needsConfirmation: true });
    // Releasing less leaves it owing.
    expect(parseTransferDraft({ ...draft, released: "1.000.000", confirmBalance: true }, rules)).toMatchObject({ ok: true, fromBalanceVnd: 200_000, needsConfirmation: true });
  });

  it("trims the reason and limits it to 500 characters", () => {
    expect(parseTransferDraft({ ...draft, reason: "  Đổi lịch học  " }, rules)).toMatchObject({ ok: true, reason: "Đổi lịch học" });
    expect(fieldsOf({ reason: "a".repeat(501) })).toEqual({ reason: "validation.too_long" });
  });
});

describe("transferEnrolmentSchema", () => {
  const valid = {
    enrolmentId: randomUUID(),
    courseId: randomUUID(),
    toBranchId: randomUUID(),
    transferOn: "2026-12-08",
    startDate: "2026-12-08",
    sessionsPurchased: 24,
    agreedPriceVnd: null,
    amountCarriedVnd: 1_200_000,
    priceReleasedVnd: 1_200_000,
    sessionsCarried: 12,
    confirmedBalance: false,
    idempotencyKey: randomUUID(),
  };
  it("accepts a complete request and rejects extra, missing or non-integer fields", () => {
    expect(transferEnrolmentSchema.safeParse(valid).success).toBe(true);
    expect(transferEnrolmentSchema.safeParse({ ...valid, extra: 1 }).success).toBe(false);
    expect(transferEnrolmentSchema.safeParse({ ...valid, idempotencyKey: undefined }).success).toBe(false);
    expect(transferEnrolmentSchema.safeParse({ ...valid, amountCarriedVnd: 1.5 }).success).toBe(false);
    expect(transferEnrolmentSchema.safeParse({ ...valid, amountCarriedVnd: -1 }).success).toBe(false);
    expect(transferEnrolmentSchema.safeParse({ ...valid, transferOn: "1999-12-31" }).success).toBe(false);
  });
  it("every schema message that is an error code exists in ERROR_CODES", () => {
    const bad = transferEnrolmentSchema.safeParse({ ...valid, courseId: "x", transferOn: "nope", amountCarriedVnd: -1, sessionsPurchased: 0 });
    expect(bad.success).toBe(false);
    for (const i of bad.error!.issues) if (/^transfers\./.test(i.message)) expect(ERROR_CODES as readonly string[]).toContain(i.message);
  });
});

describe("small rules", () => {
  it("tells when the figures differ from the proposal", () => {
    expect(differsFromTransferProposal({ amountCarriedVnd: 1, priceReleasedVnd: 2 }, { carriedVnd: 1, releasedVnd: 2 })).toBe(false);
    expect(differsFromTransferProposal({ amountCarriedVnd: 1, priceReleasedVnd: 3 }, { carriedVnd: 1, releasedVnd: 2 })).toBe(true);
  });
  it("places the student on the later of the new start and the class start", () => {
    expect(placementJoinDate("2026-12-08", "2026-12-01")).toBe("2026-12-08");
    expect(placementJoinDate("2026-12-08", "2026-12-15")).toBe("2026-12-15");
  });
});
