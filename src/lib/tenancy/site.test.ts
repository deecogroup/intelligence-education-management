// The support host exists only on an instance with both switches on (ADR 0027 §4, §9). With the flag off, `admin.<root>`
// resolves like any unknown host, so the proxy and requireAdminHost() answer "not found".
import { describe, expect, it, vi } from "vitest";
import { resolveSite } from "./site";

const flags = vi.hoisted(() => ({ FEATURE_SUPPORT_ACCESS: "off", ADMIN_HOST: "off" }));
vi.mock("@/lib/env", () => ({ env: () => ({ ...flags, APP_ROOT_DOMAIN: "example.com" }) }));
vi.mock("@/db", () => ({ resolveTenantBySubdomain: async () => null }));

describe("the support host and its switches", () => {
  it.each([
    ["off", "off", "not-found"],
    ["on", "off", "not-found"],
    ["off", "on", "not-found"],
    ["on", "on", "admin"],
  ])("flag %s, ADMIN_HOST %s: %s", async (flag, host, kind) => {
    Object.assign(flags, { FEATURE_SUPPORT_ACCESS: flag, ADMIN_HOST: host });
    expect(await resolveSite("admin.example.com")).toEqual({ kind });
  });
});
