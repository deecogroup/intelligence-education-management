// A staff write that hits the merged-record refusal (0159) is a 409 answer, not a 500 (#529).
import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/audit", () => ({ auditRequestFromHeaders: () => ({ ip: null, userAgent: null }) }));
vi.mock("@/lib/auth", () => ({ UnauthenticatedError: class extends Error {} }));
vi.mock("@/lib/observability/metrics", () => ({ metrics: () => ({ observeRequest: () => undefined }) }));
vi.mock("@/lib/observability/routes", () => ({ routePattern: (p: string) => p }));
vi.mock("./deny", () => ({ forbiddenResponse: async () => new Response(null, { status: 403 }), forbiddenResult: async () => ({ ok: false, error: { code: "auth.forbidden" } }) }));

import { handleStaffAction, handleStaffRoute } from "./entry";

const refusal = Object.assign(new Error("Failed query"), { cause: { code: "23514", constraint_name: "guardian_merged_target" } });

describe("merged-record refusal at the staff entry points", () => {
  it("Server Action: returns the record_merge.record_merged Result", async () => {
    expect(await handleStaffAction(async () => { throw refusal; })).toEqual({ ok: false, error: { code: "record_merge.record_merged" } });
  });
  it("Route Handler: answers 409 with the code", async () => {
    const res = await handleStaffRoute(new Request("http://x/api/y"), async () => { throw refusal; });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: { code: "record_merge.record_merged" } });
  });
  it("other errors are still rethrown", async () => {
    await expect(handleStaffAction(async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    await expect(handleStaffRoute(new Request("http://x/api/y"), async () => { throw new Error("boom"); })).rejects.toThrow("boom");
  });
});
