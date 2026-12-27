import { strToU8 } from "fflate";
import { beforeEach, describe, expect, it } from "vitest";
import type { StaffRole } from "@/db/schema";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { MemoryFileStorage } from "@/lib/storage";
import { commitImport, markImportFailed } from "./commit";
import type { BranchStudent } from "./enrolment-check";
import { fieldsFor } from "./fields";
import { checkMapping, suggestMapping, type ColumnMapping } from "./mapping";
import { checkPaymentRows, parsePaymentMethod, paymentValues, summarizePayments, type PaymentCheckContext } from "./payment-check";
import { MemoryImportRepository } from "./repository";
import {
  chooseRowAction,
  errorFileRows,
  getImportSummary,
  listImportRows,
  runImportCheck,
  saveImportMapping,
  uploadImportFile,
  type ImportAuditEntry,
  type ImportDeps,
} from "./service";
import { importHistory, previewUndo, undoImport } from "./undo";

// Invented sample data (fake 0100 phones, made-up course names). Data rows are file rows 2..11.
const HEADERS = "Mã HV,Họ và tên,SĐT phụ huynh,Khóa học,Ngày bắt đầu,Ngày thanh toán,Số tiền,Hình thức,Số phiếu thu,Ghi chú";
const CSV = [
  HEADERS,
  "HV1,,,Tiếng Anh Mầm Non 1,,05/10/2026,\"2.000.000\",Tiền mặt,PT-100,Đợt 1", // 2: ready
  ",Học Viên Hai,0100 000 002,tieng anh mam non 1,,01/11/2026,1500000 đ,CK,,", // 3: by name + phone, bank transfer
  "HV1,,,Tiếng Anh Mầm Non 1,,05/10/2026,2000000,Tiền mặt,,", // 4: same enrolment, day and amount as row 2: duplicate
  "HV1,,,Tiếng Anh Mầm Non 1,,06/10/2026,0,Tiền mặt,,", // 5: zero amount
  "HV1,,,Tiếng Anh Mầm Non 1,,07/10/2026,1tr5,Tiền mặt,,", // 6: shorthand
  "HV1,,,Khóa Lạ,,07/10/2026,100000,Tiền mặt,,", // 7: no such enrolment
  "HV3,,,IELTS Tháng,,08/10/2026,500000,ví điện tử,PT-100,", // 8: two IELTS enrolments, no start date: ambiguous
  "HV3,,,IELTS Tháng,02/02/2026,08/10/2026,500000,ví điện tử,PT-777,", // 9: narrowed by start date, unknown method, used receipt number
  "HV3,,,Tiếng Anh Mầm Non 1,,09/10/2026,9000000,,,", // 10: past the agreed price, finished enrolment, no method
  "HV9,,,Tiếng Anh Mầm Non 1,,09/10/2026,100000,Tiền mặt,,", // 11: student not in the branch
].join("\n");
const MAPPING: ColumnMapping = [
  "studentCode",
  "studentFullName",
  "parentPhone",
  "courseName",
  "enrolmentStartDate",
  "paidOn",
  "amountVnd",
  "method",
  "receiptNumber",
  "note",
];

const ctx = (role: StaffRole = "accountant", branchIds = ["b1"]): PermissionContext => ({ tenantId: "t1", userId: `u-${role}`, role, branchIds });
const students: BranchStudent[] = [
  { id: "s1", studentCode: "HV1", fullName: "Học Viên Một", status: "enrolled", guardianPhones: ["0100000001"] },
  { id: "s2", studentCode: "HV2", fullName: "Học Viên Hai", status: "enrolled", guardianPhones: ["0100000002"] },
  { id: "s3", studentCode: "HV3", fullName: "Học Viên Ba", status: "enrolled", guardianPhones: ["0100000003"] },
];
const facts = {
  enrolments: [
    { id: "e1", studentId: "s1", courseName: "Tiếng Anh Mầm Non 1", startDate: "2026-09-01", status: "active" as const, agreedPriceVnd: 4_500_000, paidVnd: 0 },
    { id: "e2", studentId: "s2", courseName: "Tiếng Anh Mầm Non 1", startDate: "2026-09-01", status: "active" as const, agreedPriceVnd: null, paidVnd: 0 },
    { id: "e3a", studentId: "s3", courseName: "IELTS Tháng", startDate: "2026-01-05", status: "active" as const, agreedPriceVnd: 3_000_000, paidVnd: 0 },
    { id: "e3b", studentId: "s3", courseName: "IELTS Tháng", startDate: "2026-02-02", status: "active" as const, agreedPriceVnd: 3_000_000, paidVnd: 0 },
    { id: "e3c", studentId: "s3", courseName: "Tiếng Anh Mầm Non 1", startDate: "2025-01-01", status: "finished" as const, agreedPriceVnd: 4_000_000, paidVnd: 0 },
  ],
  payments: [],
  usedReceiptNumbers: new Set(["pt-777"]),
};
const rowsOf = (csv: string) =>
  csv
    .split("\n")
    .slice(1)
    .map((line, i) => ({ rowNumber: i + 2, cells: line.match(/("[^"]*"|[^,]*)(,|$)/g)!.map((c) => c.replace(/,$/, "").replace(/^"|"$/g, "")) }));
const checkCtx = (over: Partial<PaymentCheckContext> = {}): PaymentCheckContext => ({ today: "2026-12-07", students, ...facts, ...over });

let deps: ImportDeps;
let repo: MemoryImportRepository;
let audits: ImportAuditEntry[];
let n = 0;
beforeEach(() => {
  repo = new MemoryImportRepository();
  audits = [];
  deps = {
    storage: new MemoryFileStorage(),
    repo,
    newId: () => `job-${++n}`,
    now: () => new Date("2026-12-07T03:00:00Z"),
    audit: async (e) => void audits.push(e),
  };
  repo.branchStudentList = students.map((s) => ({ ...s, branchId: "b1" }));
  repo.facts = { ...facts, usedReceiptNumbers: new Set(facts.usedReceiptNumbers) };
});

async function upload(c = ctx(), csv = CSV) {
  const up = await uploadImportFile(deps, c, { branchId: "b1", kind: "payments", fileName: "p.csv", contentType: "text/csv", bytes: strToU8(csv) });
  if (!up.ok) throw new Error("upload failed");
  expect(up.kind).toBe("payments");
  return up;
}
async function checkedJob(c = ctx()) {
  const up = await upload(c);
  expect(await saveImportMapping(deps, c, { jobId: up.jobId, mapping: MAPPING })).toEqual({ ok: true });
  const r = await runImportCheck(deps, c, { jobId: up.jobId });
  if (!r.ok) throw new Error(JSON.stringify(r));
  return { jobId: up.jobId, summary: r.summary };
}
const ERROR_ROWS = [5, 6, 7, 8, 11];
const labels = { guardianFallbackName: (x: string) => x };

describe("payment mapping (AC1)", () => {
  it("offers the student, course, dates, amount, method, receipt number and note", () => {
    expect(fieldsFor("payments").map((f) => f.key)).toEqual([
      "studentCode",
      "studentFullName",
      "parentPhone",
      "courseName",
      "enrolmentStartDate",
      "paidOn",
      "amountVnd",
      "method",
      "receiptNumber",
      "note",
    ]);
  });

  it("suggests the fields from Vietnamese headings", () => {
    expect(suggestMapping(HEADERS.split(","), "payments")).toEqual(MAPPING);
  });

  it("needs the course, the payment date, the amount, and the student code or both name and parent phone", () => {
    const headers = ["a", "b", "c", "d", "e"];
    expect(checkMapping(headers, ["studentCode", "courseName", "paidOn", "amountVnd", null], "payments")).toBeNull();
    expect(checkMapping(headers, ["studentFullName", "parentPhone", "courseName", "paidOn", "amountVnd"], "payments")).toBeNull();
    expect(checkMapping(headers, ["studentFullName", "courseName", "paidOn", "amountVnd", null], "payments")).toEqual({ code: "missingStudentKey" });
    expect(checkMapping(headers, ["studentCode", "courseName", "paidOn", null, null], "payments")).toEqual({ code: "missingRequired", fields: ["amountVnd"] });
    // Fields of other kinds are not offered.
    expect(checkMapping(headers, ["studentCode", "courseName", "paidOn", "amountVnd", "startDate"], "payments")).toEqual({ code: "unknownField" });
    expect(checkMapping(["a"], ["paidOn"], "enrolments")).toEqual({ code: "unknownField" });
  });
});

describe("payment values (AC3)", () => {
  const read = (amount: string, method = "Tiền mặt") =>
    paymentValues({ rowNumber: 2, cells: ["HV1", "Khóa", "05/10/2026", amount, method] }, ["studentCode", "courseName", "paidOn", "amountVnd", "method"], "2026-12-07");

  it("reads common Vietnamese amount formats as whole VND", () => {
    for (const text of ["1500000", "1.500.000", "1,500,000", "1 500 000", "1.500.000 đ", "1.500.000₫", "1500000 VND"]) {
      expect(read(text).amountVnd, text).toBe(1_500_000);
    }
  });

  it("refuses a missing, zero, shorthand or decimal amount", () => {
    expect(read("").problems).toContainEqual({ field: "amountVnd", code: "required", level: "error" });
    expect(read("0").problems).toContainEqual({ field: "amountVnd", code: "zeroAmount", level: "error" });
    expect(read("1tr5").problems).toContainEqual({ field: "amountVnd", code: "invalidAmount", level: "error" });
    expect(read("1.500.000,50").problems).toContainEqual({ field: "amountVnd", code: "invalidAmount", level: "error" });
    expect(read("-5").problems).toContainEqual({ field: "amountVnd", code: "invalidAmount", level: "error" });
  });

  it("reads method words, and keeps an unknown or blank one as 'other' with a warning", () => {
    expect(parsePaymentMethod("Tiền mặt")).toBe("cash");
    expect(parsePaymentMethod("TM")).toBe("cash");
    expect(parsePaymentMethod("Chuyển khoản")).toBe("bank_transfer");
    expect(parsePaymentMethod("ck")).toBe("bank_transfer");
    expect(parsePaymentMethod("Thẻ")).toBe("card");
    expect(parsePaymentMethod("POS")).toBe("card");
    expect(parsePaymentMethod("momo")).toBeNull();
    expect(read("1000", "ví Momo").data.method).toBe("other");
    expect(read("1000", "ví Momo").problems).toContainEqual({ field: "method", code: "unknownMethod", level: "warning", value: "ví Momo" });
    expect(read("1000", "").problems).toContainEqual({ field: "method", code: "unknownMethod", level: "warning" });
    expect(read("1000", "CK").problems.filter((p) => p.code === "unknownMethod")).toEqual([]);
  });

  it("refuses an unreadable, future or pre-2000 payment date", () => {
    const date = (v: string) =>
      paymentValues({ rowNumber: 2, cells: [v] }, ["paidOn"], "2026-12-07").problems.filter((p) => p.field === "paidOn");
    expect(date("abc")).toEqual([{ field: "paidOn", code: "invalidPaymentDate", level: "error" }]);
    expect(date("08/12/2026")).toEqual([{ field: "paidOn", code: "futurePaymentDate", level: "error" }]);
    expect(date("07/12/2026")).toEqual([]);
    expect(date("31/12/1999")).toEqual([{ field: "paidOn", code: "paymentDateTooOld", level: "error" }]);
  });

  it("refuses a receipt number over 50 characters and a note over 500", () => {
    const long = paymentValues({ rowNumber: 2, cells: ["x".repeat(51), "y".repeat(501)] }, ["receiptNumber", "note"], "2026-12-07");
    expect(long.problems.filter((p) => p.code === "tooLong").map((p) => [p.field, p.code])).toEqual([
      ["receiptNumber", "tooLong"],
      ["note", "tooLong"],
    ]);
  });
});

describe("checkPaymentRows (AC2, defaults row 111)", () => {
  const checked = checkPaymentRows(rowsOf(CSV), MAPPING, checkCtx());
  const byRow = Object.fromEntries(checked.map((r) => [r.rowNumber, r]));

  it("matches by code, or by name and parent phone, to the student's enrolment of the course", () => {
    expect(byRow[2]).toMatchObject({ result: "ready", action: "create", payment: { enrolmentId: "e1", studentId: "s1", amountVnd: 2_000_000, method: "cash", paidOn: "2026-10-05" } });
    expect(byRow[2].data).toMatchObject({ receiptNumber: "PT-100", note: "Đợt 1" });
    expect(byRow[3]).toMatchObject({ result: "ready", payment: { enrolmentId: "e2", studentId: "s2", amountVnd: 1_500_000, method: "bank_transfer" } });
  });

  it("makes an unmatched row an error (no enrolment, no student, ambiguous)", () => {
    expect(byRow[7]).toMatchObject({ result: "error", action: null, payment: null });
    expect(byRow[7].problems).toContainEqual({ field: "courseName", code: "enrolmentNotFound", level: "error", value: "Khóa Lạ" });
    expect(byRow[8].problems).toContainEqual({ field: "enrolmentStartDate", code: "enrolmentAmbiguous", level: "error", value: "IELTS Tháng" });
    expect(byRow[11].problems.map((p) => p.code)).toContain("studentNotFound");
    expect(byRow[5].problems.map((p) => p.code)).toContain("zeroAmount");
    expect(byRow[6].problems.map((p) => p.code)).toContain("invalidAmount");
  });

  it("tells two enrolments of one course apart by the start date", () => {
    expect(byRow[9].payment).toMatchObject({ enrolmentId: "e3b" });
    const wrong = checkPaymentRows(rowsOf(CSV.replace("02/02/2026", "03/03/2026")), MAPPING, checkCtx());
    expect(wrong[7].problems.map((p) => p.code)).toContain("enrolmentNotFound");
  });

  it("ignores the start date when the student has one enrolment of the course", () => {
    const c = checkPaymentRows([{ rowNumber: 2, cells: ["HV1", "Tiếng Anh Mầm Non 1", "2020-01-01", "05/10/2026", "100000"] }], ["studentCode", "courseName", "enrolmentStartDate", "paidOn", "amountVnd"], checkCtx());
    expect(c[0].payment?.enrolmentId).toBe("e1");
  });

  it("warns about a likely duplicate, an unknown method, a used receipt number, a closed enrolment and an overpayment", () => {
    expect(byRow[4]).toMatchObject({ result: "warning", action: "skip", actions: ["skip", "create"] });
    expect(byRow[4].problems).toContainEqual({ code: "likelyDuplicatePayment", level: "warning", otherRow: 2 });
    expect(byRow[9].problems.map((p) => p.code).sort()).toEqual(["receiptNumberUsed", "unknownMethod"]);
    expect(byRow[10].problems.map((p) => p.code).sort()).toEqual(["enrolmentClosed", "overpayment", "unknownMethod"]);
    expect(byRow[10]).toMatchObject({ action: "create", payment: { method: "other" } });
  });

  it("warns about a payment already recorded on the enrolment, and counts it towards the price", () => {
    const c = checkPaymentRows(
      [
        { rowNumber: 2, cells: ["HV1", "Tiếng Anh Mầm Non 1", "05/10/2026", "2000000"] },
        { rowNumber: 3, cells: ["HV1", "Tiếng Anh Mầm Non 1", "06/10/2026", "2000000"] },
      ],
      ["studentCode", "courseName", "paidOn", "amountVnd"],
      checkCtx({ payments: [{ enrolmentId: "e1", paidOn: "2026-10-05", amountVnd: 2_000_000 }], enrolments: facts.enrolments.map((e) => (e.id === "e1" ? { ...e, paidVnd: 2_000_000 } : e)) }),
    );
    expect(c[0].problems.map((p) => p.code)).toContain("existingPayment");
    expect(c[0].problems.map((p) => p.code)).toContain("unknownMethod");
    // 2 000 000 already paid + 2 000 000 + 2 000 000 > 4 500 000.
    expect(c[1].problems.map((p) => p.code)).toContain("overpayment");
    expect(c[0].problems.map((p) => p.code)).not.toContain("overpayment");
  });

  it("summarises the payments to create with their total", () => {
    const summary = summarizePayments(checked);
    // Rows 2, 3, 9 and 10 (the duplicate is skipped by default, error rows are not importable).
    expect(summary.payments).toEqual({ toCreate: 4, totalVnd: 2_000_000 + 1_500_000 + 500_000 + 9_000_000, enrolments: 4, unknownMethod: 2, overpaid: 1 });
  });
});

describe("payment import service", () => {
  it("lets the accountant, owner, branch manager and sales of the branch upload, and refuses HR and teachers (AC6)", async () => {
    for (const role of ["accountant", "owner", "branch_manager", "sales"] as const) {
      const up = await upload(ctx(role));
      expect(up.mapping).toEqual(MAPPING);
    }
    for (const role of ["hr", "teacher"] as const) {
      await expect(uploadImportFile(deps, ctx(role), { branchId: "b1", kind: "payments", fileName: "p.csv", contentType: "text/csv", bytes: strToU8(CSV) })).rejects.toBeInstanceOf(ForbiddenError);
    }
    // Another branch's staff.
    await expect(uploadImportFile(deps, ctx("accountant", ["b2"]), { branchId: "b1", kind: "payments", fileName: "p.csv", contentType: "text/csv", bytes: strToU8(CSV) })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("follows payments.record_roles: a role the setting leaves out cannot import or undo", async () => {
    repo.recordRoles = ["owner", "branch_manager"];
    await expect(uploadImportFile(deps, ctx("accountant"), { branchId: "b1", kind: "payments", fileName: "p.csv", contentType: "text/csv", bytes: strToU8(CSV) })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(uploadImportFile(deps, ctx("sales"), { branchId: "b1", kind: "payments", fileName: "p.csv", contentType: "text/csv", bytes: strToU8(CSV) })).rejects.toBeInstanceOf(ForbiddenError);
    expect((await upload(ctx("branch_manager"))).jobId).toBeTruthy();
  });

  it("keeps the accountant out of the other kinds", async () => {
    for (const kind of ["students", "enrolments"] as const) {
      await expect(uploadImportFile(deps, ctx("accountant"), { branchId: "b1", kind, fileName: "e.csv", contentType: "text/csv", bytes: strToU8(CSV) })).rejects.toBeInstanceOf(ForbiddenError);
    }
    // A job of another kind that the accountant can see (row-level security) is still refused.
    const up = await uploadImportFile(deps, ctx("sales"), { branchId: "b1", kind: "enrolments", fileName: "e.csv", contentType: "text/csv", bytes: strToU8(CSV) });
    if (!up.ok) throw new Error("upload");
    await expect(saveImportMapping(deps, ctx("accountant"), { jobId: up.jobId, mapping: [] })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(runImportCheck(deps, ctx("accountant"), { jobId: up.jobId })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(listImportRows(deps, ctx("accountant"), { jobId: up.jobId, afterRow: 0, limit: 10, problemsOnly: false })).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("refuses HR and teachers every step of an existing payments job, previews and error files included (AC6)", async () => {
    const { jobId } = await checkedJob();
    for (const role of ["hr", "teacher"] as const) {
      const c = ctx(role);
      await expect(saveImportMapping(deps, c, { jobId, mapping: MAPPING })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(runImportCheck(deps, c, { jobId })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(listImportRows(deps, c, { jobId, afterRow: 0, limit: 10, problemsOnly: false })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(getImportSummary(deps, c, { jobId })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(errorFileRows(deps, c, { jobId })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(chooseRowAction(deps, c, { jobId, rowNumber: 2, action: "skip" })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(commitImport(deps, c, { jobId }, labels)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(previewUndo(deps, c, { jobId })).rejects.toBeInstanceOf(ForbiddenError);
      await expect(undoImport(deps, c, { jobId })).rejects.toBeInstanceOf(ForbiddenError);
      // HR lists teacher imports (#177), so the history is open to it but holds no payment imports; teachers get 403.
      if (role === "teacher") await expect(importHistory(deps, c)).rejects.toBeInstanceOf(ForbiddenError);
      else expect(await importHistory(deps, c)).toEqual([]);
      await expect(markImportFailed(deps, c, { jobId })).rejects.toBeInstanceOf(ForbiddenError);
    }
    expect(audits.filter((a) => a.action === "import.error_file_downloaded")).toEqual([]);
  });

  it("checks the rows, shows the amounts to tuition roles, and lists problem rows for the error file", async () => {
    const { jobId, summary } = await checkedJob();
    expect(summary).toMatchObject({ total: 10, error: 5, blocking: 5, skipped: 1, duplicate: 1 });
    expect(summary.payments).toMatchObject({ toCreate: 4, totalVnd: 2_000_000 + 1_500_000 + 500_000 + 9_000_000, enrolments: 4, unknownMethod: 2, overpaid: 1 });
    const rows = await listImportRows(deps, ctx("sales"), { jobId, afterRow: 0, limit: 50, problemsOnly: false });
    if (!rows.ok) throw new Error("rows");
    expect(rows.items[0]).toMatchObject({ rowNumber: 2, studentCode: "HV1", courseName: "Tiếng Anh Mầm Non 1", paidOn: "2026-10-05", amountVnd: 2_000_000 });
    const file = await errorFileRows(deps, ctx(), { jobId });
    if (!file.ok) throw new Error("file");
    expect(file.rows.map((r) => r.cells[0])).toEqual(["4", "5", "6", "7", "8", "9", "10", "11"]);
    // The audit entry for the download holds a row count only.
    expect(audits.at(-1)).toEqual({ action: "import.error_file_downloaded", jobId, branchId: "b1", metadata: { rows: 8 } });
    expect(audits.find((a) => a.action === "import.checked")).toMatchObject({ metadata: { ready: 2, warning: 3, error: 5, duplicate: 1, crossBranchMatches: 0, lookups: 0 } });
  });

  it("commits the payments ordered by enrolment then row, with counts only in the audit (AC4, AC5)", async () => {
    const { jobId } = await checkedJob();
    for (const row of ERROR_ROWS) expect(await chooseRowAction(deps, ctx(), { jobId, rowNumber: row, action: "skip" })).toMatchObject({ ok: true });
    const result = await commitImport(deps, ctx(), { jobId }, labels);
    // Row 4 (duplicate) is skipped by default, as are the five error rows.
    expect(result).toEqual({ ok: true, counts: { created: 4, filled: 0, skipped: 6, familiesCreated: 0, familiesReused: 0, paymentsCreated: 4 } });
    expect(repo.importedPayments.map((p) => [p.enrolmentId, p.rowNumber])).toEqual([
      ["e1", 2],
      ["e2", 3],
      ["e3b", 9],
      ["e3c", 10],
    ]);
    const first = repo.importedPayments[0];
    // Start of the paid day in Asia/Ho_Chi_Minh, the file's receipt number and note kept as they are.
    expect(first).toMatchObject({ amountVnd: 2_000_000, method: "cash", note: "Đợt 1", externalReceiptNumber: "PT-100" });
    expect(first.paidAt.toISOString()).toBe("2026-10-04T17:00:00.000Z");
    expect(repo.importedPayments.find((p) => p.rowNumber === 10)).toMatchObject({ method: "other", externalReceiptNumber: null, note: null });
    const committed = audits.at(-1)!;
    expect(committed).toMatchObject({ action: "import.committed", metadata: { kind: "payments", created: 4, skipped: 6, paymentsCreated: 4, lookups: 0 } });
    // Never an amount in an entry every staff role can read.
    for (const a of audits) expect(JSON.stringify(a.metadata)).not.toMatch(/2000000|1500000|9000000|vnd/i);
    expect((await repo.getJob("t1", jobId))?.summary?.committed).toMatchObject({ paymentsCreated: 4 });
  });

  it("refuses the commit while error rows are not skipped, and when the records changed since the check", async () => {
    const { jobId } = await checkedJob();
    expect(await commitImport(deps, ctx(), { jobId }, labels)).toEqual({ ok: false, status: 422, reason: "blocking" });
    for (const row of ERROR_ROWS) await chooseRowAction(deps, ctx(), { jobId, rowNumber: row, action: "skip" });
    // The enrolment of row 2 was removed since the check.
    repo.facts = { ...repo.facts, enrolments: repo.facts.enrolments.filter((e) => e.id !== "e1") };
    expect(await commitImport(deps, ctx(), { jobId }, labels)).toEqual({ ok: false, status: 409, reason: "checkChanged" });
    expect(repo.importedPayments).toEqual([]);
  });

  it("writes nothing when a payment fails (all or nothing is the transaction's; the repository error propagates)", async () => {
    const { jobId } = await checkedJob();
    for (const row of ERROR_ROWS) await chooseRowAction(deps, ctx(), { jobId, rowNumber: row, action: "skip" });
    repo.failInsert = true;
    await expect(commitImport(deps, ctx(), { jobId }, labels)).rejects.toThrow("insert failed");
    expect(repo.importedPayments).toEqual([]);
  });

  it("undoes the whole job, comparing the payments removed with the rows imported", async () => {
    const { jobId } = await checkedJob();
    for (const row of ERROR_ROWS) await chooseRowAction(deps, ctx(), { jobId, rowNumber: row, action: "skip" });
    await commitImport(deps, ctx(), { jobId }, labels);
    expect(await previewUndo(deps, ctx("sales"), { jobId })).toEqual({ ok: true, kind: "payments", status: "committed", used: [] });
    expect(await undoImport(deps, ctx(), { jobId })).toEqual({
      ok: true,
      counts: { recordsRemoved: 0, familiesRemoved: 0, enrolmentsRemoved: 0, fieldsCleared: 0, statusesRestored: 0, rows: 4, paymentsRemoved: 4 },
    });
    expect(repo.importedPayments).toEqual([]);
    expect(audits.at(-1)).toMatchObject({ action: "import.undone", metadata: { kind: "payments", paymentsRemoved: 4, rows: 4 } });
  });

  it("refuses the undo with the payments that were voided or corrected", async () => {
    const { jobId } = await checkedJob();
    for (const row of ERROR_ROWS) await chooseRowAction(deps, ctx(), { jobId, rowNumber: row, action: "skip" });
    await commitImport(deps, ctx(), { jobId }, labels);
    repo.used = [{ recordKind: "payment", recordId: "p1", studentId: "s1", studentCode: "HV1", studentFullName: "Học Viên Một", reason: "voided" }];
    const r = await undoImport(deps, ctx(), { jobId });
    expect(r).toMatchObject({ ok: false, status: 409, reason: "undoBlocked" });
    expect(repo.importedPayments).toHaveLength(4);
  });

  it("shows the accountant payment imports only in the history", async () => {
    const { jobId: paymentsJobId } = await checkedJob();
    const sales = await uploadImportFile(deps, ctx("sales"), { branchId: "b1", kind: "students", fileName: "s.csv", contentType: "text/csv", bytes: strToU8("Họ và tên,SĐT phụ huynh\nA,0100000001") });
    if (!sales.ok) throw new Error("upload");
    // Only committed or undone jobs are listed; force both to committed for the listing.
    for (const id of [paymentsJobId, sales.jobId]) {
      const job = (repo as unknown as { jobs: Map<string, { status: string }> }).jobs.get(id);
      if (job) job.status = "committed";
    }
    expect((await importHistory(deps, ctx("accountant"))).map((j) => j.kind)).toEqual(["payments"]);
    expect((await importHistory(deps, ctx("sales"))).map((j) => j.kind).sort()).toEqual(["payments", "students"]);
  });
});
