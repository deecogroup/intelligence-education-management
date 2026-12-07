import { strToU8 } from "fflate";
import { beforeEach, describe, expect, it } from "vitest";
import type { StaffRole } from "@/db/schema";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { MemoryFileStorage } from "@/lib/storage";
import { MemoryImportRepository } from "./repository";
import {
  chooseRowAction,
  dateIn,
  errorFileRows,
  getImportSummary,
  listImportRows,
  runImportCheck,
  saveImportMapping,
  uploadImportFile,
  type ImportAuditEntry,
  type ImportDeps,
} from "./service";

// Invented sample data (fake 0100 phones).
const CSV = [
  "Mã HV,Họ và tên,SĐT phụ huynh,Ngày sinh",
  "HV1,Học Viên Một,0100000001,01/02/2015",
  ",Học Viên Hai,0100000001,3/4/16",
  ",HỌC VIÊN MỘT,0100 000 001,",
  ",,0100000002,",
  "HV9,Học Viên Ba,0100000003,40000",
  ",Học Viên Bốn,0100000004,",
].join("\n");
const MAPPING = ["studentCode", "studentFullName", "parentPhone", "dateOfBirth"];

const ctx = (role: StaffRole = "sales", branchIds = ["b1"], tenantId = "t1"): PermissionContext => ({ tenantId, userId: `u-${role}`, role, branchIds });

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
  repo.taken = new Set(["HV9"]);
  repo.existing = [
    { guardianId: "g4", guardianPhone: "0100000004", studentId: "s4", studentBranchId: "b2", studentFullName: "Học Viên Bốn", studentCode: "HV4" },
  ];
});

async function mappedJob(c = ctx()) {
  const up = await uploadImportFile(deps, c, { branchId: "b1", fileName: "a.csv", contentType: "text/csv", bytes: strToU8(CSV) });
  if (!up.ok) throw new Error("upload failed");
  expect(await saveImportMapping(deps, c, { jobId: up.jobId, mapping: MAPPING })).toEqual({ ok: true });
  return up.jobId;
}

describe("runImportCheck", () => {
  it("checks every row, stores the results and the summary, and audits counts only", async () => {
    const jobId = await mappedJob();
    const r = await runImportCheck(deps, ctx(), { jobId });
    if (!r.ok) throw new Error(JSON.stringify(r));
    expect(r.summary).toMatchObject({ total: 6, error: 2, duplicate: 2, crossBranchMatches: 1, blocking: 2, skipped: 2 });
    expect((await repo.getJob("t1", jobId))?.status).toBe("validated");
    expect(audits.at(-1)).toEqual({
      action: "import.checked",
      jobId,
      branchId: "b1",
      metadata: { ready: 2, warning: 2, error: 2, duplicate: 2, crossBranchMatches: 1, lookups: 4 },
    });
    expect(audits[0]).toMatchObject({ action: "import.uploaded", metadata: { totalRows: 6 } });

    const page = await listImportRows(deps, ctx(), { jobId, afterRow: 0, limit: 50, problemsOnly: true });
    if (!page.ok) throw new Error("list failed");
    const byRow = Object.fromEntries(page.items.map((i) => [i.rowNumber, i]));
    expect(byRow[4].problems).toContainEqual({ code: "likelyDuplicateRow", level: "warning", otherRow: 2 });
    expect(byRow[5].result).toBe("error");
    expect(byRow[6].problems).toContainEqual({ field: "studentCode", code: "codeTaken", level: "error" });
    // Another branch's student: code and branch only, no id, skip only.
    expect(byRow[7].problems).toContainEqual({ code: "likelyDuplicateStudent", level: "warning", studentCode: "HV4", branchId: "b2" });
    expect(byRow[7].actions).toEqual(["skip"]);
    expect(byRow[3]).toBeUndefined(); // a sibling (info only) is not a problem row
  });

  it("refuses roles that do not import, other branches and other centers", async () => {
    const jobId = await mappedJob();
    await expect(runImportCheck(deps, ctx("teacher"), { jobId })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(runImportCheck(deps, ctx("accountant"), { jobId })).rejects.toBeInstanceOf(ForbiddenError);
    await expect(runImportCheck(deps, ctx("sales", ["b2"]), { jobId })).rejects.toBeInstanceOf(ForbiddenError);
    expect(await runImportCheck(deps, ctx("sales", ["b1"], "t2"), { jobId })).toEqual({ ok: false, status: 404 });
    expect(audits.filter((a) => a.action === "import.checked")).toHaveLength(0);
  });

  it("needs a saved mapping and a stored file", async () => {
    const up = await uploadImportFile(deps, ctx(), { branchId: "b1", fileName: "a.csv", contentType: "text/csv", bytes: strToU8(CSV) });
    if (!up.ok) throw new Error();
    expect(await runImportCheck(deps, ctx(), { jobId: up.jobId })).toEqual({ ok: false, status: 409, reason: "noMapping" });
    expect(await listImportRows(deps, ctx(), { jobId: up.jobId, afterRow: 0, limit: 10, problemsOnly: false })).toEqual({
      ok: false,
      status: 409,
      reason: "checkFirst",
    });
  });

  it("forgets the check when the mapping changes", async () => {
    const jobId = await mappedJob();
    await runImportCheck(deps, ctx(), { jobId });
    await saveImportMapping(deps, ctx(), { jobId, mapping: MAPPING });
    expect((await repo.getJob("t1", jobId))?.status).toBe("mapping");
    expect(await getImportSummary(deps, ctx(), { jobId })).toMatchObject({ status: 409 });
    await runImportCheck(deps, ctx(), { jobId });
    expect(await getImportSummary(deps, ctx(), { jobId })).toMatchObject({ ok: true, summary: { total: 6 } });
  });
});

describe("chooseRowAction", () => {
  it("allows only the row's actions and updates the summary", async () => {
    const jobId = await mappedJob();
    await runImportCheck(deps, ctx(), { jobId });
    expect(await chooseRowAction(deps, ctx(), { jobId, rowNumber: 7, action: "fill" })).toEqual({
      ok: false,
      status: 422,
      reason: "actionNotAllowed",
    });
    expect(await chooseRowAction(deps, ctx(), { jobId, rowNumber: 5, action: "create" })).toMatchObject({ status: 422 });
    const r = await chooseRowAction(deps, ctx(), { jobId, rowNumber: 5, action: "skip" });
    expect(r).toMatchObject({ ok: true, summary: { blocking: 1, skipped: 3 } });
    const r2 = await chooseRowAction(deps, ctx(), { jobId, rowNumber: 6, action: "skip" });
    expect(r2).toMatchObject({ ok: true, summary: { blocking: 0 } });
    expect(await chooseRowAction(deps, ctx(), { jobId, rowNumber: 99, action: "skip" })).toEqual({ ok: false, status: 404 });
    await expect(chooseRowAction(deps, ctx("hr"), { jobId, rowNumber: 5, action: "skip" })).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("errorFileRows", () => {
  it("returns the original cells of error and warning rows with their problems, and audits the export", async () => {
    const jobId = await mappedJob();
    await runImportCheck(deps, ctx(), { jobId });
    const r = await errorFileRows(deps, ctx(), { jobId });
    if (!r.ok) throw new Error();
    expect(r.headers).toEqual(["Mã HV", "Họ và tên", "SĐT phụ huynh", "Ngày sinh"]);
    expect(r.rows.map((x) => x.cells[0])).toEqual(["4", "5", "6", "7"]);
    expect(r.rows[0].cells).toEqual(["4", "", "HỌC VIÊN MỘT", "0100 000 001", ""]);
    expect(audits.at(-1)).toEqual({ action: "import.error_file_downloaded", jobId, branchId: "b1", metadata: { rows: 4 } });
    await expect(errorFileRows(deps, ctx("teacher"), { jobId })).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("dateIn", () => {
  it("uses the tenant's time zone", () => {
    expect(dateIn("Asia/Ho_Chi_Minh", new Date("2026-12-07T18:30:00Z"))).toBe("2026-12-08");
    expect(dateIn("UTC", new Date("2026-12-07T18:30:00Z"))).toBe("2026-12-07");
  });
});


describe("rows seen by a user with fewer branches than the one who ran the check", () => {
  it("hides other-branch student ids and does not offer fill", async () => {
    // The student lives in branch b2; the owner (b1 and b2) runs the check on a b1 job.
    repo.existing = [
      { guardianId: "g4", guardianPhone: "0100000004", studentId: "s4", studentBranchId: "b2", studentFullName: "Học Viên Bốn", studentCode: "HV4" },
    ];
    const owner = ctx("owner", ["b1", "b2"]);
    const jobId = await mappedJob(owner);
    await runImportCheck(deps, owner, { jobId });

    const ownerView = await listImportRows(deps, owner, { jobId, afterRow: 6, limit: 5, problemsOnly: true });
    if (!ownerView.ok) throw new Error();
    expect(ownerView.items[0].problems[0].studentId).toBe("s4");
    expect(ownerView.items[0].actions).toEqual(["skip", "fill"]);

    const sales = ctx("sales", ["b1"]);
    const salesView = await listImportRows(deps, sales, { jobId, afterRow: 6, limit: 5, problemsOnly: true });
    if (!salesView.ok) throw new Error();
    expect(salesView.items[0].problems[0].studentId).toBeUndefined();
    expect(salesView.items[0].actions).toEqual(["skip"]);
    expect(await chooseRowAction(deps, sales, { jobId, rowNumber: 7, action: "fill" })).toMatchObject({ status: 422 });
    expect(await chooseRowAction(deps, owner, { jobId, rowNumber: 7, action: "fill" })).toMatchObject({ ok: true });
  });

  it("refuses a file over the row limit", async () => {
    const big = ["Họ và tên,SĐT phụ huynh", ...Array.from({ length: 10_001 }, (_, i) => `HV ${i},0100000001`)].join("\n");
    expect(await uploadImportFile(deps, ctx(), { branchId: "b1", fileName: "a.csv", contentType: "text/csv", bytes: strToU8(big) })).toEqual({
      ok: false,
      status: 400,
      error: "tooManyRows",
    });
  });

  it("prefers an exact name in the user's branch over a similar name elsewhere", async () => {
    repo.existing = [
      { guardianId: "g1", guardianPhone: "0100000001", studentId: "sx", studentBranchId: "b2", studentFullName: "Học Viên Một Hai", studentCode: "HV0001" },
      { guardianId: "g1", guardianPhone: "0100000001", studentId: "sy", studentBranchId: "b1", studentFullName: "Học Viên Một", studentCode: "HV0002" },
    ];
    const jobId = await mappedJob();
    await runImportCheck(deps, ctx(), { jobId });
    const page = await listImportRows(deps, ctx(), { jobId, afterRow: 1, limit: 1, problemsOnly: false });
    if (!page.ok) throw new Error();
    expect(page.items[0].problems).toContainEqual({ code: "likelyDuplicateStudent", level: "warning", studentId: "sy", studentCode: "HV0002", branchId: "b1" });
    expect(page.items[0].actions).toEqual(["skip", "fill"]);
  });
});
