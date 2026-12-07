import { strToU8 } from "fflate";
import { beforeEach, describe, expect, it } from "vitest";
import { MemoryFileStorage } from "@/lib/storage";
import type { StaffRole } from "@/db/schema";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { MemoryImportRepository } from "./repository";
import { saveImportMapping, uploadImportFile, type ImportDeps } from "./service";

// Invented sample data.
const csv = strToU8("Họ và tên,SĐT phụ huynh,Ghi chú\nHọc viên Thử,0900000001,\n");
const ctx = (role: StaffRole = "sales", tenantId = "t1", branchIds = ["b1"]): PermissionContext => ({
  tenantId,
  userId: `u-${role}`,
  role,
  branchIds,
});

let deps: ImportDeps;
let storage: MemoryFileStorage;
let n = 0;
beforeEach(() => {
  storage = new MemoryFileStorage();
  deps = { storage, repo: new MemoryImportRepository(), newId: () => `job-${++n}`, now: () => new Date(0), audit: async () => {} };
});

const upload = (c: PermissionContext, branchId = "b1", bytes = csv) =>
  uploadImportFile(deps, c, { branchId, fileName: "Danh sách Nguyễn.csv", contentType: "text/csv", bytes });

describe("uploadImportFile", () => {
  it("stores the file privately under the tenant and branch and suggests a mapping", async () => {
    const r = await upload(ctx());
    if (!r.ok) throw new Error("expected ok");
    expect(r.mappingSource).toBe("suggested");
    expect(r.mapping).toEqual(["studentFullName", "parentPhone", "notes"]);
    const key = `tenants/t1/branches/b1/imports/${r.jobId}`;
    const stored = await storage.get("t1", key);
    expect(await storage.get("t2", key)).toBeNull();
    expect(stored?.bytes).toEqual(csv);
    expect(stored?.meta.tenantId).toBe("t1");
    expect(key).not.toContain("Nguyễn");
  });

  it("refuses roles that may not import, and other branches, without storing anything", async () => {
    for (const role of ["teacher", "hr", "accountant"] as const) {
      await expect(upload(ctx(role))).rejects.toMatchObject({ permission: "import.write", reason: "role" });
    }
    await expect(upload(ctx("sales"), "b2")).rejects.toMatchObject({
      permission: "import.write",
      reason: "branch",
      branchId: "b2",
      entity: { type: "import_job" },
    });
    await expect(upload(ctx("sales"), "b2")).rejects.toBeInstanceOf(ForbiddenError);
    expect(await storage.get("t1", "tenants/t1/branches/b1/imports/job-1")).toBeNull();
  });

  it("reports unreadable files", async () => {
    expect(await upload(ctx(), "b1", strToU8(""))).toEqual({ ok: false, status: 400, error: "empty" });
  });
});

describe("saveImportMapping", () => {
  it("blocks saving while a required field is unmapped", async () => {
    const r = await upload(ctx());
    if (!r.ok) throw new Error("expected ok");
    expect(await saveImportMapping(deps, ctx(), { jobId: r.jobId, mapping: ["studentFullName", null, null] })).toEqual({
      ok: false,
      status: 422,
      problem: { code: "missingRequired", fields: ["parentPhone"] },
    });
  });

  it("offers a saved mapping for the same headers in the same branch only", async () => {
    const first = await upload(ctx());
    if (!first.ok) throw new Error("expected ok");
    const custom = ["studentFullName", "parentPhone", null];
    expect(await saveImportMapping(deps, ctx(), { jobId: first.jobId, mapping: custom })).toEqual({ ok: true });

    const again = await upload(ctx(), "b1", strToU8("HỌ VÀ TÊN,sdt phu huynh,ghi chu\n"));
    expect(again.ok && again.mappingSource).toBe("saved");
    expect(again.ok && again.mapping).toEqual(custom);

    const otherBranch = await upload(ctx("owner", "t1", ["b1", "b2"]), "b2");
    expect(otherBranch.ok && otherBranch.mappingSource).toBe("suggested");

    const otherTenant = await upload(ctx("sales", "t2"));
    expect(otherTenant.ok && otherTenant.mappingSource).toBe("suggested");
  });

  it("does not let another tenant or a refused role save onto a job", async () => {
    const r = await upload(ctx());
    if (!r.ok) throw new Error("expected ok");
    const mapping = ["studentFullName", "parentPhone", null];
    expect(await saveImportMapping(deps, ctx("sales", "t2"), { jobId: r.jobId, mapping })).toEqual({ ok: false, status: 404 });
    await expect(saveImportMapping(deps, ctx("teacher"), { jobId: r.jobId, mapping })).rejects.toMatchObject({
      reason: "role",
      entity: { type: "import_job", id: r.jobId },
    });
    await expect(saveImportMapping(deps, ctx("sales", "t1", ["b2"]), { jobId: r.jobId, mapping })).rejects.toMatchObject({
      reason: "branch",
      branchId: "b1",
    });
  });

  it("stores the mapping on the job itself", async () => {
    const r = await upload(ctx());
    if (!r.ok) throw new Error("expected ok");
    const mapping = ["studentFullName", "parentPhone", null];
    await saveImportMapping(deps, ctx(), { jobId: r.jobId, mapping });
    expect((await deps.repo.getJob("t1", r.jobId))?.mapping).toEqual(mapping);
  });
});
