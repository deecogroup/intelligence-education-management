import { describe, expect, it } from "vitest";
import { contextSettings } from "./context";

const T = "00000000-0000-4000-8000-00000000a000";
const U = "00000000-0000-4000-8000-00000000a101";
const B1 = "00000000-0000-4000-8000-00000000a011";
const B2 = "00000000-0000-4000-8000-00000000a012";

describe("contextSettings", () => {
  it("maps a signed-in context to transaction settings", () => {
    expect(
      contextSettings({ tenantId: T, userId: U, role: "teacher", branchIds: [B1, B2, B1] }),
    ).toEqual({
      "app.tenant_id": T,
      "app.user_id": U,
      "app.role": "teacher",
      "app.branch_ids": `${B1},${B2}`,
    });
  });

  it("allows a pre-sign-in context with empty user and role", () => {
    expect(contextSettings({ tenantId: T, userId: null, role: null, branchIds: [] })).toEqual({
      "app.tenant_id": T,
      "app.user_id": "",
      "app.role": "",
      "app.branch_ids": "",
    });
  });

  it("rejects a missing or malformed tenant id", () => {
    expect(() =>
      contextSettings({ tenantId: "", userId: null, role: null, branchIds: [] }),
    ).toThrow();
    expect(() =>
      contextSettings({ tenantId: "x' or 1=1", userId: null, role: null, branchIds: [] }),
    ).toThrow();
  });

  it("rejects malformed branch ids so the setting cannot be injected", () => {
    expect(() =>
      contextSettings({ tenantId: T, userId: U, role: "sales", branchIds: [`${B1},${B2}`] }),
    ).toThrow();
  });

  it("rejects a user without a role and an unknown role", () => {
    expect(() => contextSettings({ tenantId: T, userId: U, role: null, branchIds: [] })).toThrow();
    expect(() =>
      contextSettings({
        tenantId: T,
        userId: U,
        role: "parent" as unknown as "owner",
        branchIds: [],
      }),
    ).toThrow();
  });
});
