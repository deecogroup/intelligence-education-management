import { strToU8 } from "fflate";
import { beforeEach, describe, expect, it } from "vitest";
import type { StaffRole } from "@/db/schema";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { MemoryFileStorage } from "@/lib/storage";
import { commitImport } from "./commit";
import { undoImport } from "./undo";
import { checkEnrolmentRows, parseEnrolmentStatus, summarizeEnrolments, type ActiveCourse, type BranchStudent } from "./enrolment-check";
import { checkMapping, suggestMapping, type ColumnMapping } from "./mapping";
import { MemoryImportRepository } from "./repository";
import { chooseRowAction, listImportRows, runImportCheck, saveImportMapping, uploadImportFile, type ImportAuditEntry, type ImportDeps } from "./service";

// Invented sample data (fake 0100 phones, made-up course names). Data rows are file rows 2..10.
const HEADERS = "Mã HV,Họ và tên,SĐT phụ huynh,Khóa học,Ngày bắt đầu,Ngày kết thúc,Số buổi,Học phí,Trạng thái";
const CSV = [
  HEADERS,
  "HV1,,,Tiếng Anh Mầm Non 1,01/09/2026,,,\"4.500.000\",đang học", // 2: by code, priced, current
  ",Học Viên Hai,0100 000 002,tieng anh mam non 1,01/03/2026,30/06/2026,20,,", // 3: by name+phone, no price, finished (end date)
  ",Học Viên Không Có,0100000009,Tiếng Anh Mầm Non 1,01/09/2026,,,4500000,", // 4: student not found
  "HV1,,,Khóa Lạ,01/09/2026,,,1,", // 5: unknown course
  "HV1,,,khoá lạ,02/09/2026,,,1,", // 6: same unknown course, other spelling
  "HV1,,,Tiếng Anh Mầm Non 1,01/09/2026,,,\"4,500,000 đ\",", // 7: same as row 2 (duplicate, skip by default)
  "HV3,,,Tiếng Anh Mầm Non 1,01/01/2026,,,abc,", // 8: unreadable price = error
  "HV3,,,IELTS Tháng,01/01/2026,,12,3000000,hoàn thành", // 9: months course: sessions ignored
  "HV3,,,Khóa Chi Nhánh Khác,01/01/2026,,,1,", // 10: not offered at b1
].join("\n");
const MAPPING: ColumnMapping = ["studentCode", "studentFullName", "parentPhone", "courseName", "startDate", "endDate", "sessionsPurchased", "agreedPrice", "enrolmentStatus"];

const ctx = (role: StaffRole = "sales", branchIds = ["b1"]): PermissionContext => ({ tenantId: "t1", userId: `u-${role}`, role, branchIds });
const students: (BranchStudent & { branchId: string })[] = [
  { id: "s1", studentCode: "HV1", fullName: "Học Viên Một", status: "lead", guardianPhones: ["0100000001"], branchId: "b1" },
  { id: "s2", studentCode: "HV2", fullName: "Học Viên Hai", status: "left", guardianPhones: ["0100000002"], branchId: "b1" },
  { id: "s3", studentCode: "HV3", fullName: "Học Viên Ba", status: "enrolled", guardianPhones: ["0100000003"], branchId: "b1" },
];
const courses: ActiveCourse[] = [
  { id: "c1", name: "Tiếng Anh Mầm Non 1", billingUnit: "sessions", sessionCount: 24, offeredHere: true, feeVnd: 5_000_000 },
  { id: "c2", name: "IELTS Tháng", billingUnit: "months", sessionCount: null, offeredHere: true, feeVnd: null },
  { id: "c3", name: "Khóa Chi Nhánh Khác", billingUnit: "sessions", sessionCount: 10, offeredHere: false, feeVnd: null },
];

const branchStudents: BranchStudent[] = students.map((s) => ({ id: s.id, studentCode: s.studentCode, fullName: s.fullName, status: s.status, guardianPhones: s.guardianPhones }));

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
  repo.branchStudentList = students.map((s) => ({ ...s }));
  repo.courses = courses;
});

async function checkedJob(c = ctx()) {
  const up = await uploadImportFile(deps, c, { branchId: "b1", kind: "enrolments", fileName: "e.csv", contentType: "text/csv", bytes: strToU8(CSV) });
  if (!up.ok) throw new Error("upload failed");
  expect(up.kind).toBe("enrolments");
  expect(await saveImportMapping(deps, c, { jobId: up.jobId, mapping: MAPPING })).toEqual({ ok: true });
  const r = await runImportCheck(deps, c, { jobId: up.jobId });
  if (!r.ok) throw new Error(JSON.stringify(r));
  return { jobId: up.jobId, summary: r.summary };
}

describe("enrolment mapping", () => {
  it("suggests enrolment fields from Vietnamese headings", () => {
    expect(suggestMapping(HEADERS.split(","), "enrolments")).toEqual(MAPPING);
  });

  it("needs the course, start date, and the student code or both name and parent phone", () => {
    const headers = ["a", "b", "c", "d"];
    expect(checkMapping(headers, ["studentCode", "courseName", "startDate", null], "enrolments")).toBeNull();
    expect(checkMapping(headers, ["studentFullName", "parentPhone", "courseName", "startDate"], "enrolments")).toBeNull();
    expect(checkMapping(headers, ["studentFullName", "courseName", "startDate", null], "enrolments")).toEqual({ code: "missingStudentKey" });
    expect(checkMapping(headers, ["studentCode", "courseName", null, null], "enrolments")).toEqual({ code: "missingRequired", fields: ["startDate"] });
    // A student-only field is not offered for enrolments, and the other way round.
    expect(checkMapping(headers, ["studentCode", "courseName", "startDate", "school"], "enrolments")).toEqual({ code: "unknownField" });
    expect(checkMapping(["a"], ["courseName"], "students")).toEqual({ code: "unknownField" });
  });

  it("reads status words", () => {
    expect(parseEnrolmentStatus("Đang học")).toBe("active");
    expect(parseEnrolmentStatus("ĐÃ HOÀN THÀNH")).toBe("finished");
    expect(parseEnrolmentStatus("bảo lưu")).toBeNull();
  });
});

describe("checkEnrolmentRows", () => {
  it("matches students and courses, reads prices and groups unknown courses", () => {
    const rows = CSV.split("\n")
      .slice(1)
      .map((line, i) => ({ rowNumber: i + 2, cells: line.match(/("[^"]*"|[^,]*)(,|$)/g)!.map((c) => c.replace(/,$/, "").replace(/^"|"$/g, "")) }));
    const checked = checkEnrolmentRows(rows, MAPPING, {
      today: "2026-12-07",
      students: branchStudents,
      courses,
      existing: [],
    });
    const byRow = Object.fromEntries(checked.map((r) => [r.rowNumber, r]));
    expect(byRow[2]).toMatchObject({ result: "ready", action: "create", plan: { studentId: "s1", courseId: "c1", agreedPriceVnd: 4_500_000, listPriceVnd: 5_000_000, sessionsPurchased: 24, status: "active" } });
    expect(byRow[3]).toMatchObject({ result: "warning", plan: { studentId: "s2", agreedPriceVnd: null, sessionsPurchased: 20, status: "finished", endDate: "2026-06-30" } });
    expect(byRow[3].problems.map((p) => p.code)).toEqual(["priceMissing"]);
    expect(byRow[4]).toMatchObject({ result: "error", action: null, plan: null });
    expect(byRow[4].problems.map((p) => p.code)).toContain("studentNotFound");
    expect(byRow[5].problems).toContainEqual({ field: "courseName", code: "courseNotFound", level: "error", value: "Khóa Lạ" });
    expect(byRow[7]).toMatchObject({ result: "warning", actions: ["skip", "create"], action: "skip", plan: { agreedPriceVnd: 4_500_000 } });
    expect(byRow[7].problems).toContainEqual({ code: "likelyDuplicateRow", level: "warning", otherRow: 2 });
    expect(byRow[8].problems).toContainEqual({ field: "agreedPrice", code: "invalidPrice", level: "error" });
    expect(byRow[9]).toMatchObject({ plan: { courseId: "c2", sessionsPurchased: null, status: "finished" } });
    expect(byRow[9].problems.map((p) => p.code)).toEqual(["sessionsIgnored"]);
    expect(byRow[10].problems.map((p) => p.code)).toEqual(["courseNotOffered"]);

    const summary = summarizeEnrolments(checked);
    expect(summary.enrolments).toEqual({
      toCreate: 3,
      current: 1,
      finished: 2,
      pricesUnknown: 1,
      studentsToEnrol: 1,
      unknownCourses: [{ name: "Khóa Lạ", rows: 2 }],
    });
    expect(summary).toMatchObject({ total: 9, error: 5, blocking: 5, skipped: 1, duplicate: 1 });
  });

  it("flags a student with overdue tuition when the check is given their amount", () => {
    const run = (overdueVnd?: Map<string, number>) =>
      checkEnrolmentRows([{ rowNumber: 2, cells: ["HV1", "Tiếng Anh Mầm Non 1", "2026-09-01"] }], ["studentCode", "courseName", "startDate"], {
        today: "2026-12-07",
        students: branchStudents,
        courses,
        existing: [],
        overdueVnd,
      })[0];
    expect(run(new Map([["s1", 2_000_000]]))).toMatchObject({ result: "error", action: null, plan: null });
    expect(run(new Map([["s1", 2_000_000]])).problems).toContainEqual({ code: "studentOverdue", level: "error", studentCode: "HV1", value: expect.stringContaining("2.000.000") });
    expect(run(new Map([["s2", 2_000_000]])).result).toBe("warning");
    expect(run(undefined).problems.map((p) => p.code)).toEqual(["priceMissing"]);
  });

  it("flags an enrolment the student already has", () => {
    const checked = checkEnrolmentRows([{ rowNumber: 2, cells: ["HV1", "Tiếng Anh Mầm Non 1", "2026-09-01"] }], ["studentCode", "courseName", "startDate"], {
      today: "2026-12-07",
      students: branchStudents,
      courses,
      existing: [{ studentId: "s1", courseId: "c1", startDate: "2026-09-01" }],
    });
    expect(checked[0]).toMatchObject({ action: "skip", actions: ["skip", "create"] });
    expect(checked[0].problems.map((p) => p.code)).toEqual(["priceMissing", "existingEnrolment"]);
  });

  it("refuses two students with the same name and parent phone", () => {
    const twins = [
      { id: "a", studentCode: "A", fullName: "Bé Na", status: "lead" as const, guardianPhones: ["0100000007"] },
      { id: "b", studentCode: "B", fullName: "Bé Na", status: "lead" as const, guardianPhones: ["0100000007"] },
    ];
    const checked = checkEnrolmentRows(
      [{ rowNumber: 2, cells: ["Bé Na", "0100000007", "Tiếng Anh Mầm Non 1", "2026-09-01"] }],
      ["studentFullName", "parentPhone", "courseName", "startDate"],
      { today: "2026-12-07", students: twins, courses, existing: [] },
    );
    expect(checked[0].problems.map((p) => p.code)).toContain("studentAmbiguous");
  });
});

describe("enrolment import service", () => {
  it("shows rows without prices and lets staff skip error rows", async () => {
    const { jobId, summary } = await checkedJob();
    expect(summary.blocking).toBe(5);
    const rows = await listImportRows(deps, ctx(), { jobId, afterRow: 0, limit: 50, problemsOnly: false });
    if (!rows.ok) throw new Error("rows");
    expect(rows.items[0]).toMatchObject({ rowNumber: 2, studentFullName: "Học Viên Một", studentCode: "HV1", courseName: "Tiếng Anh Mầm Non 1" });
    expect(JSON.stringify(rows.items)).not.toContain("4500000");
    for (const row of [4, 5, 6, 8, 10]) {
      expect(await chooseRowAction(deps, ctx(), { jobId, rowNumber: row, action: "skip" })).toMatchObject({ ok: true });
    }
  });

  it("commits enrolments, prices only where known, and sets current students to enrolled", async () => {
    const { jobId } = await checkedJob();
    for (const row of [4, 5, 6, 8, 10]) await chooseRowAction(deps, ctx(), { jobId, rowNumber: row, action: "skip" });
    const result = await commitImport(deps, ctx(), { jobId }, { guardianFallbackName: (x) => x });
    expect(result).toEqual({
      ok: true,
      counts: { created: 3, filled: 0, skipped: 6, familiesCreated: 0, familiesReused: 0, enrolmentsCreated: 3, enrolledCount: 1, leadsEnrolled: 0, pricesUnknown: 1 },
    });
    const saved = [...repo.enrolments.values()].sort((a, b) => a.rowNumber - b.rowNumber);
    expect(saved.map((e) => [e.rowNumber, e.studentId, e.courseId, e.status, e.sessionsPurchased])).toEqual([
      [2, "s1", "c1", "active", 24],
      [3, "s2", "c1", "finished", 20],
      [9, "s3", "c2", "finished", null],
    ]);
    // Row 3 has no price: no price row (unknown), never 0.
    expect(repo.prices.map((p) => p.agreedPriceVnd).sort()).toEqual([3_000_000, 4_500_000]);
    // s1 (lead, current enrolment) is enrolled; s2 only has a finished one and stays as it was.
    expect(repo.branchStudentList.find((s) => s.id === "s1")?.status).toBe("enrolled");
    expect(repo.branchStudentList.find((s) => s.id === "s2")?.status).toBe("left");
    expect(audits.filter((a) => a.action === "import.student_enrolled")).toEqual([
      { action: "import.student_enrolled", jobId, studentId: "s1", branchId: "b1", metadata: { importJobId: jobId, previousStatus: "lead" } },
    ]);
    expect(audits.at(-1)).toMatchObject({ action: "import.committed", metadata: { kind: "enrolments", enrolmentsCreated: 3, enrolledCount: 1, pricesUnknown: 1 } });
    const outcomes = Object.fromEntries((repo.outcomes.get(jobId) ?? []).map((o) => [o.rowNumber, o]));
    expect(outcomes[2]).toMatchObject({ status: "imported", studentId: "s1", undoData: { createdEnrolment: true, previousStudentStatus: { status: "lead" } } });
    expect(outcomes[3].undoData).toEqual({ createdEnrolment: true });
    expect(outcomes[7]).toMatchObject({ status: "skipped" });
  });

  describe("leads (#271, defaults row 147)", () => {
    async function commitJob() {
      const { jobId } = await checkedJob();
      for (const row of [4, 5, 6, 8, 10]) await chooseRowAction(deps, ctx(), { jobId, rowNumber: row, action: "skip" });
      const result = await commitImport(deps, ctx(), { jobId }, { guardianFallbackName: (x) => x });
      if (!result.ok) throw new Error(JSON.stringify(result));
      return { jobId, result };
    }

    it("moves the lead of a student with a current enrolment (a lost one too) and keeps its previous stage for undo", async () => {
      repo.leads.set("s1", { stage: "lost", lostReason: "price", lastEventId: "e0" });
      // s2 only has a finished enrolment: its lead stays.
      repo.leads.set("s2", { stage: "trial", lostReason: null, lastEventId: "e0" });
      const { jobId, result } = await commitJob();
      expect(result.counts.leadsEnrolled).toBe(1);
      expect(repo.leads.get("s1")).toMatchObject({ stage: "enrolled", lostReason: null });
      expect(repo.leads.get("s2")?.stage).toBe("trial");
      expect(repo.leadCalls).toEqual(["s1"]);
      expect(audits.at(-1)).toMatchObject({ action: "import.committed", metadata: { enquiriesEnrolled: 1 } });
      const outcomes = Object.fromEntries((repo.outcomes.get(jobId) ?? []).map((o) => [o.rowNumber, o]));
      expect(outcomes[2].undoData).toMatchObject({ lead: { fromStage: "lost", lostReason: "price", eventId: repo.leads.get("s1")!.lastEventId } });
      expect(outcomes[3].undoData).not.toHaveProperty("lead");
    });

    it("leaves a student without a lead, or with an enrolled lead, alone", async () => {
      repo.leads.set("s1", { stage: "enrolled", lostReason: null, lastEventId: "e0" });
      const { jobId, result } = await commitJob();
      expect(result.counts.leadsEnrolled).toBe(0);
      expect((repo.outcomes.get(jobId) ?? []).every((o) => !(o.undoData && "lead" in o.undoData))).toBe(true);
    });

    it("undo puts the lead back with its stage and lost reason", async () => {
      repo.leads.set("s1", { stage: "lost", lostReason: "price", lastEventId: "e0" });
      const { jobId } = await commitJob();
      const r = await undoImport(deps, ctx(), { jobId });
      expect(r).toMatchObject({ ok: true, counts: { leadsRestored: 1, leadsKept: 0 } });
      expect(repo.leads.get("s1")).toMatchObject({ stage: "lost", lostReason: "price" });
      expect(audits.at(-1)).toMatchObject({ action: "import.undone", metadata: { enquiriesRestored: 1, enquiriesKept: 0 } });
    });

    it("undo leaves a lead a person moved after the import, without failing", async () => {
      repo.leads.set("s1", { stage: "trial", lostReason: null, lastEventId: "e0" });
      const { jobId } = await commitJob();
      repo.leads.set("s1", { stage: "lost", lostReason: "other", lastEventId: "by-hand" });
      const r = await undoImport(deps, ctx(), { jobId });
      expect(r).toMatchObject({ ok: true, counts: { leadsRestored: 0, leadsKept: 1 } });
      expect(repo.leads.get("s1")).toMatchObject({ stage: "lost", lostReason: "other" });
    });

    it("undo leaves a lead whose student still has another active enrolment", async () => {
      repo.leads.set("s1", { stage: "trial", lostReason: null, lastEventId: "e0" });
      const { jobId } = await commitJob();
      repo.enrolments.set("other", { id: "other", importJobId: "elsewhere", rowNumber: 1, studentId: "s1", courseId: "c1", startDate: "2026-01-01", endDate: null, sessionsPurchased: null, status: "active" });
      const r = await undoImport(deps, ctx(), { jobId });
      expect(r).toMatchObject({ ok: true, counts: { leadsRestored: 0, leadsKept: 1 } });
      expect(repo.leads.get("s1")?.stage).toBe("enrolled");
    });
  });

  it("refuses the commit when a course was added since the check", async () => {
    const { jobId } = await checkedJob();
    for (const row of [4, 5, 6, 8, 10]) await chooseRowAction(deps, ctx(), { jobId, rowNumber: row, action: "skip" });
    repo.courses = [...courses, { id: "c9", name: "Khóa Lạ", billingUnit: "sessions", sessionCount: 8, offeredHere: true, feeVnd: null }];
    expect(await commitImport(deps, ctx(), { jobId }, { guardianFallbackName: (x) => x })).toEqual({ ok: false, status: 409, reason: "checkChanged" });
    expect(repo.enrolments.size).toBe(0);
  });

  it("flags rows of an overdue student for sales, not for a branch manager or the owner (#120)", async () => {
    repo.overdueByStudent = new Map([["s1", 1_500_000]]);
    const sales = await checkedJob(ctx("sales"));
    const rows = await listImportRows(deps, ctx("sales"), { jobId: sales.jobId, afterRow: 0, limit: 50, problemsOnly: false });
    if (!rows.ok) throw new Error("rows");
    const flagged = rows.items.filter((r) => r.problems.some((p) => p.code === "studentOverdue"));
    expect(flagged.map((r) => r.rowNumber)).toEqual([2, 7]);
    expect(flagged[0]).toMatchObject({ result: "error", action: null });
    expect(flagged[0].problems.find((p) => p.code === "studentOverdue")).toMatchObject({ level: "error", studentCode: "HV1" });
    expect(sales.summary.blocking).toBe(7);
    for (const role of ["branch_manager", "owner"] as const) {
      const job = await checkedJob(ctx(role));
      expect(job.summary.blocking).toBe(5);
    }
  });

  it("does not flag anyone when nothing is overdue (setting off or paid up)", async () => {
    repo.overdueByStudent = new Map();
    expect((await checkedJob(ctx("sales"))).summary.blocking).toBe(5);
  });

  it("refuses roles that may not import", async () => {
    for (const role of ["teacher", "hr", "accountant"] as const) {
      await expect(
        uploadImportFile(deps, ctx(role), { branchId: "b1", kind: "enrolments", fileName: "e.csv", contentType: "text/csv", bytes: strToU8(CSV) }),
      ).rejects.toBeInstanceOf(ForbiddenError);
    }
    await expect(
      uploadImportFile(deps, ctx("sales", ["b2"]), { branchId: "b1", kind: "enrolments", fileName: "e.csv", contentType: "text/csv", bytes: strToU8(CSV) }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});
