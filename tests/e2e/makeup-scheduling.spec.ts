import { mkdirSync } from "node:fs";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { addDays, toLocal } from "../../src/features/classes/plan";
import { todayIn } from "../../src/lib/format/date";
import { CENTER_A, centerUrl } from "./center-url";
import {
  deleteMakeupSchedulingOf,
  deleteRoomsNamed,
  deleteRosterFixture,
  insertAttendance,
  insertRoomFixture,
  insertTimetableFixture,
  makeupCreditPlace,
  makeupCreditsOf,
  moveBookingEarlier,
  SEED,
  syncMakeupMarks,
  withMakeupSettingLock,
  type RosterFixture,
} from "./db";
import { signIn } from "./sign-in";
import { contentLoaded } from "./loaded";
import { isoToDmy } from "./date-fields";

// Scheduling a make-up credit (issue #126) on the seeded fake center A, at 375 px and 1280 px.
// Each test has a home class (a session that started 20 minutes ago, two students excused) and a target class
// (a session three days ahead, teacher 2), both removed afterwards with the credits, places and bookings.
// - AC1/AC2: a branch manager schedules the credit into the target session from the profile; the profile shows
//   the booking, the class roster shows the "Học bù" chip, and "Hủy lịch" returns the credit.
// - AC3/AC4: a separate lesson starting in 20 minutes (the teacher's marking window is open): the teacher opens
//   "Điểm danh học bù" from the timetable, marks the student present and the profile shows "Đã học bù".
// - Permissions: HR, the accountant and sales of branch 2 get no button on a branch 1 profile.
// The tests rely on the make-up defaults (shared lock).
const VN = "Asia/Ho_Chi_Minh";
const A = SEED.A;
const [B1] = A.branches;
const [T1, T2] = A.records.schedule.teachers;
const [starters] = A.records.courses;
const NAMES = ["Học Viên Xếp Bù An (Mẫu)", "Học Viên Xếp Bù Bình (Mẫu)"];

const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const tag = (info: TestInfo) => (isDesktop(info) ? "D" : "P");

/** Optional screenshots for the PR (SHOTS_DIR=/tmp/shots/126): the main area without the header, toasts and navigation. */
async function shot(page: Page, info: TestInfo, name: string, part?: Locator) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const path = `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`;
  if (part) {
    await part.screenshot({ path });
    return;
  }
  await page.addStyleTag({ content: "header, nav[aria-label='Điều hướng chính'], [data-sonner-toaster] { visibility: hidden !important; }" });
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(200);
  await page.locator("main").first().screenshot({ path });
}

const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

type Case = { home: RosterFixture & { sessionIds: string[] }; target: RosterFixture & { sessionIds: string[]; code: string }; credits: { studentId: string; creditId: string; name: string }[] };
const cases: Case[] = [];
test.afterAll(async () => {
  for (const c of cases.splice(0)) {
    await deleteMakeupSchedulingOf(A, c.home.students.map((s) => s.id));
    await deleteRosterFixture(A, c.target);
    await deleteRosterFixture(A, c.home);
  }
  // After the bookings are gone (above): the rooms the tests made for themselves.
  await deleteRoomsNamed(A, ownRooms.splice(0));
});

/**
 * A room only this test uses (#582). The branch has two seeded rooms; the phone and desktop projects, other specs and
 * their fixtures' sessions share them, so a lesson moved to "under way now" can find both busy over its whole new
 * window. The "E2E-" name keeps the other tests, which skip such rooms, from picking it.
 */
const ownRooms: string[] = [];
async function ownRoom(info: TestInfo): Promise<string> {
  const name = `E2E-MS-R${tag(info)}-${Date.now().toString(36)}`;
  ownRooms.push(name);
  await insertRoomFixture(A, { branchId: B1.id, name, capacity: 12 });
  return name;
}

async function newCase(info: TestInfo): Promise<Case> {
  const now = new Date();
  const stamp = Date.now().toString(36);
  const homeStart = new Date(now.getTime() - 20 * 60_000);
  const home = await insertTimetableFixture(A, {
    code: `E2E-MS-H${tag(info)}-${stamp}`.slice(0, 30),
    branchId: B1.id,
    courseId: starters.id,
    teacherId: T2.id,
    startDate: addDays(todayIn(VN, now), -7),
    names: NAMES,
    // Short, so it is over before the separate lesson that starts in 20 minutes (no clash for the student).
    sessions: [{ startsAt: homeStart, endsAt: new Date(homeStart.getTime() + 10 * 60_000) }],
  });
  const targetStart = new Date(now.getTime() + 3 * 86_400_000);
  const code = `E2E-MS-T${tag(info)}-${stamp}`.slice(0, 30);
  const target = await insertTimetableFixture(A, {
    code,
    branchId: B1.id,
    courseId: starters.id,
    teacherId: T2.id,
    startDate: addDays(todayIn(VN, now), -7),
    names: ["Học Viên Lớp Đích (Mẫu)"],
    sessions: [{ startsAt: targetStart, endsAt: new Date(targetStart.getTime() + 90 * 60_000) }],
  });
  await insertAttendance(A, home.sessionIds[0], home.students.map((s) => ({ studentId: s.id, status: "excused" })));
  await syncMakeupMarks(A, home.sessionIds[0], home.students.map((s) => s.id));
  const credits: Case["credits"] = [];
  for (const s of home.students) {
    const [c] = await makeupCreditsOf(A, s.id);
    credits.push({ studentId: s.id, creditId: c.id, name: s.fullName });
  }
  const c = { home, target: { ...target, code }, credits };
  cases.push(c);
  return c;
}

const profile = (baseURL: string | undefined, studentId: string) => centerUrl(baseURL, CENTER_A.label, `/staff/students/${studentId}`);
const section = (page: Page) => page.getByTestId("profile-makeup-credits");

test("a branch manager schedules a credit into a session of another class, sees it on the roster, and cancels it", async ({ page, baseURL }, info) => {
  await withMakeupSettingLock("shared", async () => {
    const c = await newCase(info);
    const [an] = c.credits;
    await signIn(page, baseURL, CENTER_A.label, "branch_manager");
    await page.goto(profile(baseURL, an.studentId));
    await expect(section(page).getByTestId("makeup-status")).toHaveText("Chưa dùng");
    await shot(page, info, "profile-before");

    await section(page).getByTestId("makeup-schedule").click();
    const dialog = page.getByTestId("makeup-dialog");
    await expect(dialog.getByRole("tab", { name: "Buổi học cùng khóa" })).toBeVisible();
    await expect(dialog.getByRole("tab", { name: "Buổi học bù riêng" })).toBeVisible();
    const option = dialog.locator(`[data-testid="makeup-session"][data-class-code="${c.target.code}"]`);
    await expect(option).toBeVisible();
    await expect(option.getByTestId("makeup-seats")).toContainText("1");
    await option.click();
    // The dialog is taller than the viewport: enlarge it for the picture.
    const size = page.viewportSize();
    await page.setViewportSize({ width: size?.width ?? 1280, height: 1100 });
    await shot(page, info, "dialog-session", dialog);
    await page.setViewportSize(size ?? { width: 1280, height: 800 });
    await dialog.getByTestId("makeup-submit").click();
    await expect(dialog).toBeHidden();

    await expect(section(page).getByTestId("makeup-status")).toHaveText("Đã xếp lịch");
    await expect(section(page).getByTestId("makeup-detail").filter({ hasText: "Học bù:" })).toContainText(c.target.code);
    await expect(section(page).getByTestId("makeup-move")).toBeVisible();
    await expect(section(page).getByTestId("makeup-unschedule")).toBeVisible();
    await noOverflow(page);
    await shot(page, info, "profile-booked");
    const place = await makeupCreditPlace(A, an.creditId);
    expect(place).toMatchObject({ status: "scheduled", classSessionId: c.target.sessionIds[0], roomBookingId: null });

    // The class roster of the target class shows the student with the chip and no "remove" button.
    await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/classes/${c.target.classId}?tab=roster`));
    const row = page.locator("[data-roster-row]:visible, [data-roster-card]:visible").filter({ hasText: an.name }).first();
    await expect(row).toBeVisible();
    await expect(row.getByTestId("makeup-tag")).toHaveText("Học bù");
    await noOverflow(page);
    await shot(page, info, "roster-chip");

    // Cancel the booking: the credit is available again and the student leaves the roster.
    await page.goto(profile(baseURL, an.studentId));
    await section(page).getByTestId("makeup-unschedule").click();
    await page.getByTestId("makeup-unschedule-confirm").click();
    await expect(section(page).getByTestId("makeup-status")).toHaveText("Chưa dùng");
    expect(await makeupCreditPlace(A, an.creditId)).toMatchObject({ status: "available", classSessionId: null, roomBookingId: null });
  });
});

test("a separate lesson: the teacher opens the make-up sheet from the timetable, marks present, and the profile shows it was used", async ({ page, baseURL }, info) => {
  await withMakeupSettingLock("shared", async () => {
    const c = await newCase(info);
    const [, binh] = c.credits;
    const roomName = await ownRoom(info);
    // 20 minutes from now in the center's time zone (the marking window opens 30 minutes before the start).
    const atMs = Date.now() + 20 * 60_000;
    const at = toLocal(new Date(atMs), VN);
    // The lesson is moved 40 minutes earlier below, which can put it on the previous local day, and in the
    // previous week on a Monday between 00:00 and 00:20: open the week it ends up in, not "this week".
    const movedDay = toLocal(new Date(atMs - 40 * 60_000), VN).date;

    await signIn(page, baseURL, CENTER_A.label, "branch_manager");
    await page.goto(profile(baseURL, binh.studentId));
    await section(page).getByTestId("makeup-schedule").click();
    const dialog = page.getByTestId("makeup-dialog");
    await dialog.getByTestId("makeup-tab-separate").click();
    await dialog.getByTestId("makeup-date").fill(isoToDmy(at.date));
    await dialog.getByTestId("makeup-time").fill(at.time);
    await dialog.getByTestId("makeup-minutes").fill("60");
    // The lesson is moved 40 minutes earlier below, so it needs a room that stays free: one made for this run, per project.
    const rooms = dialog.getByTestId("makeup-room");
    const ownOption = rooms.locator("option", { hasText: roomName });
    await ownOption.waitFor({ state: "attached" });
    await rooms.selectOption((await ownOption.getAttribute("value"))!);
    const teachers = dialog.getByTestId("makeup-teacher");
    await teachers.selectOption(T1.id);
    const size = page.viewportSize();
    await page.setViewportSize({ width: size?.width ?? 1280, height: 1300 });
    await shot(page, info, "dialog-separate", dialog);
    await page.setViewportSize(size ?? { width: 1280, height: 800 });
    await dialog.getByTestId("makeup-submit").click();
    await expect(dialog).toBeHidden();
    await expect(section(page).getByTestId("makeup-status")).toHaveText("Đã xếp lịch");
    await expect(section(page).getByTestId("makeup-detail").filter({ hasText: "buổi học bù riêng" })).toBeVisible();
    const place = await makeupCreditPlace(A, binh.creditId);
    expect(place.status).toBe("scheduled");
    expect(place.roomBookingId).not.toBeNull();
    await page.context().clearCookies();

    // Before the start the teacher sees the list but cannot mark (the booking can only be made for a future time,
    // so the lesson is then moved 40 minutes earlier: it is under way now).
    await signIn(page, baseURL, CENTER_A.label, "teacher");
    await page.goto(centerUrl(baseURL, CENTER_A.label, `/teacher/makeup/${place.roomBookingId}`));
    await expect(page.getByTestId("makeup-mark-row")).toHaveCount(1);
    await expect(page.getByTestId("makeup-mark-yes")).toHaveCount(0);
    await page.context().clearCookies();
    await moveBookingEarlier(A, place.roomBookingId!, 40);

    // The teacher: the booking is on the timetable and the sheet marks the student present.
    await signIn(page, baseURL, CENTER_A.label, "teacher");
    await page.goto(centerUrl(baseURL, CENTER_A.label, `/teacher/timetable?week=${movedDay}`));
    const link = page.locator(`[data-testid="timetable-makeup"][href="/teacher/makeup/${place.roomBookingId}"]`);
    await expect(link).toBeVisible();
    await link.click();
    await expect(page).toHaveURL(new RegExp(`/teacher/makeup/${place.roomBookingId}$`));
    const rows = page.getByTestId("makeup-mark-row");
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(binh.name);
    await noOverflow(page);
    await shot(page, info, "teacher-sheet");
    await rows.first().getByTestId("makeup-mark-yes").click();
    await expect(rows.first().getByTestId("makeup-mark-present")).toBeVisible();
    expect((await makeupCreditPlace(A, binh.creditId)).status).toBe("used");
    await page.context().clearCookies();

    await signIn(page, baseURL, CENTER_A.label, "branch_manager");
    await page.goto(profile(baseURL, binh.studentId));
    await expect(section(page).getByTestId("makeup-status")).toHaveText("Đã học bù");
    await expect(section(page).getByTestId("makeup-detail").filter({ hasText: "Đã học bù:" })).toBeVisible();
    await expect(section(page).getByTestId("makeup-schedule")).toHaveCount(0);
    await expect(section(page).getByTestId("makeup-unschedule")).toHaveCount(0);
    await shot(page, info, "profile-used");
  });
});

test("#422 item 4: a second student joins the separate lesson the first booked; the dialog lists it with the places left", async ({ page, baseURL }, info) => {
  await withMakeupSettingLock("shared", async () => {
    const c = await newCase(info);
    const [an, binh] = c.credits;
    // A day 5 or 6 days ahead at 10:00 or 11:00 (phone and desktop run together and take different rooms).
    const day = toLocal(new Date(Date.now() + (isDesktop(info) ? 6 : 5) * 86_400_000), VN).date;
    await signIn(page, baseURL, CENTER_A.label, "branch_manager");
    await page.goto(profile(baseURL, an.studentId));
    await section(page).getByTestId("makeup-schedule").click();
    let dialog = page.getByTestId("makeup-dialog");
    await dialog.getByTestId("makeup-tab-separate").click();
    await dialog.getByTestId("makeup-date").fill(isoToDmy(day));
    await dialog.getByTestId("makeup-time").fill(isDesktop(info) ? "11:00" : "10:00");
    await dialog.getByTestId("makeup-minutes").fill("60");
    const rooms = dialog.getByTestId("makeup-room");
    await expect.poll(() => rooms.locator("option").count()).toBeGreaterThan(1);
    const options = await rooms.locator("option").evaluateAll((o) => (o as HTMLOptionElement[]).filter((x) => x.value && !x.textContent?.includes("E2E-")).map((x) => x.value));
    await rooms.selectOption(isDesktop(info) ? options[options.length - 1] : options[0]);
    await dialog.getByTestId("makeup-teacher").selectOption(T1.id);
    await dialog.getByTestId("makeup-submit").click();
    await expect(dialog).toBeHidden();
    const first = await makeupCreditPlace(A, an.creditId);
    expect(first.roomBookingId).not.toBeNull();

    // The second student: the separate tab lists that lesson to join, with seats left, and no other student's name.
    await page.goto(profile(baseURL, binh.studentId));
    await section(page).getByTestId("makeup-schedule").click();
    dialog = page.getByTestId("makeup-dialog");
    await dialog.getByTestId("makeup-tab-separate").click();
    const lesson = dialog.locator(`[data-testid="makeup-shared-lesson"][data-booking-id="${first.roomBookingId}"]`);
    await expect(lesson).toBeVisible();
    await expect(lesson.getByTestId("makeup-shared-seats")).toContainText("Còn");
    // #553: the course and level are shown, with a chip; the same course here, and a different course stays joinable.
    await expect(lesson.getByTestId("makeup-shared-course")).toContainText("Khóa học:");
    await expect(lesson.getByTestId("makeup-shared-same")).toHaveText("Cùng khóa học");
    await expect(dialog).not.toContainText(an.name);
    await noOverflow(page);
    await shot(page, info, "dialog-shared", dialog);
    await lesson.click();
    await expect(dialog.getByTestId("makeup-date")).toHaveCount(0);
    await dialog.getByTestId("makeup-submit").click();
    await expect(dialog).toBeHidden();
    await expect(section(page).getByTestId("makeup-status")).toHaveText("Đã xếp lịch");
    const second = await makeupCreditPlace(A, binh.creditId);
    expect(second.status).toBe("scheduled");
    expect(second.roomBookingId).toBe(first.roomBookingId);
  });
});

test("HR, the accountant and sales of another branch see no scheduling button", async ({ page, baseURL }, info) => {
  await withMakeupSettingLock("shared", async () => {
    const c = await newCase(info);
    const [an] = c.credits;
    for (const role of ["accountant", "hr"]) {
      await signIn(page, baseURL, CENTER_A.label, role);
      await page.goto(profile(baseURL, an.studentId));
      await contentLoaded(page);
      await expect(page.getByTestId("makeup-schedule")).toHaveCount(0);
      await expect(page.getByTestId("makeup-move")).toHaveCount(0);
      await page.context().clearCookies();
    }
    // Sales of branch 2 cannot open a branch 1 profile.
    await signIn(page, baseURL, CENTER_A.label, "sales");
    await page.goto(profile(baseURL, an.studentId));
    await contentLoaded(page);
    await expect(page.getByTestId("makeup-schedule")).toHaveCount(0);
  });
});
