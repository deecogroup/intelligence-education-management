import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { todayIn } from "../../src/lib/format/date";
import { CENTER_A, centerUrl } from "./center-url";
import { deletePausesOf, deletePaymentFixture, insertPauseFixture, insertScheduleFixture, pausesOf, SEED, type ScheduleFixture } from "./db";
import { signIn } from "./sign-in";
import { contentLoaded } from "./loaded";

// Pause flow (issue #123), basic happy paths on the seeded fake center at 375 px and 1280 px (both
// projects run the visible tests; permission checks run once, on the desktop project). QA extends
// it. Each test makes its own fake student and enrolment, removed afterwards with its pauses.
// - AC1, AC2: the branch manager pauses a session-based enrolment: the dialog shows the effect (sessions
//   left stay as they are), the pause is listed, the sessions are recorded as frozen.
// - AC4: a branch manager cannot save a pause longer than the limit (60 days); the owner can.
// - Change the end, end today, cancel.
// - AC3: the returns list shows a student with no class to go back to, highlighted.
// - AC5: sales see the dates on the student profile but no pause card; the accountant sees the card read-only;
//   HR and teachers get 403 on the returns page.
const A = SEED.A;
const [A1, A2] = A.branches;
const TZ = "Asia/Ho_Chi_Minh";
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const display = (iso: string) => iso.split("-").reverse().join("/");
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const sessionsCourse = (branchId: string) => A.records.courses.find((c) => c.branchIds.includes(branchId) && c.billingUnit === "sessions" && c.feeVnd > 0)!;

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

const fixtures: ScheduleFixture[] = [];
test.afterEach(async () => {
  for (const f of fixtures.splice(0)) {
    await deletePausesOf(A, f.enrolmentId);
    await deletePaymentFixture(A, f);
  }
});

async function fixture(info: TestInfo, label: string, branchId: string) {
  const tag = `${label}${isDesktop(info) ? "D" : "P"}${Date.now().toString(36)}`;
  const name = `Học Viên Bảo Lưu ${tag} (mẫu)`;
  const course = sessionsCourse(branchId);
  const f = await insertScheduleFixture(A, { code: `E2E-PA-${tag}`.slice(0, 40), fullName: name, branchId, courseId: course.id, startDate: addDays(todayIn(TZ), -30), priceVnd: 6_000_000 });
  fixtures.push(f);
  return { ...f, name, sessions: course.sessionCount ?? 0 };
}
const enrolmentPath = (f: ScheduleFixture) => `/staff/students/${f.studentId}/enrolments/${f.enrolmentId}`;
async function open(page: Page, baseURL: string | undefined, path: string, role: string) {
  await page.context().clearCookies();
  await signIn(page, baseURL, CENTER_A.label, role);
  await page.goto(centerUrl(baseURL, CENTER_A.label, path));
  await contentLoaded(page);
}
const card = (page: Page) => page.getByTestId("enrolment-pauses");
const dialog = (page: Page) => page.getByTestId("pause-dialog");

test("AC1, AC2: the branch manager pauses a session-based enrolment; the pause is listed and the sessions are frozen", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "P", A1.id);
  const from = addDays(todayIn(TZ), 7);
  const to = addDays(todayIn(TZ), 20);
  await open(page, baseURL, enrolmentPath(f), "branch_manager");
  await expect(card(page)).toBeVisible();
  await expect(card(page).getByTestId("pause-none")).toBeVisible();
  await shot(page, info, "pause-card");
  await noOverflow(page);
  await card(page).getByTestId("pause-open").click();
  const d = dialog(page);
  await d.getByTestId("pause-from").fill(display(from));
  await d.getByTestId("pause-to").fill(display(to));
  await d.getByTestId("pause-reason").fill("Gia đình đi xa (mẫu)");
  await expect(d.getByTestId("pause-effect")).toContainText("14 ngày");
  await expect(d.getByTestId("pause-effect-sessions")).toContainText("được giữ nguyên");
  await shot(page, info, "pause-dialog");
  await noOverflow(page);
  await d.getByTestId("pause-save").click();
  await expect(d.getByTestId("pause-done")).toContainText("Đã bảo lưu 14 ngày");
  await d.getByTestId("pause-done-close").click();
  await expect(card(page).getByTestId("pause-item")).toHaveCount(1);
  await expect(card(page).getByTestId("pause-item")).toContainText("Sắp bắt đầu");
  await shot(page, info, "pause-listed");
  await noOverflow(page);
  const [row] = await pausesOf(A, f.enrolmentId);
  expect(row).toMatchObject({ starts_on: from, ends_on: to, reason: "Gia đình đi xa (mẫu)", status: "active", sessions_frozen: f.sessions });
});

test("AC4: a branch manager cannot save a pause longer than the limit", async ({ page, baseURL }, info) => {
  test.skip(!isDesktop(info), "runs once (desktop project)");
  const f = await fixture(info, "L", A1.id);
  await open(page, baseURL, enrolmentPath(f), "branch_manager");
  await card(page).getByTestId("pause-open").click();
  const d = dialog(page);
  await d.getByTestId("pause-from").fill(display(addDays(todayIn(TZ), 1)));
  await d.getByTestId("pause-to").fill(display(addDays(todayIn(TZ), 70)));
  await d.getByTestId("pause-reason").fill("Về quê (mẫu)");
  await expect(d.getByTestId("pause-owner-needed")).toContainText("chủ trung tâm");
  await d.getByTestId("pause-save").click();
  await expect(d).toContainText("cần chủ trung tâm");
  expect(await pausesOf(A, f.enrolmentId)).toHaveLength(0);
});

test("the owner changes the end of a pause, ends it today, and cancels another", async ({ page, baseURL }, info) => {
  test.skip(!isDesktop(info), "runs once (desktop project)");
  const f = await fixture(info, "C", A1.id);
  const today = todayIn(TZ);
  await insertPauseFixture(A, { enrolmentId: f.enrolmentId, branchId: A1.id, startsOn: addDays(today, -2), endsOn: addDays(today, 10) });
  await open(page, baseURL, enrolmentPath(f), "owner");
  const item = card(page).getByTestId("pause-item").first();
  await expect(item).toContainText("Đang bảo lưu");
  await item.getByTestId("pause-changeEnd").click();
  await page.getByTestId("pause-new-end").fill(display(addDays(today, 15)));
  await page.getByTestId("pause-changeEnd-confirm").click();
  await expect(card(page).getByTestId("pause-item").first()).toContainText(display(addDays(today, 15)).slice(0, 5));
  expect((await pausesOf(A, f.enrolmentId))[0].ends_on).toBe(addDays(today, 15));
  await card(page).getByTestId("pause-endToday").click();
  await page.getByTestId("pause-endToday-confirm").click();
  await expect(card(page).getByTestId("pause-item").first()).toContainText("Đã kết thúc");
  expect((await pausesOf(A, f.enrolmentId))[0].ends_on).toBe(addDays(today, -1));
  // A later pause, cancelled.
  await insertPauseFixture(A, { enrolmentId: f.enrolmentId, branchId: A1.id, startsOn: addDays(today, 30), endsOn: addDays(today, 35) });
  await page.reload();
  await card(page).getByTestId("pause-cancel").click();
  await page.getByTestId("pause-cancel-confirm").click();
  await expect(card(page).locator('[data-phase="cancelled"]')).toHaveCount(1);
});

test("AC3: the returns list highlights a student with no class to go back to", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "R", A1.id);
  const today = todayIn(TZ);
  await insertPauseFixture(A, { enrolmentId: f.enrolmentId, branchId: A1.id, startsOn: addDays(today, -3), endsOn: addDays(today, 3) });
  await open(page, baseURL, "/staff/tuition/pause-returns", "branch_manager");
  const row = page.locator('[data-testid="pause-return-row"]:visible, [data-testid="pause-return-card"]:visible').filter({ hasText: f.name });
  await expect(row).toHaveCount(1);
  await expect(row.getByTestId("pause-return-state")).toHaveAttribute("data-state", "no_class");
  await expect(row).toContainText("Chưa có lớp");
  await shot(page, info, "pause-returns");
  await noOverflow(page);
});

test("AC5: sales see the dates on the profile and no pause card; the accountant sees it read-only; HR and teachers are refused", async ({ page, baseURL }, info) => {
  test.skip(!isDesktop(info), "permission checks run once (desktop project)");
  const f = await fixture(info, "S", A2.id);
  const today = todayIn(TZ);
  await insertPauseFixture(A, { enrolmentId: f.enrolmentId, branchId: A2.id, startsOn: addDays(today, 5), endsOn: addDays(today, 12), reason: "Lý do riêng (mẫu)" });
  await open(page, baseURL, `/staff/students/${f.studentId}`, "sales");
  await expect(page.locator('[data-testid="profile-paused"]:visible').first()).toContainText("Bảo lưu");
  await expect(page.getByText("Lý do riêng (mẫu)")).toHaveCount(0);
  await page.goto(centerUrl(baseURL, CENTER_A.label, enrolmentPath(f)));
  await contentLoaded(page);
  await expect(card(page)).toHaveCount(0);
  await open(page, baseURL, enrolmentPath(f), "accountant");
  await expect(card(page)).toBeVisible();
  await expect(card(page)).toContainText("Lý do riêng (mẫu)");
  await expect(card(page).getByTestId("pause-open")).toHaveCount(0);
  await expect(card(page).getByTestId("pause-actions")).toHaveCount(0);
  for (const role of ["sales", "hr", "teacher"]) {
    await open(page, baseURL, "/staff/tuition/pause-returns", role);
    await expect(page.getByText("Bạn không có quyền xem trang này")).toBeVisible();
  }
});

test("AC5 (QA): a branch manager of another branch cannot open or pause the enrolment; sales, HR and teachers get no pause card", async ({ page, baseURL }, info) => {
  test.skip(!isDesktop(info), "permission checks run once (desktop project)");
  const f = await fixture(info, "X", A2.id); // branch 2; the seeded branch manager works at branch 1 only
  await open(page, baseURL, enrolmentPath(f), "branch_manager");
  await expect(card(page)).toHaveCount(0);
  await expect(page.getByTestId("pause-open")).toHaveCount(0);
  await expect(page.getByText(f.name)).toHaveCount(0);
  for (const role of ["sales", "hr", "teacher"]) {
    await open(page, baseURL, enrolmentPath(f), role);
    await expect(card(page)).toHaveCount(0);
    await expect(page.getByTestId("pause-open")).toHaveCount(0);
  }
  expect(await pausesOf(A, f.enrolmentId)).toHaveLength(0);
});
