// The center's own student fields in a students import (#172, ADR 0025): mapping targets `custom:<key>`, the check
// (a value that does not fit is left empty with a warning), the commit (new students get the values, existing ones are
// filled only where empty) and the undo. The fields are the MemoryImportRepository's `customFields`.
import { strToU8 } from "fflate";
import { beforeEach, describe, expect, it } from "vitest";
import type { StaffRole } from "@/db/schema";
import type { StudentFormField } from "@/features/student-fields/types";
import { IMPORT_FILLABLE_FIELDS } from "@/lib/audit/actions";
import { validateAuditMetadata } from "@/lib/audit/metadata";
import type { PermissionContext } from "@/lib/permissions/map";
import { MemoryFileStorage } from "@/lib/storage";
import { commitImport } from "./commit";
import { checkMapping, customTarget, suggestMapping } from "./mapping";
import { MemoryImportRepository } from "./repository";
import { chooseRowAction, runImportCheck, saveImportMapping, uploadImportFile, type ImportAuditEntry, type ImportDeps } from "./service";
import { undoImport } from "./undo";

const SHIFT: StudentFormField = {
  id: "11111111-1111-4111-8111-111111111111",
  key: "f_aaaaaaaaaaaaaaaa",
  label: "Ca học",
  type: "list",
  required: false,
  options: [
    { id: "opt-morning", label: "Sáng", archived: false },
    { id: "opt-old", label: "Tối", archived: true },
  ],
};
const BORN: StudentFormField = { id: "22222222-2222-4222-8222-222222222222", key: "f_bbbbbbbbbbbbbbbb", label: "Ngày vào lớp", type: "date", required: false, options: [] };
const NOTE: StudentFormField = { id: "33333333-3333-4333-8333-333333333333", key: "f_cccccccccccccccc", label: "Ghi chú riêng", type: "text", required: true, options: [] };
const AGE: StudentFormField = { id: "44444444-4444-4444-8444-444444444444", key: "f_dddddddddddddddd", label: "Số anh chị", type: "number", required: false, options: [] };
const FIELDS = [SHIFT, BORN, NOTE, AGE];

const CSV = [
  "Họ và tên,SĐT phụ huynh,Trường,CA HỌC,Ngày vào lớp,Ghi chú riêng,Số anh chị",
  "Học Viên Một,0100000001,Trường A,sáng,15/09/2026,Cần chú ý,2", // 2: all fit
  "Học Viên Hai,0100000002,,Tối,31/02/2026,,1.000.000", // 3: archived option, bad date, empty required, bad number
  "Học Viên Bốn,0100000004,,Sáng,,Ghi chú mới,3", // 4: existing student s4 (fill)
].join("\n");
const MAPPING = ["studentFullName", "parentPhone", "school", customTarget(SHIFT.key), customTarget(BORN.key), customTarget(NOTE.key), customTarget(AGE.key)];

const ctx = (role: StaffRole = "sales"): PermissionContext => ({ tenantId: "t1", userId: `u-${role}`, role, branchIds: ["b1"] });
const labels = { guardianFallbackName: (name: string) => `Phụ huynh của ${name}` };

let deps: ImportDeps;
let repo: MemoryImportRepository;
let audits: ImportAuditEntry[];
let n = 0;
beforeEach(() => {
  repo = new MemoryImportRepository();
  audits = [];
  repo.customFields = FIELDS;
  deps = { studentFields: true, storage: new MemoryFileStorage(), repo, newId: () => `job-${++n}`, now: () => new Date("2026-12-07T03:00:00Z"), audit: async (e) => void audits.push(e) };
  repo.existing = [{ guardianId: "g4", guardianPhone: "0100000004", studentId: "s4", studentBranchId: "b1", studentFullName: "Học Viên Bốn", studentCode: "HV4" }];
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
    school: null,
    grade: null,
    level: null,
    learningGoal: null,
    phone: null,
    // Already has a note, so the file's note must not replace it; the shift is empty and gets filled.
    customFields: { [NOTE.key]: "Ghi chú cũ" },
  });
  repo.visibleStudents.add("s4");
});

async function checkedJob(mapping: unknown[] = MAPPING) {
  const up = await uploadImportFile(deps, ctx(), { branchId: "b1", fileName: "a.csv", contentType: "text/csv", bytes: strToU8(CSV) });
  if (!up.ok) throw new Error("upload failed");
  const saved = await saveImportMapping(deps, ctx(), { jobId: up.jobId, mapping });
  if (!saved.ok) throw new Error(JSON.stringify(saved));
  const r = await runImportCheck(deps, ctx(), { jobId: up.jobId });
  if (!r.ok) throw new Error(JSON.stringify(r));
  return up.jobId;
}

describe("mapping", () => {
  const headers = ["Họ và tên", "SĐT phụ huynh", "  ca  HOC ", "Ngày vào lớp", "Không biết"];

  it("suggests a field whose label equals the header, accents and case ignored", () => {
    expect(suggestMapping(headers, "students", FIELDS)).toEqual(["studentFullName", "parentPhone", customTarget(SHIFT.key), customTarget(BORN.key), null]);
    expect(suggestMapping(headers, "students")).toEqual(["studentFullName", "parentPhone", null, null, null]);
    expect(suggestMapping(headers, "enrolments", FIELDS).some((m) => m?.startsWith("custom:"))).toBe(false);
  });

  it("a header that is exactly a field's label is that field even when it contains a built-in word (\"trường\"); a header that is exactly a built-in synonym stays the built-in field", () => {
    const shift = { ...SHIFT, label: "Ca học ở trường" };
    expect(suggestMapping(["Họ và tên", "SĐT phụ huynh", "Ca học ở trường", "Trường"], "students", [shift])).toEqual(["studentFullName", "parentPhone", customTarget(shift.key), "school"]);
    // The field named like the built-in synonym does not take the school column.
    expect(suggestMapping(["Họ và tên", "SĐT phụ huynh", "Trường"], "students", [{ ...SHIFT, label: "Trường" }])).toEqual(["studentFullName", "parentPhone", "school"]);
  });

  it("accepts a target only for a field in use, once, in a students file", () => {
    const keys = new Set([SHIFT.key]);
    const map = ["studentFullName", "parentPhone", customTarget(SHIFT.key)];
    expect(checkMapping(["a", "b", "c"], map, "students", keys)).toBeNull();
    expect(checkMapping(["a", "b", "c"], map, "students")).toEqual({ code: "unknownField" });
    expect(checkMapping(["a", "b", "c"], ["studentFullName", "parentPhone", customTarget("f_0000000000000000")], "students", keys)).toEqual({ code: "unknownField" });
    expect(checkMapping(["a", "b", "c", "d"], [...map, customTarget(SHIFT.key)], "students", keys)).toEqual({ code: "duplicateField", fields: [customTarget(SHIFT.key)] });
    expect(checkMapping(["a", "b", "c"], ["courseName", "studentCode", customTarget(SHIFT.key)], "enrolments", keys)).toEqual({ code: "unknownField" });
  });

  it("offers the fields only while the feature is on, and ignores a saved target of a removed field", async () => {
    const up = await uploadImportFile(deps, ctx(), { branchId: "b1", fileName: "a.csv", contentType: "text/csv", bytes: strToU8(CSV) });
    expect(up).toMatchObject({ ok: true, customFields: FIELDS });
    deps.studentFields = false;
    const off = await uploadImportFile(deps, ctx(), { branchId: "b1", fileName: "a.csv", contentType: "text/csv", bytes: strToU8(CSV) });
    expect(off).toMatchObject({ ok: true, customFields: [] });
    const job = off.ok ? off.jobId : "";
    expect(await saveImportMapping(deps, ctx(), { jobId: job, mapping: MAPPING })).toMatchObject({ ok: false, status: 422, problem: { code: "unknownField" } });
  });
});

describe("check", () => {
  it("leaves a value that does not fit empty with a warning, never an error", async () => {
    const jobId = await checkedJob();
    const rows = await repo.listRows("t1", jobId, { afterRow: 0, limit: 10, problemsOnly: false });
    expect(rows[0].data.customFields).toEqual({ [SHIFT.key]: "opt-morning", [BORN.key]: "2026-09-15", [NOTE.key]: "Cần chú ý", [AGE.key]: 2 });
    expect(rows[0].problems).toEqual([]);
    expect(rows[1].data.customFields).toBeUndefined();
    expect(rows[1].problems.map((p) => [p.code, p.customField, p.level]).sort()).toEqual(
      [
        ["customFieldInvalid", SHIFT.key, "warning"], // "Tối" is an archived option
        ["customFieldInvalid", BORN.key, "warning"],
        ["customFieldRequired", NOTE.key, "warning"],
        ["customFieldInvalid", AGE.key, "warning"],
      ].sort(),
    );
    expect(rows[1].status).toBe("valid");
    expect(rows[1].problems.some((p) => p.level === "error")).toBe(false);
  });
});

describe("commit and undo", () => {
  async function commit(fill = true) {
    const jobId = await checkedJob();
    if (fill) await chooseRowAction(deps, ctx(), { jobId, rowNumber: 4, action: "fill" });
    const r = await commitImport(deps, ctx(), { jobId }, labels);
    return { jobId, r };
  }

  it("saves the values of new students and fills only the empty fields of an existing one", async () => {
    const { jobId, r } = await commit();
    expect(r).toMatchObject({ ok: true, counts: { created: 2, filled: 1 } });
    const created = [...repo.students.values()].filter((s) => s.importJobId === jobId);
    expect(created[0].customFields).toEqual({ [SHIFT.key]: "opt-morning", [BORN.key]: "2026-09-15", [NOTE.key]: "Cần chú ý", [AGE.key]: 2 });
    expect(created[1].customFields).toBeUndefined();
    // s4 keeps its note; the shift and the number are filled.
    expect(repo.students.get("s4")?.customFields).toEqual({ [NOTE.key]: "Ghi chú cũ", [SHIFT.key]: "opt-morning", [AGE.key]: 3 });
    const filled = audits.filter((a) => a.action === "import.student_filled");
    expect(filled).toHaveLength(1);
    // The audit says "customFields" once, never which field or what value.
    expect(filled[0]).toMatchObject({ metadata: { fields: ["customFields"] } });
    expect(validateAuditMetadata("import.student_filled", { ...(filled[0] as { metadata: object }).metadata, importJobId: "00000000-0000-4000-8000-000000000001" }).dropped).toEqual([]);
    expect([...IMPORT_FILLABLE_FIELDS]).not.toContain("customFields");
    expect(repo.outcomes.get(jobId)?.find((o) => o.studentId === "s4")?.undoData).toEqual({ filled: [customTarget(SHIFT.key), customTarget(AGE.key)] });
  });

  it("a field removed between the check and the save drops its values and does not fail the file", async () => {
    const jobId = await checkedJob();
    await chooseRowAction(deps, ctx(), { jobId, rowNumber: 4, action: "fill" });
    repo.customFields = [SHIFT, BORN, AGE]; // the required note field was removed meanwhile
    const r = await commitImport(deps, ctx(), { jobId }, labels);
    expect(r).toMatchObject({ ok: true });
    const created = [...repo.students.values()].filter((s) => s.importJobId === jobId);
    expect(created[0].customFields).toEqual({ [SHIFT.key]: "opt-morning", [BORN.key]: "2026-09-15", [AGE.key]: 2 });
  });

  it("undo removes the filled keys again and counts them", async () => {
    const { jobId } = await commit();
    const u = await undoImport(deps, ctx(), { jobId });
    expect(u).toMatchObject({ ok: true, counts: { recordsRemoved: 2, fieldsCleared: 2 } });
    expect(repo.students.get("s4")?.customFields).toEqual({ [NOTE.key]: "Ghi chú cũ" });
  });
});
