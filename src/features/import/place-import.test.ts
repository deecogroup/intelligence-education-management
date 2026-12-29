import { strToU8 } from "fflate";
import { beforeEach, describe, expect, it } from "vitest";
import type { ImportKind, StaffRole } from "@/db/schema";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { MemoryFileStorage } from "@/lib/storage";
import { commitImport } from "./commit";
import { undoImport } from "./undo";
import { MemoryImportRepository } from "./repository";
import { chooseRowAction, listImportRows, runImportCheck, saveImportMapping, uploadImportFile, type ImportAuditEntry, type ImportDeps } from "./service";
import type { ColumnMapping } from "./mapping";

// Invented sample data: fake 0100 phones, example.test emails, made-up names. Data rows are file rows 2...
const ctx = (role: StaffRole = "branch_manager", branchIds = ["b1"]): PermissionContext => ({ tenantId: "t1", userId: `u-${role}`, role, branchIds });
const labels = { guardianFallbackName: (n: string) => n };

let deps: ImportDeps;
let repo: MemoryImportRepository;
let audits: ImportAuditEntry[];
let n = 0;
beforeEach(() => {
  repo = new MemoryImportRepository();
  audits = [];
  deps = { storage: new MemoryFileStorage(), repo, newId: () => `job-${++n}`, now: () => new Date("2026-12-07T03:00:00Z"), audit: async (e) => void audits.push(e) };
});

async function upload(c: PermissionContext, kind: ImportKind, csv: string, mapping: ColumnMapping) {
  const up = await uploadImportFile(deps, c, { branchId: "b1", kind, fileName: "f.csv", contentType: "text/csv", bytes: strToU8(csv) });
  if (!up.ok) throw new Error("upload failed");
  expect(await saveImportMapping(deps, c, { jobId: up.jobId, mapping })).toEqual({ ok: true });
  const r = await runImportCheck(deps, c, { jobId: up.jobId });
  if (!r.ok) throw new Error(JSON.stringify(r));
  return { jobId: up.jobId, summary: r.summary };
}

describe("room import", () => {
  const CSV = ["Tên phòng,Sức chứa,Thiết bị", "Phòng A1,12,Máy chiếu", "Phòng A2,abc,", "Phòng Cũ,10,", "Phòng A1,8,", ",5,"].join("\n");
  const MAPPING: ColumnMapping = ["roomName", "roomCapacity", "equipmentNote"];
  beforeEach(() => {
    repo.roomNames = ["phòng cũ"];
  });

  it("checks rows: capacity, existing room skipped, repeated name flagged", async () => {
    const { jobId, summary } = await upload(ctx(), "rooms", CSV, MAPPING);
    const rows = await listImportRows(deps, ctx(), { jobId, afterRow: 0, limit: 50, problemsOnly: false });
    if (!rows.ok) throw new Error("rows");
    expect(rows.items.map((r) => [r.rowNumber, r.result, r.action])).toEqual([
      [2, "ready", "create"],
      [3, "error", null],
      [4, "ready", "skip"],
      [5, "warning", "skip"],
      [6, "error", null],
    ]);
    expect(rows.items[2].problems).toContainEqual({ field: "roomName", code: "roomExists", level: "info", value: "Phòng Cũ" });
    expect(rows.items[1].problems[0]).toMatchObject({ field: "roomCapacity", code: "invalidCapacity" });
    expect(summary.places).toEqual({ toCreate: 1, toLink: 0 });
  });

  it("commits only after errors are skipped, then undoes", async () => {
    const { jobId } = await upload(ctx(), "rooms", CSV, MAPPING);
    expect(await commitImport(deps, ctx(), { jobId }, labels)).toMatchObject({ ok: false, status: 422, reason: "blocking" });
    for (const row of [3, 6]) expect((await chooseRowAction(deps, ctx(), { jobId, rowNumber: row, action: "skip" })).ok).toBe(true);
    const done = await commitImport(deps, ctx(), { jobId }, labels);
    expect(done).toMatchObject({ ok: true, counts: { created: 1, roomsCreated: 1, skipped: 4 } });
    expect(repo.rooms).toMatchObject([{ name: "Phòng A1", capacity: 12, equipmentNote: "Máy chiếu", importJobId: jobId }]);
    const committed = audits.find((a) => a.action === "import.committed");
    expect(committed).toMatchObject({ metadata: { kind: "rooms", roomsCreated: 1 } });

    const undone = await undoImport(deps, ctx(), { jobId });
    expect(undone).toMatchObject({ ok: true, counts: { roomsRemoved: 1, rows: 1 } });
    expect(repo.rooms).toEqual([]);
  });

  it("is a 403 for the accountant, HR, sales and teachers; HR gets no room import", async () => {
    for (const role of ["accountant", "hr", "sales", "teacher"] as const) {
      await expect(uploadImportFile(deps, ctx(role), { branchId: "b1", kind: "rooms", fileName: "f.csv", contentType: "text/csv", bytes: strToU8(CSV) })).rejects.toBeInstanceOf(ForbiddenError);
    }
  });
});

describe("teacher import", () => {
  const HEADERS = "Họ và tên,SĐT,Email,Trình độ dạy,Hình thức làm việc";
  const MAPPING: ColumnMapping = ["teacherFullName", "teacherPhone", "teacherEmail", "teacherLevels", "employmentType"];
  const CSV = [
    HEADERS,
    "Giáo Viên Một,0100 000 001,gv1@example.test,\"A1, A2\",Toàn thời gian", // 2: same phone and name as existing t1: link
    "Giáo Viên Hai,0100000002,,,Làm thêm", // 3: phone of t2 but another name: possible match; unknown employment word
    "Giáo Viên Ba,,,,", // 4: no contact; same name as t3 (name only): possible match
    "Giáo Viên Mới,0100000009,moi@example.test,B1,Bán thời gian", // 5: new
    "Giáo Viên Mới,0100000009,,,", // 6: repeat of row 5
    "Giáo Viên Bốn,không phải số,gv4@example.test,,", // 7: invalid phone: warning
  ].join("\n");
  beforeEach(() => {
    repo.directory = [
      { teacherId: "t1", fullName: "Giáo viên Một", branchNames: ["Chi nhánh 2"], isActive: true },
      { teacherId: "t2", fullName: "Cô Khác", branchNames: ["Chi nhánh 2"], isActive: true },
      { teacherId: "t3", fullName: "Giáo Viên Ba", branchNames: ["Chi nhánh 3"], isActive: true },
    ];
    repo.teacherMatches = [
      { teacherId: "t1", matchedPhone: "0100000001", matchedEmail: null },
      { teacherId: "t2", matchedPhone: "0100000002", matchedEmail: null },
    ];
  });

  it("links the exact match by default and blocks possible matches until staff choose", async () => {
    const { jobId, summary } = await upload(ctx("hr"), "teachers", CSV, MAPPING);
    const rows = await listImportRows(deps, ctx("hr"), { jobId, afterRow: 0, limit: 50, problemsOnly: false });
    if (!rows.ok) throw new Error("rows");
    const by = Object.fromEntries(rows.items.map((r) => [r.rowNumber, r]));
    expect(by[2]).toMatchObject({ action: "link", teacherId: "t1", actions: ["link", "create", "skip"] });
    expect(by[3].action).toBeNull();
    expect(by[3].problems.map((p) => p.code)).toEqual(expect.arrayContaining(["possibleTeacher", "unknownEmploymentType"]));
    // A candidate shows name, branch names and why it matched; never a phone or email.
    expect(by[3].candidates).toEqual([{ teacherId: "t2", fullName: "Cô Khác", branchNames: ["Chi nhánh 2"], isActive: true, matchedOn: ["phone"] }]);
    expect(JSON.stringify(rows.items)).not.toContain("0100000002");
    expect(by[4].action).toBeNull();
    expect(by[4].candidates?.[0].matchedOn).toEqual(["name"]);
    expect(by[4].problems.map((p) => p.code)).toContain("possibleTeacher");
    expect(by[4].problems.map((p) => p.code)).toContain("teacherNoContact");
    expect(by[5]).toMatchObject({ action: "create", actions: ["create", "skip"] });
    expect(by[6]).toMatchObject({ action: "skip" });
    expect(by[7].problems.map((p) => p.code)).toContain("invalidPhone");
    expect(summary.blocking).toBe(2);
    expect(await commitImport(deps, ctx("hr"), { jobId }, labels)).toMatchObject({ ok: false, status: 422, reason: "blocking" });
  });

  it("accepts a chosen teacher only among the row's candidates", async () => {
    const { jobId } = await upload(ctx("hr"), "teachers", CSV, MAPPING);
    expect(await chooseRowAction(deps, ctx("hr"), { jobId, rowNumber: 3, action: "link", teacherId: "t3" })).toMatchObject({ ok: false, status: 422, reason: "teacherNotCandidate" });
    expect(await chooseRowAction(deps, ctx("hr"), { jobId, rowNumber: 3, action: "link" })).toMatchObject({ ok: false, status: 422, reason: "teacherNotCandidate" });
    expect((await chooseRowAction(deps, ctx("hr"), { jobId, rowNumber: 3, action: "link", teacherId: "t2" })).ok).toBe(true);
    // Rooms and students cannot link.
    expect(await chooseRowAction(deps, ctx("hr"), { jobId, rowNumber: 5, action: "fill" })).toMatchObject({ ok: false, status: 422, reason: "actionNotAllowed" });
  });

  it("commits creates and links, audits each link, then undoes the whole file", async () => {
    const hr = ctx("hr");
    const { jobId } = await upload(hr, "teachers", CSV, MAPPING);
    expect((await chooseRowAction(deps, hr, { jobId, rowNumber: 3, action: "link", teacherId: "t2" })).ok).toBe(true);
    expect((await chooseRowAction(deps, hr, { jobId, rowNumber: 4, action: "create" })).ok).toBe(true);
    const done = await commitImport(deps, hr, { jobId }, labels);
    expect(done).toMatchObject({ ok: true, counts: { created: 3, profilesCreated: 3, matchedCount: 2, skipped: 1 } });
    // Rows 4, 5 and 7 are created; rows 2 and 3 linked; row 6 skipped.
    expect(repo.teachers.map((t) => t.fullName).sort()).toEqual(["Giáo Viên Ba", "Giáo Viên Bốn", "Giáo Viên Mới"]);
    const mine = repo.teachers.find((t) => t.fullName === "Giáo Viên Mới")!;
    expect(mine).toMatchObject({ phone: "0100000009", email: "moi@example.test", levels: ["B1"], employmentType: "part_time", importJobId: jobId });
    expect(repo.teachers.find((t) => t.fullName === "Giáo Viên Bốn")).toMatchObject({ phone: null, email: "gv4@example.test" });
    const linkAudits = audits.filter((a) => a.action === "import.teacher_linked");
    expect(linkAudits.map((a) => (a as { teacherId: string }).teacherId)).toEqual(["t1", "t2"]);
    expect(JSON.stringify(audits)).not.toContain("0100000009");

    const undone = await undoImport(deps, hr, { jobId });
    expect(undone).toMatchObject({ ok: true, counts: { profilesRemoved: 3, matchesUndone: 2 } });
    expect(repo.teachers).toEqual([]);
    expect(repo.linked).toEqual([]);
  });

  it("refuses the commit when a teacher matched changed since the check", async () => {
    const hr = ctx("hr");
    const { jobId } = await upload(hr, "teachers", CSV, MAPPING);
    for (const [row, action] of [[3, "skip"], [4, "skip"]] as const) await chooseRowAction(deps, hr, { jobId, rowNumber: row, action });
    repo.directory = repo.directory.map((t) => (t.teacherId === "t1" ? { ...t, isActive: false } : t));
    expect(await commitImport(deps, hr, { jobId }, labels)).toMatchObject({ ok: false, status: 409, reason: "checkChanged" });
    expect(repo.teachers).toEqual([]);
  });

  it("is open to the owner, branch managers and HR; the accountant, sales and teachers get 403", async () => {
    for (const role of ["owner", "branch_manager", "hr"] as const) {
      const up = await uploadImportFile(deps, ctx(role), { branchId: "b1", kind: "teachers", fileName: "f.csv", contentType: "text/csv", bytes: strToU8(CSV) });
      expect(up.ok).toBe(true);
    }
    for (const role of ["accountant", "sales", "teacher"] as const) {
      await expect(uploadImportFile(deps, ctx(role), { branchId: "b1", kind: "teachers", fileName: "f.csv", contentType: "text/csv", bytes: strToU8(CSV) })).rejects.toBeInstanceOf(ForbiddenError);
    }
  });
});
