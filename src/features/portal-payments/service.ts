// Portal payments page (issue #132): a child's tuition per enrolment, the instalments still to
// come, the payments with their receipts, and the receipt PDF's data. Runs as the anonymous actor
// of the center with the signed-in portal account id (ADR 0010), only through the definers of
// migrations 0050 and 0119 (architecture.md "Migrated: portal payments page"): they apply the one
// rule (the account's own eligible child; a student account only while
// `portal.students_see_payments` is on), return no staff name, note or reason, and answer nothing
// for another family's child. `null` from the readers below is a 404, never an empty page (AC3).
// 42501 (a staff or system context calling these) is a bug and is left to surface as a 500.
import "server-only";
import { sql } from "drizzle-orm";
import type { Tx } from "@/db";
import { portalChildren } from "@/features/portal-timetable/service";
import { selectChild, showChildSwitcher, type PortalChild } from "@/features/portal-timetable/selection";
import type { AuditRequest } from "@/lib/audit";
import { writeAudit } from "@/lib/audit";
import { receiptViewFromRow, type ReceiptRow, type ReceiptView } from "@/modules/records";
import {
  toEnrolments,
  toEntries,
  type EntryRow,
  type InstalmentRow,
  type PortalPayments,
  type TuitionRow,
} from "./format";

export type { PortalEnrolmentTuition, PortalMoneyEntry, PortalPayments, PortalTuitionStatus } from "./format";

type Account = { portalAccountId: string };
type PageAccount = Account & { kind: "guardian" | "student" };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}

/** The rule for the page, its navigation entry and the receipt route: false = 404. */
export async function canSeePortalPayments(tx: Tx, account: Account, studentId: string): Promise<boolean> {
  if (!UUID_RE.test(studentId)) return false;
  const [r] = await rows<{ visible: boolean | null }>(
    tx,
    sql`select app_portal_tuition_visible(${account.portalAccountId}::uuid, ${studentId}::uuid) as visible`,
  );
  return r?.visible === true;
}

/** Whether the navigation shows "Học phí": at least one child the account may see payments for. */
export async function portalPaymentsNavVisible(tx: Tx, account: Account): Promise<boolean> {
  const children = await portalChildren(tx, account.portalAccountId);
  for (const c of children) if (await canSeePortalPayments(tx, account, c.studentId)) return true;
  return false;
}

/** The child's tuition, instalments and payments, or null (404) when the account may not see them. */
export async function getPortalPayments(tx: Tx, account: Account, studentId: string): Promise<PortalPayments | null> {
  if (!(await canSeePortalPayments(tx, account, studentId))) return null;
  const a = sql`${account.portalAccountId}::uuid, ${studentId}::uuid`;
  const tuition = await rows<TuitionRow>(tx, sql`select * from app_portal_student_tuition(${a})`);
  const instalments = await rows<InstalmentRow>(tx, sql`select * from app_portal_student_instalments(${a})`);
  const payments = await rows<EntryRow>(tx, sql`select * from app_portal_student_payments(${a})`);
  return { enrolments: toEnrolments(tuition, instalments), entries: toEntries(payments) };
}

/** The receipt as the PDF draws it (staff layout, no staff names), or null (404): not the account's child's, voided, imported, another center's. */
export async function getPortalReceipt(tx: Tx, account: Account, receiptId: string): Promise<ReceiptView | null> {
  if (typeof receiptId !== "string" || !UUID_RE.test(receiptId)) return null;
  const [r] = await rows<ReceiptRow>(
    tx,
    sql`select * from app_portal_receipt_detail(${account.portalAccountId}::uuid, ${receiptId.toLowerCase()}::uuid)`,
  );
  return r ? receiptViewFromRow(r) : null;
}

/** AC2: `receipt.downloaded` (actor anonymous) in the transaction that read the receipt, before the bytes are returned. */
export async function recordPortalReceiptDownload(tx: Tx, account: Account, view: ReceiptView, request?: AuditRequest): Promise<void> {
  await writeAudit(tx, {
    action: "receipt.downloaded",
    actor: { type: "anonymous" },
    entityType: "receipt",
    entityId: view.receiptId,
    branchId: view.branch.id,
    metadata: {
      paymentId: view.paymentId,
      enrolmentId: view.enrolmentId,
      voided: false,
      source: "portal",
      portalAccountId: account.portalAccountId,
    },
    request,
  });
}

export type PortalPaymentsPage =
  | { status: "not_found" }
  | {
      status: "ok";
      kind: "guardian" | "student";
      children: PortalChild[];
      showSwitcher: boolean;
      /** Null when the account sees no student right now. */
      child: PortalChild | null;
      data: PortalPayments;
    };

/** The page: the child from `?child=` is checked against the account's children, then the payments rule (404 for either). */
export async function loadPortalPayments(tx: Tx, account: PageAccount, requested: string | string[] | undefined): Promise<PortalPaymentsPage> {
  const children = await portalChildren(tx, account.portalAccountId);
  const selection = selectChild(children, requested);
  if (selection.status === "not_found") return { status: "not_found" };
  const base = { status: "ok" as const, kind: account.kind, children, showSwitcher: showChildSwitcher(account.kind, children) };
  if (selection.status === "none") return { ...base, child: null, data: { enrolments: [], entries: [] } };
  const data = await getPortalPayments(tx, account, selection.child.studentId);
  if (!data) return { status: "not_found" };
  return { ...base, child: selection.child, data };
}
