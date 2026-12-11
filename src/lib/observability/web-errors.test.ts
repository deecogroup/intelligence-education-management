import { afterEach, describe, expect, it, vi } from "vitest";

const resolveSite = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tenancy/site", () => ({ resolveSite }));

import { onRequestError } from "@/instrumentation";

const TENANT = "3f2b8c1e-1a2b-4c3d-8e9f-0123456789ab";

describe("onRequestError", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    resolveSite.mockReset();
  });

  it("writes one scrubbed JSON line with the tenant id, route and request id", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    resolveSite.mockResolvedValue({ kind: "tenant", tenant: { tenantId: TENANT } });
    const out = vi.spyOn(console, "error").mockImplementation(() => {});
    await onRequestError(
      new Error("bad value 'Nguyen Van A' phone 0901234567"),
      { path: "/staff/students?phone=0901234567", method: "POST", headers: { host: "demo.localhost:3000", "x-request-id": "req-7", cookie: "session=secret" } },
      { routePath: "/staff/students", routeType: "action" },
    );
    expect(out).toHaveBeenCalledOnce();
    const line = out.mock.calls[0][0] as string;
    expect(JSON.parse(line)).toMatchObject({ tenantId: TENANT, route: "/staff/students", requestId: "req-7", routeType: "action", source: "web" });
    for (const secret of ["Nguyen", "0901234567", "session=secret", "demo.localhost"]) expect(line).not.toContain(secret);
  });

  it("still reports when the tenant lookup fails", async () => {
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    resolveSite.mockRejectedValue(new Error("db down"));
    const out = vi.spyOn(console, "error").mockImplementation(() => {});
    await onRequestError(new Error("x"), { path: "/a", method: "GET", headers: { host: "x" } }, { routePath: "/a", routeType: "render" });
    expect(JSON.parse(out.mock.calls[0][0] as string).tenantId).toBeUndefined();
  });

  it("does nothing in the edge runtime", async () => {
    vi.stubEnv("NEXT_RUNTIME", "edge");
    const out = vi.spyOn(console, "error").mockImplementation(() => {});
    await onRequestError(new Error("x"), { path: "/a", method: "GET", headers: {} }, { routePath: "/a", routeType: "render" });
    expect(out).not.toHaveBeenCalled();
  });
});
