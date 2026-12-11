import { expect, test } from "@playwright/test";
import { CENTER_A, CENTER_B, centerUrl } from "./center-url";
import {
  fillSignIn,
  INVALID_MESSAGE,
  randomTestIp,
  SEED_PASSWORD,
  seedEmail,
  SESSION_COOKIE,
  signIn,
} from "./sign-in";

// Issue #5: staff sign in on their center's subdomain (0004-auth). Runs at 375 px and 1280 px.
// The web server trusts one proxy hop (playwright.config.ts), so tests that count failures set
// their own X-Forwarded-For address and do not share rate-limit buckets with other tests.

const RATE_LIMITED = "Bạn đã đăng nhập sai quá nhiều lần. Vui lòng thử lại sau 15 phút.";

test("signing in on center A with the seed password lands on the staff home", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await expect(page.getByRole("button", { name: "Tài khoản" })).toBeVisible();
  // The avatar shows a letter of the user's name, never the "(" of the "(Mẫu)" sample marker.
  await expect(page.getByRole("button", { name: "Tài khoản" })).toHaveText(/^\p{Lu}$/u);
  await page.getByRole("button", { name: "Tài khoản" }).click();
  const label = page.getByTestId("user-menu-label");
  await expect(label).toContainText("(Mẫu)");
  await expect(label).toContainText("Quản lý chi nhánh");
});

test("a wrong password and an unknown email show the same generic error", async ({ page, baseURL }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/login"));
  await fillSignIn(page, seedEmail(CENTER_A.label, "accountant"), "sai-mat-khau-123");
  await expect(page.getByTestId("login-error")).toHaveText(INVALID_MESSAGE);
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/login"));

  await fillSignIn(page, `khong-ton-tai-${Date.now()}@mau-a.example`, "sai-mat-khau-123");
  await expect(page.getByTestId("login-error")).toHaveText(INVALID_MESSAGE);
});

test("the session cookie is HttpOnly, Secure, SameSite=Lax, Path=/ and has no Domain", async ({
  page,
  baseURL,
  context,
}) => {
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/login"));
  const signInResponse = page.waitForResponse(
    (r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/login",
  );
  await fillSignIn(page, seedEmail(CENTER_A.label, "owner"), SEED_PASSWORD);
  const setCookie = (await (await signInResponse).headerValue("set-cookie")) ?? "";
  expect(setCookie).toContain(`${SESSION_COOKIE}=`);
  expect(setCookie).toMatch(/;\s*HttpOnly/i);
  expect(setCookie).toMatch(/;\s*Secure/i);
  expect(setCookie).toMatch(/;\s*SameSite=Lax/i);
  expect(setCookie).toMatch(/;\s*Path=\//i);
  expect(setCookie).not.toMatch(/;\s*Domain=/i);
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/staff"));

  const cookies = await context.cookies();
  const session = cookies.find((c) => c.name === SESSION_COOKIE)!;
  expect(session).toBeDefined();
  expect(session).toMatchObject({ httpOnly: true, secure: true, sameSite: "Lax", path: "/" });
  // Host-only: bound to center A's exact host, not to a parent domain.
  expect(session.domain).toBe(new URL(centerUrl(baseURL, CENTER_A.label)).hostname);
  for (const c of cookies) expect(c.domain.startsWith("."), c.name).toBe(false);
});

test("a session from center A does not work on center B", async ({ page, baseURL, context }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  const session = (await context.cookies()).find((c) => c.name === SESSION_COOKIE)!;
  // The browser never sends A's cookie to B; plant the same value on B's host by hand.
  await context.addCookies([
    { ...session, domain: new URL(centerUrl(baseURL, CENTER_B.label)).hostname },
  ]);
  await page.goto(centerUrl(baseURL, CENTER_B.label, "/staff"));
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_B.label, "/login"));
  await expect(page.getByRole("heading", { level: 1, name: "Đăng nhập" })).toBeVisible();
  await expect(page.getByText(CENTER_A.name)).toHaveCount(0);
});

test("sign-out ends the session on the server", async ({ page, baseURL, context }) => {
  await signIn(page, baseURL, CENTER_A.label, "hr");
  const session = (await context.cookies()).find((c) => c.name === SESSION_COOKIE)!;

  await page.getByRole("button", { name: "Tài khoản" }).click();
  await page.getByRole("menuitem", { name: "Đăng xuất" }).click();
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/login"));
  expect((await context.cookies()).find((c) => c.name === SESSION_COOKIE)).toBeUndefined();

  // The old cookie value no longer opens anything.
  await context.addCookies([session]);
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff"));
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/login"));
  await expect(page.getByRole("heading", { level: 1, name: "Đăng nhập" })).toBeVisible();
});

test("a failed sign-in keeps the browser's session; a successful one replaces it", async ({ page, baseURL, context }) => {
  // A login form opened before signing in elsewhere in the same browser.
  const stale = await context.newPage();
  await stale.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
  await stale.goto(centerUrl(baseURL, CENTER_A.label, "/login"));
  await signIn(page, baseURL, CENTER_A.label, "teacher");
  const first = (await context.cookies()).find((c) => c.name === SESSION_COOKIE)!;

  await fillSignIn(stale, seedEmail(CENTER_A.label, "accountant"), "sai-mat-khau-123");
  await expect(stale.getByTestId("login-error")).toHaveText(INVALID_MESSAGE);
  expect((await context.cookies()).find((c) => c.name === SESSION_COOKIE)?.value).toBe(first.value);
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff"));
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/staff"));

  await fillSignIn(stale, seedEmail(CENTER_A.label, "accountant"), SEED_PASSWORD);
  await expect(stale).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/staff"));
  expect((await context.cookies()).find((c) => c.name === SESSION_COOKIE)?.value).not.toBe(first.value);
  // The replaced session ended on the server.
  await context.clearCookies();
  await context.addCookies([first]);
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff"));
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/login"));
});

for (const path of ["/staff", "/staff/students", "/teacher"]) {
  test(`without a session ${path} redirects to the login page`, async ({ page, baseURL }) => {
    const res = await page.goto(centerUrl(baseURL, CENTER_A.label, path));
    expect(res?.status()).toBe(200);
    expect(res?.request().redirectedFrom()?.url()).toBe(centerUrl(baseURL, CENTER_A.label, path));
    await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/login"));
    await expect(page.getByRole("heading", { level: 1, name: "Đăng nhập" })).toBeVisible();
  });
}

test("without a portal session /portal redirects to the portal sign-in page", async ({ page, baseURL }) => {
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/portal"));
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/portal/sign-in"));
});

test("a forged session cookie is not accepted", async ({ page, baseURL, context }) => {
  const url = new URL(centerUrl(baseURL, CENTER_A.label));
  await context.addCookies([
    { name: SESSION_COOKIE, value: "A".repeat(43), domain: url.hostname, path: "/", secure: true, httpOnly: true, sameSite: "Lax" },
  ]);
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff"));
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/login"));
});

test("after 5 failures from one IP, even the right password is refused", async ({ page, baseURL }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
  await page.goto(centerUrl(baseURL, CENTER_B.label, "/login"));
  for (let i = 0; i < 5; i++) {
    await fillSignIn(page, `khong-ton-tai-${i}-${Date.now()}@mau-b.example`, "sai-mat-khau-123");
    await expect(page.getByTestId("login-error")).toHaveText(INVALID_MESSAGE);
  }
  await fillSignIn(page, seedEmail(CENTER_B.label, "teacher"), SEED_PASSWORD);
  await expect(page.getByTestId("login-error")).toHaveText(RATE_LIMITED);
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_B.label, "/login"));
});

test("after 5 failures for one email, it is refused from any IP", async ({ page, baseURL }) => {
  const email = `gioi-han-${Date.now()}-${Math.floor(Math.random() * 1e6)}@mau-b.example`;
  await page.goto(centerUrl(baseURL, CENTER_B.label, "/login"));
  for (let i = 0; i < 5; i++) {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
    await fillSignIn(page, email, "sai-mat-khau-123");
    await expect(page.getByTestId("login-error")).toHaveText(INVALID_MESSAGE);
  }
  await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
  await fillSignIn(page, email, "sai-mat-khau-123");
  await expect(page.getByTestId("login-error")).toHaveText(RATE_LIMITED);
});
