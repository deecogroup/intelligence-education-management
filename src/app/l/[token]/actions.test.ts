import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  redeem: vi.fn(),
  requestCodeStep: vi.fn(),
  verifyCodeStep: vi.fn(),
  setPortalCookie: vi.fn(),
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));
vi.mock("@/lib/audit", () => ({
  auditRequestFromHeaders: () => ({ ip: null, userAgent: null }),
}));
vi.mock("@/lib/auth/portal/link", () => ({ redeemPortalLink: m.redeem }));
vi.mock("@/lib/auth/portal/cookie", () => ({
  readPortalCookie: async () => null,
  setPortalCookie: m.setPortalCookie,
}));
vi.mock("@/lib/auth/portal/sign-in-steps", () => ({
  requestCodeStep: m.requestCodeStep,
  verifyCodeStep: m.verifyCodeStep,
}));
vi.mock("@/lib/tenancy/current", () => ({
  getCurrentSite: async () => ({
    kind: "tenant",
    tenant: { tenantId: "t1", name: "Trung tâm Mẫu" },
  }),
}));

import { portalLinkStep } from "./actions";

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};
const used = {
  outcome: "used",
  targetPath: "/portal/learning",
  phoneMasked: "*******123",
  phone: "0900000123",
};

beforeEach(() => vi.resetAllMocks());

describe("portalLinkStep state mapping", () => {
  it("refuses a bad form", async () => {
    expect(await portalLinkStep(undefined, form({ intent: "nope", token: "x" }))).toEqual({
      step: "refused",
      error: "not_found",
    });
    expect(await portalLinkStep(undefined, form({ intent: "continue" }))).toEqual({
      step: "refused",
      error: "not_found",
    });
  });

  it.each([
    ["not_found", { outcome: "not_found" }, { step: "refused", error: "not_found" }],
    ["rate_limited", { outcome: "rate_limited" }, { step: "refused", error: "rate_limited" }],
    ["unavailable", { outcome: "unavailable" }, { step: "refused", error: "unavailable" }],
    [
      "refused",
      { outcome: "refused", reason: "account_disabled" },
      {
        step: "sign_in",
        masked: null,
        phase: "send",
        notice: "cannot_sign_in",
      },
    ],
    [
      "used without phone",
      { ...used, phone: null, phoneMasked: null },
      { step: "sign_in", masked: null, phase: "send", notice: "used" },
    ],
    ["used, continue", used, { step: "sign_in", masked: "*******123", phase: "send", notice: "used" }],
    [
      "expired, continue",
      { ...used, outcome: "expired" },
      {
        step: "sign_in",
        masked: "*******123",
        phase: "send",
        notice: "expired",
      },
    ],
  ])("%s", async (_n, result, expected) => {
    m.redeem.mockResolvedValue(result);
    expect(await portalLinkStep(undefined, form({ intent: "continue", token: "x" }))).toEqual(expected);
  });

  it("signed_in sets the cookie and redirects to the target", async () => {
    m.redeem.mockResolvedValue({
      outcome: "signed_in",
      token: "s",
      expiresAt: new Date(),
      targetPath: "/portal/learning",
    });
    await expect(portalLinkStep(undefined, form({ intent: "continue", token: "x" }))).rejects.toThrow(
      "REDIRECT /portal/learning",
    );
    expect(m.setPortalCookie).toHaveBeenCalled();
  });

  it("keeps the target's query string through the redirect", async () => {
    const target = "/portal/learning/3f2a-1c4e?child=9b1d-77aa";
    m.redeem.mockResolvedValue({ outcome: "signed_in", token: "s", expiresAt: new Date(), targetPath: target });
    await expect(portalLinkStep(undefined, form({ intent: "continue", token: "x" }))).rejects.toThrow(
      `REDIRECT ${target}`,
    );
  });

  describe("request intent on a used link", () => {
    const post = () => portalLinkStep(undefined, form({ intent: "request", token: "x", resend: "1" }));
    beforeEach(() => m.redeem.mockResolvedValue(used));

    it("moves to the code phase", async () => {
      m.requestCodeStep.mockResolvedValue({
        step: "code",
        phone: "0900000123",
        resent: true,
      });
      expect(await post()).toEqual({
        step: "sign_in",
        masked: "*******123",
        phase: "code",
        resent: true,
      });
    });

    it("passes the resend rate limit through", async () => {
      m.requestCodeStep.mockResolvedValue({
        step: "code",
        phone: "0900000123",
        error: "rate_limited",
      });
      expect(await post()).toEqual({
        step: "sign_in",
        masked: "*******123",
        phase: "code",
        resent: undefined,
        error: "rate_limited",
      });
    });

    it("maps a limited first request to rate_limited and other failures to unavailable", async () => {
      m.requestCodeStep.mockResolvedValue({
        step: "phone",
        error: "rate_limited",
      });
      expect(await post()).toEqual({
        step: "sign_in",
        masked: "*******123",
        phase: "send",
        error: "rate_limited",
      });
      m.requestCodeStep.mockResolvedValue({
        step: "phone",
        error: "unavailable",
      });
      expect(await post()).toEqual({
        step: "sign_in",
        masked: "*******123",
        phase: "send",
        error: "unavailable",
      });
    });
  });

  it("verify intent keeps the code phase and its error", async () => {
    m.redeem.mockResolvedValue(used);
    m.verifyCodeStep.mockResolvedValue({
      step: "code",
      phone: "0900000123",
      error: "invalid_code",
    });
    expect(await portalLinkStep(undefined, form({ intent: "verify", token: "x", code: "12 34" }))).toEqual({
      step: "sign_in",
      masked: "*******123",
      phase: "code",
      error: "invalid_code",
    });
    expect(m.verifyCodeStep).toHaveBeenCalledWith(expect.objectContaining({ code: "1234", phone: "0900000123" }));
  });
});
