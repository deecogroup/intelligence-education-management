import "server-only";
import { sql } from "drizzle-orm";
import type { PaymentMethod, Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";

// Slice A receipt contract (issue #85, migration 0039; architecture.md §4 "Migrated: receipt
// view and PDF"). Receipts are issued by app_record_payment() (0032); this file only reads them.
// app_receipt_detail() is SECURITY INVOKER and returns a row only for a tuition reader of the
// receipt's branch (owner, branch manager, accountant, sales): teacher and HR get null, as does
// another branch or tenant. The caller tells 403 from 404 with can("tuition", "read") first.

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Everything a receipt shows (AC2) and its void (AC4). Dates are instants; show them in `timeZone`. */
export type ReceiptView = {
  receiptId: string;
  receiptNumber: string;
  issuedAt: Date;
  /** The center (tenant branding): render the logo only through safeLogoUrl (src/lib/tenancy/brand). */
  center: {
    name: string;
    logoUrl: string | null;
    primaryColor: string | null;
    timeZone: string;
  };
  branch: { id: string; code: string; name: string; address: string | null };
  paymentId: string;
  /** Whole VND. */
  amountVnd: number;
  method: PaymentMethod;
  /** When the money was received, as entered by staff. */
  paidAt: Date;
  /** Null for the portal's copy (no staff names, defaults row 121). */
  recordedBy: { id: string | null; fullName: string | null };
  enrolmentId: string;
  student: { id: string; code: string; fullName: string };
  course: { id: string; name: string; level: string | null };
  /**
   * The balance as at issue (derived, never stored): the agreed price current when the payment
   * was recorded, minus the enrolment's payments recorded up to and including this one that were
   * not voided by then (this payment always counts). Later payments, voids and price changes do
   * not change a receipt already handed out. Negative = credit. Price and
   * balance are null when the enrolment had no agreed price then.
   */
  agreedPriceVnd: number | null;
  paidTotalVnd: number;
  balanceVnd: number | null;
  /** Null unless the payment was voided: then the receipt shows "Đã huỷ" and keeps its number. */
  voided: { at: Date; reason: string; byName: string | null } | null;
};

export type ReceiptRow = {
  receipt_id: string;
  receipt_number: string;
  issued_at: string | Date;
  tenant_name: string;
  tenant_logo_url: string | null;
  tenant_primary_color: string | null;
  time_zone: string;
  branch_id: string;
  branch_code: string;
  branch_name: string;
  branch_address: string | null;
  payment_id: string;
  amount_vnd: string;
  method: PaymentMethod;
  paid_at: string | Date;
  recorded_by: string | null;
  recorded_by_name: string | null;
  enrolment_id: string;
  student_id: string;
  student_code: string;
  student_name: string;
  course_id: string;
  course_name: string;
  course_level: string | null;
  agreed_price_vnd: string | null;
  paid_total_vnd: string;
  balance_vnd: string | null;
  voided_at: string | Date | null;
  void_reason: string | null;
  voided_by_name: string | null;
};

const num = (v: string | null): number | null =>
  v === null ? null : Number(v);

/**
 * One receipt for the view, the A5 print page and the PDF, or null when the context may not
 * read it (teacher, HR, portal, system: 403 after can(); another branch or tenant, or an id
 * that is not a UUID: 404). Opening the receipt page writes student.viewed (the page
 * does it); a PDF download writes receipt.downloaded (recordReceiptDownload).
 */
export async function getReceipt(
  tx: Tx,
  receiptId: string,
): Promise<ReceiptView | null> {
  if (!UUID_RE.test(receiptId)) return null;
  const [r] = (await tx.execute(
    sql`select * from app_receipt_detail(${receiptId}::uuid)`,
  )) as unknown as ReceiptRow[];
  if (!r) return null;
  return receiptViewFromRow(r);
}

/** The view of one `app_receipt_detail` row, or of its portal twin `app_portal_receipt_detail` (same columns). */
export function receiptViewFromRow(r: ReceiptRow): ReceiptView {
  return {
    receiptId: r.receipt_id,
    receiptNumber: r.receipt_number,
    issuedAt: new Date(r.issued_at),
    center: {
      name: r.tenant_name,
      logoUrl: r.tenant_logo_url,
      primaryColor: r.tenant_primary_color,
      timeZone: r.time_zone,
    },
    branch: {
      id: r.branch_id,
      code: r.branch_code,
      name: r.branch_name,
      address: r.branch_address,
    },
    paymentId: r.payment_id,
    amountVnd: Number(r.amount_vnd),
    method: r.method,
    paidAt: new Date(r.paid_at),
    recordedBy: { id: r.recorded_by, fullName: r.recorded_by_name },
    enrolmentId: r.enrolment_id,
    student: {
      id: r.student_id,
      code: r.student_code,
      fullName: r.student_name,
    },
    course: { id: r.course_id, name: r.course_name, level: r.course_level },
    agreedPriceVnd: num(r.agreed_price_vnd),
    paidTotalVnd: Number(r.paid_total_vnd),
    balanceVnd: num(r.balance_vnd),
    voided:
      r.voided_at === null
        ? null
        : {
            at: new Date(r.voided_at),
            reason: r.void_reason ?? "",
            byName: r.voided_by_name,
          },
  };
}

/**
 * Writes `receipt.downloaded` (AC6) for a receipt read with getReceipt in the same withTenant
 * transaction, before the PDF bytes are returned. Ids and the voided flag only (restricted as
 * tuition anyway). Browser printing is not audited.
 */
export async function recordReceiptDownload(
  tx: Tx,
  receipt: ReceiptView,
  request?: AuditRequest,
): Promise<void> {
  await writeAudit(tx, {
    action: "receipt.downloaded",
    entityType: "receipt",
    entityId: receipt.receiptId,
    branchId: receipt.branch.id,
    metadata: {
      paymentId: receipt.paymentId,
      enrolmentId: receipt.enrolmentId,
      voided: receipt.voided !== null,
    },
    request,
  });
}
