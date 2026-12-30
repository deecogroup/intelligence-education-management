import { beforeEach, describe, expect, it, vi } from "vitest";

// Settings → support access actions: flag off is "not found"; anyone but the owner gets the audited refusal
// before the database is reached.
const h = vi.hoisted(() => ({ role: "owner", enabled: true, withTenant: vi.fn(async () => ({ ok: true, data: null })), audit: vi.fn() }));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/db", () => ({ withTenant: h.withTenant }));
vi.mock("@/lib/auth", () => ({
  UnauthenticatedError: class extends Error {},
  requireStaff: async () => ({ role: h.role, tenantId: "t", userId: "u", branchIds: ["b"], ctx: { tenantId: "t", userId: "u", role: h.role, branchIds: ["b"] } }),
}));
vi.mock("@/lib/permissions/deny", () => ({
  auditForbidden: h.audit,
  forbiddenResponse: vi.fn(),
  forbiddenResult: async (error: unknown) => {
    h.audit(error);
    return { ok: false, error: { code: "auth.forbidden" } };
  },
}));
vi.mock("./flag", () => ({ supportAccessEnabled: () => h.enabled }));

const { cancelSupportApprovalAction, decideSupportAccessAction, endSupportAccessAction } = await import("./actions");
const actions = [decideSupportAccessAction, cancelSupportApprovalAction, endSupportAccessAction];

describe("support access actions (owner)", () => {
  beforeEach(() => {
    h.role = "owner";
    h.enabled = true;
    h.withTenant.mockClear();
    h.audit.mockClear();
  });

  it("runs for the owner", async () => {
    for (const action of actions) expect(await action({})).toEqual({ ok: true, data: null });
    expect(h.withTenant).toHaveBeenCalledTimes(3);
  });

  it.each(["branch_manager", "accountant", "hr", "sales", "teacher"])("refuses the %s and audits it, without a database call", async (role) => {
    h.role = role;
    for (const action of actions) expect(await action({})).toMatchObject({ ok: false, error: { code: "auth.forbidden" } });
    expect(h.audit).toHaveBeenCalledTimes(3);
    expect(h.withTenant).not.toHaveBeenCalled();
  });

  it("is not found while the feature is off", async () => {
    h.enabled = false;
    for (const action of actions) expect(await action({})).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(h.withTenant).not.toHaveBeenCalled();
  });
});
