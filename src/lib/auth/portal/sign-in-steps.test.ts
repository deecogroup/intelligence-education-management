import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A failing query must not leak its parameters: the error of a failed query holds the full phone
// or the session-token hash, and Next logs an uncaught Server Action error (ADR 0010 section 4).
const PHONE = "0900000123";
const HASH = "a".repeat(64);
const PREVIOUS = "t".repeat(43);

const m = vi.hoisted(() => ({
  requestPortalCode: vi.fn(),
  verifyPortalCode: vi.fn(),
  deletePortalSession: vi.fn(),
  withTenant: vi.fn(),
  cause: undefined as unknown,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: () => {
    throw new Error("NEXT_REDIRECT");
  },
}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/db", () => ({ anonymousContext: (t: string) => ({ t }), withTenant: m.withTenant }));
vi.mock("@/lib/audit", () => ({ audit: vi.fn(), auditRequestFromHeaders: () => ({ ip: null, userAgent: null }) }));
vi.mock("@/lib/messaging/one-time-code", () => ({ sendOneTimeCode: vi.fn() }));
vi.mock("@/lib/tenancy/current", () => ({
  getCurrentSite: async () => ({ kind: "tenant", tenant: { tenantId: "t1", name: "Center" } }),
}));
vi.mock("../token", () => ({ isWellFormedToken: () => true }));
vi.mock("./cookie", () => ({
  readPortalCookie: async () => PREVIOUS,
  setPortalCookie: vi.fn(),
  clearPortalCookie: vi.fn(),
}));
vi.mock("./service", () => ({
  requestPortalCode: m.requestPortalCode,
  verifyPortalCode: m.verifyPortalCode,
  deletePortalSession: m.deletePortalSession,
}));

import { portalSignOut } from "./actions";
import { requestCodeStep, verifyCodeStep } from "./sign-in-steps";

const request = { ip: "203.0.113.9", userAgent: "t" };
let logs: unknown[][];

function leaky() {
  return new Error(`Failed query: select ... params: ${PHONE},${HASH}`, {
    cause: new Error(`connection lost near ${PHONE} ${HASH}`),
  });
}

function expectNoLeak() {
  expect(logs.length).toBeGreaterThan(0);
  const logged = JSON.stringify(logs, (_k, v) => (v instanceof Error ? { m: v.message, c: v.cause } : v));
  expect(logged).not.toContain(PHONE);
  expect(logged).not.toContain(HASH);
}

beforeEach(() => {
  logs = [];
  for (const method of ["error", "warn", "log", "info"] as const) {
    vi.spyOn(console, method).mockImplementation((...args) => void logs.push(args));
  }
  m.withTenant.mockRejectedValue(leaky());
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe("portal sign-in steps when a query fails", () => {
  it("requestCodeStep answers unavailable and logs no phone", async () => {
    m.requestPortalCode.mockRejectedValue(leaky());
    const result = await requestCodeStep({ tenantId: "t1", centerName: "C", phone: PHONE, resend: false, request });
    expect(result).toEqual({ step: "phone", error: "unavailable", phone: PHONE });
    expectNoLeak();
  });

  it("verifyCodeStep answers unavailable and logs no phone", async () => {
    m.verifyPortalCode.mockRejectedValue(leaky());
    const result = await verifyCodeStep({ tenantId: "t1", phone: PHONE, code: "123456", request });
    expect(result).toEqual({ step: "code", phone: PHONE, error: "unavailable" });
    expectNoLeak();
  });

  it("verifyCodeStep answers unavailable when ending the previous session fails, without the hash", async () => {
    m.verifyPortalCode.mockResolvedValue({ ok: true, token: "x", expiresAt: new Date() });
    const result = await verifyCodeStep({ tenantId: "t1", phone: PHONE, code: "123456", request });
    expect(result).toEqual({ step: "code", phone: PHONE, error: "unavailable" });
    expectNoLeak();
  });

  it("verifyCodeStep still redirects on success (the redirect is not swallowed)", async () => {
    m.verifyPortalCode.mockResolvedValue({ ok: true, token: "x", expiresAt: new Date() });
    m.withTenant.mockResolvedValue(undefined);
    await expect(verifyCodeStep({ tenantId: "t1", phone: PHONE, code: "123456", request })).rejects.toThrow(
      "NEXT_REDIRECT",
    );
  });

  it("portalSignOut logs no hash and still signs out", async () => {
    await expect(portalSignOut()).rejects.toThrow("NEXT_REDIRECT");
    expectNoLeak();
  });
});
