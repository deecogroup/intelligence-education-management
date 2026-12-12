// The discount lines of enrolments for the enrolment page's price section (issue #112; architecture.md
// "Migrated: sibling and early-renewal discounts", contract 5; defaults rows 338, 340). Staff who read
// tuition only: the lines, the sibling's name and the payments are all behind row security, so HR and
// teachers get nothing. Never goes to the portal: the reason is staff-only (row 340).
import { sql } from "drizzle-orm";
import type { PromotionKind, Tx } from "@/db";

export type DiscountLineDescription = {
  enrolmentId: string;
  promotionId: string;
  promotionName: string;
  kind: PromotionKind;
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
  enrolment_id: string;
  promotion_id: string;
  promotion_name: string;
  kind: PromotionKind;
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
    select d.enrolment_id, d.promotion_id, p.name as promotion_name, p.kind, d.amount_vnd,
           d.condition_enrolment_id, cs.full_name as condition_student_name, d.pay_by,
           case when d.pay_by is null then null
                else coalesce((
                  select sum(pay.amount_vnd) from payment pay
                   where pay.tenant_id = d.tenant_id and pay.enrolment_id = d.enrolment_id and pay.voided_at is null
                     and (pay.paid_at at time zone coalesce((select t.time_zone from tenant t where t.id = d.tenant_id), 'Asia/Ho_Chi_Minh'))::date <= d.pay_by
                ), 0) >= ep.agreed_price_vnd
           end as paid_in_full
      from enrolment_discount d
      join promotion p on p.tenant_id = d.tenant_id and p.id = d.promotion_id
      join enrolment_price ep on ep.tenant_id = d.tenant_id and ep.enrolment_id = d.enrolment_id and ep.revision = d.price_revision
      left join enrolment ce on ce.tenant_id = d.tenant_id and ce.id = d.condition_enrolment_id
      left join student cs on cs.tenant_id = ce.tenant_id and cs.id = ce.student_id
     where d.enrolment_id = any(${ids})
       and d.price_revision = (select max(x.revision) from enrolment_price x where x.tenant_id = d.tenant_id and x.enrolment_id = d.enrolment_id)
     order by d.enrolment_id, d.created_at, d.promotion_id`)) as unknown as Row[];
  return rows.map((r) => ({
    enrolmentId: r.enrolment_id,
    promotionId: r.promotion_id,
    promotionName: r.promotion_name,
    kind: r.kind,
    amountVnd: Number(r.amount_vnd),
    conditionEnrolmentId: r.condition_enrolment_id,
    conditionStudentName: r.condition_student_name,
    payBy: r.pay_by === null ? null : String(r.pay_by).slice(0, 10),
    paidInFull: r.paid_in_full,
  }));
}
