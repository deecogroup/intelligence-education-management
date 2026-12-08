import { describe, expect, it } from "vitest";
import {
  byDueDate,
  DEFAULT_MAX_INSTALMENTS,
  DEFAULT_SCHEDULE_ROLES,
  draftTotals,
  initialDrafts,
  parseDisplayDate,
  paidInstalmentsLocked,
  parseScheduleDraft,
  spreadPaid,
  readMaxInstalments,
  readScheduleRoles,
  savePaymentScheduleSchema,
  sumMismatchMeta,
  toDisplayAmount,
  toDisplayDate,
  type InstalmentDraft,
} from "./form";

const ENROLMENT = "00000000-0000-4000-8000-000000000001";
const KEPT = "00000000-0000-4000-8000-000000000002";

const draft = (over: Partial<InstalmentDraft> = {}): InstalmentDraft => ({ key: "k", id: null, dueDate: "15/01/2027", amount: "3.000.000", paidVnd: 0, ...over });
const rules = { agreedPriceVnd: 6_000_000, maxInstalments: 6 };

describe("dates and amounts as typed", () => {
  it.each([
    ["15/01/2027", "2027-01-15"],
    ["5/1/2027", "2027-01-05"],
    ["05.01.2027", "2027-01-05"],
    ["05-01-2027", "2027-01-05"],
    [" 2027-01-05 ", "2027-01-05"],
    ["29/02/2028", "2028-02-29"],
  ])("reads %s as %s", (text, iso) => {
    expect(parseDisplayDate(text)).toBe(iso);
  });

  it.each(["", "31/02/2027", "29/02/2027", "13/13/2027", "01/15/2027x", "2027/01/05", "15/01/27", "abc"])("refuses %j", (text) => {
    expect(parseDisplayDate(text)).toBeNull();
  });

  it("shows ISO dates as dd/MM/yyyy and amounts with dots", () => {
    expect(toDisplayDate("2027-01-05")).toBe("05/01/2027");
    expect(toDisplayAmount(1_500_000)).toBe("1.500.000");
    expect(toDisplayAmount(999)).toBe("999");
    expect(toDisplayAmount(12_000_000_000)).toBe("12.000.000.000");
  });
});

describe("initialDrafts", () => {
  it("AC1: proposes one instalment of the whole agreed price due on the start date when there is none", () => {
    expect(initialDrafts([], { startDate: "2027-01-05", agreedPriceVnd: 4_500_000 })).toEqual([
      { key: "new-1", id: null, dueDate: "05/01/2027", amount: "4.500.000", paidVnd: 0 },
    ]);
  });

  it("proposes nothing without an agreed price", () => {
    expect(initialDrafts([], { startDate: "2027-01-05", agreedPriceVnd: null })).toEqual([]);
  });

  it("starts from the stored instalments, with what was paid", () => {
    expect(initialDrafts([{ id: KEPT, dueDate: "2027-02-01", amountVnd: 2_000_000, paidVnd: 500_000 }], { startDate: "2027-01-05", agreedPriceVnd: 2_000_000 })).toEqual([
      { key: KEPT, id: KEPT, dueDate: "01/02/2027", amount: "2.000.000", paidVnd: 500_000 },
    ]);
  });
});

describe("parseScheduleDraft", () => {
  it("returns whole VND and ISO dates in due date order", () => {
    const r = parseScheduleDraft(
      [draft({ dueDate: "15/02/2027", amount: "3,000,000", id: KEPT }), draft({ dueDate: "15/01/2027", amount: "3000000" })],
      rules,
    );
    expect(r).toEqual({
      ok: true,
      instalments: [
        { id: null, dueDate: "2027-01-15", amountVnd: 3_000_000 },
        { id: KEPT, dueDate: "2027-02-15", amountVnd: 3_000_000 },
      ],
    });
  });

  it("AC2: refuses amounts that do not add up, with the difference", () => {
    const short = parseScheduleDraft([draft(), draft({ amount: "2.500.000" })], rules);
    expect(short).toEqual({
      ok: false,
      rows: {},
      form: { code: "payment_schedule.sum_mismatch", meta: { agreedVnd: 6_000_000, totalVnd: 5_500_000, differenceVnd: 500_000, direction: "short" } },
    });
    const over = parseScheduleDraft([draft(), draft({ amount: "3.000.001" })], rules);
    expect(over.ok === false && over.form?.meta).toMatchObject({ differenceVnd: 1, direction: "over" });
  });

  it("refuses an empty schedule and more instalments than the setting allows", () => {
    expect(parseScheduleDraft([], rules)).toEqual({ ok: false, rows: {}, form: { code: "payment_schedule.empty" } });
    const seven = Array.from({ length: 7 }, () => draft({ amount: "1.000.000" }));
    expect(parseScheduleDraft(seven, { agreedPriceVnd: 7_000_000, maxInstalments: 6 })).toEqual({
      ok: false,
      rows: {},
      form: { code: "payment_schedule.too_many", meta: { max: 6 } },
    });
    expect(parseScheduleDraft(seven, { agreedPriceVnd: 7_000_000, maxInstalments: 7 }).ok).toBe(true);
  });

  it("names each row's problem before checking the sum", () => {
    const r = parseScheduleDraft(
      [
        draft({ dueDate: "", amount: "" }),
        draft({ dueDate: "31/02/2027", amount: "1.500.000,50" }),
        draft({ dueDate: "01/01/1999", amount: "0" }),
      ],
      rules,
    );
    expect(r).toEqual({
      ok: false,
      form: null,
      rows: {
        0: { dueDate: "validation.required", amount: "validation.required" },
        1: { dueDate: "payment_schedule.invalid_date", amount: "payment_schedule.invalid_amount" },
        2: { dueDate: "payment_schedule.invalid_date", amount: "payment_schedule.invalid_amount" },
      },
    });
  });

  const A = "a0000000-0000-4000-8000-000000000001";
  const B = "b0000000-0000-4000-8000-000000000002";
  // Stored: A 3M due 01/01 (fully paid), B 3M due 01/02 (500k paid); 3,5M paid in all.
  const stored = [
    { id: A, paidVnd: 3_000_000 },
    { id: B, paidVnd: 500_000 },
  ];
  const kept = (over: Partial<InstalmentDraft>) => draft({ dueDate: "01/01/2027", amount: "3.000.000", ...over });

  it("AC3 (#84): lowering a paid instalment is refused while the payments do not cover the price", () => {
    const drafts = [kept({ id: A, amount: "1.000.000", paidVnd: 3_000_000 }), kept({ id: B, dueDate: "01/02/2027", amount: "5.000.000", paidVnd: 500_000 })];
    const r = parseScheduleDraft(drafts, { ...rules, paidVnd: 3_500_000, stored });
    expect(r).toEqual({ ok: false, rows: { 0: { amount: "payment_schedule.below_paid" } }, form: null });
    expect(parseScheduleDraft(drafts, { ...rules, paidVnd: 6_000_000, stored }).ok).toBe(true);
    expect(parseScheduleDraft(drafts, { ...rules, paidVnd: 6_500_000, stored }).ok).toBe(true);
    expect(paidInstalmentsLocked(5_999_999, 6_000_000)).toBe(true);
    expect(paidInstalmentsLocked(6_000_000, 6_000_000)).toBe(false);
  });

  it("AC3: a new earlier instalment before a paid one is refused (the paid money would move to it)", () => {
    const drafts = [
      draft({ dueDate: "01/12/2026", amount: "2.000.000" }),
      kept({ id: A, amount: "2.000.000", paidVnd: 3_000_000 }),
      kept({ id: B, dueDate: "01/02/2027", amount: "2.000.000", paidVnd: 500_000 }),
    ];
    const r = parseScheduleDraft(drafts, { ...rules, paidVnd: 3_500_000, stored });
    // Oldest first: new 2M, A 1,5M (was 3M), B 0 (was 500k).
    expect(r).toEqual({ ok: false, rows: { 1: { amount: "payment_schedule.below_paid" }, 2: { amount: "payment_schedule.below_paid" } }, form: null });
  });

  it("AC3: raising an earlier instalment that starves a partly paid later one is refused", () => {
    const drafts = [kept({ id: A, amount: "3.400.000", paidVnd: 3_000_000 }), kept({ id: B, dueDate: "01/02/2027", amount: "2.600.000", paidVnd: 500_000 })];
    // 3,5M paid: A takes 3,4M, B gets 100k (< 500k).
    expect(parseScheduleDraft(drafts, { ...rules, paidVnd: 3_500_000, stored })).toEqual({
      ok: false,
      rows: { 1: { amount: "payment_schedule.below_paid" } },
      form: null,
    });
  });

  it("AC3: a removed instalment with payments is refused; one without is fine", () => {
    const only = [kept({ id: A, amount: "6.000.000", paidVnd: 3_000_000 })];
    expect(parseScheduleDraft(only, { ...rules, paidVnd: 3_500_000, stored })).toEqual({ ok: false, rows: {}, form: { code: "payment_schedule.paid_removed" } });
    const unpaid = [{ id: B, paidVnd: 0 }];
    expect(parseScheduleDraft(only, { ...rules, paidVnd: 3_000_000, stored: [{ id: A, paidVnd: 3_000_000 }, ...unpaid] }).ok).toBe(true);
  });

  it("AC3: fully paid, any split that adds up is accepted", () => {
    const drafts = [
      draft({ dueDate: "01/12/2026", amount: "1.000.000" }),
      kept({ id: A, amount: "2.000.000", paidVnd: 3_000_000 }),
      kept({ id: B, dueDate: "01/02/2027", amount: "3.000.000", paidVnd: 3_000_000 }),
    ];
    expect(parseScheduleDraft(drafts, { ...rules, paidVnd: 6_000_000, stored }).ok).toBe(true);
  });

  it("spreadPaid applies payments oldest first", () => {
    expect(spreadPaid(3_500_000, [2_000_000, 2_000_000, 2_000_000])).toEqual([2_000_000, 1_500_000, 0]);
    expect(spreadPaid(9_000_000, [2_000_000, 2_000_000])).toEqual([2_000_000, 2_000_000]);
  });

  it("AC3: an instalment may stay at exactly what was paid", () => {
    const r = parseScheduleDraft([draft({ id: KEPT, amount: "1.000.000", paidVnd: 1_000_000 }), draft({ amount: "5.000.000" })], rules);
    expect(r.ok).toBe(true);
  });
});

describe("draftTotals", () => {
  it("adds the amounts that parse and gives the difference from the agreed price", () => {
    expect(draftTotals([draft(), draft({ amount: "abc" }), draft({ amount: "1.000.000" })], 6_000_000)).toEqual({ totalVnd: 4_000_000, differenceVnd: 2_000_000 });
  });
});

describe("savePaymentScheduleSchema", () => {
  const input = (over: Record<string, unknown> = {}) => ({
    enrolmentId: ENROLMENT,
    stamp: "d41d8cd98f00b204e9800998ecf8427e",
    instalments: [{ id: null, dueDate: "2027-01-15", amountVnd: 6_000_000 }],
    ...over,
  });

  it("accepts ISO dates and whole VND", () => {
    expect(savePaymentScheduleSchema.parse(input()).instalments).toEqual([{ id: null, dueDate: "2027-01-15", amountVnd: 6_000_000 }]);
  });

  it.each([
    [{ instalments: [] }, "payment_schedule.empty"],
    [{ instalments: [{ id: null, dueDate: "15/01/2027", amountVnd: 1 }] }, "payment_schedule.invalid_date"],
    [{ instalments: [{ id: null, dueDate: "2100-01-01", amountVnd: 1 }] }, "payment_schedule.invalid_date"],
    [{ instalments: [{ id: null, dueDate: "2027-01-15", amountVnd: 1.5 }] }, "payment_schedule.invalid_amount"],
    [{ instalments: [{ id: null, dueDate: "2027-01-15", amountVnd: 0 }] }, "payment_schedule.invalid_amount"],
    [{ instalments: [{ id: null, dueDate: "2027-01-15", amountVnd: 1e12 }] }, "payment_schedule.invalid_amount"],
  ])("refuses %j with %s", (over, code) => {
    const r = savePaymentScheduleSchema.safeParse(input(over));
    expect(r.success).toBe(false);
    expect(r.error?.issues[0].message).toBe(code);
  });

  it("refuses unknown keys, client totals and non-uuid ids", () => {
    expect(savePaymentScheduleSchema.safeParse(input({ totalVnd: 6_000_000 })).success).toBe(false);
    expect(savePaymentScheduleSchema.safeParse(input({ instalments: [{ id: null, dueDate: "2027-01-15", amountVnd: 1, paidVnd: 0 }] })).success).toBe(false);
    expect(savePaymentScheduleSchema.safeParse(input({ instalments: [{ id: "x", dueDate: "2027-01-15", amountVnd: 1 }] })).success).toBe(false);
    expect(savePaymentScheduleSchema.safeParse(input({ enrolmentId: "x" })).success).toBe(false);
  });
});

describe("helpers", () => {
  it("orders by due date and keeps the typed order on equal dates", () => {
    expect(byDueDate([{ dueDate: "2027-02-01", n: 1 }, { dueDate: "2027-01-01", n: 2 }, { dueDate: "2027-01-01", n: 3 }]).map((x) => x.n)).toEqual([2, 3, 1]);
  });

  it("sumMismatchMeta gives the absolute difference and its direction", () => {
    expect(sumMismatchMeta(100, 150)).toEqual({ agreedVnd: 100, totalVnd: 150, differenceVnd: 50, direction: "over" });
  });

  it("reads the settings like the database, with the defaults", () => {
    expect(readMaxInstalments(undefined)).toBe(DEFAULT_MAX_INSTALMENTS);
    expect(readMaxInstalments(3)).toBe(3);
    expect(readMaxInstalments(0)).toBe(DEFAULT_MAX_INSTALMENTS);
    expect(readMaxInstalments("3")).toBe(DEFAULT_MAX_INSTALMENTS);
    expect(readScheduleRoles(undefined)).toEqual(DEFAULT_SCHEDULE_ROLES);
    expect(readScheduleRoles(["owner"])).toEqual(["owner"]);
    expect(readScheduleRoles("owner")).toEqual(DEFAULT_SCHEDULE_ROLES);
  });
});
