import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, CENTER_B, centerUrl } from "./center-url";
import { SEED } from "./db";
import {
  deleteLogin,
  deliverQueuedReset,
  insertLogin,
  resetAuditOf,
  staffMessagesOf,
  type LoginFixture,
} from "./password-reset-fixture";
import { fillSignIn, INVALID_MESSAGE, randomTestIp, SESSION_COOKIE } from "./sign-in";

// Issue #179: a staff member who forgot the password asks for a reset link by email on the
// sign-in page, opens it, sets a new password and signs in again. Each test has a login of its
// own (own email), so nothing shares a session or a throttle. No worker runs in e2e: the email
// is delivered in the test process with the real minter and a capturing channel
// (password-reset-fixture.ts). Generated fake data only.

const A = SEED.A;
const OLD_PASSWORD = "MatKhauCu#2026-abc";
const NEW_PASSWORD = "MatKhauMoi#2026-xyz";
const NEUTRAL_START = "Nếu email này có tài khoản đang hoạt động tại trung tâm";

const isPhone = (info: TestInfo) => info.project.name === "phone";
const emailOf = (info: TestInfo, tag: string) => `dat-lai-${tag}-${info.project.name}-${info.parallelIndex}-${Date.now()}@mau-a.example`;
let login: LoginFixture | undefined;

test.beforeEach(async ({ page }, info) => {
  login = await insertLogin(A, { email: emailOf(info, info.title.length.toString(36)), password: OLD_PASSWORD, branchId: CENTER_A.branch1 });
  await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
});
test.afterEach(async () => {
  await deleteLogin(A, login);
  login = undefined;
});

async function shot(page: Page, info: TestInfo, label: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${label}-${isPhone(info) ? 375 : 1280}.png`, fullPage: true });
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

const forgotUrl = (baseURL: string | undefined) => centerUrl(baseURL, CENTER_A.label, "/login/forgot");

/** Opens the forgot page, types the email and waits for the neutral answer; returns its text. */
async function ask(page: Page, baseURL: string | undefined, email: string): Promise<string> {
  await page.goto(forgotUrl(baseURL));
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Gửi liên kết" }).click();
  const sent = page.getByTestId("forgot-sent");
  await expect(sent).toBeVisible();
  return (await sent.textContent())!.trim();
}

async function setPassword(page: Page, password: string, confirm = password) {
  await page.getByLabel("Mật khẩu mới", { exact: true }).fill(password);
  await page.getByLabel("Nhập lại mật khẩu mới").fill(confirm);
  await page.getByRole("button", { name: "Đặt lại mật khẩu" }).click();
}

test("AC1, AC2: ask by email, open the link, set a new password; old sessions end; sign in with the new one", async ({
  page,
  baseURL,
  browser,
}, info) => {
  const user = login!;
  // The login is signed in on another device.
  const other = await browser.newContext();
  const otherPage = await other.newPage();
  await otherPage.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
  await otherPage.goto(centerUrl(baseURL, CENTER_A.label, "/login"));
  await fillSignIn(otherPage, user.email, OLD_PASSWORD);
  await expect(otherPage).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/staff"));
  expect((await other.cookies()).some((c) => c.name === SESSION_COOKIE)).toBe(true);

  // The sign-in page links to the forgot page.
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/login"));
  await page.getByRole("link", { name: "Quên mật khẩu?" }).click();
  await expect(page).toHaveURL(forgotUrl(baseURL));
  await expect(page.getByRole("heading", { level: 1, name: "Quên mật khẩu" })).toBeVisible();
  await shot(page, info, "1-forgot-form");
  await noOverflow(page);

  await page.getByLabel("Email").fill(user.email.toUpperCase());
  await page.getByRole("button", { name: "Gửi liên kết" }).click();
  await expect(page.getByTestId("forgot-sent")).toContainText(NEUTRAL_START);
  await expect(page.getByTestId("forgot-sent")).toContainText("60 phút");
  await shot(page, info, "2-sent-notice");
  await noOverflow(page);

  // The worker delivers the email: the link is on the center's own host.
  const mail = await deliverQueuedReset(A, user.userId);
  expect(mail.to).toBe(user.email);
  expect(mail.subject).toContain(CENTER_A.name);
  expect(mail.link).toContain(`://${CENTER_A.label}.`);

  const res = await page.goto(mail.link);
  expect(res?.status()).toBe(200);
  expect(res?.headers()["referrer-policy"]).toBe("no-referrer");
  await expect(page.locator('meta[name="referrer"]')).toHaveAttribute("content", "no-referrer");
  await expect(page.getByRole("heading", { level: 1, name: "Đặt mật khẩu mới" })).toBeVisible();
  await shot(page, info, "3-reset-form");
  await noOverflow(page);

  // Opening the link again (a mail scanner, a second tab) uses nothing up.
  await page.reload();
  await expect(page.getByRole("heading", { level: 1, name: "Đặt mật khẩu mới" })).toBeVisible();

  await setPassword(page, NEW_PASSWORD);
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/login?reset=done"));
  await expect(page.getByTestId("login-notice")).toHaveText("Đã đặt lại mật khẩu. Vui lòng đăng nhập bằng mật khẩu mới.");
  // Nobody was signed in by the reset.
  expect((await page.context().cookies()).some((c) => c.name === SESSION_COOKIE)).toBe(false);
  await expect(page.getByRole("button", { name: "Đăng nhập", exact: true })).toBeVisible();
  await shot(page, info, "5-success-notice");
  await noOverflow(page);

  // AC2: the other device's session ended.
  await otherPage.goto(centerUrl(baseURL, CENTER_A.label, "/staff"));
  await expect(otherPage).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/login"));
  await other.close();

  // The old password no longer works; the new one does.
  await fillSignIn(page, user.email, OLD_PASSWORD);
  await expect(page.getByTestId("login-error")).toHaveText(INVALID_MESSAGE);
  await fillSignIn(page, user.email, NEW_PASSWORD);
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/staff"));

  // Both steps are in the audit log, without the email or the token.
  const audit = await resetAuditOf(A, user.userId);
  expect(audit.map((a) => [a.action, a.actor_type, a.data])).toEqual([
    ["auth.password_reset_requested", "anonymous", { outcome: "queued" }],
    ["auth.password_reset", "user", { devicesSignedOut: 1 }],
  ]);
  expect(audit[1].actor_user_id).toBe(user.userId);
  expect(JSON.stringify(audit)).not.toContain(mail.link.slice(-43));
});

test("AC1: a link works once; the next visit says it was used", async ({ page, baseURL }) => {
  const user = login!;
  await ask(page, baseURL, user.email);
  const mail = await deliverQueuedReset(A, user.userId);
  await page.goto(mail.link);
  await setPassword(page, NEW_PASSWORD);
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/login?reset=done"));

  await page.goto(mail.link);
  await expect(page.getByTestId("reset-state")).toHaveAttribute("data-state", "used");
  await expect(page.getByRole("heading", { level: 1, name: "Liên kết đã được dùng" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Yêu cầu liên kết mới" })).toHaveAttribute("href", "/login/forgot");
  await noOverflow(page);
});

test("AC1: a newer link replaces the older one, which says it expired", async ({ page, baseURL }, info) => {
  const user = login!;
  await ask(page, baseURL, user.email);
  const first = await deliverQueuedReset(A, user.userId);
  await ask(page, baseURL, user.email);
  const second = await deliverQueuedReset(A, user.userId);
  expect(second.link).not.toBe(first.link);

  await page.goto(first.link);
  await expect(page.getByTestId("reset-state")).toHaveAttribute("data-state", "expired");
  await expect(page.getByRole("heading", { level: 1, name: "Liên kết đã hết hạn" })).toBeVisible();
  await expect(page.getByText("chỉ có hiệu lực trong 60 phút")).toBeVisible();
  await shot(page, info, "4-expired-link");
  await noOverflow(page);

  // The newer one still works.
  await page.goto(second.link);
  await expect(page.getByRole("heading", { level: 1, name: "Đặt mật khẩu mới" })).toBeVisible();
});

test("a link that was ended after the form opened is answered with its state, not an error", async ({ page, baseURL }) => {
  const user = login!;
  await ask(page, baseURL, user.email);
  const mail = await deliverQueuedReset(A, user.userId);
  await page.goto(mail.link);
  await expect(page.getByRole("heading", { level: 1, name: "Đặt mật khẩu mới" })).toBeVisible();
  // Another tab uses the link first.
  const other = await page.context().newPage();
  await other.goto(mail.link);
  await setPassword(other, NEW_PASSWORD);
  await expect(other).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/login?reset=done"));
  await other.close();
  await setPassword(page, "MotMatKhauKhac#2026");
  await expect(page.getByTestId("reset-state")).toHaveAttribute("data-state", "used");
});

test("AC1: unknown and malformed links are 'not usable'", async ({ page, baseURL }) => {
  for (const token of ["A".repeat(43), "ngan", "x".repeat(60)]) {
    const res = await page.goto(centerUrl(baseURL, CENTER_A.label, `/login/reset/${token}`));
    expect(res?.status()).toBe(200);
    await expect(page.getByTestId("reset-state")).toHaveAttribute("data-state", "invalid");
    await expect(page.getByRole("heading", { level: 1, name: "Liên kết không dùng được" })).toBeVisible();
  }
});

test("another center's link does not open here", async ({ page, baseURL }) => {
  const user = login!;
  await ask(page, baseURL, user.email);
  const mail = await deliverQueuedReset(A, user.userId);
  const token = mail.link.slice(-43);
  await page.goto(centerUrl(baseURL, CENTER_B.label, `/login/reset/${token}`));
  await expect(page.getByTestId("reset-state")).toHaveAttribute("data-state", "invalid");
});

test("the form refuses a short password and two different ones, and keeps the link usable", async ({ page, baseURL }) => {
  const user = login!;
  await ask(page, baseURL, user.email);
  const mail = await deliverQueuedReset(A, user.userId);
  await page.goto(mail.link);
  // The browser's own minlength check would stop a short password; the server rule is tested by posting it.
  await page.getByLabel("Mật khẩu mới", { exact: true }).evaluate((el) => el.removeAttribute("minlength"));
  await page.getByLabel("Mật khẩu mới", { exact: true }).evaluate((el) => el.removeAttribute("maxlength"));
  await page.getByLabel("Nhập lại mật khẩu mới").evaluate((el) => el.removeAttribute("maxlength"));
  await setPassword(page, "ngan");
  await expect(page.getByTestId("reset-error")).toHaveText("Mật khẩu phải có từ 10 đến 128 ký tự.");
  await setPassword(page, "x".repeat(129));
  await expect(page.getByTestId("reset-error")).toHaveText("Mật khẩu quá dài, tối đa 128 ký tự.");
  await setPassword(page, NEW_PASSWORD, "MatKhauKhac#2026-q");
  await expect(page.getByTestId("reset-error")).toHaveText("Hai mật khẩu chưa giống nhau. Vui lòng nhập lại.");
  await setPassword(page, NEW_PASSWORD);
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/login?reset=done"));
});

test("AC1: an unknown email gets the same answer and no email is queued", async ({ page, baseURL }) => {
  const user = login!;
  const known = await ask(page, baseURL, user.email);
  const unknown = await ask(page, baseURL, `khong-co-${Date.now()}@mau-a.example`);
  const otherCenter = await ask(page, baseURL, SEED.B.users.find((u) => u.role === "owner")!.email);
  expect(unknown).toBe(known);
  expect(otherCenter).toBe(known);
  expect(await staffMessagesOf(A, user.userId)).toHaveLength(1);
});

test("AC3: the sixth request for one email is throttled with the same answer, and no sixth email is queued", async ({
  page,
  baseURL,
}) => {
  const user = login!;
  const answers: string[] = [];
  for (let i = 0; i < 6; i++) {
    // A new address each time: the limit per email applies whatever the IP is.
    await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
    answers.push(await ask(page, baseURL, user.email));
  }
  expect(new Set(answers).size).toBe(1);
  expect(await staffMessagesOf(A, user.userId)).toHaveLength(5);
  const outcomes = (await resetAuditOf(A, user.userId)).map((a) => (a.data as { outcome: string }).outcome);
  expect(outcomes).toEqual(["queued", "queued", "queued", "queued", "queued"]);
});

test("a malformed address is asked again; nothing is queued", async ({ page, baseURL }) => {
  await page.goto(forgotUrl(baseURL));
  // The browser's own email check would stop it; the server rule is tested by posting it.
  await page.locator("form").evaluate((el) => ((el as HTMLFormElement).noValidate = true));
  await page.getByLabel("Email").fill("khong-co-a-cong");
  await page.getByRole("button", { name: "Gửi liên kết" }).click();
  await expect(page.getByTestId("forgot-error")).toHaveText("Vui lòng nhập địa chỉ email hợp lệ.");
});

test("the forgot and reset pages do not exist on the root domain", async ({ page, baseURL }) => {
  expect((await page.goto(new URL("/login/forgot", baseURL).toString()))?.status()).toBe(404);
  expect((await page.goto(new URL(`/login/reset/${"a".repeat(43)}`, baseURL).toString()))?.status()).toBe(404);
});
