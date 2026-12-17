import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DirectoryFileStorage, MemoryFileStorage, type FileStorage } from "./index";

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "iem-storage-"));
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const meta = (tenantId: string) => ({ tenantId, branchId: "b1", contentType: "text/csv", byteLength: 3 });
const bytes = new Uint8Array([1, 2, 3]);

describe.each([
  ["memory", () => new MemoryFileStorage()],
  ["directory", () => new DirectoryFileStorage(dir)],
] as const)("%s storage", (_, make: () => FileStorage) => {
  it("returns a stored object to its own tenant only", async () => {
    const s = make();
    await s.put("tenants/t1/branches/b1/imports/j1", bytes, meta("t1"));
    expect(await s.get("t1", "tenants/t1/branches/b1/imports/j1")).toEqual({ bytes, meta: meta("t1") });
    expect(await s.get("t2", "tenants/t1/branches/b1/imports/j1")).toBeNull();
    expect(await s.get("t1", "tenants/t1/branches/b1/imports/missing")).toBeNull();
  });

  it("deletes an object of its own tenant, idempotently, and never another tenant's (#181)", async () => {
    const s = make();
    const key = "tenants/t1/exports/e1";
    await s.put(key, bytes, meta("t1"));
    await s.delete("t2", key);
    expect(await s.get("t1", key), "another tenant cannot delete it").not.toBeNull();
    await s.delete("t1", key);
    expect(await s.get("t1", key)).toBeNull();
    await s.delete("t1", key);
    await s.delete("t1", "tenants/t1/exports/never-stored");
    await expect(s.delete("t1", "tenants/t1/../t2/x")).resolves.toBeUndefined();
  });

  it("refuses keys outside the tenant prefix or with path tricks", async () => {
    const s = make();
    for (const key of [
      "tenants/t2/branches/b1/imports/j1",
      "tenants/t1/../t2/x",
      "tenants/t1/./x",
      "/etc/passwd",
      "tenants/t1/Danh sách.xlsx",
      "tenants/t1",
    ]) {
      await expect(s.put(key, bytes, meta("t1"))).rejects.toThrow();
      expect(await s.get("t1", key)).toBeNull();
    }
  });
});

describe("directory storage", () => {
  it("writes owner-only files and leaves no temporary files", async () => {
    const s = new DirectoryFileStorage(dir);
    await s.put("tenants/t9/imports/j2", bytes, meta("t9"));
    const file = path.join(dir, "tenants", "t9", "imports", "j2");
    expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect((await readdir(path.dirname(file))).sort()).toEqual(["j2", "j2.meta.json"]);
  });

  it("needs an absolute root", () => {
    expect(() => new DirectoryFileStorage("relative/dir")).toThrow();
  });
});
