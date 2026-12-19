import { describe, expect, it } from "vitest";
import { formatVnd } from "@/lib/format/money";
import { decideApprovalSchema, detailSchema, listApprovalsSchema, splitPayItemId } from "./form";
import { itemSub, itemTitle, keyAmountText, monthLabel, percentLabel } from "./labels";
import { approvalHref, OWNER_APPROVAL_TYPES, type OwnerApprovalItem } from "./types";

const U1 = "11111111-1111-4111-8111-111111111111";
const U2 = "22222222-2222-4222-8222-222222222222";

describe("list and detail input", () => {
  it("accepts a known type and a branch id, refuses anything else", () => {
    expect(listApprovalsSchema.safeParse({}).success).toBe(true);
    expect(listApprovalsSchema.safeParse({ type: "refund", branchId: U1 }).success).toBe(true);
    expect(listApprovalsSchema.safeParse({ type: "other" }).success).toBe(false);
    expect(listApprovalsSchema.safeParse({ branchId: "x" }).success).toBe(false);
    expect(listApprovalsSchema.safeParse({ extra: 1 }).success).toBe(false);
  });
  it("a pay statement item id is two ids, every other id one", () => {
    expect(detailSchema.safeParse({ type: "discount", id: U1 }).success).toBe(true);
    expect(detailSchema.safeParse({ type: "pay_statement", id: `${U1}_${U2}` }).success).toBe(true);
    expect(detailSchema.safeParse({ type: "pay_statement", id: `${U1}_` }).success).toBe(false);
    expect(detailSchema.safeParse({ type: "discount", id: "../etc" }).success).toBe(false);
    expect(splitPayItemId(`${U1.toUpperCase()}_${U2}`)).toEqual({ periodId: U1, branchId: U2 });
    expect(splitPayItemId(U1)).toBeNull();
  });
});

describe("decision input", () => {
  it("discount: the amount is whole VND (typed or number), at least 1; the note is trimmed", () => {
    const ok = decideApprovalSchema.parse({ type: "discount", id: U1, version: 2, decision: "approved", amountVnd: "1.200.000" });
    expect(ok).toMatchObject({ amountVnd: 1_200_000 });
    expect(decideApprovalSchema.safeParse({ type: "discount", id: U1, version: 2, decision: "approved", amountVnd: 0 }).success).toBe(false);
    expect(decideApprovalSchema.safeParse({ type: "discount", id: U1, version: 2, decision: "approved", amountVnd: 1.5 }).success).toBe(false);
    expect(decideApprovalSchema.parse({ type: "discount", id: U1, version: 1, decision: "declined", note: "  Không  " })).toMatchObject({ note: "Không" });
    expect(decideApprovalSchema.safeParse({ type: "discount", id: U1, version: 1, decision: "declined", note: "x".repeat(501) }).success).toBe(false);
  });
  it("refund: a method from the payment methods and an ISO date; approve is explicit", () => {
    expect(decideApprovalSchema.safeParse({ type: "refund", id: U1, approve: true, method: "cash", paidOn: "2026-12-18" }).success).toBe(true);
    expect(decideApprovalSchema.safeParse({ type: "refund", id: U1, approve: true, method: "crypto" }).success).toBe(false);
    expect(decideApprovalSchema.safeParse({ type: "refund", id: U1, approve: true, paidOn: "18/12/2026" }).success).toBe(false);
    expect(decideApprovalSchema.safeParse({ type: "refund", id: U1 }).success).toBe(false);
  });
  it("the approve-only kinds take an id and a version and nothing more", () => {
    for (const type of ["commission_statement", "promotion_draft"]) {
      expect(decideApprovalSchema.safeParse({ type, id: U1, version: 3 }).success).toBe(true);
      expect(decideApprovalSchema.safeParse({ type, id: U1, version: 3, decision: "declined" }).success).toBe(false);
      expect(decideApprovalSchema.safeParse({ type, id: U1 }).success).toBe(false);
    }
    const parts = [{ statementId: U1, version: 3 }];
    expect(decideApprovalSchema.safeParse({ type: "pay_statement", id: `${U1}_${U2}`, parts }).success).toBe(true);
    expect(decideApprovalSchema.safeParse({ type: "pay_statement", id: U1, parts }).success).toBe(false);
    expect(decideApprovalSchema.safeParse({ type: "pay_statement", id: `${U1}_${U2}`, parts: [] }).success).toBe(false);
    expect(decideApprovalSchema.safeParse({ type: "pay_statement", id: `${U1}_${U2}`, version: 3 }).success).toBe(false);
  });
});

describe("labels", () => {
  const item = (over: Partial<OwnerApprovalItem>): OwnerApprovalItem => ({
    type: "discount", id: U1, version: 1, branchId: U2, branchName: "Chi nhánh 1", branchCount: 1, allBranches: false, subject: "An (Mẫu)", context: "Khóa Mẫu A1",
    requestedByName: null, requestedAt: "2026-12-15T02:15:00.000Z", keyAmountVnd: 1_200_000, keyPercentBp: null, actions: { approve: true, change: true, decline: true }, href: approvalHref("discount", U1), ...over,
  });
  const t = (key: string, v: Record<string, string | number> = {}) => `${key}|${Object.values(v).join(",")}`;
  it("formats money, percent and months", () => {
    expect(keyAmountText(item({}))).toBe(formatVnd(1_200_000));
    expect(keyAmountText(item({ keyAmountVnd: null, keyPercentBp: 1250 }))).toBe("12,5%");
    expect(percentLabel(1000)).toBe("10%");
    expect(monthLabel("2026-11")).toBe("11/2026");
    expect(monthLabel(null)).toBe("");
  });
  it("titles by type; a pay statement has no second line", () => {
    expect(itemTitle(t, item({}))).toContain("itemTitle.discount");
    expect(itemSub(t, item({ type: "pay_statement" }))).toBe("");
    expect(itemSub(t, item({}))).toContain("itemSub.discount");
  });
  it("hrefs lead to the phone detail of every type", () => {
    for (const type of OWNER_APPROVAL_TYPES) expect(approvalHref(type, U1)).toBe(`/staff/approvals/m/${type}/${U1}`);
  });
});
