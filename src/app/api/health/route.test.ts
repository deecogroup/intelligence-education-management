import { beforeEach, describe, expect, it, vi } from "vitest";

const connection = vi.fn(async () => undefined);
vi.mock("next/server", () => ({ connection }));

describe("GET /api/health", () => {
  beforeEach(() => connection.mockClear());

  it("opts out of prerendering and answers ok without caching", async () => {
    const { GET } = await import("./route");
    const res = await GET();
    expect(connection).toHaveBeenCalledTimes(1);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "ok" });
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});
