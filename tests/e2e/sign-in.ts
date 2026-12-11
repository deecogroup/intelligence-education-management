import { expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { centerUrl } from "./center-url";

// Seed password of every staff user in the fake centers (scripts/db/seed-data.mts).
export const SEED_PASSWORD = "MatKhauMau#2026";
export const SESSION_COOKIE = "__Host-iem_session";
export const INVALID_MESSAGE = "Email hoặc mật khẩu không đúng. Vui lòng thử lại.";

/** Seeded staff email, e.g. seedEmail("mau-a", "branch_manager") = branch.manager@mau-a.example */
export function seedEmail(center: string, role: string): string {
  return `${role.replace("_", ".")}@${center}.example`;
}

/**
 * Fills the login form and submits it; resolves once the server has answered the Server
 * Action, so the attempt is recorded. Waits for any earlier submission to finish first (the
 * form resets its fields when an action completes).
 */
export async function fillSignIn(page: Page, email: string, password: string) {
  const button = page.getByRole("button", { name: "Đăng nhập", exact: true });
  await expect(button).toBeEnabled();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Mật khẩu").fill(password);
  const answered = page.waitForResponse(
    (r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/login",
  );
  await button.click();
  await answered;
}

/** Signs in on `center` through the login page and waits for the staff home. */
export async function signIn(page: Page, baseURL: string | undefined, center: string, role = "owner") {
  // Its own client address (TRUSTED_PROXY_HOPS=1 reads the last X-Forwarded-For entry): every
  // sign-in counts toward the per-IP staff_sign_in bucket across centers (#361), and one suite
  // signs in far more than 60 times in 15 minutes from the one loopback address.
  await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
  await page.goto(centerUrl(baseURL, center, "/login"));
  await fillSignIn(page, seedEmail(center, role), SEED_PASSWORD);
  await expect(page).toHaveURL(centerUrl(baseURL, center, "/staff"));
}

/** A random address in a documentation range, so each run gets its own rate-limit bucket. */
export function randomTestIp(): string {
  const hex = () => Math.floor(Math.random() * 0x10000).toString(16);
  return `2001:db8:${hex()}:${hex()}::${hex()}`;
}

/**
 * A signed-in page in its own browser context whose user agent is unique to it (see `auditMarker()` in
 * ./db), so the audit entries its page views write can be counted exactly, whatever else runs in
 * parallel as the same seed user (issue #314: one entry per real page view). Close `context` after.
 */
export async function signInTagged(
  browser: Browser,
  baseURL: string | undefined,
  center: string,
  role: string,
  userAgent: string,
  viewport: { width: number; height: number } | null,
): Promise<{ page: Page; context: BrowserContext }> {
  const context = await browser.newContext({ userAgent, ...(viewport ? { viewport } : {}) });
  const page = await context.newPage();
  await signIn(page, baseURL, center, role);
  return { page, context };
}
