import { expect, test } from "@playwright/test";
import { CENTER_A, CENTER_B, centerUrl } from "./center-url";
import {
  guardianPhone,
  outboxCount,
  PORTAL_COOKIE,
  portalSignIn,
  readCodeFromOutbox,
  requestPortalCode,
  submitPortalCode,
  unknownFakePhone,
} from "./portal";
import { randomTestIp, SESSION_COOKIE, signIn } from "./sign-in";

// Issue #43: parents and students sign in with a phone number and a one-time code (ADR 0010).
// Codes come from the fake channel's dev outbox. Each test sets its own X-Forwarded-For so it
// has its own per-IP send limit, and its own seeded guardian phone.

const SENT = /Trung tâm đã gửi mã xác nhận gồm 6 chữ số tới số .* nếu số này đã đăng ký với trung tâm/;

test.beforeEach(async ({ page }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
});

test("a parent signs in with phone and code, lands on the portal and signs out", async ({ page, baseURL }, info) => {
  const phone = guardianPhone("mau-a", 0, info.project.name);
  await portalSignIn(page, baseURL, CENTER_A.label, phone);
  await expect(page.locator('[data-shell="portal"]')).toBeVisible();

  const cookie = (await page.context().cookies()).find((c) => c.name === PORTAL_COOKIE);
  expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: "Lax", path: "/" });
  expect(cookie?.domain.startsWith(".")).toBe(false);

  await page.getByRole("button", { name: "Tài khoản" }).click();
  await expect(page.getByTestId("user-menu-label")).toContainText("Phụ huynh");
  await page.getByRole("menuitem", { name: "Đăng xuất" }).click();
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/portal/sign-in"));

  // The session is gone on the server: putting the old cookie back does not sign in again.
  await page.context().addCookies([{ ...cookie!, expires: -1 }]);
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/portal"));
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/portal/sign-in"));
});

test("an unknown number gets the same answer and no message", async ({ page, baseURL }) => {
  const phone = unknownFakePhone();
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/portal/sign-in"));
  await requestPortalCode(page, phone);
  await expect(page.getByTestId("portal-code-sent")).toHaveText(SENT);
  // Give the after-response send time to happen if it (wrongly) would.
  await page.waitForTimeout(500);
  expect(await outboxCount(page, baseURL, CENTER_A.label, phone)).toBe(0);
});

test("a wrong code is refused, then the right one signs in", async ({ page, baseURL }, info) => {
  const phone = guardianPhone("mau-a", 1, info.project.name);
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/portal/sign-in"));
  await requestPortalCode(page, phone);
  const code = await readCodeFromOutbox(page, baseURL, CENTER_A.label, phone);
  const wrong = code === "000000" ? "111111" : "000000";
  await submitPortalCode(page, wrong);
  await expect(page.getByTestId("portal-sign-in-error")).toHaveText("Mã xác nhận không đúng. Vui lòng kiểm tra lại.");
  await submitPortalCode(page, code);
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/portal"));
});

test("a code is valid only in its own center", async ({ page, baseURL }, info) => {
  const phone = guardianPhone("mau-a", 2, info.project.name);
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/portal/sign-in"));
  await requestPortalCode(page, phone);
  const code = await readCodeFromOutbox(page, baseURL, CENTER_A.label, phone);

  await page.goto(centerUrl(baseURL, CENTER_B.label, "/portal/sign-in"));
  await page.getByLabel("Số điện thoại").fill(phone);
  await page.getByRole("button", { name: "Nhận mã xác nhận" }).click();
  await submitPortalCode(page, code);
  await expect(page.getByTestId("portal-sign-in-error")).toBeVisible();
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_B.label, "/portal/sign-in"));
});

test("a portal session is refused on another center and on staff pages", async ({ page, baseURL }, info) => {
  const phone = guardianPhone("mau-a", 3, info.project.name);
  await portalSignIn(page, baseURL, CENTER_A.label, phone);
  const cookie = (await page.context().cookies()).find((c) => c.name === PORTAL_COOKIE)!;

  // Staff pages answer 403 for a parent.
  const staff = await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff"));
  expect(staff?.status()).toBe(403);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Trang này dành cho nhân viên trung tâm");

  // The same token planted on center B's host is not a session there.
  const hostB = new URL(centerUrl(baseURL, CENTER_B.label)).hostname;
  await page.context().addCookies([{ ...cookie, domain: hostB }]);
  await page.goto(centerUrl(baseURL, CENTER_B.label, "/portal"));
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_B.label, "/portal/sign-in"));
});

test("a staff session does not open the portal as a parent", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  expect((await page.context().cookies()).some((c) => c.name === SESSION_COOKIE)).toBe(true);
  // Portal pages answer 403 for staff (#44 AC8); the portal sign-in page stays open.
  const res = await page.goto(centerUrl(baseURL, CENTER_A.label, "/portal"));
  expect(res?.status()).toBe(403);
  await page.getByRole("link", { name: "Đăng nhập cổng thông tin" }).click();
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/portal/sign-in"));
});

test("the sign-in page fits the phone width and links staff to their login", async ({ page, baseURL }) => {
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/portal/sign-in"));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Đăng nhập");
  await expect(page.getByText("Cổng thông tin dành cho phụ huynh và học viên.")).toBeVisible();
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.getByRole("link", { name: "Nhân viên, giáo viên: đăng nhập bằng email" }).click();
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/login"));
});
