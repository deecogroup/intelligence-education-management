import { strToU8 } from "fflate";
import { beforeEach, describe, expect, it } from "vitest";
import type { StaffRole } from "@/db/schema";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { MemoryFileStorage } from "@/lib/storage";
import { commitImport, getImportResult, markImportFailed } from "./commit";
import { MemoryImportRepository } from "./repository";
import { chooseRowAction, runImportCheck, saveImportMapping, uploadImportFile, type ImportAuditEntry, type ImportDeps } from "./service";

// Invented sample data (fake 0100 phones). Data rows are file rows 2..7.
const CSV = [
  "Mã HV,Họ và tên,SĐT phụ huynh,Phụ huynh,Ngày sinh,Trường,Trạng thái,Giới tính",
  "HV1,Học Viên Một,0100000001,Phụ Huynh Một,01/02/2015,,đang học,Nam", // 2: create, code kept
  ",Học Viên Hai,0100000001,,3/4/16,Trường A,,", // 3: sibling of 2, generated code
  ",HỌC VIÊN MỘT,0100 000 001,,,,,", // 4: likely duplicate of row 2 (default skip)
  ",,0100000002,,,,,", // 5: error (no name)
  ",Học Viên Bốn,0100000004,,05/06/2014,Trường B,,", // 6: likely duplicate of s4 (visible: fill)
  ",Học Viên Năm,0100000005,,,,đã nghỉ,", // 7: new student who left, joins existing family g5
].join("\n");
const MAPPING = ["studentCode", "studentFullName", "parentPhone", "parentFullName", "dateOfBirth", "school", "studentStatus", "gender"];
const labels = { guardianFallbackName: (name: string) => `Phụ huynh của ${name}` };

const ctx = (role: StaffRole = "sales", branchIds = ["b1"]): PermissionContext => ({ tenantId: "t1", userId: `u-${role}`, role, branchIds });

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
  repo.existing = [
    { guardianId: "g4", guardianPhone: "0100000004", studentId: "s4", studentBranchId: "b1", studentFullName: "Học Viên Bốn", studentCode: "HV4" },
    { guardianId: "g5", guardianPhone: "0100000005", studentId: "s5", studentBranchId: "b2", studentFullName: "Anh Chị Khác", studentCode: "HV5" },
  ];
  // The existing student s4 (branch b1) with an empty date of birth and a school already set.
  repo.students.set("s4", {
    id: "s4",
    branchId: "b1",
    importJobId: null,
    rowNumber: 0,
    studentCode: "HV4",
    fullName: "Học Viên Bốn",
    status: "enrolled",
    leavingReason: null,
    dateOfBirth: null,
    school: "Trường cũ",
    grade: null,
    level: null,
    learningGoal: null,
    phone: null,
  });
  repo.visibleStudents.add("s4");
});

async function checkedJob(c = ctx(), checker = c) {
  const up = await uploadImportFile(deps, checker, { branchId: "b1", fileName: "a.csv", contentType: "text/csv", bytes: strToU8(CSV) });
  if (!up.ok) throw new Error("upload failed");
  expect(await saveImportMapping(deps, checker, { jobId: up.jobId, mapping: MAPPING })).toEqual({ ok: true });
  const r = await runImportCheck(deps, checker, { jobId: up.jobId });
  if (!r.ok) throw new Error(JSON.stringify(r));
  expect(r.notSaved).toEqual(["gender"]);
  return up.jobId;
}

describe("commitImport", () => {
  it("refuses while an error row is not skipped", async () => {
    const jobId = await checkedJob();
    expect(await commitImport(deps, ctx(), { jobId }, labels)).toEqual({ ok: false, status: 422, reason: "blocking" });
    expect((await repo.getJob("t1", jobId))?.status).toBe("validated");
  });

  it("creates students, one parent per phone, sibling links and fills empty fields only", async () => {
    const jobId = await checkedJob();
    await chooseRowAction(deps, ctx(), { jobId, rowNumber: 5, action: "skip" });
    await chooseRowAction(deps, ctx(), { jobId, rowNumber: 6, action: "fill" });

    const r = await commitImport(deps, ctx(), { jobId }, labels);
    expect(r).toEqual({ ok: true, counts: { created: 3, filled: 1, skipped: 2, familiesCreated: 1, familiesReused: 1 } });
    expect((await repo.getJob("t1", jobId))?.status).toBe("committed");

    const created = [...repo.students.values()].filter((s) => s.importJobId === jobId);
    expect(created.map((s) => [s.rowNumber, s.studentCode, s.status, s.leavingReason, s.branchId])).toEqual([
      [2, "HV1", "lead", null, "b1"], // "đang học" stays a lead until an enrolment exists (defaults row 44)
      [3, "HV000001", "lead", null, "b1"],
      [7, "HV000002", "left", "other", "b1"],
    ]);
    expect(created[1]).toMatchObject({ dateOfBirth: "2016-04-03", school: "Trường A" });

    // Rows 2 and 3 share one new parent (named from row 2); row 7 joins the existing family g5.
    expect([...repo.guardians.values()]).toEqual([{ id: expect.any(String), fullName: "Phụ Huynh Một", phone: "0100000001", email: null, importJobId: jobId }]);
    const newGuardian = [...repo.guardians.keys()][0];
    expect(repo.links).toEqual([
      { studentId: created[0].id, guardianId: newGuardian },
      { studentId: created[1].id, guardianId: newGuardian },
      { studentId: created[2].id, guardianId: "g5" },
    ]);

    // Fill: the empty date of birth only; the school already set is kept.
    expect(repo.students.get("s4")).toMatchObject({ dateOfBirth: "2014-06-05", school: "Trường cũ" });
    expect(audits.filter((a) => a.action === "import.student_filled")).toEqual([
      { action: "import.student_filled", jobId, studentId: "s4", branchId: "b1", metadata: { importJobId: jobId, fields: ["dateOfBirth"] } },
    ]);
    expect(audits.at(-1)).toEqual({
      action: "import.committed",
      jobId,
      branchId: "b1",
      metadata: { created: 3, filled: 1, skipped: 2, familiesCreated: 1, familiesReused: 1, lookups: 4, kind: "students" },
    });

    // The undo trail: every row has an outcome.
    const outcomes = Object.fromEntries((repo.outcomes.get(jobId) ?? []).map((o) => [o.rowNumber, o]));
    expect(outcomes[2]).toMatchObject({ status: "imported", guardianId: newGuardian, undoData: { createdStudent: true, createdGuardian: true } });
    expect(outcomes[7]).toMatchObject({ status: "imported", guardianId: "g5", undoData: { createdStudent: true, createdGuardian: false } });
    expect(outcomes[6]).toMatchObject({ status: "imported", studentId: "s4", undoData: { filled: ["dateOfBirth"] } });
    expect(outcomes[4]).toMatchObject({ status: "skipped", studentId: null });
    expect(outcomes[5]).toMatchObject({ status: "skipped" });

    const result = await getImportResult(deps, ctx(), { jobId, afterRow: 0, limit: 3 });
    if (!result.ok) throw new Error("result failed");
    expect(result.counts.created).toBe(3);
    expect(result.items.map((i) => [i.rowNumber, i.outcome, i.studentCode])).toEqual([
      [2, "created", "HV1"],
      [3, "created", "HV000001"],
      [4, "skipped", null],
    ]);
    expect(result.nextAfterRow).toBe(4);

    // Committed once: a second commit is refused.
    expect(await commitImport(deps, ctx(), { jobId }, labels)).toMatchObject({ ok: false, status: 409 });
  });

  it("never generates a code that the same file keeps for another row", async () => {
    const up = await uploadImportFile(deps, ctx(), {
      branchId: "b1",
      fileName: "b.csv",
      contentType: "text/csv",
      // Row 2 has no code; row 3 keeps HV000001, the counter's next code.
      bytes: strToU8(["Mã HV,Họ và tên,SĐT phụ huynh", ",Không Có Mã,0100000011", "HV000001,Có Mã,0100000012"].join("\n")),
    });
    if (!up.ok) throw new Error("upload failed");
    await saveImportMapping(deps, ctx(), { jobId: up.jobId, mapping: ["studentCode", "studentFullName", "parentPhone"] });
    expect(await runImportCheck(deps, ctx(), { jobId: up.jobId })).toMatchObject({ ok: true });
    expect(await commitImport(deps, ctx(), { jobId: up.jobId }, labels)).toMatchObject({ ok: true });
    const codes = Object.fromEntries([...repo.students.values()].filter((s) => s.importJobId === up.jobId).map((s) => [s.fullName, s.studentCode]));
    expect(codes).toEqual({ "Có Mã": "HV000001", "Không Có Mã": "HV000002" });
  });

  it("refuses with checkChanged when the center's records changed since the check", async () => {
    const jobId = await checkedJob();
    await chooseRowAction(deps, ctx(), { jobId, rowNumber: 5, action: "skip" });
    repo.taken.add("HV1"); // someone saved a student with the file's code meanwhile
    expect(await commitImport(deps, ctx(), { jobId }, labels)).toEqual({ ok: false, status: 409, reason: "checkChanged" });
    expect((await repo.getJob("t1", jobId))?.status).toBe("validated");
    expect([...repo.students.values()].filter((s) => s.importJobId === jobId)).toEqual([]);
  });

  it("refuses a stored fill for a committer who does not work at that student's branch", async () => {
    repo.existing[0] = { ...repo.existing[0], studentBranchId: "b3" };
    const checker = ctx("branch_manager", ["b1", "b3"]);
    const jobId = await checkedJob(ctx(), checker);
    await chooseRowAction(deps, checker, { jobId, rowNumber: 5, action: "skip" });
    await chooseRowAction(deps, checker, { jobId, rowNumber: 6, action: "fill" });
    expect(await commitImport(deps, ctx("sales", ["b1"]), { jobId }, labels)).toEqual({ ok: false, status: 409, reason: "checkChanged" });
  });

  it("refuses roles that never import, and jobs that were not checked", async () => {
    const jobId = await checkedJob();
    await expect(commitImport(deps, ctx("teacher"), { jobId }, labels)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(commitImport(deps, ctx("accountant"), { jobId }, labels)).rejects.toBeInstanceOf(ForbiddenError);
    expect(await commitImport(deps, ctx(), { jobId: "nope" }, labels)).toEqual({ ok: false, status: 404 });

    const up = await uploadImportFile(deps, ctx(), { branchId: "b1", fileName: "a.csv", contentType: "text/csv", bytes: strToU8(CSV) });
    if (!up.ok) throw new Error("upload failed");
    expect(await commitImport(deps, ctx(), { jobId: up.jobId }, labels)).toEqual({ ok: false, status: 409, reason: "checkFirst" });
  });

  it("refuses when every row is skipped", async () => {
    const jobId = await checkedJob();
    for (const rowNumber of [2, 3, 5, 7]) await chooseRowAction(deps, ctx(), { jobId, rowNumber, action: "skip" });
    expect(await commitImport(deps, ctx(), { jobId }, labels)).toEqual({ ok: false, status: 422, reason: "nothingToImport" });
  });

  it("marks a job failed after a failed commit", async () => {
    const jobId = await checkedJob();
    await markImportFailed(deps, ctx(), { jobId });
    expect((await repo.getJob("t1", jobId))?.status).toBe("failed");
  });
});
