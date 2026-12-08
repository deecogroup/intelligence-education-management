// Payment history import (issue #87): the check and commit steps for a job of kind "payments".
// Same wizard, job tracking and all-or-nothing commit as the other kinds (#27, #28); rules for
// matching rows are in payment-check.ts.
//
// Commit order (one transaction): lock the job and the tenant's imports, check again against the
// stored file and the records as they are now, set the job committed (the database stamps who and
// when), then one app_import_payment() call per row, ordered by enrolment id and then row number
// (the database takes a lock per enrolment, so two concurrent imports cannot deadlock), row
// outcomes of the skipped rows, summary, audit. Imported payments have no receipt, never touch the
// receipt counter and queue no commission accrual (AC4, AC5). The audit entries hold counts only,
// never an amount: they stay readable by every staff role.
import { startOfDayUtc } from "@/features/payments/form";
import type { PermissionContext } from "@/lib/permissions/map";
import type { CheckSummary } from "./check";
import { checkPaymentRows, paymentValues, summarizePayments, type CheckedPaymentRow } from "./payment-check";
import type { SheetRow } from "./parse";
import type { CommitCounts, ImportJob, JobSummary, NewImportedPayment, RowOutcome } from "./repository";
import { allRows, chunks, dateIn, readJobFile, rowView, toStoredRow, type CheckFailure, type ImportDeps } from "./service";

async function checkAgainstRecords(deps: ImportDeps, ctx: PermissionContext, job: ImportJob, rows: readonly SheetRow[]) {
  const timeZone = await deps.repo.tenantTimeZone(ctx.tenantId);
  const today = dateIn(timeZone, deps.now());
  const values = rows.map((r) => paymentValues(r, job.mapping!, today).data);
  const codes = [...new Set(values.flatMap((d) => (d.studentCode ? [d.studentCode] : [])))];
  const phones = [...new Set(values.flatMap((d) => (d.parentPhone ? [d.parentPhone] : [])))];
  const receiptNumbers = [...new Set(values.flatMap((d) => (d.receiptNumber ? [d.receiptNumber] : [])))];
  // The job's branch only, by plain reads: app_import_match_students refuses the accountant.
  const byId = new Map<string, Awaited<ReturnType<typeof deps.repo.branchStudents>>[number]>();
  const add = (list: Awaited<ReturnType<typeof deps.repo.branchStudents>>) => {
    for (const s of list) {
      const seen = byId.get(s.id);
      byId.set(s.id, seen ? { ...seen, guardianPhones: [...new Set([...seen.guardianPhones, ...s.guardianPhones])] } : s);
    }
  };
  for (const batch of chunks(codes, 1000)) add(await deps.repo.branchStudents(ctx.tenantId, job.branchId, batch, []));
  for (const batch of chunks(phones, 1000)) add(await deps.repo.branchStudents(ctx.tenantId, job.branchId, [], batch));
  const facts = { enrolments: [] as Awaited<ReturnType<typeof deps.repo.paymentFacts>>["enrolments"], payments: [] as Awaited<ReturnType<typeof deps.repo.paymentFacts>>["payments"], used: new Set<string>() };
  const studentIds = [...byId.keys()];
  const batches = chunks(studentIds, 1000);
  // Receipt numbers are looked up once, with the first batch of students (or alone when there is none).
  const lists = batches.length > 0 ? batches : [[]];
  for (const [i, batch] of lists.entries()) {
    const f = await deps.repo.paymentFacts(ctx.tenantId, job.branchId, batch, i === 0 ? receiptNumbers : [], timeZone);
    facts.enrolments.push(...f.enrolments);
    facts.payments.push(...f.payments);
    for (const n of f.usedReceiptNumbers) facts.used.add(n);
  }
  return {
    timeZone,
    checked: checkPaymentRows(rows, job.mapping!, {
      today,
      students: [...byId.values()],
      enrolments: facts.enrolments,
      payments: facts.payments,
      usedReceiptNumbers: facts.used,
    }),
  };
}

/** Step 3 for a payments job: stores one import_row per data row and the summary. */
export async function runPaymentCheck(
  deps: ImportDeps,
  ctx: PermissionContext,
  job: ImportJob,
  rows: readonly SheetRow[],
): Promise<{ ok: true; summary: CheckSummary; notSaved: [] } | CheckFailure> {
  const { checked } = await checkAgainstRecords(deps, ctx, job, rows);
  await deps.repo.replaceRows(job, checked.map(toStoredRow));
  const summary = summarizePayments(checked);
  if (!(await deps.repo.setJobChecked(ctx.tenantId, job.id, summary))) return { ok: false, status: 409, reason: "notEditable" };
  await deps.audit({
    action: "import.checked",
    jobId: job.id,
    branchId: job.branchId,
    // Counts only. Students are looked up in the job's own branch: no cross-branch read.
    metadata: { ready: summary.ready, warning: summary.warning, error: summary.error, duplicate: summary.duplicate, crossBranchMatches: 0, lookups: 0 },
  });
  return { ok: true, summary, notSaved: [] };
}

/** What a row's problems and match mean for the commit. */
function signature(r: { problems: CheckedPaymentRow["problems"]; data: CheckedPaymentRow["data"] }): string {
  const problems = r.problems
    .map((p) => [p.code, p.level, p.field ?? "", p.otherRow ?? "", p.studentCode ?? "", p.value ?? ""].join(":"))
    .sort()
    .join("|");
  const m = r.data.payment;
  const derived = m ? [m.studentId, m.enrolmentId, m.amountVnd, m.method, m.paidOn, r.data.receiptNumber ?? "", r.data.note ?? ""].join(":") : "";
  return `${problems}#${derived}`;
}

export type PaymentCommitResult =
  | { ok: true; counts: CommitCounts }
  | CheckFailure
  | { ok: false; status: 409; reason: "checkChanged" }
  | { ok: false; status: 422; reason: "blocking" | "nothingToImport" };

/**
 * Step 4 for a payments job, called by commitImport() once the job is locked and the job's rights
 * checked. A record that changed under the commit (an enrolment removed since the check) makes the
 * database refuse; the caller turns that into "check again".
 */
export async function commitPaymentImport(
  deps: ImportDeps,
  ctx: PermissionContext,
  job: ImportJob & { summary: JobSummary },
): Promise<PaymentCommitResult> {
  const stored = await allRows(deps, ctx, job.id);
  if (stored.some((r) => r.action === null)) return { ok: false, status: 422, reason: "blocking" };
  const toImport = stored.filter((r) => r.action === "create");
  if (toImport.length === 0) return { ok: false, status: 422, reason: "nothingToImport" };
  for (const r of toImport) {
    if (!rowView(r, ctx.branchIds, job.kind).actions.includes("create")) return { ok: false, status: 409, reason: "checkChanged" };
  }

  await deps.repo.lockTenantImports(ctx.tenantId);
  const file = await readJobFile(deps, job);
  if (!file.ok) return { ok: false, status: 409, reason: file.reason };
  const { checked, timeZone } = await checkAgainstRecords(deps, ctx, job, file.rows);
  const fresh = new Map(checked.map((r) => [r.rowNumber, r]));
  if (fresh.size !== stored.length) return { ok: false, status: 409, reason: "checkChanged" };
  for (const r of stored) {
    const now = fresh.get(r.rowNumber);
    if (!now || signature(now) !== signature(r)) return { ok: false, status: 409, reason: "checkChanged" };
  }

  // From here on everything is written; any failure rolls the whole transaction back.
  if (!(await deps.repo.setJobCommitted(ctx.tenantId, job.id))) return { ok: false, status: 409, reason: "notEditable" };

  const payments: NewImportedPayment[] = toImport.map((r) => {
    const p = fresh.get(r.rowNumber)!.payment!;
    return {
      rowNumber: r.rowNumber,
      enrolmentId: p.enrolmentId,
      amountVnd: p.amountVnd,
      method: p.method,
      // The start of the paid day in the tenant's time zone (defaults row 105): never in the future.
      paidAt: startOfDayUtc(p.paidOn, timeZone),
      note: r.data.note ?? null,
      externalReceiptNumber: r.data.receiptNumber ?? null,
    };
  });
  // The database locks each enrolment as it goes; the same order as the undo's avoids deadlocks.
  payments.sort((a, b) => (a.enrolmentId < b.enrolmentId ? -1 : a.enrolmentId > b.enrolmentId ? 1 : a.rowNumber - b.rowNumber));
  // app_import_payment() marks each of these rows imported with its payment and enrolment.
  await deps.repo.commitPayments(job, payments);

  const skipped: RowOutcome[] = stored
    .filter((r) => r.action === "skip")
    .map((r) => ({ rowNumber: r.rowNumber, status: "skipped", studentId: null, guardianId: null, undoData: null }));
  await deps.repo.writeRowOutcomes(ctx.tenantId, job.id, skipped);

  const counts: CommitCounts = {
    created: payments.length,
    filled: 0,
    skipped: stored.length - toImport.length,
    familiesCreated: 0,
    familiesReused: 0,
    paymentsCreated: payments.length,
  };
  await deps.repo.setCommitSummary(ctx.tenantId, job.id, { ...job.summary, committed: counts });
  await deps.audit({
    action: "import.committed",
    jobId: job.id,
    branchId: job.branchId,
    // Counts only, never an amount (the entry is readable by every staff role).
    metadata: { ...counts, paymentsCreated: counts.paymentsCreated!, lookups: 0, kind: "payments" },
  });
  return { ok: true, counts };
}
