// The discount lines of enrolments for the enrolment page's price section (issue #112; architecture.md
// "Migrated: sibling and early-renewal discounts", contract 5; defaults rows 338, 340). Staff who read
// tuition only: the lines, the sibling's name and the payments are all behind row security, so HR and
// teachers get nothing. Never goes to the portal: the reason is staff-only (row 340).
// Issue #147 (migration 0151): a third line kind, the manual discount (exactly one of promotionId / voucherId /
// discountRequestId). Label "Giảm giá ngoài chính sách"; the reason shows only when the request is readable
// (the LEFT JOIN is under row security). Lines copied unchanged into a later revision show once: the query reads the
// current revision only.
// Issue #148 (migration 0148): a line is a promotion line or a voucher line (exactly one of
// promotionId / voucherId); both are LEFT JOINed so a voucher line is never dropped. The voucher
// code is read under the voucher policies, which admit exactly the tuition readers of the branch.
import { sql } from "drizzle-orm";
import type { PromotionKind, Tx } from "@/db";

export type DiscountLineDescription = {
  /** The enrolment_discount row (a stable key for lists). */
  id: string;
  enrolmentId: string;
  /** Promotion lines; null on a voucher line. */
  promotionId: string | null;
  promotionName: string | null;
  kind: PromotionKind | null;
  /** Voucher lines (#148); null on a promotion line. */
  voucherId: string | null;
  voucherCode: string | null;
  /** Manual lines (#147); null on a promotion or voucher line. */
  discountRequestId: string | null;
  /** The request's reason, only when the caller can read the request (owner, branch manager, accountant; sales their own); staff-only. */
  discountRequestReason: string | null;
  amountVnd: number;
  conditionEnrolmentId: string | null;
  /** null when the sibling's enrolment or student is at a branch the caller cannot see (or was removed). */
  conditionStudentName: string | null;
  /** Early renewal: the date the enrolment should be paid by. */
  payBy: string | null;
  /** Early renewal: paid in full (non-voided payments on or before payBy >= the agreed price); null without payBy. */
  paidInFull: boolean | null;
};

type Row = {
  id: string;
  enrolment_id: string;
  promotion_id: string | null;
  promotion_name: string | null;
  kind: PromotionKind | null;
  voucher_id: string | null;
  voucher_code: string | null;
  discount_request_id: string | null;
  discount_request_reason: string | null;
  amount_vnd: string | number;
  condition_enrolment_id: string | null;
  condition_student_name: string | null;
  pay_by: string | null;
  paid_in_full: boolean | null;
};

/**
 * One query under row security: the current price revision's lines of each enrolment, with the
 * promotion, the condition's student name and, for lines with `pay_by`, whether payments made on
 * or before that day (tenant zone) cover the agreed price. The enrolment page shows "chưa thanh
 * toán đủ trước <ngày>" when `payBy < today` and `paidInFull === false`.
 */
export async function describeDiscountLines(tx: Tx, enrolmentIds: string[]): Promise<DiscountLineDescription[]> {
  if (enrolmentIds.length === 0) return [];
  const ids = sql`array[${sql.join(enrolmentIds.map((id) => sql`${id}::uuid`), sql`, `)}]::uuid[]`;
  const rows = (await tx.execute(sql`
    select d.id, d.enrolment_id, d.promotion_id, p.name as promotion_name, p.kind, d.voucher_id, v.code as voucher_code,
           d.discount_request_id, dr.reason as discount_request_reason, d.amount_vnd,
           d.condition_enrolment_id, cs.full_name as condition_student_name, d.pay_by,
           case when d.pay_by is null then null
                else coalesce((
                  select sum(pay.amount_vnd) from payment pay
                   where pay.tenant_id = d.tenant_id and pay.enrolment_id = d.enrolment_id and pay.voided_at is null
                     and (pay.paid_at at time zone coalesce((select t.time_zone from tenant t where t.id = d.tenant_id), 'Asia/Ho_Chi_Minh'))::date <= d.pay_by
                ), 0) >= ep.agreed_price_vnd
           end as paid_in_full
      from enrolment_discount d
      left join promotion p on p.tenant_id = d.tenant_id and p.id = d.promotion_id
      left join voucher v on v.tenant_id = d.tenant_id and v.id = d.voucher_id
      left join discount_request dr on dr.tenant_id = d.tenant_id and dr.id = d.discount_request_id
      join enrolment_price ep on ep.tenant_id = d.tenant_id and ep.enrolment_id = d.enrolment_id and ep.revision = d.price_revision
      left join enrolment ce on ce.tenant_id = d.tenant_id and ce.id = d.condition_enrolment_id
      left join student cs on cs.tenant_id = ce.tenant_id and cs.id = ce.student_id
     where d.enrolment_id = any(${ids})
       and d.price_revision = (select max(x.revision) from enrolment_price x where x.tenant_id = d.tenant_id and x.enrolment_id = d.enrolment_id)
     order by d.enrolment_id, d.created_at, d.id`)) as unknown as Row[];
  return rows.map((r) => ({
    id: r.id,
    enrolmentId: r.enrolment_id,
    promotionId: r.promotion_id,
    promotionName: r.promotion_name,
    kind: r.kind,
    voucherId: r.voucher_id,
    voucherCode: r.voucher_code,
    discountRequestId: r.discount_request_id,
    discountRequestReason: r.discount_request_reason,
    amountVnd: Number(r.amount_vnd),
    conditionEnrolmentId: r.condition_enrolment_id,
    conditionStudentName: r.condition_student_name,
    payBy: r.pay_by === null ? null : String(r.pay_by).slice(0, 10),
    paidInFull: r.paid_in_full,
  }));
}
