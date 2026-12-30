import { describe, expect, it } from "vitest";
import { ACTOR_TYPES, anonymousContext, contextSettings, requestContextSchema, type RequestContext } from "./context";
import { AUDIT_ACTOR_TYPES } from "./schema";

const T = "00000000-0000-4000-8000-00000000a000";
const U = "00000000-0000-4000-8000-00000000a101";
const B1 = "00000000-0000-4000-8000-00000000a011";
const B2 = "00000000-0000-4000-8000-00000000a012";

describe("contextSettings", () => {
  it("maps a signed-in context to transaction settings (actor type defaults to user)", () => {
    expect(
      contextSettings({ tenantId: T, userId: U, role: "teacher", branchIds: [B1, B2, B1] }),
    ).toEqual({
      "app.tenant_id": T,
      "app.actor_type": "user",
      "app.user_id": U,
      "app.role": "teacher",
      "app.branch_ids": `${B1},${B2}`,
    });
  });

  it("accepts a staff session object with extra fields and uses only the context fields", () => {
    const ctx = { actorType: "user" as const, tenantId: T, userId: U, role: "owner" as const, branchIds: [B1] };
    const session = { ...ctx, ctx, fullName: "Nguyễn Văn Mẫu", expiresAt: new Date() };
    expect(contextSettings(session)).toEqual({
      "app.tenant_id": T,
      "app.actor_type": "user",
      "app.user_id": U,
      "app.role": "owner",
      "app.branch_ids": B1,
    });
    expect(requestContextSchema.parse(session)).toEqual(ctx);
  });

  it("keeps the anonymous and system shapes strict (no extra identity fields)", () => {
    for (const bad of [
      { ...anonymousContext(T), platformAdminId: U },
      { actorType: "system", tenantId: T, userId: null, role: null, branchIds: [], fullName: "x" },
    ]) {
      expect(() => contextSettings(bad as unknown as RequestContext), JSON.stringify(bad)).toThrow();
    }
  });

  it("maps the anonymous (pre-sign-in) context, which has no branches", () => {
    expect(contextSettings(anonymousContext(T))).toEqual({
      "app.tenant_id": T,
      "app.actor_type": "anonymous",
      "app.user_id": "",
      "app.role": "",
      "app.branch_ids": "",
    });
    expect(() => contextSettings({ ...anonymousContext(T), branchIds: [B1] })).toThrow();
  });

  it("maps a system (job) context with every branch and no user", () => {
    expect(
      contextSettings({ actorType: "system", tenantId: T, userId: null, role: null, branchIds: [B1, B2] }),
    ).toEqual({
      "app.tenant_id": T,
      "app.actor_type": "system",
      "app.user_id": "",
      "app.role": "",
      "app.branch_ids": `${B1},${B2}`,
    });
  });

  it("refuses a context without a user that does not name its actor", () => {
    expect(() =>
      contextSettings({ tenantId: T, userId: null, role: null, branchIds: [] } as unknown as RequestContext),
    ).toThrow();
  });

  it("refuses a system or anonymous actor with a user or role, and a user actor without one", () => {
    for (const bad of [
      { actorType: "system", tenantId: T, userId: U, role: "owner", branchIds: [] },
      { actorType: "system", tenantId: T, userId: null, role: "owner", branchIds: [] },
      { actorType: "anonymous", tenantId: T, userId: U, role: null, branchIds: [] },
      { actorType: "user", tenantId: T, userId: null, role: null, branchIds: [] },
      { actorType: "admin", tenantId: T, userId: null, role: null, branchIds: [] },
    ]) {
      expect(() => contextSettings(bad as unknown as RequestContext), JSON.stringify(bad)).toThrow();
    }
  });

  it("represents a platform support view with its visit, view and session hash (ADR 0027 §11)", () => {
    const p: RequestContext = {
      actorType: "platform",
      tenantId: T,
      userId: null,
      role: null,
      branchIds: [],
      platformAdminId: U,
      supportAccessId: T,
      supportViewId: B1,
      adminSessionHash: "a".repeat(64),
    };
    expect(requestContextSchema.safeParse(p).success).toBe(true);
    expect(contextSettings(p)).toEqual({
      "app.tenant_id": T,
      "app.actor_type": "platform",
      "app.user_id": "",
      "app.role": "",
      "app.branch_ids": "",
      "app.platform_admin_id": U,
      "app.support_access_id": T,
      "app.support_view_id": B1,
      "app.admin_session_hash": "a".repeat(64),
    });
    for (const bad of [{ branchIds: [B1] }, { role: "owner" }, { supportViewId: undefined }, { adminSessionHash: "token" }]) {
      expect(requestContextSchema.safeParse({ ...p, ...bad }).success, JSON.stringify(bad)).toBe(false);
    }
  });

  it("rejects a missing or malformed tenant id", () => {
    expect(() => contextSettings(anonymousContext(""))).toThrow();
    expect(() => contextSettings(anonymousContext("x' or 1=1"))).toThrow();
  });

  it("rejects malformed branch ids so the setting cannot be injected", () => {
    expect(() =>
      contextSettings({ tenantId: T, userId: U, role: "sales", branchIds: [`${B1},${B2}`] }),
    ).toThrow();
  });

  it("rejects a user without a role and an unknown role", () => {
    expect(() =>
      contextSettings({ tenantId: T, userId: U, role: null, branchIds: [] } as unknown as RequestContext),
    ).toThrow();
    expect(() =>
      contextSettings({
        tenantId: T,
        userId: U,
        role: "parent" as unknown as "owner",
        branchIds: [],
      }),
    ).toThrow();
  });

  it("uses the same actor types as audit_log", () => {
    expect([...ACTOR_TYPES]).toEqual([...AUDIT_ACTOR_TYPES]);
  });
});
