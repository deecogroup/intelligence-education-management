import { describe, expect, it } from "vitest";
import vi from "../../messages/vi.json";
import { ERROR_CODES, ERROR_STATUS, errorResponse } from "./errors";

const lookup = (path: string): unknown =>
  path.split(".").reduce<unknown>((o, k) => (o && typeof o === "object" ? (o as Record<string, unknown>)[k] : undefined), vi);

describe("error catalogue", () => {
  it.each(ERROR_CODES)("%s has a Vietnamese message", (code) => {
    expect(typeof lookup(`errors.${code}`)).toBe("string");
  });

  it("route errors use the 0007 shape and status", async () => {
    const res = errorResponse("auth.forbidden");
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: { code: "auth.forbidden" } });
    expect(ERROR_STATUS["auth.unauthenticated"]).toBe(401);
  });
});
