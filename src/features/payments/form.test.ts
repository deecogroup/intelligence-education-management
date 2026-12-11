import { describe, expect, it } from "vitest";
import { PAYMENT_METHODS } from "@/db/schema";
import {
  balanceState,
  cleanNote,
  correctionChanged,
  correctPaymentSchema,
  parseVoidReason,
  readRoleList,
  VOID_REASON_MAX,
  voidPaymentSchema,
  daysBetween,
  DEFAULT_BACKDATE_NOTE_DAYS,
  DEFAULT_RECORD_ROLES,
  needsNote,
  newIdempotencyKey,
  overpaymentMeta,
  parsePaymentDraft,
  PAYMENT_METHOD_OPTIONS,
  readBackdateNoteDays,
  readRecordRoles,
  recordPaymentSchema,
  startOfDayUtc,
  type PaymentDraft,
} from "./form";

const TODAY = "2026-12-08";
const rules = { today: TODAY, backdateNoteDays: 30 };
const draft = (over: Partial<PaymentDraft> = {}): PaymentDraft => ({ amount: "1.500.000", method: "cash", paidOn: "08/12/2026", note: "", ...over });
const KEY = "4f1c2a8e-9b7d-4e3a-8c51-2d6f0b9a7e14";
const ENROLMENT = "0b7e6f1a-3c2d-4e5f-8a9b-1c2d3e4f5a6b";

describe("parsePaymentDraft (AC1, AC5)", () => {
  it.each(["1.500.000", "1,500,000 đ", "1500000", "1 500 000 ₫"])("reads the amount %s as 1 500 000 VND", (amount) => {
    expect(parsePaymentDraft(draft({ amount }), rules)).toEqual({ ok: true, amountVnd: 1_500_000, method: "cash", paidOn: TODAY, note: null });
  });

  it.each(["", "0", "abc", "1.500.000,50", "-100", "1.5 triệu"])("refuses the amount %j", (amount) => {
    const r = parsePaymentDraft(draft({ amount }), rules);
    expect(r.ok === false && r.fields.amount?.code).toBe(amount === "" ? "validation.required" : "payments.invalid_amount");
  });

  it("needs a method", () => {
    const r = parsePaymentDraft(draft({ method: "" }), rules);
    expect(r).toEqual({ ok: false, fields: { method: { code: "validation.required" } } });
  });

  it("refuses a date in the future and one that is not a real day", () => {
    expect(parsePaymentDraft(draft({ paidOn: "09/12/2026" }), rules)).toEqual({ ok: false, fields: { paidOn: { code: "payments.date_in_future" } } });
    expect(parsePaymentDraft(draft({ paidOn: "31/02/2026" }), rules)).toEqual({ ok: false, fields: { paidOn: { code: "payments.invalid_date" } } });
    expect(parsePaymentDraft(draft({ paidOn: "01/01/1999" }), rules)).toEqual({ ok: false, fields: { paidOn: { code: "payments.invalid_date" } } });
    expect(parsePaymentDraft(draft({ paidOn: "" }), rules)).toEqual({ ok: false, fields: { paidOn: { code: "validation.required" } } });
  });

  it("needs a note only for a date more than N days back", () => {
    // 30 days back is fine; 31 needs a note naming the setting's N.
    expect(parsePaymentDraft(draft({ paidOn: "08/11/2026" }), rules).ok).toBe(true);
    expect(parsePaymentDraft(draft({ paidOn: "07/11/2026" }), rules)).toEqual({
      ok: false,
      fields: { note: { code: "payments.note_required", meta: { days: 30 } } },
    });
    expect(parsePaymentDraft(draft({ paidOn: "07/11/2026", note: "   " }), rules).ok).toBe(false);
    expect(parsePaymentDraft(draft({ paidOn: "07/11/2026", note: " Phiếu giấy nhập bù " }), rules)).toMatchObject({ ok: true, note: "Phiếu giấy nhập bù" });
    expect(parsePaymentDraft(draft({ paidOn: "07/12/2026" }), { today: TODAY, backdateNoteDays: 0 }).ok).toBe(false);
  });

  it("refuses a note longer than 500 characters", () => {
    expect(parsePaymentDraft(draft({ note: "x".repeat(501) }), rules)).toEqual({ ok: false, fields: { note: { code: "validation.too_long" } } });
  });
});

describe("rules", () => {
  it("counts days between calendar dates", () => {
    expect(daysBetween("2026-11-08", TODAY)).toBe(30);
    expect(daysBetween("2026-02-28", "2026-03-01")).toBe(1);
    expect(needsNote("2026-11-08", TODAY, 30)).toBe(false);
    expect(needsNote("2026-11-07", TODAY, 30)).toBe(true);
  });

  it("trims the note; blank is none", () => {
    expect(cleanNote("  a  ")).toBe("a");
    expect(cleanNote(" ")).toBeNull();
    expect(cleanNote(null)).toBeNull();
  });

  it("reads the settings as the database does, else the defaults", () => {
    expect(readBackdateNoteDays(10)).toBe(10);
    expect(readBackdateNoteDays(0)).toBe(0);
    for (const bad of [undefined, -1, 3651, 2.5, "10"]) expect(readBackdateNoteDays(bad)).toBe(DEFAULT_BACKDATE_NOTE_DAYS);
    expect(readRecordRoles(["owner"])).toEqual(["owner"]);
    expect(readRecordRoles("owner")).toBe(DEFAULT_RECORD_ROLES);
  });

  it("offers the methods the database accepts, except 'other' (stored by payment imports, #87 AC3)", () => {
    expect([...PAYMENT_METHOD_OPTIONS, "other"]).toEqual([...PAYMENT_METHODS]);
  });

  it("AC2: the confirmation shows the balance and the resulting credit", () => {
    expect(overpaymentMeta(2_000_000, 1_500_000)).toEqual({ balanceVnd: 1_500_000, creditVnd: 500_000 });
    expect(overpaymentMeta(100_000, -50_000)).toEqual({ balanceVnd: -50_000, creditVnd: 150_000 });
  });

  it("names the balance state", () => {
    expect(balanceState(-1)).toBe("credit");
    expect(balanceState(0)).toBe("settled");
    expect(balanceState(5)).toBe("due");
    expect(balanceState(null)).toBe("no_price");
  });

  it("puts the payment at the start of the day in the tenant's time zone", () => {
    expect(startOfDayUtc("2026-12-08", "Asia/Ho_Chi_Minh").toISOString()).toBe("2026-12-07T17:00:00.000Z");
    expect(startOfDayUtc("2026-12-08", "UTC").toISOString()).toBe("2026-12-08T00:00:00.000Z");
    // Clocks go forward at midnight (Santiago, September 2026): the day starts at 01:00.
    const s = startOfDayUtc("2026-09-06", "America/Santiago");
    expect(new Intl.DateTimeFormat("en-CA", { timeZone: "America/Santiago", dateStyle: "short" }).format(s)).toBe("2026-09-06");
  });

  it("AC7: makes a uuid v4 key, with or without randomUUID", () => {
    const re = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
    expect(newIdempotencyKey()).toMatch(re);
    expect(newIdempotencyKey({ getRandomValues: <T extends ArrayBufferView | null>(a: T) => crypto.getRandomValues(a as never) as T })).toMatch(re);
    expect(newIdempotencyKey()).not.toBe(newIdempotencyKey());
  });
});

describe("recordPaymentSchema", () => {
  const input = (over: Record<string, unknown> = {}) => ({
    enrolmentId: ENROLMENT,
    amountVnd: 1_500_000,
    method: "bank_transfer",
    paidOn: TODAY,
    note: null,
    allowOverpayment: false,
    idempotencyKey: KEY,
    ...over,
  });

  it("accepts whole VND, a method, an ISO date and a key", () => {
    expect(recordPaymentSchema.safeParse(input()).success).toBe(true);
    expect(recordPaymentSchema.safeParse(input({ note: undefined, allowOverpayment: undefined })).success).toBe(true);
  });

  it.each([
    ["amountVnd", 1.5],
    ["amountVnd", 0],
    ["amountVnd", 1_000_000_000_000],
    ["amountVnd", "1500000"],
    ["method", "cheque"],
    ["paidOn", "08/12/2026"],
    ["paidOn", "1999-12-31"],
    ["idempotencyKey", "abc"],
    ["enrolmentId", "x"],
  ])("refuses %s = %j", (field, value) => {
    expect(recordPaymentSchema.safeParse(input({ [field]: value })).success).toBe(false);
  });

  it("refuses unknown fields", () => {
    expect(recordPaymentSchema.safeParse(input({ paymentScheduleId: KEY })).success).toBe(false);
  });
});

describe("void and correct (issue #86)", () => {
  it("parseVoidReason trims, requires text and counts code points (500)", () => {
    expect(parseVoidReason("  Nhập nhầm  ")).toEqual({ ok: true, reason: "Nhập nhầm" });
    expect(parseVoidReason("   ")).toEqual({ ok: false, code: "validation.required" });
    expect(parseVoidReason("")).toEqual({ ok: false, code: "validation.required" });
    expect(parseVoidReason("x".repeat(VOID_REASON_MAX)).ok).toBe(true);
    expect(parseVoidReason("x".repeat(VOID_REASON_MAX + 1))).toEqual({ ok: false, code: "validation.too_long" });
    // 500 emoji are 1000 UTF-16 units but 500 characters.
    expect(parseVoidReason("😀".repeat(500)).ok).toBe(true);
    expect(parseVoidReason("😀".repeat(501)).ok).toBe(false);
  });

  it("voidPaymentSchema and correctPaymentSchema validate ids, amounts and keys", () => {
    const id = crypto.randomUUID();
    expect(voidPaymentSchema.safeParse({ paymentId: id, reason: "x" }).success).toBe(true);
    expect(voidPaymentSchema.safeParse({ paymentId: "nope", reason: "x" }).success).toBe(false);
    expect(voidPaymentSchema.safeParse({ paymentId: id, reason: "x", extra: 1 }).success).toBe(false);
    const ok = { paymentId: id, reason: "x", amountVnd: 1000, method: "cash", paidOn: "2026-12-01", idempotencyKey: crypto.randomUUID() };
    expect(correctPaymentSchema.safeParse(ok).success).toBe(true);
    expect(correctPaymentSchema.safeParse({ ...ok, amountVnd: 1.5 }).success).toBe(false);
    expect(correctPaymentSchema.safeParse({ ...ok, method: "cheque" }).success).toBe(false);
    expect(correctPaymentSchema.safeParse({ ...ok, idempotencyKey: "x" }).success).toBe(false);
  });

  it("correctionChanged compares amount, method, date and note", () => {
    const o = { amountVnd: 1000, method: "cash", paidOn: "2026-12-01", note: null };
    expect(correctionChanged(o, { ...o })).toBe(false);
    expect(correctionChanged(o, { ...o, amountVnd: 2000 })).toBe(true);
    expect(correctionChanged(o, { ...o, method: "card" })).toBe(true);
    expect(correctionChanged(o, { ...o, paidOn: "2026-12-02" })).toBe(true);
    expect(correctionChanged(o, { ...o, note: "x" })).toBe(true);
  });

  it("readRoleList reads a JSON array of strings, else the fallback", () => {
    expect(readRoleList(["owner"], ["a"])).toEqual(["owner"]);
    expect(readRoleList("owner", ["a"])).toEqual(["a"]);
    expect(readRoleList([1], ["a"])).toEqual(["a"]);
  });

  it("the backdate note rule is skipped for an unchanged date by passing no limit", () => {
    const draft: PaymentDraft = { amount: "100000", method: "cash", paidOn: "01/09/2026", note: "" };
    expect(parsePaymentDraft(draft, { today: "2026-12-08", backdateNoteDays: 30 }).ok).toBe(false);
    expect(parsePaymentDraft(draft, { today: "2026-12-08", backdateNoteDays: Number.MAX_SAFE_INTEGER }).ok).toBe(true);
  });
});
