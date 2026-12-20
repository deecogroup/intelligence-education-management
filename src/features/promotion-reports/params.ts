// Promotion usage report (issue #166): the URL state. Pure. The period and branch follow the other finance
// reports (`months` preset or `from`/`to`, `branch`); the three drill-down filters are `type` (a discount
// type), `promotion` (one promotion) and `ref` (a step of the referral funnel). Lenient: an unknown value is ignored.
import { z } from "zod";
import { cashQuery, parseCashParams, type CashReportParams } from "@/features/finance-reports/cash-params";
import { DISCOUNT_TYPES, REFERRAL_STEPS, type DiscountType, type ReferralStep } from "./model";

type Raw = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

export type PromotionReportParams = CashReportParams & {
  type: DiscountType | null;
  promotionId: string | null;
  ref: ReferralStep | null;
};

export function parsePromotionParams(raw: Raw, currentMonth: string): PromotionReportParams {
  const base = parseCashParams(raw, currentMonth);
  const type = (first(raw.type) ?? "").trim();
  const ref = (first(raw.ref) ?? "").trim();
  const promo = z.uuid().safeParse((first(raw.promotion) ?? "").trim());
  return {
    ...base,
    type: (DISCOUNT_TYPES as readonly string[]).includes(type) ? (type as DiscountType) : null,
    promotionId: promo.success ? promo.data.toLowerCase() : null,
    ref: (REFERRAL_STEPS as readonly string[]).includes(ref) ? (ref as ReferralStep) : null,
  };
}

/** The query string of a view of the page; the filters are only written when set. */
export function promotionQuery(p: { branchId?: string | null; from?: string | null; to?: string | null; type?: DiscountType | null; promotionId?: string | null; ref?: ReferralStep | null; report?: string | null }): string {
  const s = new URLSearchParams(cashQuery({ branchId: p.branchId, from: p.from, to: p.to }).replace(/^\?/, ""));
  if (p.type) s.set("type", p.type);
  if (p.promotionId) s.set("promotion", p.promotionId);
  if (p.ref) s.set("ref", p.ref);
  if (p.report) s.set("report", p.report);
  const out = s.toString();
  return out ? `?${out}` : "";
}

export const EXPORT_REPORTS = ["discounts", "referrals", "promotions"] as const;
export type ExportReport = (typeof EXPORT_REPORTS)[number];
/** `report=` of the export: one of the three reports, or null for the whole file. Anything else is null. */
export function parseExportReport(raw: Raw): ExportReport | null {
  const v = (first(raw.report) ?? "").trim();
  return (EXPORT_REPORTS as readonly string[]).includes(v) ? (v as ExportReport) : null;
}
