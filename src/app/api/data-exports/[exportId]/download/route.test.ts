import { beforeEach, describe, expect, it, vi } from "vitest";

// #181: how the download route answers (ADR 0018 §5): the owner gets the ZIP, every other role 403
// (audited), unknown ids 404, not ready or expired 409; every answer is `no-store`.

const state = vi.hoisted(() => ({
  role: "owner" as string,
  target: { kind: "ok", storageKey: "tenants/t/exports/e" } as { kind: string; storageKey?: string },
  stored: null as null | { bytes: Uint8Array; meta: { tenantId: string; contentType: string; byteLength: number } },
  denied: [] as unknown[],
  claimed: [] as unknown[],
  limited: false,
  counted: [] as unknown[],
}));

vi.mock("@/lib/auth/user-request-limit", async () => {
  const { errorResponse } = await import("@/lib/errors");
  return {
    limitUserRequest: async (_request: Request, _ctx: unknown, requestClass: string) => {
      state.counted.push(requestClass);
      return state.limited ? errorResponse("rate_limited") : null;
    },
  };
});
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  requireStaffRoute: async () => ({
    ctx: { tenantId: "t", userId: "u", role: state.role, branchIds: ["b"], actorType: "user" },
    tenantId: "t",
    userId: "u",
    role: state.role,
    branchIds: ["b"],
    actorType: "user",
  }),
}));
vi.mock("@/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/db")>()),
  withTenant: async (_ctx: unknown, fn: (tx: unknown) => Promise<unknown>) => fn({}),
}));
vi.mock("@/features/data-export/download", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/features/data-export/download")>()),
  claimDownload: async (...args: unknown[]) => {
    state.claimed.push(args);
    return state.target;
  },
}));
vi.mock("@/lib/tenancy/today", () => ({ tenantToday: async () => ({ today: "2026-12-16", timeZone: "Asia/Ho_Chi_Minh" }) }));
vi.mock("@/lib/storage", () => ({ fileStorage: () => ({ get: async () => state.stored }) }));
vi.mock("@/lib/audit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/audit")>()),
  auditPermissionDenied: async (...args: unknown[]) => {
    state.denied.push(args);
  },
}));

const ID = "00000000-0000-4000-8000-0000000000aa";
const get = async (id = ID) => {
  const { GET } = await import("./route");
  return GET(new Request("https://mau-a.example.test/api/data-exports/x/download", { headers: { host: "mau-a.example.test" } }), {
    params: Promise.resolve({ exportId: id }),
  } as never);
};

beforeEach(() => {
  state.role = "owner";
  state.target = { kind: "ok", storageKey: "tenants/t/exports/e" };
  state.stored = { bytes: new Uint8Array([80, 75, 3, 4]), meta: { tenantId: "t", contentType: "application/zip", byteLength: 4 } };
  state.denied = [];
  state.claimed = [];
  state.limited = false;
  state.counted = [];
});

describe("GET /api/data-exports/[exportId]/download", () => {
  it("the owner gets the ZIP as an attachment, never cached", async () => {
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/zip");
    expect(res.headers.get("content-disposition")).toBe('attachment; filename="du-lieu-mau-a-20261216.zip"');
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([80, 75, 3, 4]));
    expect(state.claimed).toHaveLength(1);
  });

  it.each(["branch_manager", "accountant", "hr", "sales", "teacher"])("%s: 403, audited, and the export is never looked up", async (role) => {
    state.role = role;
    const res = await get();
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: { code: "auth.forbidden" } });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(state.denied).toHaveLength(1);
    expect(state.claimed).toEqual([]);
    expect(state.counted).toEqual([]);
  });

  it("an id that is not a UUID is 404 without a lookup", async () => {
    const res = await get("not-a-uuid");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: { code: "not_found" } });
    expect(state.claimed).toEqual([]);
  });

  it.each([
    [{ kind: "not_found" }, 404, "not_found"],
    [{ kind: "not_ready" }, 409, "data_export.not_ready"],
    [{ kind: "expired" }, 409, "data_export.expired"],
  ])("%j answers %i %s", async (target, status, code) => {
    state.target = target;
    const res = await get();
    expect(res.status).toBe(status);
    expect(await res.json()).toEqual({ error: { code } });
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("a ready export whose file is gone is 404", async () => {
    state.stored = null;
    const res = await get();
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: { code: "not_found" } });
  });

  it("past the user's limit: 429 rate_limited, uncached, and the export is never looked up (#575)", async () => {
    state.limited = true;
    const res = await get();
    expect(res.status).toBe(429);
    expect(await res.json()).toEqual({ error: { code: "rate_limited" } });
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(state.claimed).toEqual([]);
    expect(state.counted).toEqual(["data_export"]);
  });
});
