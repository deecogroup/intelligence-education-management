// Texts of an approval item shared by the list, the decision screen and its result (issue #163). Pure: the caller
// passes its translator for the `ownerApprovals` namespace, so server and client components use the same wording.
import { formatVnd } from "@/lib/format/money";
import type { OwnerApprovalItem } from "./types";

export type ApprovalTranslator = (key: string, values?: Record<string, string | number>) => string;

/** `2026-11` as `11/2026`. */
export const monthLabel = (month: string | null): string => (month && /^\d{4}-\d{2}$/.test(month) ? `${month.slice(5)}/${month.slice(0, 4)}` : (month ?? ""));

/** Basis points as a percent with a decimal comma: 1000 is `10%`, 1250 is `12,5%`. */
export const percentLabel = (bp: number): string => `${(bp / 100).toString().replace(".", ",")}%`;

/** The key figure of an item: an amount in đồng, or a promotion's percent. */
export function keyAmountText(item: Pick<OwnerApprovalItem, "keyAmountVnd" | "keyPercentBp">): string {
  if (item.keyPercentBp !== null) return percentLabel(item.keyPercentBp);
  return formatVnd(item.keyAmountVnd);
}

export function itemTitle(t: ApprovalTranslator, item: OwnerApprovalItem): string {
  return t(`itemTitle.${item.type}`, { subject: item.subject ?? "", month: monthLabel(item.type === "commission_statement" || item.type === "pay_statement" ? item.context : null) });
}

/** The second line (course, salesperson, "Giảm 10% học phí"); empty when there is none. */
export function itemSub(t: ApprovalTranslator, item: OwnerApprovalItem): string {
  if (item.type === "pay_statement") return "";
  return t(`itemSub.${item.type}`, { context: item.context ?? "", subject: item.subject ?? "", value: keyAmountText(item) });
}

export const amountLabel = (t: ApprovalTranslator, item: Pick<OwnerApprovalItem, "type">): string => t(`amountLabel.${item.type}`);

/** The branch of an item; a promotion for several branches says so. */
export function branchText(t: ApprovalTranslator, item: Pick<OwnerApprovalItem, "branchName" | "allBranches">): string {
  return item.branchName ?? t(item.allBranches ? "allBranches" : "someBranches");
}
