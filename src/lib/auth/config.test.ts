import { describe, expect, it } from "vitest";
import {
  DEV_SESSION_COOKIE,
  isProtectedPath,
  SESSION_ABSOLUTE_MS,
  SESSION_COOKIE,
  SESSION_EXTEND_INTERVAL_MS,
  SESSION_IDLE_MS,
  sessionCookieOptions,
} from "./config";

const DAY = 24 * 60 * 60 * 1000;

describe("session cookie (0004 §2)", () => {
  it("is __Host-iem_session: HttpOnly, Secure, SameSite=Lax, Path=/, no Domain", () => {
    const o = sessionCookieOptions(false);
    expect(o).toEqual({ name: "__Host-iem_session", httpOnly: true, secure: true, sameSite: "lax", path: "/" });
    expect(o).not.toHaveProperty("domain");
    expect(o.name).toBe(SESSION_COOKIE);
  });

  it("drops the prefix and Secure only in the development mode", () => {
    const o = sessionCookieOptions(true);
    expect(o).toEqual({ name: "iem_session", httpOnly: true, secure: false, sameSite: "lax", path: "/" });
    expect(o.name).toBe(DEV_SESSION_COOKIE);
  });

  it("uses 14 days idle, 30 days absolute, extended at most hourly", () => {
    expect(SESSION_IDLE_MS).toBe(14 * DAY);
    expect(SESSION_ABSOLUTE_MS).toBe(30 * DAY);
    expect(SESSION_EXTEND_INTERVAL_MS).toBe(60 * 60 * 1000);
  });
});

describe("isProtectedPath", () => {
  it.each(["/staff", "/staff/", "/staff/students/import", "/teacher", "/teacher/me", "/portal", "/portal/x"])(
    "protects %s",
    (p) => expect(isProtectedPath(p)).toBe(true),
  );
  it.each(["/", "/login", "/staffroom", "/teachers", "/portals", "/api/import/files", "/api/health", "/__not-found"])(
    "does not protect %s",
    (p) => expect(isProtectedPath(p)).toBe(false),
  );
});
