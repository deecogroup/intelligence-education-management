import { describe, expect, it } from "vitest";
import { createVouchersSchema, emptyVoucherDraft, isValidVoucherCode, normalizeVoucherCode, parseVoucherDraft, voucherState, type VoucherDraft } from "./form";

const BRANCH = "11111111-1111-4111-8111-111111111111";
const draft = (over: Partial<VoucherDraft> = {}): VoucherDraft => ({ ...emptyVoucherDraft(BRANCH), codes: "he-mau-1", percent: "10", expiresOn: "2030-12-31", ...over });

describe("voucher codes", () => {
  it("are trimmed and upper-cased like voucher_guard does", () => {
    expect(normalizeVoucherCode("  he-mau-1 ")).toBe("HE-MAU-1");
  });
  it("follow the stored pattern: 3 to 32 of A-Z, 0-9 and inner dashes", () => {
    expect(isValidVoucherCode("HE-MAU-1")).toBe(true);
    expect(isValidVoucherCode("AB")).toBe(false);
    expect(isValidVoucherCode("-ABC")).toBe(false);
    expect(isValidVoucherCode("ABC-")).toBe(false);
    expect(isValidVoucherCode("A".repeat(33))).toBe(false);
    expect(isValidVoucherCode("MÃ-1")).toBe(false);
  });
});

describe("parseVoucherDraft", () => {
  it("reads typed codes, a percent, the expiry and the default usage limit of 1", () => {
    const r = parseVoucherDraft(draft({ codes: "he-mau-1\nhe-mau-2" }));
    expect(r).toEqual({ ok: true, body: { branchId: BRANCH, codes: ["HE-MAU-1", "HE-MAU-2"], discountType: "percent", percentBp: 1000, amountVnd: null, expiresOn: "2030-12-31", usageLimit: 1 } });
  });
  it("reads an amount in VND as an integer", () => {
    const r = parseVoucherDraft(draft({ discountType: "amount", amount: "500.000" }));
    expect(r).toMatchObject({ ok: true, body: { discountType: "amount", amountVnd: 500_000, percentBp: null } });
  });
  it("needs an expiry, a value and a valid code", () => {
    expect(parseVoucherDraft(draft({ expiresOn: "" }))).toEqual({ ok: false, errors: { expiresOn: "validation.required" } });
    expect(parseVoucherDraft(draft({ percent: "" }))).toEqual({ ok: false, errors: { percentBp: "validation.required" } });
    expect(parseVoucherDraft(draft({ percent: "101" }))).toEqual({ ok: false, errors: { percentBp: "promotion.percent_over" } });
    expect(parseVoucherDraft(draft({ codes: "ab" }))).toEqual({ ok: false, errors: { codes: "voucher.code_invalid" } });
    expect(parseVoucherDraft(draft({ codes: "" }))).toEqual({ ok: false, errors: { codes: "validation.required" } });
  });
  it("the same code twice in one batch is a taken code", () => {
    expect(parseVoucherDraft(draft({ codes: "he-1 HE-1" }))).toEqual({ ok: false, errors: { codes: "voucher.code_taken" } });
  });
  it("generated mode asks for a count up to 100 and an optional prefix", () => {
    expect(parseVoucherDraft(draft({ mode: "generated", count: "25", prefix: "he-thu" }))).toMatchObject({ ok: true, body: { count: 25, prefix: "he-thu" } });
    expect(parseVoucherDraft(draft({ mode: "generated", count: "101" }))).toEqual({ ok: false, errors: { count: "validation.invalid" } });
    expect(parseVoucherDraft(draft({ mode: "generated", count: "5", prefix: "bad prefix!" }))).toEqual({ ok: false, errors: { prefix: "voucher.code_invalid" } });
  });
  it("usage limit must be a positive whole number", () => {
    expect(parseVoucherDraft(draft({ usageLimit: "0" }))).toEqual({ ok: false, errors: { usageLimit: "validation.invalid" } });
    expect(parseVoucherDraft(draft({ usageLimit: "3" }))).toMatchObject({ ok: true, body: { usageLimit: 3 } });
  });
});

describe("createVouchersSchema", () => {
  const base = { branchId: BRANCH, discountType: "amount", percentBp: null, amountVnd: 100_000, expiresOn: "2030-12-31" } as const;
  it("needs codes or a count, not both, and defaults the limit to 1", () => {
    expect(createVouchersSchema.safeParse({ ...base }).success).toBe(false);
    expect(createVouchersSchema.safeParse({ ...base, codes: ["ABC"], count: 2 }).success).toBe(false);
    const ok = createVouchersSchema.safeParse({ ...base, count: 2 });
    expect(ok.success && ok.data.usageLimit).toBe(1);
  });
  it("refuses a value of the other type and an expiry that is not a day", () => {
    expect(createVouchersSchema.safeParse({ ...base, count: 1, percentBp: 500 }).success).toBe(false);
    expect(createVouchersSchema.safeParse({ ...base, count: 1, expiresOn: "2030-02-30" }).success).toBe(false);
  });
});

describe("voucherState", () => {
  const v = { status: "active" as const, expiresOn: "2030-06-30", usageLimit: 2, usedCount: 0 };
  it("the expiry day itself still counts", () => {
    expect(voucherState(v, "2030-06-30")).toBe("active");
    expect(voucherState(v, "2030-07-01")).toBe("expired");
  });
  it("withdrawn beats expired, expired beats used up", () => {
    expect(voucherState({ ...v, status: "withdrawn" }, "2031-01-01")).toBe("withdrawn");
    expect(voucherState({ ...v, usedCount: 2 }, "2030-06-01")).toBe("used_up");
    expect(voucherState({ ...v, usedCount: 2 }, "2031-01-01")).toBe("expired");
  });
});
