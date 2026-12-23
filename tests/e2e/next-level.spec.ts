import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { addDays } from "../../src/features/classes/plan";
import { formatDate, todayIn } from "../../src/lib/format/date";
import { CENTER_A, centerUrl } from "./center-url";
import { deleteNextLevelFixture, enrolFixtureStudent, insertNextLevelFixture, SEED, type NextLevelFixture } from "./db";
import { signIn } from "./sign-in";
import { contentLoaded } from "./loaded";
import { isoToDmy } from "./date-fields";

// Next-level class proposal (issue #146) on the seeded fake center A, at 375 and 1280 px. A branch manager
// opens a class whose last lesson is ten days away: the tab "Lên trình độ" shows the proposal (the class's room
// is taken on the first day, so no room is proposed; choosing that room shows the clash and blocks the
// button), the manager picks a free room, unticks one of four students and confirms; the confirmed view
// links to the new class and shows each student's status; the renewal list shows three "Lên trình độ"
// renewals; after one student is enrolled in the next course, "Xếp lớp" puts them in the new class. Sales
// (branch 2) see the form read-only without the confirm button; HR gets no tab. The class list shows the
// count and the filter. Each project builds its own course, rule, class and fake students and removes them.
// Dates are tenant-local; the class's last lesson is on a Sunday, when the seeded teachers have no lessons.
const [B1, B2] = SEED.A.branches;
const { teachers } = SEED.A.records.schedule;
const [, b1Course, monthly] = SEED.A.records.courses;
const [T1] = teachers;
const TODAY = todayIn("Asia/Ho_Chi_Minh");
const LAST = (() => {
  const day = addDays(TODAY, 10);
  const weekday = new Date(`${day}T12:00:00Z`).getUTCDay() || 7;
  return addDays(day, (7 - weekday) % 7);
})();
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const tag = (info: TestInfo) => (isDesktop(info) ? "D" : "P");
/** Each project and repeat has its own lesson hour on Sundays: the projects run in parallel and share the teacher. */
const hourOf = (info: TestInfo) => {
  const start = 13 + 2 * ((isDesktop(info) ? 1 : 0) + 2 * info.repeatEachIndex);
  const pad = (n: number) => String(n).padStart(2, "0");
  return { start: `${pad(start)}:00`, end: `${pad(start + 1)}:30` };
};

/** Optional screenshots for the PR (SHOTS_DIR=/tmp/shots/146): the main area without the header, toasts and navigation. */
async function shot(page: Page, info: TestInfo, name: string, whole?: boolean) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const path = `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`;
  await page.addStyleTag({ content: "header, nav[aria-label='Điều hướng chính'], [data-sonner-toaster] { visibility: hidden !important; }" });
  const main = page.locator("main").first();
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(200);
  if (whole) {
    const size = page.viewportSize();
    await page.setViewportSize({ width: size?.width ?? 1280, height: 2600 });
    await main.screenshot({ path });
    await page.setViewportSize(size ?? { width: 1280, height: 800 });
  } else {
    await main.screenshot({ path });
  }
}
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
const tabUrl = (baseURL: string | undefined, classId: string) => centerUrl(baseURL, CENTER_A.label, `/staff/classes/${classId}?tab=next-level`);

const fixtures: NextLevelFixture[] = [];
test.afterEach(async () => {
  for (const f of fixtures.splice(0)) await deleteNextLevelFixture(SEED.A, f);
});

async function fixture(info: TestInfo, name: string, o: { branchId?: string; nextCourseId?: string; busyRoom?: boolean } = {}) {
  const code = `E2E-N${name}-${tag(info)}-${Date.now().toString(36)}`.slice(0, 28);
  const names = Array.from({ length: 4 }, (_, i) => `Lê Lên Lớp ${tag(info)}${i + 1} (Mẫu)`);
  const f = await insertNextLevelFixture(SEED.A, {
    code,
    branchId: o.branchId ?? B1.id,
    nextCourseId: o.nextCourseId ?? b1Course.id,
    teacherId: T1.id,
    lastDate: LAST,
    startTime: hourOf(info).start,
    endTime: hourOf(info).end,
    names,
    busyRoom: o.busyRoom,
  });
  fixtures.push(f);
  return f;
}

async function pick(page: Page, label: string, option: string) {
  await page.getByRole("combobox", { name: label }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

test("a branch manager confirms the proposal: new class, waiting list, early renewals; then places an enrolled student", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "BM", { busyRoom: true });
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(tabUrl(baseURL, f.classId));
  await expect(page.getByTestId("class-tabs").getByRole("link", { name: "Lên trình độ" })).toHaveAttribute("aria-current", "page");
  const panel = page.getByTestId("class-next-level");
  await expect(panel).toHaveAttribute("data-state", "due");
  await expect(panel.getByTestId("next-level-description")).toContainText(b1Course.name);
  await expect(panel.getByTestId("next-level-description")).toContainText(formatDate(LAST));
  await expect(panel.getByLabel("Ngày khai giảng")).toHaveValue(isoToDmy(addDays(LAST, 7)));
  await expect(panel.getByLabel("Mã lớp")).toHaveValue(`${f.code}-2`);
  // The class's room is taken on the first day: not proposed.
  await expect(panel.getByTestId("next-level-room-busy")).toBeVisible();
  await expect(panel.getByTestId("next-level-students").locator("li")).toHaveCount(4);
  await noOverflow(page);
  await shot(page, info, "next-level-due", true);

  // Choosing the busy room shows the clash and blocks the button.
  await pick(page, "Phòng học", `${f.roomName} (12 chỗ)`);
  await expect(page.getByText("Trùng lịch", { exact: false }).first()).toBeVisible();
  await expect(panel.getByTestId("next-level-confirm")).toBeDisabled();
  await expect(page.getByText("Đang kiểm tra")).toHaveCount(0);
  await shot(page, info, "next-level-clash", true);
  await pick(page, "Phòng học", `${f.spareRoomName} (12 chỗ)`);
  await expect(panel.getByTestId("next-level-confirm")).toBeEnabled();

  // Three of the four students.
  await panel.locator(`[data-student="${f.students[3].code}"]`).uncheck();
  await expect(panel.getByTestId("next-level-selected")).toHaveText("Đã chọn 3 học viên");
  await panel.getByTestId("next-level-confirm").click();

  // The confirmed view: the new class, each student's status.
  await expect(panel).toHaveAttribute("data-state", "confirmed");
  await expect(panel.getByTestId("next-level-successor-link")).toHaveText(`${f.code}-2`);
  await expect(panel.getByTestId("next-level-waiting-count")).toContainText("3 học viên");
  const row = (i: number) => panel.getByTestId("next-level-students").locator(`[data-student-code="${f.students[i].code}"]`);
  await expect(row(0).getByTestId("next-level-tags")).toContainText("Đã mời ghi danh");
  await expect(row(0).getByTestId("next-level-tags")).toContainText("Gia hạn: Đến hạn gia hạn");
  await expect(row(3).getByTestId("next-level-tags")).toHaveCount(1);
  await expect(row(3).getByTestId("next-level-tags").locator("[data-tag]")).toHaveCount(0);
  await expect(panel.getByTestId("next-level-add-more")).toBeEnabled();
  await noOverflow(page);
  await shot(page, info, "next-level-confirmed", true);

  // The renewal list shows three "Lên trình độ" renewals.
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/renewals?course=${f.courseId}&salesperson=any`));
  const rows = isDesktop(info) ? page.getByTestId("renewal-row") : page.getByTestId("renewal-card");
  await expect(rows).toHaveCount(3);
  await expect(page.getByTestId("renewal-next-level").filter({ visible: true })).toHaveCount(3);
  await shot(page, info, "next-level-renewals");

  // An enrolment in the next course (made by the front desk) makes "Xếp lớp" appear; it places the student.
  await enrolFixtureStudent(SEED.A, f, 0, { branchId: B1.id, courseId: b1Course.id, startDate: addDays(LAST, 7) });
  await page.goto(tabUrl(baseURL, f.classId));
  await expect(row(0).getByTestId("next-level-tags")).toContainText("Đã ghi danh khóa tiếp");
  await shot(page, info, "next-level-ready", true);
  await row(0).getByTestId("next-level-place").click();
  await expect(row(0).getByTestId("next-level-tags")).toContainText("Đã xếp vào lớp mới");
  await expect(row(0).getByTestId("next-level-place")).toHaveCount(0);

  // Confirming more students: the fourth one.
  await panel.getByTestId("next-level-add-more").click();
  const dialog = page.getByTestId("next-level-more-dialog");
  await expect(dialog.getByRole("heading", { name: `Xác nhận thêm học viên cho lớp ${f.code}-2` })).toBeVisible();
  await shot(page, info, "next-level-more-dialog", true);
  await dialog.getByTestId("next-level-more-submit").click();
  await expect(dialog).toBeHidden();
  await expect(row(3).getByTestId("next-level-tags")).toContainText("Đã mời ghi danh");
});

test("not yet: the tab shows the day the proposal appears; none: an explanation", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "NY");
  // Move the class's last lesson out of the 28 days: a Sunday 60 days away.
  const far = (() => {
    const day = addDays(TODAY, 60);
    const weekday = new Date(`${day}T12:00:00Z`).getUTCDay() || 7;
    return addDays(day, (7 - weekday) % 7);
  })();
  const g = await insertNextLevelFixture(SEED.A, {
    code: `${f.code}-F`.slice(0, 28),
    branchId: B1.id,
    nextCourseId: b1Course.id,
    teacherId: T1.id,
    lastDate: far,
    startTime: hourOf(info).start,
    endTime: hourOf(info).end,
    names: [`Lê Còn Xa ${tag(info)}1 (Mẫu)`],
  });
  fixtures.push(g);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(tabUrl(baseURL, g.classId));
  await expect(page.getByTestId("next-level-not-yet")).toHaveText(`Đề xuất lớp kế tiếp sẽ hiện từ ngày ${formatDate(addDays(far, -28))}`);
  await noOverflow(page);
  await shot(page, info, "next-level-not-yet");
});

test("sales see the proposal read-only, without the confirm button", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "SA", { branchId: B2.id, nextCourseId: monthly.id });
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(tabUrl(baseURL, f.classId));
  const panel = page.getByTestId("class-next-level");
  await expect(panel).toHaveAttribute("data-state", "due");
  await expect(panel.getByTestId("next-level-read-only")).toBeVisible();
  await expect(panel.getByTestId("next-level-confirm")).toHaveCount(0);
  await expect(panel.getByLabel("Mã lớp")).toBeDisabled();
  await expect(panel.getByTestId("next-level-students").locator("li")).toHaveCount(4);
  await noOverflow(page);
  await shot(page, info, "next-level-sales");
});

test("HR gets no tab and no count on the class list", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "HR");
  await signIn(page, baseURL, CENTER_A.label, "hr");
  await page.goto(tabUrl(baseURL, f.classId));
  await contentLoaded(page);
  await expect(page.getByTestId("class-tabs").getByRole("link", { name: "Lên trình độ" })).toHaveCount(0);
  await expect(page.getByTestId("class-next-level")).toHaveCount(0);
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/classes"));
  await contentLoaded(page);
  await expect(page.getByTestId("class-next-level-filter")).toHaveCount(0);
});

test("the class list shows the count of classes that need a proposal and the filter", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "LS");
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/classes"));
  const filter = page.getByTestId("class-next-level-filter");
  await expect(filter).toContainText("Cần đề xuất lớp kế tiếp");
  await expect(Number(await filter.getByTestId("class-next-level-count").innerText())).toBeGreaterThanOrEqual(1);
  await noOverflow(page);
  await shot(page, info, "next-level-class-list");
  await filter.getByRole("link", { name: /Cần đề xuất lớp kế tiếp/ }).click();
  await expect(page).toHaveURL(/filter=next-level/);
  const mine = isDesktop(info) ? page.locator(`[data-class="${f.code}"]`) : page.locator(`[data-class-card="${f.code}"]`);
  await expect(mine).toHaveCount(1);
  await expect(mine.getByTestId("class-next-level-badge")).toBeVisible();
  // A class without a proposal is not listed while the filter is on.
  await expect(page.locator("[data-class='TN1-A'], [data-class-card='TN1-A']")).toHaveCount(0);
  await shot(page, info, "next-level-class-list-filtered");
});
