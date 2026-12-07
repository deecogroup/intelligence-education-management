import { readdirSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Issue #70 / ADR 0007: the import routes never answer with an empty body. With the feature
// flag off every method answers `not_found` (404); an upload without a valid Content-Length
// answers `import.length_required` (411). Routes are discovered, so a new one is covered.

const flag = vi.hoisted(() => ({ on: false }));
vi.mock("@/features/import/runtime", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/import/runtime")>()),
  importWizardEnabled: () => flag.on,
}));
const OWNER = vi.hoisted(() => {
  const ctx = {
    tenantId: "00000000-0000-4000-8000-000000000001",
    userId: "00000000-0000-4000-8000-000000000002",
    role: "owner" as const,
    branchIds: ["00000000-0000-4000-8000-000000000003"],
    actorType: "user" as const,
  };
  return { ...ctx, ctx, fullName: "Chủ Mẫu", expiresAt: new Date(Date.now() + 3_600_000) };
});
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  requireStaffRoute: async () => OWNER,
  isSameOriginRequest: () => true,
}));

const API = path.join(__dirname);
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
const JOB = "00000000-0000-4000-8000-0000000000aa";

function routeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? routeFiles(path.join(dir, e.name)) : e.name === "route.ts" ? [path.join(dir, e.name)] : [],
  );
}

const files = routeFiles(API);
const params = Promise.resolve({ jobId: JOB, rowNumber: "2" });

beforeEach(() => {
  flag.on = false;
});

describe("import routes with the feature flag off", () => {
  it("finds the import routes", () => {
    expect(files.length).toBeGreaterThanOrEqual(8);
  });

  for (const file of files) {
    const name = path.relative(API, file);
    it(`${name}: every method answers 404 not_found in the 0007 shape`, async () => {
      const mod = (await import(file)) as Record<string, unknown>;
      const handlers = METHODS.filter((m) => typeof mod[m] === "function");
      expect(handlers.length, name).toBeGreaterThan(0);
      for (const m of handlers) {
        const handler = mod[m] as (req: Request, ctx: { params: typeof params }) => Promise<Response>;
        const res = await handler(new Request(`https://mau-a.example/api/import/${name}`, { method: m }), { params });
        expect(res.status, `${m} ${name}`).toBe(404);
        expect(await res.json()).toEqual({ error: { code: "not_found" } });
      }
    });
  }
});

describe("upload without a valid Content-Length", () => {
  it.each([
    ["missing", null],
    ["not a number", "abc"],
    ["negative", "-1"],
  ])("%s answers 411 import.length_required in the 0007 shape", async (_name, length) => {
    flag.on = true;
    const { POST } = await import("./files/route");
    const headers = new Headers({ "content-type": "multipart/form-data; boundary=x" });
    if (length !== null) headers.set("content-length", length);
    const res = await POST(new Request("https://mau-a.example/api/import/files", { method: "POST", headers }));
    expect(res.status).toBe(411);
    expect(await res.json()).toEqual({ error: { code: "import.length_required" } });
  });
});
