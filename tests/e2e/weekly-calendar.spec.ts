import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { addDays, mondayOf, toLocal } from "../../src/features/classes/plan";
import { formatDateRange } from "../../src/lib/format/date";
import { CENTER_A, centerUrl } from "./center-url";
import { SEED } from "./db";
import { signIn } from "./sign-in";

// Weekly calendar (issue #140) on the seeded fake center A at phone (375 px) and desktop (1280 px), with
// FEATURE_WEEKLY_CALENDAR=on and FEATURE_SESSION_CHANGES=on (playwright.config.ts). Read only: it reads the seed's
// week of TN1-A (branch 1, Mon and Wed 18:00-19:30, room 101, teacher 1) and TN1-B (branch 2, Fri 17:30-19:00, teacher 1)
// and writes nothing (the session editor is opened and closed without saving).
//  - AC1, AC3: the manager switches room, teacher and class views, sees class, time, room and teacher, and a
//    click on a session opens the session editor.
//  - AC2: teacher 1's branch 2 class shows as "Bận" with times only in branch 1's teacher view.
//  - AC4: HR and the accountant open a read-only detail; a teacher is refused.
//  - AC5: at 375 px the day-by-day list, not the grid, is shown and nothing scrolls sideways.
const VN = "Asia/Ho_Chi_Minh";
const [B1] = SEED.A.branches.map((b) => b.id);
const { classes, sessions, teachers } = SEED.A.records.schedule;
const TNA = classes.find((c) => c.code === "TN1-A")!;
const TNB = classes.find((c) => c.code === "TN1-B")!;
const [T1] = teachers;
const FORBIDDEN_TEXT = "Bạn không có quyền xem trang này";
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const local = (iso: string) => toLocal(new Date(iso), VN).date;

/** A week with a scheduled, not yet taught TN1-A session and a TN1-B session of teacher 1 (the Friday busy time at branch 2). */
const WEEK = (() => {
  for (const s of sessions.filter((x) => x.classId === TNA.id && x.status === "scheduled").sort((a, b) => a.startsAt.localeCompare(b.startsAt))) {
    const monday = mondayOf(local(s.startsAt));
    if (sessions.some((x) => x.classId === TNB.id && x.status !== "cancelled" && mondayOf(local(x.startsAt)) === monday)) return monday;
  }
  throw new Error("the seed has no week with both classes");
})();
const url = (baseURL: string | undefined, query = "") => centerUrl(baseURL, CENTER_A.label, `/staff/schedule?branch=${B1}&week=${WEEK}${query}`);
const items = (page: Page) => page.locator('[data-testid="calendar-item"]:visible');
const sessionItem = (page: Page) => items(page).filter({ hasText: TNA.code }).first();

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}
async function noHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}
if (process.env.SHOTS_DIR) test.use({ deviceScaleFactor: 2 });

test("AC1, AC5: the manager switches room, teacher and class views of the week", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(url(baseURL));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Lịch tuần");
  await expect(page.getByTestId("timetable-week")).toHaveText(`Tuần ${formatDateRange(WEEK, addDays(WEEK, 6))}`);
  const views = page.getByTestId("calendar-views");
  await expect(views.locator('[aria-current="page"]')).toHaveText("Phòng học");

  // Room view: the class, its time, room and teacher.
  const first = sessionItem(page);
  await expect(first).toContainText("18:00–19:30");
  await expect(first).toContainText(T1.fullName);
  if (isDesktop(info)) await expect(page.locator('[data-line="' + SEED.A.records.schedule.rooms[0].id + '"]')).toBeVisible();
  await shot(page, info, "room");

  // Teacher view: teacher 1 with the class and the room; the branch 2 class only as busy.
  await views.getByRole("link", { name: "Giáo viên" }).click();
  await expect(views.locator('[aria-current="page"]')).toHaveText("Giáo viên");
  await expect(page).toHaveURL(/view=teacher/);
  await expect(sessionItem(page)).toContainText(SEED.A.records.schedule.rooms[0].name);
  const busy = page.locator('[data-testid="calendar-busy"]:visible').first();
  await expect(busy).toContainText("Bận");
  await expect(busy).toContainText("17:30–19:00");
  await expect(page.getByText(TNB.code)).toHaveCount(0);
  await expect(page.getByTestId("calendar-busy-note")).toContainText("hiện là “Nghỉ”");
  await shot(page, info, "teacher");

  // Class view: one line per class of the week.
  await views.getByRole("link", { name: "Lớp học" }).click();
  await expect(page).toHaveURL(/view=class/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Lịch tuần");
  await expect(sessionItem(page)).toBeVisible();
  await shot(page, info, "class");
  await noHorizontalScroll(page);
});

test("AC5: at 375 px a day-by-day list, at 1280 px the grid", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  await expect(sessionItem(page)).toBeVisible();
  if (isDesktop(info)) {
    await expect(page.getByTestId("calendar-grid")).toBeVisible();
    await expect(page.getByTestId("calendar-list")).toBeHidden();
  } else {
    await expect(page.getByTestId("calendar-list")).toBeVisible();
    await expect(page.getByTestId("calendar-grid")).toBeHidden();
    await expect(page.getByTestId("calendar-list").locator("[data-day]")).toHaveCount(7);
  }
  await noHorizontalScroll(page);
});

test("AC3: a click on a session opens the session editor for a manager (nothing is saved)", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(url(baseURL));
  await sessionItem(page).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: /^Dời buổi \d+$/ })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
});

test("AC3, AC4: HR and the accountant open a read-only detail, not the editor", async ({ page, baseURL }, info) => {
  for (const role of ["hr", "accountant"]) {
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(url(baseURL));
    await expect(page.getByText("Bạn chỉ xem được lịch, không đổi được lịch học.")).toBeVisible();
    await sessionItem(page).click();
    const detail = page.getByTestId("calendar-detail");
    await expect(detail).toBeVisible();
    await expect(detail).toContainText(TNA.name);
    await expect(detail).toContainText("18:00–19:30");
    await expect(page.getByRole("heading", { name: /^Dời buổi/ })).toHaveCount(0);
    if (role === "hr") await shot(page, info, "detail");
    await page.keyboard.press("Escape");
    // The teacher view's note: HR reads leave ("Nghỉ"), the accountant does not and is told so.
    await page.goto(url(baseURL, "&view=teacher"));
    const note = page.getByTestId("calendar-busy-note");
    if (role === "hr") await expect(note).toContainText("hiện là “Nghỉ”");
    else {
      // #553: the accountant sees leave only as a neutral "Bận" (no "Nghỉ", no reason); the note says so.
      await expect(note).toContainText("Không hiển thị lý do");
      await expect(note).not.toContainText("hiện là “Nghỉ”");
      await expect(page.getByTestId("calendar-leave")).toHaveCount(0);
    }
    await page.context().clearCookies();
  }
});

test("AC4: a teacher is refused and uses their own timetable", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "teacher");
  await page.goto(url(baseURL));
  await expect(page.getByText(FORBIDDEN_TEXT)).toBeVisible();
  await expect(page.getByTestId("calendar-views")).toHaveCount(0);
});
