import { beforeEach, describe, expect, it, vi } from "vitest";

const SAME_ORIGIN = { origin: "http://mau-a.localhost:3000", host: "mau-a.localhost:3000" };
const m = vi.hoisted(() => ({ redeem: vi.fn(), accept: vi.fn(), request: vi.fn(), headers: {} as Record<string, string> }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(m.headers) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));
vi.mock("@/lib/audit", () => ({ auditRequestFromHeaders: () => ({ ip: null, userAgent: null }) }));
// The real origin check (not mocked): the refusal cases below must come from it.
vi.mock("@/lib/auth/password-reset/service", () => ({ redeemPasswordReset: m.redeem, requestPasswordReset: m.request }));
vi.mock("@/lib/auth/staff-invitation/service", () => ({ acceptInvitation: m.accept }));
vi.mock("@/lib/tenancy/current", () => ({
  getCurrentSite: async () => ({ kind: "tenant", tenant: { tenantId: "t1", name: "Trung tâm Mẫu" } }),
}));

import { PASSWORD_MAX_LENGTH } from "@/lib/auth/config";
import { requestPasswordResetAction } from "./forgot/actions";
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

beforeEach(() => {
  vi.resetAllMocks();
  m.headers = { ...SAME_ORIGIN };
});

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

describe.each([
  ["forgot", requestPasswordResetAction, m.request, (() => { const f = new FormData(); f.set("email", "a@example.test"); return f; })(), { step: "form", error: "invalid" }],
  ["reset", resetPasswordAction, m.redeem, form("mat-khau-hop-le-1"), { error: "unavailable" }],
  ["invitation", acceptInvitationAction, m.accept, form("mat-khau-hop-le-1"), { error: "unavailable" }],
] as const)("%s action: refuses a missing or foreign Origin (#437)", (_name, action, service, data, refusal) => {
  it.each([
    ["no Origin", { host: SAME_ORIGIN.host }],
    ["a foreign Origin", { host: SAME_ORIGIN.host, origin: "https://evil.example" }],
    ["a sibling center's Origin", { host: SAME_ORIGIN.host, origin: "http://mau-b.localhost:3000" }],
    ["Sec-Fetch-Site same-site", { ...SAME_ORIGIN, "sec-fetch-site": "same-site" }],
  ])("%s: refused without calling the service", async (_label, headers) => {
    m.headers = headers;
    expect(await (action as (p: undefined, f: FormData) => Promise<unknown>)(undefined, data)).toEqual(refusal);
    expect(service).not.toHaveBeenCalled();
  });
});
