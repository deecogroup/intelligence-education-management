// Zalo linking actions (#137): the flag, then permission `zalo_links` on the child's branch, before any wrapper
// (the wrappers check neither). The permission map is real; database and session are mocked.
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  flag: "on" as "on" | "off",
  deploy: "test",
  account: "fake-oa" as string | null,
  role: "owner",
  branch: "b1" as string | null,
  calls: [] as string[],
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({ env: () => ({ FEATURE_ZALO_LINKING: m.flag, DEPLOY_ENV: m.deploy, APP_ROOT_DOMAIN: "example.com" }) }));
vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/audit", () => ({ auditRequestFromHeaders: () => ({ ip: null, userAgent: null }) }));
vi.mock("@/lib/auth", () => ({
  requireStaff: async () => ({ ctx: { tenantId: "t1" }, tenantId: "t1", userId: "u1", role: m.role, branchIds: ["b1"] }),
}));
vi.mock("@/lib/permissions", async () => {
  const map = await import("@/lib/permissions/map");
  return {
    authorize: map.authorize,
    handleStaffAction: async (fn: () => Promise<unknown>) => {
      try {
        return await fn();
      } catch (e) {
        if (map.isForbiddenError(e)) return { ok: false, error: { code: "auth.forbidden" } };
        throw e;
      }
    },
  };
});
vi.mock("@/db", () => ({
  withSystemActor: (_tenant: unknown, fn: (tx: unknown) => Promise<unknown>) => fn({}),
  withTenant: (_ctx: unknown, fn: (tx: unknown) => Promise<unknown>) =>
    fn({ execute: async () => (m.branch === null ? [] : [{ branch_id: m.branch }]) }),
}));
vi.mock("@/lib/messaging/queue/portal-link", () => ({ readPortalOrigin: async () => "https://mau.example.com" }));
vi.mock("@/lib/tenancy/today", () => ({ tenantToday: async () => ({ today: "2026-12-30", timeZone: "Asia/Ho_Chi_Minh" }) }));
vi.mock("@/lib/messaging/zalo-link/links", () => ({
  createStaffLinkCode: async () => {
    m.calls.push("create");
    return { ok: true, data: { codeId: "c1", code: "LK-DEMA-DEMA-DEMA", expiresAt: new Date("2026-12-31T03:00:00Z") } };
  },
  getZaloAccountId: async () => m.account,
  getLinkCodeState: async () => {
    m.calls.push("state");
    return null;
  },
  removeZaloLinks: async () => {
    m.calls.push("remove");
    return { ok: true, data: { removed: 1 } };
  },
}));

import { createZaloLinkCodeAction, getZaloLinkCodeStateAction, removeZaloLinkAction } from "./zalo-actions";

const studentId = "a1000000-0000-4000-8000-000000000001";
const id = "a2000000-0000-4000-8000-000000000002";
const all = () =>
  Promise.all([
    createZaloLinkCodeAction({ studentId, guardianId: id }),
    getZaloLinkCodeStateAction({ studentId, codeId: id }),
    removeZaloLinkAction({ studentId, guardianId: id }),
  ]);

beforeEach(() => {
  Object.assign(m, { flag: "on", deploy: "test", account: "fake-oa", role: "owner", branch: "b1", calls: [] });
});

describe("Zalo linking actions", () => {
  it("answer not_found with the flag off, without calling a wrapper", async () => {
    m.flag = "off";
    for (const r of await all()) expect(r).toEqual({ ok: false, error: { code: "not_found" } });
    expect(m.calls).toEqual([]);
  });

  it.each(["hr", "teacher", "accountant"])("refuse %s", async (role) => {
    m.role = role;
    for (const r of await all()) expect(r).toEqual({ ok: false, error: { code: "auth.forbidden" } });
    m.branch = null;
    for (const r of await all()) expect(r).toEqual({ ok: false, error: { code: "auth.forbidden" } });
    expect(m.calls).toEqual([]);
  });

  it.each(["branch_manager", "sales"])("refuse %s for a child of another branch", async (role) => {
    m.role = role;
    m.branch = "b2";
    for (const r of await all()) expect(r).toEqual({ ok: false, error: { code: "auth.forbidden" } });
    expect(m.calls).toEqual([]);
  });

  it.each(["owner", "branch_manager", "sales"])("let %s make a code, ask its state and remove the link", async (role) => {
    m.role = role;
    const [made, state, removed] = await all();
    expect(made).toMatchObject({
      ok: true,
      data: { codeId: "c1", url: "https://mau.example.com/zalo#LK-DEMA-DEMA-DEMA", validUntil: "31/12/2026 10:00" },
    });
    expect(state).toEqual({ ok: true, data: { state: "expired" } });
    // No number of links leaves the server.
    expect(removed).toEqual({ ok: true, data: null });
  });

  it("make no code in production while no Official Account is connected", async () => {
    Object.assign(m, { deploy: "production", account: null });
    expect(await createZaloLinkCodeAction({ studentId, guardianId: id })).toEqual({ ok: false, error: { code: "zalo_links.account_not_connected" } });
    expect(m.calls).toEqual([]);
    // Who may not link a parent is told so, not whether the center is connected.
    m.role = "teacher";
    expect(await createZaloLinkCodeAction({ studentId, guardianId: id })).toEqual({ ok: false, error: { code: "auth.forbidden" } });
    Object.assign(m, { role: "owner", account: "fake-oa" });
    expect(await createZaloLinkCodeAction({ studentId, guardianId: id })).toMatchObject({ ok: true });
  });

  it("answer not_found for a child the caller cannot see, and refuse bad input", async () => {
    m.branch = null;
    for (const r of await all()) expect(r).toEqual({ ok: false, error: { code: "not_found" } });
    expect(await createZaloLinkCodeAction({ studentId: "x", guardianId: id })).toEqual({ ok: false, error: { code: "validation.invalid" } });
    expect(m.calls).toEqual([]);
  });
});
