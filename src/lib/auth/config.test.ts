import { describe, expect, it } from "vitest";
import {
  DEV_SESSION_COOKIE,
  isPortalPath,
  isProtectedPath,
  isStaffApiPath,
  isStaffPath,
  portalCookieOptions,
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

describe("portal paths and cookie (ADR 0010)", () => {
  it("uses its own __Host- cookie with the staff cookie's attributes", () => {
    expect(portalCookieOptions(false)).toEqual({ ...sessionCookieOptions(false), name: "__Host-iem_portal_session" });
    expect(portalCookieOptions(true)).toEqual({ ...sessionCookieOptions(true), name: "iem_portal_session" });
  });

  it.each(["/portal", "/portal/", "/portal/schedule"])("treats %s as a portal page", (p) => {
    expect(isPortalPath(p)).toBe(true);
    expect(isStaffPath(p)).toBe(false);
  });

  it.each(["/portal/sign-in", "/portal/sign-in/x", "/portals", "/staff"])("does not treat %s as a portal page", (p) =>
    expect(isPortalPath(p)).toBe(false),
  );

  it("leaves the portal sign-in page public", () => expect(isProtectedPath("/portal/sign-in")).toBe(false));
});

describe("isStaffApiPath", () => {
  it.each(["/api", "/api/import/files", "/api/healthz"])("treats %s as a staff route handler", (p) =>
    expect(isStaffApiPath(p)).toBe(true),
  );
  it.each(["/api/health", "/api/health/x", "/api/portal", "/api/portal/x", "/apis", "/staff"])("does not treat %s as one", (p) =>
    expect(isStaffApiPath(p)).toBe(false),
  );
});
