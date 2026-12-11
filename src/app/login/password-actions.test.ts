import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ redeem: vi.fn(), accept: vi.fn() }));
vi.mock("next/headers", () => ({ headers: async () => new Headers({ origin: "http://mau-a.localhost:3000", host: "mau-a.localhost:3000" }) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));
vi.mock("@/lib/audit", () => ({ auditRequestFromHeaders: () => ({ ip: null, userAgent: null }) }));
vi.mock("@/lib/auth/origin", () => ({ isSameOriginRequest: () => true }));
vi.mock("@/lib/auth/password-reset/service", () => ({ redeemPasswordReset: m.redeem }));
vi.mock("@/lib/auth/staff-invitation/service", () => ({ acceptInvitation: m.accept }));
vi.mock("@/lib/tenancy/current", () => ({
  getCurrentSite: async () => ({ kind: "tenant", tenant: { tenantId: "t1", name: "Trung tâm Mẫu" } }),
}));

import { PASSWORD_MAX_LENGTH } from "@/lib/auth/config";
import { acceptInvitationAction } from "./invite/[token]/actions";
import { resetPasswordAction } from "./reset/[token]/actions";

const TOKEN = "a".repeat(43);
const form = (password: string, confirm = password) => {
  const f = new FormData();
  f.set("token", TOKEN);
  f.set("password", password);
  f.set("confirm", confirm);
  return f;
};

beforeEach(() => vi.resetAllMocks());

describe.each([
  ["reset", resetPasswordAction, m.redeem],
  ["invitation", acceptInvitationAction, m.accept],
] as const)("%s action: over-long password (#361 AC4)", (_name, action, service) => {
  it("answers too_long for input far beyond the limit without calling the service", async () => {
    expect(await action(undefined, form("x".repeat(PASSWORD_MAX_LENGTH * 4 + 1)))).toEqual({ error: "too_long" });
    expect(service).not.toHaveBeenCalled();
  });

  it("maps the service's too_long and too_short to their own codes", async () => {
    service.mockResolvedValueOnce({ outcome: "too_long" });
    expect(await action(undefined, form("x".repeat(PASSWORD_MAX_LENGTH + 1)))).toEqual({ error: "too_long" });
    service.mockResolvedValueOnce({ outcome: "too_short" });
    expect(await action(undefined, form("ngan"))).toEqual({ error: "too_short" });
  });
});
