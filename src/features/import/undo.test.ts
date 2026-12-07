import { strToU8 } from "fflate";
import { beforeEach, describe, expect, it } from "vitest";
import type { StaffRole } from "@/db/schema";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { MemoryFileStorage } from "@/lib/storage";
import { commitImport } from "./commit";
import { MemoryImportRepository } from "./repository";
import { chooseRowAction, runImportCheck, saveImportMapping, uploadImportFile, type ImportAuditEntry, type ImportDeps } from "./service";
import { importHistory, previewUndo, undoImport } from "./undo";

// Service rules of the undo (#31); the database rules are in tests/db/import-undo*.test.ts.
const CSV = ["Họ và tên,SĐT phụ huynh,Ngày sinh", "Học Viên Một,0100000001,", "Học Viên Hai,0100000001,", "Học Viên Bốn,0100000004,05/06/2014"].join("\n");
const MAPPING = ["studentFullName", "parentPhone", "dateOfBirth"];
const ctx = (role: StaffRole = "sales", branchIds = ["b1"]): PermissionContext => ({ tenantId: "t1", userId: `u-${role}`, role, branchIds });
const labels = { guardianFallbackName: (n: string) => n };

let deps: ImportDeps;
let repo: MemoryImportRepository;
let audits: ImportAuditEntry[];
let n = 0;
beforeEach(() => {
  repo = new MemoryImportRepository();
  audits = [];
  deps = { storage: new MemoryFileStorage(), repo, newId: () => `job-${++n}`, now: () => new Date("2026-12-07T03:00:00Z"), audit: async (e) => void audits.push(e) };
  repo.existing = [{ guardianId: "g4", guardianPhone: "0100000004", studentId: "s4", studentBranchId: "b1", studentFullName: "Học Viên Bốn", studentCode: "HV4" }];
  repo.students.set("s4", {
    id: "s4", branchId: "b1", importJobId: null, rowNumber: 0, studentCode: "HV4", fullName: "Học Viên Bốn", status: "enrolled",
    leavingReason: null, dateOfBirth: null, school: null, grade: null, level: null, learningGoal: null, phone: null,
  });
  repo.visibleStudents.add("s4");
});

async function committedJob() {
  const up = await uploadImportFile(deps, ctx(), { branchId: "b1", fileName: "a.csv", contentType: "text/csv", bytes: strToU8(CSV) });
  if (!up.ok) throw new Error("upload");
  await saveImportMapping(deps, ctx(), { jobId: up.jobId, mapping: MAPPING });
  await runImportCheck(deps, ctx(), { jobId: up.jobId });
  await chooseRowAction(deps, ctx(), { jobId: up.jobId, rowNumber: 4, action: "fill" });
  const r = await commitImport(deps, ctx(), { jobId: up.jobId }, labels);
  if (!r.ok) throw new Error(JSON.stringify(r));
  return up.jobId;
}

describe("undoImport", () => {
  it("removes the job's students and new parents, clears filled fields, and audits the counts", async () => {
    const jobId = await committedJob();
    expect(repo.students.size).toBe(3);
    expect(await previewUndo(deps, ctx(), { jobId })).toEqual({ ok: true, kind: "students", status: "committed", used: [] });
    const r = await undoImport(deps, ctx(), { jobId });
    expect(r).toEqual({ ok: true, counts: { recordsRemoved: 2, familiesRemoved: 1, enrolmentsRemoved: 0, fieldsCleared: 1, statusesRestored: 0, rows: 3 } });
    expect([...repo.students.keys()]).toEqual(["s4"]);
    expect(repo.students.get("s4")?.dateOfBirth).toBeNull();
    expect(repo.guardians.size).toBe(0);
    expect((await repo.getJob("t1", jobId))?.status).toBe("undone");
    expect(audits.at(-1)).toEqual({
      action: "import.undone",
      jobId,
      branchId: "b1",
      metadata: { kind: "students", recordsRemoved: 2, familiesRemoved: 1, enrolmentsRemoved: 0, fieldsCleared: 1, statusesRestored: 0, rows: 3 },
    });
    // Undone once: a second undo is refused, and the history shows it.
    expect(await undoImport(deps, ctx(), { jobId })).toEqual({ ok: false, status: 409, reason: "notUndoable" });
    expect((await importHistory(deps, ctx())).map((h) => [h.id, h.status])).toEqual([[jobId, "undone"]]);
  });

  it("refuses with the list of used records and removes nothing", async () => {
    const jobId = await committedJob();
    repo.used = [{ recordKind: "student", recordId: "x", studentId: "x", studentCode: "HV000001", studentFullName: "Học Viên Một", reason: "class" }];
    expect(await undoImport(deps, ctx(), { jobId })).toEqual({ ok: false, status: 409, reason: "undoBlocked", used: repo.used });
    expect(repo.students.size).toBe(3);
    expect((await repo.getJob("t1", jobId))?.status).toBe("committed");
    expect(audits.some((a) => a.action === "import.undone")).toBe(false);
  });

  it("rolls back (throws) when the database removed fewer records than the job created", async () => {
    const jobId = await committedJob();
    repo.deleteJobStudents = async () => 1;
    await expect(undoImport(deps, ctx(), { jobId })).rejects.toThrow("import undo conflict");
  });

  it("refuses roles that do not import, other branches, unknown jobs and unfinished jobs", async () => {
    const jobId = await committedJob();
    for (const role of ["teacher", "hr", "accountant"] as const) {
      await expect(undoImport(deps, ctx(role), { jobId })).rejects.toBeInstanceOf(ForbiddenError);
    }
    await expect(undoImport(deps, ctx("sales", ["b2"]), { jobId })).rejects.toBeInstanceOf(ForbiddenError);
    expect(await undoImport(deps, ctx(), { jobId: "nope" })).toEqual({ ok: false, status: 404 });
    const up = await uploadImportFile(deps, ctx(), { branchId: "b1", fileName: "a.csv", contentType: "text/csv", bytes: strToU8(CSV) });
    if (!up.ok) throw new Error("upload");
    expect(await undoImport(deps, ctx(), { jobId: up.jobId })).toEqual({ ok: false, status: 409, reason: "notUndoable" });
  });
});
