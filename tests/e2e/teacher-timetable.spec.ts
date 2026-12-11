import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { addDays, localToUtc, mondayOf, toLocal } from "../../src/features/classes/plan";
import { formatDate, formatDateRange, formatDayMonth, formatTimeRange, todayIn } from "../../src/lib/format/date";
import { CENTER_A, centerUrl } from "./center-url";
import {
  deleteRosterFixture,
  deleteTeacherLoginFixture,
  insertTeacherLoginFixture,
  insertTimetableFixture,
  SEED,
  type RosterFixture,
  type TeacherLoginFixture,
} from "./db";
import { fillSignIn, randomTestIp, SEED_PASSWORD, signIn } from "./sign-in";

// Teacher timetable (issue #40) on the seeded fake center A. Phone (375 px): the teacher's
// "Hôm nay" with today's sessions in time order and a cancelled one marked (AC1, AC5), the
// session page with names and the attendance action (AC3; issue #41), the week view with
// both branches labelled, previous / next weeks and a closure by name (AC2, AC4, AC5), no
// horizontal scroll and 44 px tap targets (AC6), another teacher's session as a 404 (AC7).
// Desktop (1280 px): a branch-1 manager opens teacher 1's timetable from the teacher list, with
// branch-2 sessions shown only as busy (AC7); sales are refused; the owner and a branch manager
// on /teacher are pointed to the teacher list. A fake teacher login whose only profile is
// deactivated sees the "contact the branch manager" state (AC8). The seeded week is derived
// from the seed data, not hard-coded. Each project builds its own
// class with sessions today (06:00 / 07:00 local, before any seed session) and removes it.
const VN = "Asia/Ho_Chi_Minh";
const [B1, B2] = SEED.A.branches;
const { teachers, classes, sessions, holidays } = SEED.A.records.schedule;
const [starters] = SEED.A.records.courses;
const [T1] = teachers;
const tn1a = classes.find((c) => c.code === "TN1-A")!;
const gtb1 = classes.find((c) => c.code === "GT-B1")!;
const tn1b = classes.find((c) => c.code === "TN1-B")!;
const otherTeachersSession = sessions.find((s) => s.classId === gtb1.id && s.substituteTeacherId === null)!;

// The seeded week, derived from the seed (not hard-coded): the week of the session teacher 1
// covers as a substitute. Teacher 1 teaches TN1-A (branch 1) and TN1-B (branch 2) in it too.
const local = (iso: string) => toLocal(new Date(iso), VN);
const covered = sessions.find((s) => s.substituteTeacherId === T1.id)!;
const WEEK = mondayOf(local(covered.startsAt).date);
const WEEK_END = addDays(WEEK, 6);
const inWeek = (classId: string) =>
  sessions.filter((s) => s.classId === classId && s.status !== "cancelled" && WEEK <= local(s.startsAt).date && local(s.startsAt).date <= WEEK_END);
const tn1aDay = local(inWeek(tn1a.id)[0].startsAt).date;
const coveredDay = local(covered.startsAt).date;
const tn1b0 = inWeek(tn1b.id)[0];
const tn1bDay = local(tn1b0.startsAt).date;
const t1Days = new Set([...inWeek(tn1a.id), ...inWeek(tn1b.id), covered].map((s) => local(s.startsAt).date));
const freeDay = Array.from({ length: 7 }, (_, i) => addDays(WEEK, i)).find((d) => !t1Days.has(d))!;
const weekLabel = (monday: string) => `Tuần ${formatDateRange(monday, addDays(monday, 6))}`;
// The closures (center-wide, branch 2) fall in the week after.
const NEXT_WEEK = addDays(WEEK, 7);
const NOT_FOUND = "Không tìm thấy trang";
const FORBIDDEN = "Bạn không có quyền xem trang này";

const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const WEEKDAYS = ["Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy", "Chủ nhật"];
const weekdayName = (date: string) => WEEKDAYS[(new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7];

/** Optional screenshots for the PR (SHOTS_DIR=/tmp/shots/40). */
async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

/** Every visible link and button in the main content is at least 44 px tall (phone). */
async function expectTouchTargets(page: Page) {
  const boxes = await page
    .locator("main a:visible, main button:visible")
    .evaluateAll((els) => els.map((e) => ({ text: (e.textContent ?? "").trim() || e.getAttribute("aria-label"), h: e.getBoundingClientRect().height })));
  expect(boxes.length).toBeGreaterThan(0);
  for (const b of boxes) expect(b.h, `${b.text}`).toBeGreaterThanOrEqual(44);
}

const fixtures: RosterFixture[] = [];
test.afterAll(async () => {
  for (const f of fixtures.splice(0)) await deleteRosterFixture(SEED.A, f);
});

test("phone: today's sessions, the session page with names, the week view (teacher)", async ({ page, baseURL }, info) => {
  test.skip(isDesktop(info), "phone-first screens (375 px)");
  const today = todayIn(VN);
  const code = `E2E-TT-${Date.now().toString(36)}`.slice(0, 30);
  const names = ["Học Viên Lịch Dạy Một (Mẫu)", "Học Viên Lịch Dạy Hai (Mẫu)"];
  const f = await insertTimetableFixture(SEED.A, {
    code,
    branchId: B2.id,
    courseId: starters.id,
    teacherId: T1.id,
    startDate: today,
    names,
    sessions: [
      { startsAt: localToUtc(today, "06:00", VN), endsAt: localToUtc(today, "06:45", VN), status: "cancelled" },
      { startsAt: localToUtc(today, "06:50", VN), endsAt: localToUtc(today, "07:40", VN) },
    ],
  });
  fixtures.push(f);
  const [cancelledId, sessionId] = f.sessionIds;

  await signIn(page, baseURL, CENTER_A.label, "teacher");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/teacher"));
  await expect(page.getByRole("heading", { level: 1, name: "Hôm nay" })).toBeVisible();
  await expect(page.getByTestId("timetable-today-date")).toContainText(formatDate(today));
  const cards = page.getByTestId("timetable-session");
  // In time order; the fixture's sessions are the first of the day (seed sessions start later).
  await expect(cards.nth(0)).toHaveAttribute("data-session-id", cancelledId);
  await expect(cards.nth(1)).toHaveAttribute("data-session-id", sessionId);
  const cancelled = cards.nth(0);
  await expect(cancelled).toHaveAttribute("data-status", "cancelled");
  await expect(cancelled.getByText("Đã hủy")).toBeVisible();
  const card = cards.nth(1);
  await expect(card).toContainText("06:50–07:40");
  await expect(card).toContainText(code);
  await expect(card).toContainText(`Phòng ${code}`);
  await expect(card).toContainText(B2.name);
  await expectNoHorizontalScroll(page);
  await expectTouchTargets(page);
  await shot(page, info, "today");

  // AC3: tap opens the session page with the roster (names only) and the attendance action.
  await card.click();
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, `/teacher/sessions/${sessionId}`));
  await expect(page.getByRole("heading", { level: 1, name: code })).toBeVisible();
  const roster = page.getByTestId("session-roster");
  for (const n of names) await expect(roster.getByText(n)).toBeVisible();
  await expect(roster.getByText(`${code}-1`)).toHaveCount(0); // no student codes
  // The attendance action (issue #41): open from 30 minutes before the start (06:20 local).
  await expect(page.getByTestId("attendance-action")).toHaveText("Điểm danh");
  if (toLocal(new Date(), VN).time >= "06:20") {
    await expect(page.getByTestId("attendance-action")).toHaveAttribute("href", `/teacher/sessions/${sessionId}/attendance`);
  } else {
    await expect(page.getByTestId("attendance-action")).toBeDisabled();
    await expect(page.getByText(`Điểm danh mở lúc 06:20 ngày ${formatDate(today)}.`)).toBeVisible();
  }
  await expect(page.getByTestId("session-time")).toHaveText(`${weekdayName(today)}, ${formatDate(today)} · 06:50–07:40`);
  await expectNoHorizontalScroll(page);
  await expectTouchTargets(page);
  await shot(page, info, "session");

  // AC7: another teacher's session is not found.
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/teacher/sessions/${otherTeachersSession.id}`));
  await expect(page.getByRole("heading", { level: 1, name: NOT_FOUND })).toBeVisible();

  // A cancelled session has no attendance action.
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/teacher/sessions/${cancelledId}`));
  await expect(page.getByText("Buổi học này đã hủy.")).toBeVisible();
  await expect(page.getByTestId("attendance-action")).toHaveCount(0);

  // AC2, AC4: the seeded week (asked for by a mid-week day), both branches in one list, each labelled.
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/teacher/timetable?week=${addDays(WEEK, 2)}`));
  await expect(page.getByRole("heading", { level: 1, name: "Thời khóa biểu" })).toBeVisible();
  await expect(page.getByTestId("timetable-week")).toHaveText(weekLabel(WEEK));
  const days = page.getByTestId("timetable-days").locator(":scope > li");
  await expect(days).toHaveCount(7);
  await expect(days.first().getByRole("heading")).toHaveText(`Thứ Hai, ${formatDayMonth(WEEK)}`);
  await expect(days.last().getByRole("heading")).toHaveText(`Chủ nhật, ${formatDayMonth(WEEK_END)}`);
  const onDay = (d: string) => page.locator(`[data-day="${d}"]`).getByTestId("timetable-session");
  await expect(onDay(tn1aDay).filter({ hasText: tn1a.code }).first()).toContainText(B1.name);
  await expect(onDay(coveredDay).filter({ hasText: gtb1.code })).toContainText("Dạy thay");
  await expect(onDay(tn1bDay).filter({ hasText: tn1b.code }).first()).toContainText(B2.name);
  await expect(page.locator(`[data-day="${freeDay}"]`).getByText("Không có buổi học")).toBeVisible();
  await expectNoHorizontalScroll(page);
  await expectTouchTargets(page);

  // Next week: the center-wide closure and branch 2's, by name.
  await page.getByRole("link", { name: "Tuần sau" }).click();
  await expect(page).toHaveURL(new RegExp(`/teacher/timetable\\?week=${NEXT_WEEK}$`));
  await expect(page.getByTestId("timetable-week")).toHaveText(weekLabel(NEXT_WEEK));
  await expect(page.locator(`[data-day="${holidays[0].startDate}"]`).getByTestId("timetable-closure")).toContainText(holidays[0].name);
  await expect(page.locator(`[data-day="${holidays[1].startDate}"]`).getByTestId("timetable-closure")).toContainText(holidays[1].name);
  await expect(page.locator(`[data-day="${holidays[0].startDate}"]`).getByTestId("timetable-session")).toHaveCount(0);
  await page.getByRole("link", { name: "Tuần trước" }).click();
  await expect(page.getByTestId("timetable-week")).toHaveText(weekLabel(WEEK));

  // This week (from the bottom navigation): today is marked and has the fixture's session.
  await page.getByRole("navigation", { name: "Điều hướng chính" }).getByRole("link", { name: "Thời khóa biểu" }).click();
  await expect(page.locator(`[data-day="${today}"]`)).toHaveAttribute("aria-current", "date");
  await expect(page.locator(`[data-day="${today}"] [data-session-id="${sessionId}"]`)).toBeVisible();
  await expectNoHorizontalScroll(page);
  await shot(page, info, "week");
});

test("desktop: a branch-1 manager opens teacher 1's timetable; branch-2 sessions show only as busy", async ({ page, baseURL }, info) => {
  test.skip(!isDesktop(info), "office screen (1280 px)");
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/teachers"));
  await page.getByRole("link", { name: `Xem lịch dạy của ${T1.fullName}` }).click();
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, `/staff/teachers/${T1.id}/timetable`));
  await expect(page.getByRole("heading", { level: 1, name: "Lịch dạy" })).toBeVisible();
  await expect(page.getByTestId("timetable-teacher")).toHaveText(`Giáo viên: ${T1.fullName}`);

  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/teachers/${T1.id}/timetable?week=${WEEK}`));
  const onDay = (d: string) => page.locator(`[data-day="${d}"]`).getByTestId("timetable-session");
  await expect(onDay(tn1aDay).filter({ hasText: tn1a.code }).first()).toBeVisible();
  await expect(onDay(coveredDay).filter({ hasText: gtb1.code })).toBeVisible();
  const busy = page.locator(`[data-day="${tn1bDay}"]`).getByTestId("timetable-busy").first();
  const busyTime = formatTimeRange(local(tn1b0.startsAt).time, local(tn1b0.endsAt).time);
  await expect(busy).toHaveText(new RegExp(`${busyTime}\\s*Bận · Chi nhánh khác`));
  await expect(busy).not.toHaveAttribute("title");
  await expect(page.getByText("Buổi học ở chi nhánh khác chỉ hiện giờ bận, không hiện chi tiết.")).toBeVisible();
  await expect(page.getByText(tn1b.code)).toHaveCount(0);
  await expect(page.getByText(B2.name)).toHaveCount(0);
  // Branch 2's closure on the 21st is not shown to a branch-1 manager (next week).
  await page.getByRole("link", { name: "Tuần sau" }).click();
  await expect(page.locator(`[data-day="${holidays[0].startDate}"]`).getByTestId("timetable-closure")).toContainText(holidays[0].name);
  await expect(page.getByText(holidays[1].name)).toHaveCount(0);
  await page.getByRole("link", { name: "Tuần trước" }).click();
  await expect(page.getByTestId("timetable-week")).toHaveText(weekLabel(WEEK));
  await expectNoHorizontalScroll(page);
  await shot(page, info, "bm-timetable");

  // A detailed session opens the class.
  await onDay(tn1aDay).filter({ hasText: tn1a.code }).first().click();
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, `/staff/classes/${tn1a.id}`));

  // A teacher of branch 2 only is not found for a branch-1 manager.
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/teachers/${teachers[2].id}/timetable`));
  await expect(page.getByRole("heading", { level: 1, name: NOT_FOUND })).toBeVisible();
});

test("sales: no teacher timetable, neither on the staff screens nor in the teacher shell", async ({ page, baseURL }, info) => {
  test.skip(!isDesktop(info), "runs once (desktop project)");
  await signIn(page, baseURL, CENTER_A.label, "sales");
  for (const path of [`/staff/teachers/${T1.id}/timetable`, "/teacher", "/teacher/timetable"]) {
    await page.goto(centerUrl(baseURL, CENTER_A.label, path));
    await expect(page.getByText(FORBIDDEN), path).toBeVisible();
  }
});

test("owner and branch manager on /teacher: pointed to the teacher list", async ({ page, baseURL }, info) => {
  test.skip(!isDesktop(info), "runs once (desktop project)");
  for (const role of ["owner", "branch_manager"]) {
    await page.context().clearCookies();
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/teacher"));
    await expect(page.getByText("Màn hình dành cho giáo viên"), role).toBeVisible();
    await page.getByRole("link", { name: "Mở danh sách giáo viên" }).click();
    await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/staff/teachers"));
  }
});

test.describe("a teacher login without an active profile (AC8)", () => {
  let login: TeacherLoginFixture | undefined;
  test.afterEach(async () => {
    await deleteTeacherLoginFixture(SEED.A, login);
    login = undefined;
  });

  test("is asked to contact the branch manager on every teacher screen", async ({ page, baseURL }, info) => {
    const marker = `${info.project.name}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    login = await insertTeacherLoginFixture(SEED.A, {
      email: `e2e.tt.noprofile.${marker}@mau-a.example`,
      fullName: "Giáo Viên Chưa Liên Kết (Mẫu)",
      branchId: B1.id,
      password: SEED_PASSWORD,
    });
    await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/login"));
    await fillSignIn(page, login.email, SEED_PASSWORD);
    await expect(page).not.toHaveURL(/\/login/);
    for (const path of ["/teacher", "/teacher/timetable", `/teacher/sessions/${otherTeachersSession.id}`]) {
      await page.goto(centerUrl(baseURL, CENTER_A.label, path));
      await expect(page.getByText("Tài khoản chưa có hồ sơ giáo viên"), path).toBeVisible();
      await expect(
        page.getByText("Tài khoản chưa được liên kết với hồ sơ giáo viên nên chưa xem được thời khóa biểu. Vui lòng liên hệ quản lý chi nhánh."),
      ).toBeVisible();
      await expect(page.getByTestId("timetable-session")).toHaveCount(0);
    }
    await expectNoHorizontalScroll(page);
    await shot(page, info, "no-profile");
  });
});
