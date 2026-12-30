// Platform support access, the admin host (ADR 0027 §13, PR 6): first-time setup, sign-in with password and code,
// sign-out, and that center and support sessions and actions stay on their own hosts. Accounts are made with the
// operator script's functions; each test has its own account and client address.
import { expect, test, type Page } from "@playwright/test";
import postgres from "postgres";
import { createAccount } from "../../scripts/admin-account-lib.mts";
import { base32Decode, totpCode, totpStep } from "../../src/lib/auth/admin/totp";
import { CENTER_A, centerUrl } from "./center-url";
import { SEED, seedUser } from "./db";

const PASSWORD = "test-only-support-password";
const STAFF_PASSWORD = "MatKhauMau#2026";
const GENERAL_ERROR = "Email, mật khẩu hoặc mã xác nhận không đúng. Vui lòng thử lại.";
const TOO_MANY = "Có quá nhiều lần thử đăng nhập.";

test.skip(!process.env.CI && !process.env.DATABASE_SUPPORT_URL, "needs DATABASE_SUPPORT_URL (see .env.example)");

const randomIp = () => `198.18.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
const adminUrl = (baseURL: string | undefined, path: string) => centerUrl(baseURL, "admin", path);

async function newAccount() {
  const sql = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
  const email = `ho-tro-${crypto.randomUUID()}@example.com`;
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        return { email, ...(await createAccount(sql, email, null)) };
      } catch (error) {
        // Two workers took the same next support code.
        if (attempt > 5) throw error;
      }
    }
  } finally {
    await sql.end({ timeout: 5 });
  }
}

/** A code `offset` steps from now, not computed in the last seconds of a step. */
async function codeFor(key: string, offset = 0) {
  const left = 30 - ((Date.now() / 1000) % 30);
  if (left < 6) await new Promise((r) => setTimeout(r, left * 1000 + 200));
  return totpCode(base32Decode(key.replace(/\s/g, "")), totpStep(new Date()) + offset);
}

async function noSidewaysScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
}

/** Creates an account and completes its setup with the code of the previous step, leaving the current one for sign-in. */
async function setUp(page: Page, baseURL: string | undefined) {
  const account = await newAccount();
  await page.goto(adminUrl(baseURL, `/admin/setup/${account.token}`));
  const key = (await page.getByTestId("setup-key").textContent())!;
  await page.getByLabel("Mật khẩu mới").fill(PASSWORD);
  await page.getByLabel("Mã xác nhận").fill(await codeFor(key, -1));
  await page.getByRole("button", { name: "Kích hoạt tài khoản" }).click();
  await expect(page.getByRole("heading", { name: "Đăng nhập trang hỗ trợ" })).toBeVisible();
  return { ...account, key };
}

async function signIn(page: Page, email: string, password: string, code: string) {
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Mật khẩu").fill(password);
  await page.getByLabel("Mã xác nhận").fill(code);
  await page.getByRole("button", { name: "Đăng nhập" }).click();
}

test.beforeEach(async ({ page }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": randomIp() });
});

test("setup with a one-time link, sign-in and sign-out", async ({ page, context, baseURL }) => {
  const account = await newAccount();
  const link = adminUrl(baseURL, `/admin/setup/${account.token}`);
  const response = (await page.goto(link))!;
  expect(response.headers()["referrer-policy"]).toBe("no-referrer");
  expect(response.headers()["cache-control"]).toContain("no-store");
  expect(response.headers()["x-robots-tag"]).toContain("noindex");
  await expect(page.getByRole("heading", { name: "Thiết lập tài khoản hỗ trợ" })).toBeVisible();
  await noSidewaysScroll(page);
  const key = (await page.getByTestId("setup-key").textContent())!;
  expect(key).toMatch(/^([A-Z2-7]{4} ){7}[A-Z2-7]{4}$/);
  await expect(page.getByRole("link", { name: "Mở bằng ứng dụng tạo mã" })).toHaveAttribute("href", /^otpauth:\/\/totp\//);

  // A wrong code keeps the same key.
  await page.getByLabel("Mật khẩu mới").fill(PASSWORD);
  await page.getByLabel("Mã xác nhận").fill(await codeFor(key, 100));
  await page.getByRole("button", { name: "Kích hoạt tài khoản" }).click();
  await expect(page.getByText("Mã xác nhận không đúng. Vui lòng nhập mã mới nhất trong ứng dụng.")).toBeVisible();
  await expect(page.getByTestId("setup-key")).toHaveText(key);

  await page.getByLabel("Mật khẩu mới").fill(PASSWORD);
  await page.getByLabel("Mã xác nhận").fill(await codeFor(key, -1));
  await page.getByRole("button", { name: "Kích hoạt tài khoản" }).click();
  await expect(page.getByRole("heading", { name: "Đăng nhập trang hỗ trợ" })).toBeVisible();
  await noSidewaysScroll(page);

  // The link works once.
  await page.goto(link);
  await expect(page.getByRole("heading", { name: "Liên kết không còn dùng được" })).toBeVisible();

  await page.goto(adminUrl(baseURL, "/"));
  await expect(page).toHaveURL(adminUrl(baseURL, "/admin/sign-in"));
  await signIn(page, account.email, PASSWORD, await codeFor(key));
  await expect(page).toHaveURL(adminUrl(baseURL, "/admin"));
  await expect(page.getByTestId("support-code")).toHaveText(account.supportCode);
  await noSidewaysScroll(page);
  const [cookie] = await context.cookies(adminUrl(baseURL, "/"));
  expect(cookie).toMatchObject({ name: "__Host-iem_admin_session", httpOnly: true, secure: true, sameSite: "Strict", path: "/", expires: -1 });
  expect(cookie!.domain.startsWith(".")).toBe(false);

  await page.getByRole("button", { name: "Đăng xuất" }).click();
  await expect(page).toHaveURL(adminUrl(baseURL, "/admin/sign-in"));
  expect(await context.cookies(adminUrl(baseURL, "/"))).toEqual([]);
  // The old token is dead even if someone kept it.
  await context.addCookies([cookie!]);
  await page.goto(adminUrl(baseURL, "/admin"));
  await expect(page).toHaveURL(adminUrl(baseURL, "/admin/sign-in"));
});

test("one answer for every failure, then too many attempts, for known and unknown emails", async ({ page, baseURL }) => {
  const account = await setUp(page, baseURL);
  for (const email of [account.email, "khong-co@example.com"]) {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": randomIp() });
    await page.goto(adminUrl(baseURL, "/admin/sign-in"));
    // Unknown emails share the five-in-15-minutes count with earlier runs: only the last answer is fixed for them.
    const typed = email === account.email ? email : `${crypto.randomUUID()}@example.com`;
    for (let i = 0; i < 5; i++) {
      await signIn(page, typed, "sai-mat-khau-roi-nhe", "000000");
      await expect(page.getByTestId("admin-sign-in-error")).toHaveText(GENERAL_ERROR);
      await expect(page.getByLabel("Mật khẩu")).toHaveValue("");
      await expect(page.getByLabel("Email")).toHaveValue(typed);
    }
    await noSidewaysScroll(page);
    await signIn(page, typed, PASSWORD, await codeFor(account.key));
    await expect(page.getByTestId("admin-sign-in-error")).toContainText(TOO_MANY);
  }
});

test("center and support sessions and actions stay on their own hosts", async ({ page, context, baseURL }) => {
  const account = await setUp(page, baseURL);

  // Capture the support sign-in action as the browser sends it.
  const adminPost = page.waitForRequest((r) => r.method() === "POST" && !!r.headers()["next-action"]);
  await signIn(page, account.email, "sai-mat-khau-roi-nhe", "000000");
  const captured = await adminPost;
  await expect(page.getByTestId("admin-sign-in-error")).toHaveText(GENERAL_ERROR);
  await signIn(page, account.email, PASSWORD, await codeFor(account.key));
  await expect(page).toHaveURL(adminUrl(baseURL, "/admin"));
  const [adminCookie] = await context.cookies(adminUrl(baseURL, "/"));

  // Not found: admin pages on a center host and on the root domain; center pages and APIs on the admin host.
  for (const url of [centerUrl(baseURL, CENTER_A.label, "/admin"), centerUrl(baseURL, CENTER_A.label, "/admin/sign-in"), new URL("/admin", baseURL).toString()]) {
    expect((await page.goto(url))!.status(), url).toBe(404);
  }
  for (const path of ["/login", "/staff", "/portal", "/api/webhooks/zalo", "/dev/outbox"]) {
    expect((await page.goto(adminUrl(baseURL, path)))!.status(), path).toBe(404);
  }

  // The admin session does not work at a center, also under the staff cookie's name.
  await context.addCookies([{ ...adminCookie!, name: "__Host-iem_session", domain: new URL(centerUrl(baseURL, CENTER_A.label)).hostname }]);
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff"));
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/login"));
  await context.clearCookies();

  // A staff session does not work on the admin host, also under the admin cookie's name.
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/login"));
  const staffPost = page.waitForRequest((r) => r.method() === "POST" && !!r.headers()["next-action"]);
  await page.getByLabel("Email").fill(seedUser(SEED.A, "owner").email);
  await page.getByLabel("Mật khẩu").fill(STAFF_PASSWORD);
  await page.getByRole("button", { name: "Đăng nhập" }).click();
  const staffCaptured = await staffPost;
  await expect(page).toHaveURL(/\/staff/);
  const [staffCookie] = await context.cookies(centerUrl(baseURL, CENTER_A.label));
  await context.addCookies([{ ...staffCookie!, name: "__Host-iem_admin_session", domain: new URL(adminUrl(baseURL, "/")).hostname, sameSite: "Strict" }]);
  await page.goto(adminUrl(baseURL, "/admin"));
  await expect(page).toHaveURL(adminUrl(baseURL, "/admin/sign-in"));
  await context.clearCookies();

  // A Server Action posted to the other host by its id starts no session. (Next.js may already refuse to run it there;
  // the actions' own host check is covered by src/app/admin/actions.test.ts.)
  const replay = async (to: string, request: typeof captured) => {
    await page.goto(to);
    const status = await page.evaluate(
      async ({ id, type, body }) =>
        (await fetch(location.pathname, { method: "POST", headers: { "next-action": id, "content-type": type, accept: "text/x-component" }, body })).status,
      { id: request.headers()["next-action"]!, type: request.headers()["content-type"]!, body: request.postData()! },
    );
    expect(await context.cookies(to), `no session from ${to} (${status})`).toEqual([]);
  };
  await replay(centerUrl(baseURL, CENTER_A.label, "/login"), captured);
  await replay(adminUrl(baseURL, "/admin/sign-in"), staffCaptured);
});
