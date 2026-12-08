import { afterEach, describe, expect, it, vi } from "vitest";
import { generatePortalLinkToken, hashPortalLinkToken } from "./link-contract";

// A failing query must not leak its parameters: the error of a failed query holds the token hash
// and the IP bucket, and Next logs an uncaught Server Action error (ADR 0010 §4).
const failing = vi.hoisted(() => ({ cause: undefined as unknown }));
vi.mock("@/db", async (orig) => ({
  ...(await orig<typeof import("@/db")>()),
  withTenant: async () => {
    throw failing.cause;
  },
}));

import { redeemPortalLink } from "./link";

afterEach(() => vi.restoreAllMocks());

describe("redeemPortalLink when the query fails", () => {
  it("answers unavailable and logs neither the token nor its hash", async () => {
    const token = generatePortalLinkToken();
    const hash = hashPortalLinkToken(token);
    const error = new Error(`Failed query: select ... params: ${hash},203.0.113.9/32`, {
      cause: new Error(`connection lost near ${hash}`),
    });
    failing.cause = error;
    const logs: unknown[][] = [];
    for (const method of ["error", "warn", "log", "info"] as const) {
      vi.spyOn(console, method).mockImplementation((...args) => void logs.push(args));
    }

    const result = await redeemPortalLink({
      tenantId: crypto.randomUUID(),
      linkToken: token,
      request: { ip: "203.0.113.9", userAgent: "t" },
    });

    expect(result).toEqual({ outcome: "unavailable" });
    expect(logs.length).toBeGreaterThan(0);
    const logged = JSON.stringify(logs, (_k, v) => (v instanceof Error ? { m: v.message, c: v.cause } : v));
    expect(logged).not.toContain(hash);
    expect(logged).not.toContain(token);
    expect(logged).not.toContain("203.0.113.9");
  });
});
