import { describe, expect, it } from "vitest";
import { SALES_NOTE_MAX } from "@/db/schema";
import { decideDiscountSchema, discountFieldErrors, listDiscountRequestsSchema, proposeDiscountSchema, withdrawDiscountSchema } from "./form";
import { DISCOUNT_TEXT_MAX } from "./types";

const ID = "5b1f3c6e-8d0a-4f43-9a55-0e6a7a4b2c11";

describe("manual discount schemas (#147)", () => {
  it("the client's text limit equals the database's", () => {
    expect(DISCOUNT_TEXT_MAX).toBe(SALES_NOTE_MAX);
  });

  it("a proposal takes whole VND as a number or typed text and trims the reason", () => {
    expect(proposeDiscountSchema.parse({ enrolmentId: ID, amountVnd: "300.000", reason: "  Lý do mẫu  " })).toEqual({ enrolmentId: ID, amountVnd: 300_000, reason: "Lý do mẫu" });
    expect(proposeDiscountSchema.parse({ enrolmentId: ID, amountVnd: 1, reason: "x" }).amountVnd).toBe(1);
  });

  it("refuses zero, decimals, negatives, text, a missing reason, a long reason and unknown keys", () => {
    const bad = (o: Record<string, unknown>) => proposeDiscountSchema.safeParse({ enrolmentId: ID, amountVnd: 1000, reason: "x", ...o }).success;
    expect(bad({})).toBe(true);
    expect(bad({ amountVnd: 0 })).toBe(false);
    expect(bad({ amountVnd: 1.5 })).toBe(false);
    expect(bad({ amountVnd: -5 })).toBe(false);
    expect(bad({ amountVnd: "abc" })).toBe(false);
    expect(bad({ amountVnd: 100_000_000_001 })).toBe(false);
    expect(bad({ reason: "   " })).toBe(false);
    expect(bad({ reason: "x".repeat(SALES_NOTE_MAX + 1) })).toBe(false);
    expect(bad({ tenantId: ID })).toBe(false);
    expect(bad({ enrolmentId: "not-a-uuid" })).toBe(false);
  });

  it("field errors name the field and the code", () => {
    const r = proposeDiscountSchema.safeParse({ enrolmentId: ID, amountVnd: "abc", reason: "" });
    expect(r.success).toBe(false);
    if (!r.success) expect(discountFieldErrors(r.error)).toEqual({ amountVnd: "validation.invalid", reason: "validation.required" });
  });

  it("a decision names the request, its version and approved or declined; the amount is optional", () => {
    expect(decideDiscountSchema.parse({ id: ID, version: 1, decision: "approved" })).toEqual({ id: ID, version: 1, decision: "approved" });
    expect(decideDiscountSchema.parse({ id: ID, version: 1, decision: "approved", amountVnd: "250.000", note: " ok " })).toMatchObject({ amountVnd: 250_000, note: "ok" });
    expect(decideDiscountSchema.safeParse({ id: ID, version: 1, decision: "withdrawn" }).success).toBe(false);
    expect(decideDiscountSchema.safeParse({ id: ID, version: -1, decision: "declined" }).success).toBe(false);
    expect(decideDiscountSchema.safeParse({ id: ID, version: 1, decision: "declined", decidedBy: ID }).success).toBe(false);
  });

  it("withdraw and list inputs", () => {
    expect(withdrawDiscountSchema.safeParse({ id: ID, version: 3 }).success).toBe(true);
    expect(withdrawDiscountSchema.safeParse({ id: ID }).success).toBe(false);
    expect(listDiscountRequestsSchema.safeParse({}).success).toBe(true);
    expect(listDiscountRequestsSchema.safeParse({ status: "pending", limit: 50 }).success).toBe(true);
    expect(listDiscountRequestsSchema.safeParse({ status: "approving" }).success).toBe(false);
    expect(listDiscountRequestsSchema.safeParse({ limit: 51 }).success).toBe(false);
  });
});
