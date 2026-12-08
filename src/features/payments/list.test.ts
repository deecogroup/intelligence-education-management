import { describe, expect, it } from "vitest";
import type { PermissionContext } from "@/lib/permissions/map";
import type { PaymentLine } from "@/modules/records";
import { toPaymentItems } from "./list";
import type { PaymentSettings } from "./service";

// #87: an imported payment has no receipt of ours; the list carries the file's number and a marker.
const ctx: PermissionContext = { tenantId: "t", userId: "u", role: "owner", branchIds: ["b"] };
const settings: PaymentSettings = {
  recordRoles: ["owner"],
  voidRoles: ["owner"],
  voidOwnSameDayRoles: [],
  backdateNoteDays: 30,
  timeZone: "Asia/Ho_Chi_Minh",
  today: "2026-12-07",
};
const line = (over: Partial<PaymentLine>): PaymentLine => ({
  paymentId: "p1",
  enrolmentId: "e",
  branchId: "b",
  amountVnd: 1_500_000,
  method: "cash",
  paidAt: new Date("2026-10-04T17:00:00Z"),
  note: null,
  createdAt: new Date("2026-12-07T01:00:00Z"),
  recordedBy: "u",
  recordedByName: "Mẫu",
  receiptId: null,
  receiptNumber: null,
  importJobId: null,
  externalReceiptNumber: null,
  voidedAt: null,
  voidedBy: null,
  voidedByName: null,
  voidReason: null,
  correctsPaymentId: null,
  correctedByPaymentId: null,
  ...over,
});

describe("toPaymentItems", () => {
  it("marks an imported payment, with the file's receipt number and no receipt link", () => {
    const [item] = toPaymentItems([line({ importJobId: "j", externalReceiptNumber: "PT-100", method: "other" })], ctx, settings);
    expect(item).toMatchObject({ imported: true, externalReceiptNumber: "PT-100", receiptId: null, receiptNumber: null, method: "other", paidOn: "2026-10-05" });
  });

  it("keeps a desk payment as it was", () => {
    const [item] = toPaymentItems([line({ receiptId: "r", receiptNumber: "PT-2026-000001" })], ctx, settings);
    expect(item).toMatchObject({ imported: false, externalReceiptNumber: null, receiptId: "r", receiptNumber: "PT-2026-000001" });
  });

  it("names the original of a correction by its file number when it was imported", () => {
    const original = line({ paymentId: "o", importJobId: "j", externalReceiptNumber: "PT-9", voidedAt: new Date(), correctedByPaymentId: "n" });
    const fixed = line({ paymentId: "n", receiptId: "r", receiptNumber: "PT-2026-000002", correctsPaymentId: "o" });
    const items = toPaymentItems([original, fixed], ctx, settings);
    expect(items[1].corrects).toEqual({ id: "o", receiptNumber: "PT-9" });
    expect(items[0].correctedBy).toEqual({ id: "n", receiptNumber: "PT-2026-000002" });
  });
});

// #121: voiding a payment after an approved refund can take the paid amount below zero; the item carries the figure for the warning.
describe("toPaymentItems: negative paid after a void (#121)", () => {
  it("is null when the paid amount stays at or above zero, or when the paid amount is not given", () => {
    expect(toPaymentItems([line({})], ctx, settings, 1_500_000)[0].paidAfterVoidVnd).toBeNull();
    expect(toPaymentItems([line({})], ctx, settings, 2_000_000)[0].paidAfterVoidVnd).toBeNull();
    expect(toPaymentItems([line({})], ctx, settings)[0].paidAfterVoidVnd).toBeNull();
  });

  it("is the paid amount after the void when it would be below zero", () => {
    expect(toPaymentItems([line({})], ctx, settings, 500_000)[0].paidAfterVoidVnd).toBe(-1_000_000);
  });

  it("is null for a payment the user cannot void", () => {
    const sales: PermissionContext = { ...ctx, role: "hr" as never };
    expect(toPaymentItems([line({})], sales, settings, 0)[0].paidAfterVoidVnd).toBeNull();
  });
});
