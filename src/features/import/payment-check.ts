// Payment history import check (issue #87): turns mapped rows of a payment file into payments to
// save, before anything is written. Pure functions: the service loads the file, the job branch's
// students, their enrolments with price and paid so far, and the payments already recorded.
//
// Rules (docs/decisions/defaults.md rows 48 and 111):
// - The student is found in the job's branch by student code first, else by name + parent phone
//   (as in the enrolment import). Not found, or ambiguous = error.
// - The enrolment is one of that student's enrolments at the branch whose course name matches
//   (accent- and case-insensitive), whatever its source (imported or entered by hand). Two
//   enrolments of the course are told apart by the enrolment's start date; without one, or when it
//   fits none or both, the row is an error. No enrolment = error.
// - Amount: parseVnd(); missing, unreadable (shorthand such as "1tr5", decimals) or 0 = error.
// - Method: heading list (cash, bank transfer, card); blank or unknown = "other" with a warning.
// - Paid date: required, a real date, from 2000, not after today in the tenant's time zone.
// - Warnings (the import keeps them unless staff skip the row): the payment takes the enrolment
//   past its agreed price (kept as credit), the enrolment is finished or cancelled, a likely
//   duplicate (same enrolment, day and amount already recorded or in an earlier row), a receipt
//   number already used at the branch.
import { parseVnd } from "@/lib/format/money";
import { normalizeVnPhone } from "@/lib/phone";
import {
  cleanName,
  normalizeName,
  parseDate,
  type CheckedRow,
  type CheckSummary,
  type PaymentMatch,
  type PaymentSummary,
  type Problem,
  type ProblemCode,
  type ProblemLevel,
  type RowAction,
  type RowData,
} from "./check";
import { findStudent, type BranchStudent } from "./enrolment-check";
import type { ImportFieldKey } from "./fields";
import { isCustomTarget, type ColumnMapping } from "./mapping";
import type { SheetRow } from "./parse";

/** An enrolment of a matched student at the job's branch. */
export type PaymentEnrolment = {
  id: string;
  studentId: string;
  courseName: string;
  /** YYYY-MM-DD. */
  startDate: string;
  status: "active" | "finished" | "cancelled";
  /** Current agreed price; null when unknown (never an overpayment then). */
  agreedPriceVnd: number | null;
  /** Payments not voided, now. */
  paidVnd: number;
};

/** A payment already recorded (not voided) on one of those enrolments. */
export type RecordedPayment = {
  enrolmentId: string;
  /** The day in the tenant's time zone, YYYY-MM-DD. */
  paidOn: string;
  amountVnd: number;
};

export type PaymentCheckContext = {
  /** Today's date in the tenant's time zone, YYYY-MM-DD. */
  today: string;
  students: readonly BranchStudent[];
  enrolments: readonly PaymentEnrolment[];
  payments: readonly RecordedPayment[];
  /** Receipt numbers already used at the branch (ours or an earlier import's), lower case. */
  usedReceiptNumbers: ReadonlySet<string>;
};

export type CheckedPaymentRow = CheckedRow & { payment: PaymentMatch | null };

export type PaymentMethodValue = PaymentMatch["method"];

// GUESS (defaults row 48): headings seen in center spreadsheets; written already normalised.
const METHOD_WORDS: Record<string, PaymentMethodValue> = {
  "tien mat": "cash",
  tm: "cash",
  cash: "cash",
  "chuyen khoan": "bank_transfer",
  ck: "bank_transfer",
  "chuyen khoan ngan hang": "bank_transfer",
  "bank transfer": "bank_transfer",
  bank: "bank_transfer",
  the: "card",
  pos: "card",
  "quet the": "card",
  "the tin dung": "card",
  "the ngan hang": "card",
  card: "card",
};

/** The method the file's word stands for; null when unknown. */
export function parsePaymentMethod(value: string): PaymentMethodValue | null {
  return METHOD_WORDS[normalizeName(value)] ?? null;
}

export const MIN_PAID_DATE = "2000-01-01";
const NOTE_MAX = 500;
const RECEIPT_NUMBER_MAX = 50;

type Values = {
  data: RowData;
  problems: Problem[];
  startDate: string | null;
  paidOn: string | null;
  amountVnd: number | null;
  method: PaymentMethodValue;
  receiptNumber: string | null;
  note: string | null;
};

/** Normalises one row's values and finds its own problems (no matching yet). */
export function paymentValues(row: SheetRow, mapping: ColumnMapping, today: string): Values {
  const raw: Partial<Record<ImportFieldKey, string>> = {};
  mapping.forEach((field, i) => {
    const v = row.cells[i]?.trim();
    if (field && !isCustomTarget(field) && v) raw[field] = v;
  });
  const data: RowData = {};
  const problems: Problem[] = [];
  const problem = (field: ImportFieldKey, code: ProblemCode, level: ProblemLevel) => problems.push({ field, code, level });
  let startDate: string | null = null;
  let paidOn: string | null = null;
  let amountVnd: number | null = null;
  let receiptNumber: string | null = null;
  let note: string | null = null;

  if (raw.studentCode) data.studentCode = raw.studentCode.replace(/\s+/g, "");
  if (raw.studentFullName) data.studentFullName = cleanName(raw.studentFullName);
  if (raw.parentPhone) {
    const phone = normalizeVnPhone(raw.parentPhone);
    // Only needed to find the student when there is no code: an error then, a warning otherwise.
    if (phone) data.parentPhone = phone;
    else problem("parentPhone", "invalidPhone", data.studentCode ? "warning" : "error");
  }
  if (!data.studentCode && !(data.studentFullName && raw.parentPhone)) {
    if (!raw.studentFullName) problem("studentFullName", "required", "error");
    if (!raw.parentPhone) problem("parentPhone", "required", "error");
  }

  if (raw.courseName) data.courseName = raw.courseName.replace(/\s+/g, " ");
  else problem("courseName", "required", "error");

  // Needed only when the student has two enrolments of the course; an unreadable value is an error
  // so that it never silently picks the wrong enrolment.
  if (raw.enrolmentStartDate) {
    const parsed = parseDate(raw.enrolmentStartDate, today);
    if (!parsed) problem("enrolmentStartDate", "invalidPaymentDate", "error");
    else {
      startDate = parsed.date;
      data.enrolmentStartDate = parsed.date;
      if (parsed.monthFirst) problem("enrolmentStartDate", "dateMonthFirst", "warning");
    }
  }

  if (raw.paidOn) {
    const parsed = parseDate(raw.paidOn, today);
    if (!parsed) problem("paidOn", "invalidPaymentDate", "error");
    else if (parsed.date < MIN_PAID_DATE) problem("paidOn", "paymentDateTooOld", "error");
    else if (parsed.date > today) problem("paidOn", "futurePaymentDate", "error");
    else {
      paidOn = parsed.date;
      data.paidOn = parsed.date;
      if (parsed.monthFirst) problem("paidOn", "dateMonthFirst", "warning");
    }
  } else problem("paidOn", "required", "error");

  if (raw.amountVnd) {
    amountVnd = parseVnd(raw.amountVnd);
    if (amountVnd === null) problem("amountVnd", "invalidAmount", "error");
    else if (amountVnd === 0) {
      amountVnd = null;
      problem("amountVnd", "zeroAmount", "error");
    } else data.amountVnd = String(amountVnd);
  } else problem("amountVnd", "required", "error");

  // Blank or unknown = "other" with a warning (AC3); the file's word is shown in the problem.
  let method: PaymentMethodValue = "other";
  const known = raw.method ? parsePaymentMethod(raw.method) : null;
  if (known) method = known;
  else problems.push({ field: "method", code: "unknownMethod", level: "warning", ...(raw.method ? { value: raw.method.slice(0, 60) } : {}) });
  data.method = method;

  if (raw.receiptNumber) {
    receiptNumber = raw.receiptNumber.replace(/\s+/g, " ");
    if (receiptNumber.length > RECEIPT_NUMBER_MAX) {
      problem("receiptNumber", "tooLong", "error");
      receiptNumber = null;
    } else data.receiptNumber = receiptNumber;
  }
  if (raw.note) {
    note = raw.note.trim();
    if ([...note].length > NOTE_MAX) {
      problem("note", "tooLong", "error");
      note = null;
    } else data.note = note;
  }

  return { data, problems, startDate, paidOn, amountVnd, method, receiptNumber, note };
}

const resultOf = (problems: readonly Problem[]) =>
  problems.some((p) => p.level === "error") ? "error" : problems.some((p) => p.level === "warning") ? "warning" : "ready";

/** Checks every row of a payment file. Row order matters: a later row is the duplicate of an earlier one. */
export function checkPaymentRows(rows: readonly SheetRow[], mapping: ColumnMapping, ctx: PaymentCheckContext): CheckedPaymentRow[] {
  const byCode = new Map(ctx.students.map((s) => [s.studentCode, s]));
  const byPhone = new Map<string, BranchStudent[]>();
  for (const s of ctx.students) for (const p of s.guardianPhones) byPhone.set(p, [...(byPhone.get(p) ?? []), s]);
  const enrolmentsOf = new Map<string, PaymentEnrolment[]>();
  for (const e of ctx.enrolments) enrolmentsOf.set(e.studentId, [...(enrolmentsOf.get(e.studentId) ?? []), e]);
  const recorded = new Set(ctx.payments.map((p) => `${p.enrolmentId}|${p.paidOn}|${p.amountVnd}`));
  // What each enrolment will have paid once the earlier rows of the file are saved.
  const paid = new Map(ctx.enrolments.map((e) => [e.id, e.paidVnd]));
  const earlier = new Map<string, number>();

  return rows.map((row) => {
    const v = paymentValues(row, mapping, ctx.today);
    const { data, problems } = v;
    const ownErrors = problems.some((p) => p.level === "error" && (p.field === "studentFullName" || p.field === "parentPhone"));

    let student: BranchStudent | null = null;
    if (!ownErrors) {
      const found = findStudent(data, byCode, byPhone);
      if ("student" in found) student = found.student;
      else problems.push({ code: found.problem, level: "error" });
    }

    let enrolment: PaymentEnrolment | null = null;
    if (student && data.courseName) {
      const wanted = normalizeName(data.courseName);
      let hits = (enrolmentsOf.get(student.id) ?? []).filter((e) => normalizeName(e.courseName) === wanted);
      if (hits.length > 1 && v.startDate) hits = hits.filter((e) => e.startDate === v.startDate);
      if (hits.length === 0) problems.push({ field: "courseName", code: "enrolmentNotFound", level: "error", value: data.courseName });
      else if (hits.length > 1) problems.push({ field: "enrolmentStartDate", code: "enrolmentAmbiguous", level: "error", value: data.courseName });
      else enrolment = hits[0];
    }

    let payment: PaymentMatch | null = null;
    if (student && enrolment && v.paidOn && v.amountVnd !== null) {
      payment = {
        studentId: student.id,
        studentCode: student.studentCode,
        studentFullName: student.fullName,
        enrolmentId: enrolment.id,
        courseName: enrolment.courseName,
        amountVnd: v.amountVnd,
        method: v.method,
        paidOn: v.paidOn,
      };
      data.payment = payment;

      // Warnings of defaults row 111. Only rows without errors count towards what is paid.
      const hasError = problems.some((p) => p.level === "error");
      const key = `${enrolment.id}|${v.paidOn}|${v.amountVnd}`;
      const first = earlier.get(key);
      if (recorded.has(key)) problems.push({ code: "existingPayment", level: "warning", studentCode: student.studentCode });
      else if (first !== undefined) problems.push({ code: "likelyDuplicatePayment", level: "warning", otherRow: first });
      if (first === undefined) earlier.set(key, row.rowNumber);
      if (enrolment.status !== "active") problems.push({ code: "enrolmentClosed", level: "warning" });
      if (v.receiptNumber && ctx.usedReceiptNumbers.has(v.receiptNumber.toLowerCase())) {
        problems.push({ field: "receiptNumber", code: "receiptNumberUsed", level: "warning", value: v.receiptNumber });
      }
      if (!hasError) {
        const total = (paid.get(enrolment.id) ?? 0) + v.amountVnd;
        paid.set(enrolment.id, total);
        if (enrolment.agreedPriceVnd !== null && total > enrolment.agreedPriceVnd) {
          problems.push({ code: "overpayment", level: "warning" });
        }
      }
    }

    const result = resultOf(problems);
    const codes = new Set(problems.map((p) => p.code));
    let actions: RowAction[];
    if (result === "error") actions = ["skip"];
    else if (codes.has("existingPayment") || codes.has("likelyDuplicatePayment")) actions = ["skip", "create"];
    else actions = ["create", "skip"];
    return {
      rowNumber: row.rowNumber,
      data,
      result,
      problems,
      actions,
      action: result === "error" ? null : actions[0],
      fillStudentId: student?.id ?? null,
      payment: result === "error" ? null : payment,
    };
  });
}

const DUPLICATE_CODES: ReadonlySet<ProblemCode> = new Set(["existingPayment", "likelyDuplicatePayment"]);

/** Counts for the summary of a payment import, from stored row results and the actions chosen. */
export function summarizePayments(rows: readonly Pick<CheckedRow, "data" | "result" | "problems" | "action">[]): CheckSummary {
  const s: CheckSummary = {
    total: rows.length,
    ready: 0,
    warning: 0,
    error: 0,
    duplicate: 0,
    studentsToCreate: 0,
    studentsToFill: 0,
    guardiansToCreate: 0,
    siblingsLinked: 0,
    skipped: 0,
    blocking: 0,
    crossBranchMatches: 0,
  };
  const p: PaymentSummary = { toCreate: 0, totalVnd: 0, enrolments: 0, unknownMethod: 0, overpaid: 0 };
  const enrolments = new Set<string>();
  for (const r of rows) {
    s[r.result]++;
    if (r.problems.some((x) => DUPLICATE_CODES.has(x.code))) s.duplicate++;
    if (r.action === "skip") s.skipped++;
    else if (r.action === null) s.blocking++;
    else if (r.data.payment) {
      p.toCreate++;
      p.totalVnd += r.data.payment.amountVnd;
      enrolments.add(r.data.payment.enrolmentId);
      if (r.problems.some((x) => x.code === "unknownMethod")) p.unknownMethod++;
      if (r.problems.some((x) => x.code === "overpayment")) p.overpaid++;
    }
  }
  p.enrolments = enrolments.size;
  return { ...s, payments: p };
}
