// Platform support access, the center owner's side (#185, ADR 0027 §9; PR 7): the notification, approve, decline,
// cancel the approval, End now, the history and the audit log, at 375 px and 1280 px. Support's own steps run on the
// database functions of its login (the admin screens come with PR 8). Each project uses its own center, so the two
// never see each other's requests. Screenshots go to SHOTS_DIR when set.
import { expect, test, type Page } from "@playwright/test";
import postgres from "postgres";
import { createAccount } from "../../scripts/admin-account-lib.mts";
import { CENTER_A, CENTER_B, centerUrl } from "./center-url";
import { ageSupportAccess, auditMarker, deleteSupportFixtures, deniedEntriesTagged, SEED, seedUser } from "./db";
import { signIn, signInTagged } from "./sign-in";

test.skip(!process.env.CI && !process.env.DATABASE_SUPPORT_URL, "needs DATABASE_SUPPORT_URL (see .env.example)");

const PATH = "/staff/settings/support-access";
const SHOTS = process.env.SHOTS_DIR;

type Fixture = { center: string; seed: typeof SEED.A; adminId: string; code: string; session: string };
let fixture: Fixture;
let support: postgres.Sql;

const hex = () => Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex");
const digest = () => Buffer.from(hex(), "hex");
const step = () => Math.floor(Date.now() / 30_000);

/** One committed transaction of the support login, with the account's session. */
const asSupport = <T>(fn: (q: postgres.TransactionSql) => Promise<T>) =>
  support.begin(async (q) => {
    await q`select set_config('app.admin_session_hash', ${fixture.session}, true)`;
    return fn(q);
  }) as Promise<T>;

/** A fake support account, set up and signed in through the database functions. */
async function newSupportAccount() {
  const owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
  try {
    const email = `ho-tro-${crypto.randomUUID()}@example.com`;
    let account: Awaited<ReturnType<typeof createAccount>> | undefined;
    // Two workers may take the same next support code.
    for (let attempt = 0; !account; attempt++) account = await createAccount(owner, email, null).catch((e) => (attempt > 5 ? Promise.reject(e) : undefined));
    const tokenHash = Buffer.from(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(account.token))).toString("hex");
    await support`select app_admin_setup_complete(${tokenHash}, '$argon2id$v=19$m=19456,t=2,p=1$dGVzdA$dGVzdA', 'v1.test', ${step() - 1})`;
    const emailKey = digest();
    const [begun] = await support<{ attempt_id: string }[]>`select * from app_admin_sign_in_begin(${email}, ${emailKey}, ${digest()})`;
    const session = hex();
    const [done] = await support<{ r: string }[]>`select app_admin_sign_in_finish(${begun!.attempt_id}, true, ${step()}, ${session}) as r`;
    if (done!.r !== "ok") throw new Error(`support sign-in: ${done!.r}`);
    const [row] = await support.begin(async (q) => {
      await q`select set_config('app.admin_session_hash', ${session}, true)`;
      return q<{ admin_id: string }[]>`select * from app_admin_session_touch()`;
    });
    return { id: row!.admin_id as string, code: account.supportCode, session };
  } finally {
    await owner.end({ timeout: 5 });
  }
}
const ask = (text: string) =>
  asSupport(async (q) => {
    const [r] = await q<{ outcome: string; id: string }[]>`select * from app_support_request_create(${fixture.seed.id}, 'delivery', ${text}, 30)`;
    expect(r!.outcome).toBe("ok");
    return r!.id;
  });

/** Opens an approved visit and the delivery screen. */
async function openVisit(id: string) {
  const owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
  try {
    // The code step used at sign-in may be used again: this test signs in and opens within 30 seconds.
    await owner`update platform_admin_credential set last_totp_step = 0 where platform_admin_id = ${fixture.adminId}`;
  } finally {
    await owner.end({ timeout: 5 });
  }
  await asSupport(async (q) => {
    const [begun] = await q<{ attempt_id: string }[]>`select * from app_admin_step_up_begin(${digest()})`;
    const [r] = await q<{ outcome: string }[]>`select * from app_support_visit_open(${id}, ${begun!.attempt_id}, true, ${step()})`;
    expect(r!.outcome).toBe("ok");
  });
  await asSupport((q) => q`select * from app_support_view_open(${id}, 'delivery')`);
}

async function check(page: Page, name: string, fullPage = true) {
  // Measure and photograph only a rendered page. A CSS locator, so an open dialog does not hide the heading.
  await expect(page.locator("h1:visible").first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/support-owner-${name}-${page.viewportSize()!.width === 375 ? "phone" : "desktop"}.png`, fullPage });
}

test.describe.configure({ mode: "serial" });
test.beforeAll(async ({}, info) => {
  const phone = info.project.name === "phone";
  support = postgres(process.env.DATABASE_SUPPORT_URL!, { max: 2, onnotice: () => {} });
  const account = await newSupportAccount();
  fixture = { center: (phone ? CENTER_A : CENTER_B).label, seed: phone ? SEED.A : SEED.B, adminId: account.id, code: account.code, session: account.session };
});
test.afterAll(async () => {
  if (fixture) await deleteSupportFixtures(fixture.seed, fixture.adminId);
  await support?.end({ timeout: 5 });
});

const url = (baseURL: string | undefined, path = PATH) => centerUrl(baseURL, fixture.center, path);
const mine = (page: Page, testId = "support-request") => page.locator(`[data-testid="${testId}"][data-code="${fixture.code}"]:visible`);
const historyRows = (page: Page) => page.locator(`[data-testid^="support-history-"][data-code="${fixture.code}"]:visible`);

test("notification, approve, cancel the approval, approve again, End now, history and audit log", async ({ page, baseURL }) => {
  await signIn(page, baseURL, fixture.center, "owner");
  await page.goto(url(baseURL));
  await check(page, "access-empty");

  const first = await ask("Trung tâm mẫu báo tin nhắn chưa đến phụ huynh.");
  await page.goto(url(baseURL, "/staff/notifications"));
  const notice = page.getByTestId("notification").filter({ hasText: fixture.code });
  await expect(notice.getByTestId("notification-text")).toHaveText(`Bộ phận hỗ trợ (${fixture.code}) xin truy cập trung tâm trong 30 phút. Vui lòng duyệt hoặc từ chối.`);
  await expect(notice).toBeVisible();
  await check(page, "notifications");
  await notice.getByTestId("notification-open").click();
  await expect(page).toHaveURL(url(baseURL));

  await expect(page.getByRole("heading", { name: "Truy cập hỗ trợ", level: 1 })).toBeVisible();
  await expect(mine(page)).toContainText("Chờ bạn duyệt");
  await expect(mine(page)).toContainText("Trung tâm mẫu báo tin nhắn chưa đến phụ huynh.");
  await expect(mine(page)).toContainText("Không xem được");
  await check(page, "request", page.viewportSize()!.width !== 375);
  await mine(page).getByRole("button", { name: "Duyệt", exact: true }).click();
  await expect(page.getByText("Đã duyệt yêu cầu truy cập.")).toBeVisible();
  await expect(mine(page)).toHaveAttribute("data-state", "approved");
  await check(page, "approved");
  await mine(page).getByRole("button", { name: "Hủy duyệt" }).click();
  await expect(page.getByText("Đã hủy duyệt yêu cầu truy cập.")).toBeVisible();
  await expect(historyRows(page)).toContainText("Đã hủy duyệt");

  const second = await ask("Trung tâm mẫu cần kiểm tra lại trạng thái gửi tin.");
  expect(second).not.toBe(first);
  await page.reload();
  await mine(page).getByRole("button", { name: "Duyệt", exact: true }).click();
  await expect(mine(page)).toHaveAttribute("data-state", "approved");
  await openVisit(second);
  await page.reload();
  await expect(mine(page)).toHaveAttribute("data-state", "open");
  await expect(mine(page)).toContainText(/Gửi tin nhắn \(\d{2}:\d{2}\)/);
  await check(page, "access-open");
  await mine(page).getByRole("button", { name: "Kết thúc ngay" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(`Nhân viên hỗ trợ ${fixture.code} sẽ không xem được thêm gì.`);
  await check(page, "access-end");
  await dialog.getByRole("button", { name: "Kết thúc ngay" }).click();
  await expect(page.getByText("Đã kết thúc phiên hỗ trợ.")).toBeVisible();
  await expect(mine(page)).toHaveCount(0);
  await expect(historyRows(page).filter({ hasText: "Đã kết thúc" })).toContainText("Gửi tin nhắn");
  // Support's next read is refused.
  const [after] = await asSupport((q) => q<{ outcome: string }[]>`select * from app_support_view_open(${second}, 'delivery')`);
  expect(after!.outcome).toBe("refused");
  await check(page, "access-history");

  await page.goto(url(baseURL, "/staff/settings/audit-log"));
  const rows = page.locator('[data-testid="audit-row"]:visible, [data-testid="audit-card"]:visible').filter({ hasText: second.slice(0, 8) });
  await expect(rows).toHaveCount(6);
  for (const text of [`Bộ phận hỗ trợ (${fixture.code})`, "Gửi yêu cầu truy cập hỗ trợ", "Duyệt yêu cầu truy cập hỗ trợ", "Mở phiên hỗ trợ", "Xem màn hình trong phiên hỗ trợ: Gửi tin nhắn", "Kết thúc phiên hỗ trợ", "Bị từ chối khi xem trong phiên hỗ trợ: Gửi tin nhắn"]) {
    await expect(rows.filter({ hasText: text }).first(), text).toBeVisible();
  }
  await check(page, "audit-log");
});

test("decline", async ({ page, baseURL }) => {
  await signIn(page, baseURL, fixture.center, "owner");
  await ask("Trung tâm mẫu hỏi về một màn hình hiện chậm.");
  await page.goto(url(baseURL));
  await mine(page).getByRole("button", { name: "Từ chối" }).click();
  await expect(page.getByText("Đã từ chối yêu cầu truy cập.")).toBeVisible();
  await expect(historyRows(page).filter({ hasText: "Đã từ chối" })).toHaveCount(1);

  // The other steps a request can take show in the audit log too, each with the support code (ADR 0027 §8).
  const [declined] = await asSupport((q) => q<{ id: string }[]>`select id from app_support_request_list() where state = 'declined'`);
  // Past requests leave the 24-hour count of three per person and center.
  for (const r of await asSupport((q) => q<{ id: string }[]>`select id from app_support_request_list()`)) await ageSupportAccess(fixture.seed, r.id, "2 days");
  const withdrawn = await ask("Trung tâm mẫu: yêu cầu sẽ được rút lại.");
  await asSupport((q) => q`select app_support_request_withdraw(${withdrawn})`);
  const cancelled = await ask("Trung tâm mẫu: duyệt rồi hủy duyệt.");
  await page.goto(url(baseURL));
  await mine(page).getByRole("button", { name: "Duyệt", exact: true }).click();
  await mine(page).getByRole("button", { name: "Hủy duyệt" }).click();
  await expect(page.getByText("Đã hủy duyệt yêu cầu truy cập.")).toBeVisible();

  await page.goto(url(baseURL, "/staff/settings/audit-log"));
  const rows = page.locator('[data-testid="audit-row"]:visible, [data-testid="audit-card"]:visible');
  for (const [id, text] of [
    [declined!.id, "Từ chối yêu cầu truy cập hỗ trợ"],
    [withdrawn, "Rút yêu cầu truy cập hỗ trợ"],
    [withdrawn, `Bộ phận hỗ trợ (${fixture.code})`],
    [cancelled, "Hủy duyệt yêu cầu truy cập hỗ trợ"],
  ] as const) {
    await expect(rows.filter({ hasText: id.slice(0, 8) }).filter({ hasText: text }).first(), text).toBeVisible();
  }
});

test("other staff are refused and audited", async ({ browser, baseURL }) => {
  for (const role of ["branch_manager", "teacher"] as const) {
    const agent = auditMarker();
    const { page, context } = await signInTagged(browser, baseURL, fixture.center, role, agent, test.info().project.use.viewport ?? null);
    await page.goto(url(baseURL));
    await expect(page.getByText("Bạn không có quyền xem trang này").first()).toBeVisible();
    await expect(page.getByTestId("support-request")).toHaveCount(0);
    await expect.poll(async () => (await deniedEntriesTagged(fixture.seed, seedUser(fixture.seed, role).id, agent)).length).toBe(1);
    if (role === "branch_manager") await check(page, "access-refused");
    await context.close();
  }
});
