// Platform support access, the support person's screens (#185, ADR 0027 §13 PR 8) together with the owner's (PR 7):
// find a center, ask, withdraw, the owner approves, open with a fresh code, read the three views, the owner ends it,
// and the states after. Each project uses its own center. Screenshots go to SHOTS_DIR when set, each only after the
// screen it shows has rendered.
import { expect, test, type Browser, type Locator, type Page } from "@playwright/test";
import postgres from "postgres";
import { createAccount } from "../../scripts/admin-account-lib.mts";
import { base32Decode, totpCode, totpStep } from "../../src/lib/auth/admin/totp";
import { CENTER_A, CENTER_B, centerUrl } from "./center-url";
import {
  ageSupportAccess, centerPrivateValues, deleteSupportFixtures, freshSupportCodeStep, insertMarkedImport, SEED, seedUser,
  SUPPORT_IMPORT_MARKS, supportAdminId, supportViewCount,
} from "./db";
import { signIn } from "./sign-in";

test.skip(!process.env.CI && !process.env.DATABASE_SUPPORT_URL, "needs DATABASE_SUPPORT_URL (see .env.example)");

const PASSWORD = "test-only-support-password";
const SHOTS = process.env.SHOTS_DIR;

const randomIp = () => `198.18.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;

type Support = { page: Page; code: string; adminId: string; key: string };
let cleanup: { seed: typeof SEED.A; adminIds: string[]; removeImport?: () => Promise<void> } | null = null;
test.afterAll(async () => {
  if (!cleanup) return;
  for (const adminId of cleanup.adminIds) await deleteSupportFixtures(cleanup.seed, adminId);
  await cleanup.removeImport?.();
});

async function codeFor(key: string, offset = 0) {
  const left = 30 - ((Date.now() / 1000) % 30);
  if (left < 6) await new Promise((r) => setTimeout(r, left * 1000 + 200));
  return totpCode(base32Decode(key.replace(/\s/g, "")), totpStep(new Date()) + offset);
}

/** A new fake support account, set up and signed in through the screens. */
async function supportPerson(browser: Browser, baseURL: string | undefined, viewport: { width: number; height: number }): Promise<Support> {
  const context = await browser.newContext({ viewport, extraHTTPHeaders: { "x-forwarded-for": randomIp() } });
  const page = await context.newPage();
  const sql = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
  const email = `ho-tro-${crypto.randomUUID()}@example.com`;
  let account: Awaited<ReturnType<typeof createAccount>> | undefined;
  try {
    // Two workers may take the same next support code.
    for (let attempt = 0; !account; attempt++) account = await createAccount(sql, email, null).catch((e) => (attempt > 5 ? Promise.reject(e) : undefined));
  } finally {
    await sql.end({ timeout: 5 });
  }
  await page.goto(centerUrl(baseURL, "admin", `/admin/setup/${account.token}`));
  const key = (await page.getByTestId("setup-key").textContent())!;
  await page.getByLabel("Mật khẩu mới").fill(PASSWORD);
  await page.getByLabel("Mã xác nhận").fill(await codeFor(key, -1));
  await page.getByRole("button", { name: "Kích hoạt tài khoản" }).click();
  await expect(page.getByRole("heading", { name: "Đăng nhập trang hỗ trợ" })).toBeVisible();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Mật khẩu").fill(PASSWORD);
  await page.getByLabel("Mã xác nhận").fill(await codeFor(key));
  await page.getByRole("button", { name: "Đăng nhập" }).click();
  await expect(page.getByTestId("support-code")).toHaveText(account.supportCode);
  return { page, code: account.supportCode, adminId: await supportAdminId(account.supportCode), key };
}

/** No sideways scroll, and a screenshot once `ready` is on the screen. */
async function shot(page: Page, ready: Locator, name: string) {
  await expect(page.locator("h1:visible").first()).toBeVisible();
  await expect(ready).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/support-visit-${name}-${page.viewportSize()!.width === 375 ? "phone" : "desktop"}.png`, fullPage: true });
}

test("find, ask, withdraw, approve, open, read, End now, End visit, time up and decline", async ({ page: ownerPage, browser, baseURL }, info) => {
  test.setTimeout(180_000);
  const phone = info.project.name === "phone";
  const center = phone ? CENTER_A : CENTER_B;
  const seed = phone ? SEED.A : SEED.B;
  const support = await supportPerson(browser, baseURL, info.project.use.viewport!);
  const { page } = support;
  cleanup = { seed, adminIds: [support.adminId] };
  cleanup.removeImport = await insertMarkedImport(seed);
  // What no screen of the admin host may carry: in the rendered page (`page.content()`, which includes the inline
  // React payload of a full page load, but not a payload fetched later by in-app navigation) and, for amounts, in the
  // visible text (ADR 0027 §11 test 6).
  const hidden = await centerPrivateValues(seed);
  expect(hidden.texts.length).toBeGreaterThan(20);
  expect(hidden.amounts.length).toBeGreaterThan(0);
  const expectNothingPrivate = async (screen: string) => {
    await expect(page.locator("h1:visible").first()).toBeVisible();
    const sent = await page.content();
    const [cookie] = await page.context().cookies(centerUrl(baseURL, "admin", "/"));
    const secrets = [...hidden.texts, SUPPORT_IMPORT_MARKS.file, SUPPORT_IMPORT_MARKS.header, PASSWORD, support.key, cookie!.value];
    expect(secrets.filter((v) => sent.includes(v)), screen).toEqual([]);
    const shown = await page.locator("body").innerText();
    const money = hidden.amounts.flatMap((n) => [String(n), n.toLocaleString("vi-VN"), n.toLocaleString("en-US")]);
    expect(money.filter((v) => new RegExp(`(?<![\\d.,])${v.replace(/\./g, "\\.")}(?![\\d.,])`).test(shown)), `${screen}: amounts`).toEqual([]);
  };
  const admin = (path: string) => centerUrl(baseURL, "admin", path);
  const requests = () => page.locator('[data-testid="my-request"]:visible');

  const findAndAsk = async (text: string, shots = false) => {
    await page.goto(admin("/admin"));
    await page.getByLabel("Địa chỉ riêng").fill(center.label);
    await page.getByRole("button", { name: "Tìm", exact: true }).click();
    const found = page.getByTestId("found-center");
    await expect(found).toContainText(center.name);
    if (shots) await shot(page, found, "find");
    await found.getByRole("link", { name: "Gửi yêu cầu truy cập" }).click();
    const reason = page.getByLabel("Mô tả việc cần hỗ trợ");
    await expect(reason).toBeVisible();
    if (shots) {
      await reason.fill(text);
      await shot(page, reason, "request");
      await reason.fill("Lỗi tin");
      await page.getByRole("button", { name: "Gửi yêu cầu" }).click();
      await expect(page.getByText("Mô tả phải có từ 10 đến 500 ký tự.")).toBeVisible();
      await expect(reason).toHaveValue("Lỗi tin");
    }
    await reason.fill(text);
    await page.getByRole("button", { name: "Gửi yêu cầu" }).click();
    await expect(page).toHaveURL(admin("/admin"));
    const row = requests().first();
    await expect(row).toHaveAttribute("data-state", "requested");
    return (await row.getAttribute("data-id"))!;
  };

  const approve = async () => {
    await ownerPage.goto(centerUrl(baseURL, center.label, "/staff/settings/support-access"));
    const mine = ownerPage.locator(`[data-testid="support-request"][data-code="${support.code}"]:visible`);
    await mine.getByRole("button", { name: "Duyệt", exact: true }).click();
    await expect(mine).toHaveAttribute("data-state", "approved");
  };

  const open = async (id: string, shots = false) => {
    await page.goto(admin("/admin"));
    await requests().filter({ has: page.locator(`a[href="/admin/visits/${id}/open"]`) }).getByRole("link", { name: "Mở phiên" }).click();
    const code = page.getByLabel("Mã xác nhận");
    if (shots) {
      await shot(page, code, "open");
      await code.fill(await codeFor(support.key, 100));
      await page.getByRole("button", { name: "Mở phiên" }).click();
      await expect(page.getByTestId("open-visit-error")).toHaveText("Mã xác nhận không đúng hoặc đã được dùng. Vui lòng nhập mã mới.");
    }
    await freshSupportCodeStep(support.adminId);
    await code.fill(await codeFor(support.key));
    await page.getByRole("button", { name: "Mở phiên" }).click();
    await expect(page).toHaveURL(admin(`/admin/visits/${id}`));
    await expect(page.getByTestId("visit-banner")).toContainText("Phiên hỗ trợ: chỉ xem");
  };

  await signIn(ownerPage, baseURL, center.label, "owner");

  // Withdrawn before the owner answers.
  await findAndAsk("Yêu cầu mẫu sẽ được rút lại ngay.");
  await requests().first().getByRole("button", { name: "Rút yêu cầu" }).click();
  await expect(requests().first()).toHaveAttribute("data-state", "withdrawn");
  // Out of the 24-hour limit on requests, so this file and the owner's share a center's six.
  await ageSupportAccess(seed, (await requests().first().getAttribute("data-id"))!, "2 days");

  // Approved, but never opened within 24 hours.
  const never = await findAndAsk("Yêu cầu mẫu được duyệt nhưng không mở phiên.");
  await approve();
  await ageSupportAccess(seed, never, "25 hours");
  await page.goto(admin("/admin"));
  await requests().filter({ has: page.locator(`a[href="/admin/requests/${never}"]`) }).getByRole("link", { name: "Xem chi tiết" }).click();
  await expect(page.getByTestId("request-state")).toContainText("Chủ trung tâm đã duyệt nhưng phiên không được mở trong 24 giờ.");
  await shot(page, page.getByTestId("request-state"), "never-opened");
  // Its address for opening or viewing does not work either.
  await page.goto(admin(`/admin/visits/${never}/open`));
  await expect(page).toHaveURL(admin(`/admin/requests/${never}`));

  // The whole flow.
  const id = await findAndAsk("Trung tâm mẫu báo tin nhắn chưa đến phụ huynh.", true);
  await shot(page, requests().first(), "home");
  await approve();
  await expectNothingPrivate("home with an approved request");
  await open(id, true);
  await expect(page.getByRole("heading", { name: "Tổng quan", level: 1 })).toBeVisible();
  await expect(page.getByTestId("time-left")).toHaveText(/^Còn (30:00|29:\d\d)$/);
  await expect(page.locator("main")).toContainText(center.name);
  await expect(page.locator("main")).not.toContainText(seedUser(seed, "owner").email);
  await shot(page, page.getByText("Số lớp theo trạng thái").first(), "overview");
  await expectNothingPrivate("overview");
  expect(await supportViewCount(seed, id)).toBe(1);
  const tabs = page.getByRole("navigation", { name: "Màn hình trong phiên hỗ trợ" });
  await tabs.getByRole("link", { name: "Gửi tin nhắn" }).click();
  await expect(page.getByTestId("oldest-waiting")).toBeVisible();
  await shot(page, page.getByTestId("oldest-waiting"), "delivery");
  await expectNothingPrivate("delivery");
  await tabs.getByRole("link", { name: "Nhập từ Excel" }).click();
  await expect(page.getByRole("heading", { name: "Nhập từ Excel", level: 1 })).toBeVisible();
  await shot(page, page.getByText("Lần nhập lịch sử thanh toán không hiện ở đây.", { exact: false }), "imports");
  // The marked import is listed by its figures only.
  await expect(page.locator("main")).toContainText(String(SUPPORT_IMPORT_MARKS.rows));
  await expectNothingPrivate("imports");
  // One entry per screen shown: no prefetch, no second render.
  expect(await supportViewCount(seed, id)).toBe(3);

  // Another support person who knows the ids reaches nothing of this visit: every address leads to their own start page.
  const other = await supportPerson(browser, baseURL, info.project.use.viewport!);
  cleanup.adminIds.push(other.adminId);
  for (const path of [`/admin/requests/${id}`, `/admin/visits/${id}`, `/admin/visits/${id}/delivery`, `/admin/visits/${id}/imports`, `/admin/visits/${id}/open`]) {
    await other.page.goto(admin(path));
    await expect(other.page, path).toHaveURL(admin("/admin"));
    await expect(other.page.getByTestId("support-code")).toHaveText(other.code);
    await expect(other.page.locator('[data-testid="my-request"]')).toHaveCount(0);
  }
  expect(await supportViewCount(seed, id)).toBe(3);

  // The owner ends it; support's next screen is refused.
  await ownerPage.reload();
  const openRow = ownerPage.locator(`[data-testid="support-request"][data-code="${support.code}"][data-state="open"]:visible`);
  await openRow.getByRole("button", { name: "Kết thúc ngay" }).click();
  await ownerPage.getByRole("dialog").getByRole("button", { name: "Kết thúc ngay" }).click();
  await expect(ownerPage.getByText("Đã kết thúc phiên hỗ trợ.")).toBeVisible();
  await tabs.getByRole("link", { name: "Tổng quan" }).click();
  await expect(page).toHaveURL(admin(`/admin/requests/${id}`));
  await expect(page.getByRole("heading", { name: "Chủ trung tâm đã kết thúc phiên" })).toBeVisible();
  await expect(page.getByTestId("visit-banner")).toHaveCount(0);
  await shot(page, page.getByTestId("request-state"), "ended-by-owner");
  await expectNothingPrivate("ended by the owner");
  expect(await supportViewCount(seed, id)).toBe(3);
  await ageSupportAccess(seed, id, "2 days");

  // Time up on the screen leaves it without opening another one; support can still end the visit itself.
  const last = await findAndAsk("Trung tâm mẫu cần kiểm tra lại lần nữa.");
  await approve();
  await page.clock.install();
  await open(last);
  // Counting down, so the screen is interactive.
  await expect(page.getByTestId("time-left")).toHaveText(/^Còn 29:/);
  await page.clock.fastForward("31:00");
  await expect(page).toHaveURL(admin(`/admin/requests/${last}`));
  expect(await supportViewCount(seed, last)).toBe(1);
  await page.getByRole("link", { name: "Vào phiên" }).click();
  await page.getByRole("button", { name: "Kết thúc phiên" }).click();
  await expect(page.getByRole("heading", { name: "Phiên hỗ trợ đã kết thúc" })).toBeVisible();
  await shot(page, page.getByTestId("request-state"), "ended");

  await ageSupportAccess(seed, last, "2 days");

  // The time really runs out on the server: the next screen is refused.
  await page.clock.resume();
  const short = await findAndAsk("Trung tâm mẫu cần xem lại trong thời gian ngắn.");
  await approve();
  await open(short);
  await ageSupportAccess(seed, short, "31 minutes");
  await page.getByRole("navigation", { name: "Màn hình trong phiên hỗ trợ" }).getByRole("link", { name: "Gửi tin nhắn" }).click();
  await expect(page).toHaveURL(admin(`/admin/requests/${short}`));
  await expect(page.getByRole("heading", { name: "Phiên đã hết giờ" })).toBeVisible();
  await shot(page, page.getByTestId("request-state"), "expired");
  await ageSupportAccess(seed, short, "2 days");

  const refused = await findAndAsk("Trung tâm mẫu sẽ từ chối yêu cầu này.");
  // The other person puts this request's id into the form of their own "withdraw" button: nothing happens to it.
  const theirs = other.page;
  await theirs.goto(admin("/admin"));
  await theirs.getByLabel("Địa chỉ riêng").fill(center.label);
  await theirs.getByRole("button", { name: "Tìm", exact: true }).click();
  await theirs.getByRole("link", { name: "Gửi yêu cầu truy cập" }).click();
  await theirs.getByLabel("Mô tả việc cần hỗ trợ").fill("Yêu cầu mẫu của người hỗ trợ khác.");
  await theirs.getByRole("button", { name: "Gửi yêu cầu" }).click();
  await expect(theirs).toHaveURL(admin("/admin"));
  const own = theirs.locator('[data-testid="my-request"]:visible');
  await expect(own).toHaveCount(1);
  const ownId = (await own.getAttribute("data-id"))!;
  await own.locator('input[name="id"]').evaluate((input, value) => ((input as HTMLInputElement).value = value), refused);
  const posted = theirs.waitForResponse((r) => r.request().method() === "POST" && !!r.request().headers()["next-action"]);
  await own.getByRole("button", { name: "Rút yêu cầu" }).click();
  await posted;
  await theirs.reload();
  await expect(own).toHaveAttribute("data-state", "requested");
  await page.goto(admin("/admin"));
  await expect(page.locator(`[data-testid="my-request"][data-id="${refused}"]:visible`)).toHaveAttribute("data-state", "requested");
  await ageSupportAccess(seed, ownId, "2 days");
  await theirs.context().close();
  await ownerPage.goto(centerUrl(baseURL, center.label, "/staff/settings/support-access"));
  await ownerPage.locator(`[data-testid="support-request"][data-code="${support.code}"]:visible`).getByRole("button", { name: "Từ chối" }).click();
  await expect(ownerPage.getByText("Đã từ chối yêu cầu truy cập.")).toBeVisible();
  await page.goto(admin(`/admin/requests/${refused}`));
  await expect(page.getByRole("heading", { name: "Yêu cầu bị từ chối" })).toBeVisible();
  await shot(page, page.getByTestId("request-state"), "declined");
  await page.context().close();
});
