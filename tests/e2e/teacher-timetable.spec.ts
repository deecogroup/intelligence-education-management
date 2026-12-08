import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { localToUtc } from "../../src/features/classes/plan";
import { formatDate, todayIn } from "../../src/lib/format/date";
import { CENTER_A, centerUrl } from "./center-url";
import { deleteRosterFixture, insertTimetableFixture, SEED, type RosterFixture } from "./db";
import { signIn } from "./sign-in";

// Teacher timetable (issue #40) on the seeded fake center A. Phone (375 px): the teacher's
// "Hôm nay" with today's sessions in time order and a cancelled one marked (AC1, AC5), the
// session page with names and the attendance action still to come (AC3), the week view with
// both branches labelled, previous / next weeks and a closure by name (AC2, AC4, AC5), no
// horizontal scroll and 44 px tap targets (AC6), another teacher's session as a 404 (AC7).
// Desktop (1280 px): a branch-1 manager opens teacher 1's timetable from the teacher list, with
// branch-2 sessions shown only as busy (AC7); sales are refused. Each project builds its own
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
const NOT_FOUND = "Không tìm thấy trang";
const FORBIDDEN = "Bạn không có quyền xem trang này";

const isDesktop = (info: TestInfo) => info.project.name === "desktop";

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
  await expect(page.getByTestId("attendance-action")).toBeDisabled();
  await expect(page.getByTestId("attendance-action")).toHaveText("Điểm danh");
  await expect(page.getByText("Điểm danh sẽ có trong bản cập nhật tới.")).toBeVisible();
  await expectNoHorizontalScroll(page);
  await expectTouchTargets(page);
  await shot(page, info, "session");

  // AC7: another teacher's session is not found.
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/teacher/sessions/${otherTeachersSession.id}`));
  await expect(page.getByRole("heading", { level: 1, name: NOT_FOUND })).toBeVisible();

  // AC2, AC4: week of 9 November 2026, both branches in one list, each labelled.
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/teacher/timetable?week=2026-11-11"));
  await expect(page.getByRole("heading", { level: 1, name: "Thời khóa biểu" })).toBeVisible();
  await expect(page.getByTestId("timetable-week")).toHaveText("Tuần 09/11 – 15/11/2026");
  const days = page.getByTestId("timetable-days").locator(":scope > li");
  await expect(days).toHaveCount(7);
  await expect(days.first().getByRole("heading")).toHaveText("Thứ Hai, 09/11");
  await expect(days.last().getByRole("heading")).toHaveText("Chủ nhật, 15/11");
  const mon = page.locator('[data-day="2026-11-09"]');
  await expect(mon.getByTestId("timetable-session")).toContainText(tn1a.code);
  await expect(mon.getByTestId("timetable-session")).toContainText(B1.name);
  const tue = page.locator('[data-day="2026-11-10"]');
  await expect(tue.getByTestId("timetable-session")).toContainText(gtb1.code);
  await expect(tue.getByTestId("timetable-session")).toContainText("Dạy thay");
  const fri = page.locator('[data-day="2026-11-13"]');
  await expect(fri.getByTestId("timetable-session")).toContainText(tn1b.code);
  await expect(fri.getByTestId("timetable-session")).toContainText(B2.name);
  await expect(page.locator('[data-day="2026-11-12"]').getByText("Không có buổi học")).toBeVisible();
  await expectNoHorizontalScroll(page);
  await expectTouchTargets(page);

  // Next week: the center-wide closure on Wednesday 18 and branch 2's on Saturday 21, by name.
  await page.getByRole("link", { name: "Tuần sau" }).click();
  await expect(page).toHaveURL(/\/teacher\/timetable\?week=2026-11-16$/);
  await expect(page.getByTestId("timetable-week")).toHaveText("Tuần 16/11 – 22/11/2026");
  await expect(page.locator('[data-day="2026-11-18"]').getByTestId("timetable-closure")).toContainText(holidays[0].name);
  await expect(page.locator('[data-day="2026-11-21"]').getByTestId("timetable-closure")).toContainText(holidays[1].name);
  await expect(page.locator('[data-day="2026-11-18"]').getByTestId("timetable-session")).toHaveCount(0);
  await page.getByRole("link", { name: "Tuần trước" }).click();
  await expect(page.getByTestId("timetable-week")).toHaveText("Tuần 09/11 – 15/11/2026");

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

  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/teachers/${T1.id}/timetable?week=2026-11-09`));
  await expect(page.locator('[data-day="2026-11-09"]').getByTestId("timetable-session")).toContainText(tn1a.code);
  await expect(page.locator('[data-day="2026-11-10"]').getByTestId("timetable-session")).toContainText(gtb1.code);
  const busy = page.locator('[data-day="2026-11-13"]').getByTestId("timetable-busy");
  await expect(busy).toHaveText(/17:30–19:00\s*Bận · Chi nhánh khác/);
  await expect(page.locator('[data-day="2026-11-13"]').getByTestId("timetable-session")).toHaveCount(0);
  await expect(page.getByText(tn1b.code)).toHaveCount(0);
  await expect(page.getByText(B2.name)).toHaveCount(0);
  // Branch 2's closure on the 21st is not shown to a branch-1 manager (next week).
  await page.getByRole("link", { name: "Tuần sau" }).click();
  await expect(page.locator('[data-day="2026-11-18"]').getByTestId("timetable-closure")).toContainText(holidays[0].name);
  await expect(page.getByText(holidays[1].name)).toHaveCount(0);
  await page.getByRole("link", { name: "Tuần trước" }).click();
  await expect(page.getByTestId("timetable-week")).toHaveText("Tuần 09/11 – 15/11/2026");
  await expectNoHorizontalScroll(page);
  await shot(page, info, "bm-timetable");

  // A detailed session opens the class.
  await page.locator('[data-day="2026-11-09"]').getByTestId("timetable-session").click();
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
