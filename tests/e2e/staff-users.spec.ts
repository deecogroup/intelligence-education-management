import { mkdirSync } from "node:fs";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { auditMarker, deleteTeacherLoginFixture, deniedEntriesTagged, insertTeacherLoginFixture, SEED, seedUser, type TeacherLoginFixture } from "./db";
import { deleteLogin, insertLogin, type LoginFixture } from "./password-reset-fixture";
import { branchIdsOf, insertInvitedLogin, deleteLoginsWithPrefix, deliverQueuedInvitation, loginByEmail, signInFailureReasons, staffMessagesOf, userAuditOf } from "./staff-invitation-fixture";
import { fillSignIn, INVALID_MESSAGE, randomTestIp, SEED_PASSWORD, SESSION_COOKIE, signIn } from "./sign-in";
import { contentLoaded } from "./loaded";

// Issue #77: the owner adds staff users with a role and branches, they set a password from an
// emailed link (delivered in the test process with the real minter and a capturing channel, as no
// worker runs in e2e), and deactivated users lose their sessions. Each test makes its own logins
// (own emails, removed afterwards) in the seeded fake center A. Screenshots go to SHOTS_DIR.

const A = SEED.A;
const OWNER = seedUser(A, "owner");
const BM = seedUser(A, "branch_manager");
const NEW_PASSWORD = "MatKhauMoi#2026-xyz";
const OLD_PASSWORD = "MatKhauCu#2026-abc";
const FORBIDDEN = "Bạn không có quyền xem trang này";
const BRANCH1 = A.branches[0].name;
const BRANCH2 = A.branches[1].name;

const isPhone = (info: TestInfo) => info.project.name === "phone";
const usersUrl = (baseURL: string | undefined) => centerUrl(baseURL, CENTER_A.label, "/staff/settings/users");
const prefixOf = (info: TestInfo) => `moi-e2e-${info.project.name}-${info.parallelIndex}-${Date.now().toString(36)}`;
const emailOf = (_info: TestInfo, tag: string) => `${prefix}-${tag}@mau-a.example`;
let prefix = "";
let fixture: LoginFixture | undefined;
let teacherFixture: TeacherLoginFixture | undefined;

test.beforeEach(async ({ page }, info) => {
  prefix = prefixOf(info);
  await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
});
test.afterEach(async () => {
  await deleteLoginsWithPrefix(A, prefix);
  await deleteLogin(A, fixture);
  fixture = undefined;
  await deleteTeacherLoginFixture(A, teacherFixture);
  teacherFixture = undefined;
});

async function shot(page: Page, info: TestInfo, name: string, fullPage = true) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}${name}-${isPhone(info) ? 375 : 1280}.png`, fullPage });
}
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
const rowOf = (page: Page, email: string) => page.locator('[data-testid="user-row"]:visible, [data-testid="user-card"]:visible').filter({ hasText: email });

/** Clicks a row action: a button on the phone cards, an item of the row action menu in the table. */
async function rowAction(page: Page, row: Locator, name: RegExp, opts: { disabled?: boolean } = {}) {
  const menu = row.getByTestId("user-actions");
  if (await menu.count()) {
    await menu.click();
    const item = page.getByRole("menuitem", { name });
    if (opts.disabled) {
      await expect(item).toBeDisabled();
      await page.keyboard.press("Escape");
      return;
    }
    await item.click();
    return;
  }
  const button = row.getByRole("button", { name });
  if (opts.disabled) return expect(button).toBeDisabled();
  await button.click();
}

async function openUsers(page: Page, baseURL: string | undefined) {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(usersUrl(baseURL));
  await expect(page.getByRole("heading", { level: 1, name: "Người dùng" })).toBeVisible();
}

/** Fills the open add/edit dialog. `branches` are branch names to tick (and untick the others). */
async function fillForm(page: Page, v: { name?: string; email?: string; role?: string; branches?: string[] }) {
  const dialog = page.getByTestId("user-dialog");
  if (v.name !== undefined) await dialog.getByLabel("Họ và tên").fill(v.name);
  if (v.email !== undefined) await dialog.getByLabel("Email").fill(v.email);
  if (v.role) await dialog.getByLabel("Vai trò").selectOption({ label: v.role });
  if (v.branches) {
    for (const name of [BRANCH1, BRANCH2]) {
      const box = dialog.getByLabel(name);
      if (await box.count()) await box.setChecked(v.branches.includes(name));
    }
  }
}

async function addUser(page: Page, v: { name: string; email: string; role: string; branches: string[] }) {
  await page.getByTestId("user-add").click();
  await expect(page.getByTestId("user-dialog")).toBeVisible();
  await fillForm(page, v);
  await page.getByTestId("user-save").click();
}

test("AC1, AC8: the owner adds a user, the invitation arrives, the link sets a password, the user signs in", async ({ page, baseURL, browser }, info) => {
  const email = emailOf(info, "an");
  await openUsers(page, baseURL);
  // The seeded invited login is listed as invited, the owner as active.
  await expect(rowOf(page, `nhan.vien.moi@${CENTER_A.label}.example`)).toContainText("Đã mời");
  await expect(rowOf(page, OWNER.email)).toContainText("Tất cả chi nhánh");
  await shot(page, info, "users-list");
  await noOverflow(page);

  await page.getByTestId("user-add").click();
  await expect(page.getByRole("heading", { name: "Thêm người dùng" })).toBeVisible();
  await fillForm(page, { name: "Nguyễn Thị Mẫu", email, role: "Kế toán", branches: [BRANCH1] });
  await shot(page, info, "users-add-form", false);
  await page.getByTestId("user-save").click();
  await expect(page.getByText("Đã thêm người dùng và gửi lời mời.")).toBeVisible();
  await expect(rowOf(page, email)).toContainText("Đã mời");
  await expect(rowOf(page, email)).toContainText("Kế toán");
  await expect(rowOf(page, email)).toContainText(BRANCH1);
  await expect(rowOf(page, email)).toContainText("Chưa đăng nhập");

  const login = (await loginByEmail(A, email))!;
  expect(login).toMatchObject({ status: "invited", role: "accountant", full_name: "Nguyễn Thị Mẫu" });
  expect(await branchIdsOf(A, login.id)).toEqual([CENTER_A.branch1]);
  expect((await staffMessagesOf(A, login.id)).map((m) => [m.message_type, m.status])).toEqual([["staff_invitation", "queued"]]);

  // The worker delivers the email: on the center's own host, valid 72 hours.
  const mail = await deliverQueuedInvitation(A, login.id);
  expect(mail.to).toBe(email);
  expect(mail.subject).toContain(CENTER_A.name);
  expect(mail.text).toContain("72 giờ");
  expect(mail.link).toContain(`://${CENTER_A.label}.`);

  // The link is opened by the invited person (another browser), not the owner.
  const guest = await browser.newContext({ viewport: page.viewportSize() });
  const gp = await guest.newPage();
  await gp.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
  const res = await gp.goto(mail.link);
  expect(res?.status()).toBe(200);
  expect(res?.headers()["referrer-policy"]).toBe("no-referrer");
  await expect(gp.locator('meta[name="referrer"]')).toHaveAttribute("content", "no-referrer");
  await expect(gp.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
  await expect(gp.getByRole("heading", { level: 1, name: "Đặt mật khẩu" })).toBeVisible();
  await shot(gp, info, "set-password");
  await noOverflow(gp);
  // Opening again (a mail scanner) uses nothing up.
  await gp.reload();
  await expect(gp.getByRole("heading", { level: 1, name: "Đặt mật khẩu" })).toBeVisible();
  // A short password and a mismatch are refused in Vietnamese.
  await gp.getByLabel("Mật khẩu", { exact: true }).fill(NEW_PASSWORD);
  await gp.getByLabel("Nhập lại mật khẩu").fill("khac-hoan-toan-123");
  await gp.getByRole("button", { name: "Đặt mật khẩu và kích hoạt" }).click();
  await expect(gp.getByTestId("invite-error")).toContainText("Hai mật khẩu chưa giống nhau");
  // The form resets after an answer: type both again.
  await gp.getByLabel("Mật khẩu", { exact: true }).fill(NEW_PASSWORD);
  await gp.getByLabel("Nhập lại mật khẩu").fill(NEW_PASSWORD);
  await gp.getByRole("button", { name: "Đặt mật khẩu và kích hoạt" }).click();
  await expect(gp).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/login?invited=done"));
  await expect(gp.getByTestId("login-notice")).toHaveText("Đã đặt mật khẩu và kích hoạt tài khoản. Vui lòng đăng nhập.");
  expect((await guest.cookies()).some((c) => c.name === SESSION_COOKIE)).toBe(false);

  // The link is single use.
  await gp.goto(mail.link);
  await expect(gp.getByTestId("invite-state")).toHaveAttribute("data-state", "used");
  await gp.goto(centerUrl(baseURL, CENTER_A.label, "/login"));
  await fillSignIn(gp, email, NEW_PASSWORD);
  await expect(gp).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/staff"));
  await guest.close();

  // The owner's list now shows the user as active, with the last sign-in.
  await page.reload();
  await expect(rowOf(page, email)).toContainText("Đang hoạt động");
  await expect(rowOf(page, email)).not.toContainText("Chưa đăng nhập");

  const audit = await userAuditOf(A, login.id);
  expect(audit.map((a) => [a.action, a.actor_type])).toEqual([
    ["user.invited", "user"],
    ["user.invitation_accepted", "user"],
  ]);
  expect(audit[0].actor_user_id).toBe(OWNER.id);
  expect(audit[0].data).toEqual({ role: "accountant", branchIds: [CENTER_A.branch1] });
  expect(audit[1].actor_user_id).toBe(login.id);
  expect(JSON.stringify(audit)).not.toContain(email);
  expect(JSON.stringify(audit)).not.toContain(mail.link.slice(-43));
});

test("AC2: an email already used in the center is refused in Vietnamese, in any case", async ({ page, baseURL }, info) => {
  const email = emailOf(info, "trung");
  await openUsers(page, baseURL);
  await addUser(page, { name: "Người Một Mẫu", email, role: "Nhân sự", branches: [BRANCH1] });
  await expect(rowOf(page, email)).toBeVisible();
  await addUser(page, { name: "Người Hai Mẫu", email: email.toUpperCase(), role: "Tư vấn viên", branches: [BRANCH2] });
  await expect(page.getByTestId("user-email-error")).toHaveText("Email này đã được dùng cho một người dùng khác của trung tâm.");
  await expect(page.getByTestId("user-dialog")).toBeVisible();
  await expect(page.getByLabel("Email")).toHaveAttribute("aria-invalid", "true");
  // An address that is not an email, and a missing branch.
  await fillForm(page, { email: "khong-phai-email" });
  await page.getByTestId("user-save").click();
  await expect(page.getByTestId("user-email-error")).toHaveText("Vui lòng nhập địa chỉ email hợp lệ.");
  await fillForm(page, { email: emailOf(info, "ba"), branches: [] });
  await page.getByTestId("user-save").click();
  await expect(page.getByTestId("user-branchIds-error")).toHaveText("Vui lòng chọn ít nhất một chi nhánh.");
  await noOverflow(page);
  expect(await loginByEmail(A, emailOf(info, "ba"))).toBeUndefined();
});

test("AC3: changing the role and branches applies on the user's next request and is audited with old and new values", async ({ page, baseURL, browser }, info) => {
  const email = emailOf(info, "sua");
  fixture = await insertLogin(A, { email: `${prefix}-nv@mau-a.example`, password: OLD_PASSWORD, branchId: CENTER_A.branch1 });
  await openUsers(page, baseURL);
  const row = rowOf(page, fixture.email);
  await expect(row).toContainText("Kế toán");
  await expect(row).toContainText("Đang hoạt động");

  // The user is signed in elsewhere and can open the commission statements (an accountant may).
  const other = await browser.newContext({ viewport: page.viewportSize() });
  const op = await other.newPage();
  await op.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
  await op.goto(centerUrl(baseURL, CENTER_A.label, "/login"));
  await fillSignIn(op, fixture.email, OLD_PASSWORD);
  await expect(op).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/staff"));
  await op.goto(centerUrl(baseURL, CENTER_A.label, "/staff/tuition/ledger"));
  await contentLoaded(op);
  await expect(op.getByText(FORBIDDEN)).toHaveCount(0);

  await rowAction(page, row, /^Sửa/);
  await expect(page.getByRole("heading", { name: "Sửa người dùng" })).toBeVisible();
  await fillForm(page, { name: "Tên Mới Mẫu", email, role: "Giáo viên", branches: [BRANCH1, BRANCH2] });
  await shot(page, info, "users-edit-form", false);
  await page.getByTestId("user-save").click();
  await expect(page.getByText("Đã lưu thay đổi.")).toBeVisible();
  await expect(rowOf(page, email)).toContainText("Giáo viên");
  await expect(rowOf(page, email)).toContainText(`${BRANCH1}, ${BRANCH2}`);

  // The other session re-reads role and branches on its next request: a teacher has no tuition ledger.
  await op.goto(centerUrl(baseURL, CENTER_A.label, "/staff/tuition/ledger"));
  await expect(op.getByText(FORBIDDEN)).toBeVisible();
  await other.close();

  expect(await branchIdsOf(A, fixture.userId)).toEqual([CENTER_A.branch1, CENTER_A.branch2].sort());
  const audit = (await userAuditOf(A, fixture.userId)).map((a) => [a.action, a.data]);
  expect(audit).toEqual([
    ["user.updated", { fields: ["fullName", "email"] }],
    ["user.role_changed", { oldRole: "accountant", newRole: "teacher" }],
    ["user.branches_changed", { oldBranchIds: [CENTER_A.branch1], newBranchIds: [CENTER_A.branch1, CENTER_A.branch2].sort() }],
  ]);
  // The login's email changed, so the fixture row is found by its id from here on.
});

test("an owner has no branch picker; the last active owner cannot be deactivated or change role (AC5)", async ({ page, baseURL }, info) => {
  await openUsers(page, baseURL);
  const row = rowOf(page, OWNER.email);
  await rowAction(page, row, /^Ngừng hoạt động/, { disabled: true });
  await rowAction(page, row, /^Sửa/);
  const dialog = page.getByTestId("user-dialog");
  await expect(dialog.getByLabel("Vai trò")).toBeDisabled();
  await expect(dialog.getByTestId("user-all-branches")).toHaveText("Chủ trung tâm có quyền ở tất cả chi nhánh.");
  await expect(dialog.getByTestId("user-branch")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Hủy" }).click();
  // Choosing the owner role in the add form hides the branches too.
  await page.getByTestId("user-add").click();
  await expect(page.getByTestId("user-branch").first()).toBeVisible();
  await page.getByTestId("user-dialog").getByLabel("Vai trò").selectOption({ label: "Chủ trung tâm" });
  await expect(page.getByTestId("user-branch")).toHaveCount(0);
  await noOverflow(page);
  expect(info.project.name).toBeTruthy();
});

test("AC1: resending an invitation ends the earlier link", async ({ page, baseURL }, info) => {
  const email = emailOf(info, "lai");
  await openUsers(page, baseURL);
  await addUser(page, { name: "Người Gửi Lại Mẫu", email, role: "Tư vấn viên", branches: [BRANCH2] });
  await expect(rowOf(page, email)).toBeVisible();
  const login = (await loginByEmail(A, email))!;
  const first = await deliverQueuedInvitation(A, login.id);
  await rowAction(page, rowOf(page, email), /^Gửi lại lời mời/);
  await expect(page.getByText("Đã gửi lại lời mời. Liên kết cũ không còn dùng được.")).toBeVisible();
  const second = await deliverQueuedInvitation(A, login.id);
  expect(second.link).not.toBe(first.link);

  await page.context().clearCookies();
  await page.goto(first.link);
  await expect(page.getByTestId("invite-state")).toHaveAttribute("data-state", "expired");
  await expect(page.getByText("chỉ có hiệu lực trong 72 giờ")).toBeVisible();
  await noOverflow(page);
  await page.goto(second.link);
  await expect(page.getByRole("heading", { level: 1, name: "Đặt mật khẩu" })).toBeVisible();
  expect((await userAuditOf(A, login.id)).map((a) => a.action)).toEqual(["user.invited", "user.invitation_resent"]);
});

test("AC4: deactivating ends the sessions and blocks sign-in; reactivating sends a new invitation", async ({ page, baseURL, browser }, info) => {
  fixture = await insertLogin(A, { email: `${prefix}-roi@mau-a.example`, password: OLD_PASSWORD, branchId: CENTER_A.branch1 });
  const other = await browser.newContext({ viewport: page.viewportSize() });
  const op = await other.newPage();
  await op.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
  await op.goto(centerUrl(baseURL, CENTER_A.label, "/login"));
  await fillSignIn(op, fixture.email, OLD_PASSWORD);
  await expect(op).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/staff"));

  await openUsers(page, baseURL);
  await rowAction(page, rowOf(page, fixture.email), /^Ngừng hoạt động/);
  await expect(page.getByRole("heading", { name: "Ngừng hoạt động người dùng này?" })).toBeVisible();
  await shot(page, info, "users-deactivate-confirm", false);
  await page.getByTestId("user-confirm-yes").click();
  await expect(page.getByText("Đã ngừng hoạt động. Số thiết bị bị đăng xuất: 1.")).toBeVisible();
  await expect(rowOf(page, fixture.email)).toContainText("Ngừng hoạt động");

  // The existing session ended at once.
  await op.goto(centerUrl(baseURL, CENTER_A.label, "/staff"));
  await expect(op).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/login"));
  // The person cannot sign in (the generic answer), the history keeps the row and the name.
  await fillSignIn(op, fixture.email, OLD_PASSWORD);
  await expect(op.getByTestId("login-error")).toHaveText(INVALID_MESSAGE);
  await other.close();
  expect((await loginByEmail(A, fixture.email))?.status).toBe("disabled");

  await rowAction(page, rowOf(page, fixture.email), /^Cho hoạt động lại/);
  await page.getByTestId("user-confirm-yes").click();
  await expect(page.getByText("Đã cho hoạt động lại và gửi lời mời mới.")).toBeVisible();
  await expect(rowOf(page, fixture.email)).toContainText("Đã mời");
  expect((await staffMessagesOf(A, fixture.userId)).map((m) => m.status)).toEqual(["queued"]);
  expect((await userAuditOf(A, fixture.userId)).map((a) => a.action)).toEqual(["user.deactivated", "user.reactivated"]);
  expect((await userAuditOf(A, fixture.userId))[0].data).toEqual({ previousStatus: "active", devicesSignedOut: 1 });
});

test("AC7: an invited user who has not set a password cannot sign in; the reason is recorded as not active", async ({ page, baseURL, browser }, info) => {
  const email = emailOf(info, "chua-kich-hoat");
  await insertInvitedLogin(A, email, CENTER_A.branch1);
  const agent = auditMarker();
  const ctx = await browser.newContext({ userAgent: agent });
  const p = await ctx.newPage();
  await p.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
  await p.goto(centerUrl(baseURL, CENTER_A.label, "/login"));
  await fillSignIn(p, email, SEED_PASSWORD);
  await expect(p.getByTestId("login-error")).toHaveText(INVALID_MESSAGE);
  await ctx.close();
  expect(await signInFailureReasons(A, agent)).toEqual(["account_not_active"]);
  expect(page).toBeTruthy();
});

test("AC6: a branch manager does not see the screen in the menu and gets 403, audited", async ({ browser, baseURL }, info) => {
  const agent = auditMarker();
  const ctx = await browser.newContext({ userAgent: agent, viewport: isPhone(info) ? { width: 375, height: 812 } : { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await contentLoaded(page);
  await expect(page.getByRole("link", { name: "Người dùng", exact: true })).toHaveCount(0);
  await page.goto(usersUrl(baseURL));
  await expect(page.getByText(FORBIDDEN)).toBeVisible();
  await expect(page.getByTestId("user-add")).toHaveCount(0);
  await shot(page, info, "users-forbidden");
  await noOverflow(page);
  const denied = await deniedEntriesTagged(A, BM.id, agent);
  expect(denied.length).toBeGreaterThanOrEqual(1);
  expect(denied[0].data).toMatchObject({ permission: "users.read" });
  await ctx.close();
});

test("the owner sees the menu entry", async ({ page, baseURL }, info) => {
  test.skip(isPhone(info), "the menu is a drawer on phones");
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await expect(page.getByRole("link", { name: "Người dùng", exact: true })).toBeVisible();
});

test("#370 AC1: a login linked to a teacher profile shows a note, keeps its role, and warns (without blocking) when a profile branch is unticked", async ({ page, baseURL }, info) => {
  teacherFixture = await insertTeacherLoginFixture(A, {
    email: `gv-${prefix}@mau-a.example`,
    fullName: `Giáo Viên Gắn Hồ Sơ ${prefix}`,
    branchId: CENTER_A.branch1,
    extraBranchIds: [CENTER_A.branch2],
    password: OLD_PASSWORD,
    isActive: true,
  });
  await openUsers(page, baseURL);
  await rowAction(page, rowOf(page, teacherFixture.email), /^Sửa/);
  const dialog = page.getByTestId("user-dialog");
  await expect(dialog.getByTestId("user-teacher-note")).toContainText("hồ sơ giáo viên");
  await expect(dialog.getByLabel("Vai trò")).toBeDisabled();
  await expect(dialog.getByTestId("user-teacher-branch-warning")).toHaveCount(0);
  await dialog.getByLabel(BRANCH2).setChecked(false);
  const warning = dialog.getByTestId("user-teacher-branch-warning");
  await expect(warning).toContainText(BRANCH2);
  await expect(warning).not.toContainText(BRANCH1);
  await shot(page, info, "users-teacher-linked-warning", false);
  await noOverflow(page);
  await dialog.getByLabel(BRANCH2).setChecked(true);
  await expect(warning).toHaveCount(0);
  await dialog.getByLabel(BRANCH2).setChecked(false);
  // The warning does not block saving.
  await page.getByTestId("user-save").click();
  await expect(page.getByText("Đã lưu thay đổi.")).toBeVisible();
  expect(await branchIdsOf(A, teacherFixture.userId)).toEqual([CENTER_A.branch1]);
  // A login that is not a teacher's has no note.
  await expect(dialog).toBeHidden();
  await expect(rowOf(page, teacherFixture.email)).toContainText(BRANCH1);
  await rowAction(page, rowOf(page, OWNER.email), /^Sửa/);
  await expect(page.getByTestId("user-teacher-note")).toHaveCount(0);
});

test("#370 AC4: at 1280 px each email and the row actions stay on one line, with no horizontal scroll", async ({ page, baseURL }) => {
  test.skip(page.viewportSize()!.width < 1024, "the table view is 1024 px and up");
  fixture = await insertLogin(A, { email: `${prefix}-ten-dai-hon-bon-muoi-ky-tu@mau-a.example`, password: OLD_PASSWORD, branchId: CENTER_A.branch1 });
  expect(fixture.email.length).toBeGreaterThan(40);
  await openUsers(page, baseURL);
  const rows = page.getByTestId("user-row");
  expect(await rows.count()).toBeGreaterThan(1);
  for (const row of await rows.all()) {
    const email = row.locator("td").nth(1);
    const actions = row.locator("td").last();
    // One line box in the email cell's content (the cell itself is as tall as its row).
    const lines = await email.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size;
    });
    expect(lines).toBe(1);
    // The actions cell holds one button and nothing else.
    expect(await actions.locator("button").count()).toBe(1);
    const button = (await actions.getByTestId("user-actions").boundingBox())!;
    const content = await actions.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const b = range.getBoundingClientRect();
      return b.height;
    });
    expect(content).toBeLessThanOrEqual(button.height + 1);
  }
  await noOverflow(page);
  // The menu offers the same actions as before.
  await rowOf(page, fixture.email).getByTestId("user-actions").click();
  await expect(page.getByRole("menuitem")).toHaveText(["Sửa", "Ngừng hoạt động"]);
});
