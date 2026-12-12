import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { addDays } from "../../src/features/classes/plan";
import { todayIn } from "../../src/lib/format/date";
import { CENTER_A, centerUrl } from "./center-url";
import { attendanceOf, deleteAttendanceOfClass, deleteMakeupSchedulingOf, deleteRosterFixture, insertTimetableFixture, makeupCreditPlace, makeupCreditsOf, SEED, withMakeupSettingLock, type RosterFixture } from "./db";
import { signIn } from "./sign-in";

// Issue #155 AC3 in one journey, at 375 px and 1280 px: the teacher saves a student as excused on the attendance
// sheet and one credit is created; a branch manager schedules that credit into a session of another class of the
// same course; the teacher of that class then marks the student present on that class's ordinary attendance sheet
// and the credit is used (database and profile). The pieces are also covered one by one in makeup-credits.spec.ts and
// makeup-scheduling.spec.ts (a separate lesson); this one proves the hand-over, including "used by attendance" of a
// class session. The make-up defaults are relied on (shared lock). Everything is removed afterwards.
const VN = "Asia/Ho_Chi_Minh";
const A = SEED.A;
const [B1] = A.branches;
const [T1] = A.records.schedule.teachers;
const [starters] = A.records.courses;
const isDesktop = (info: TestInfo) => info.project.name === "desktop";

async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

const cases: { home: RosterFixture; target: RosterFixture }[] = [];
test.afterAll(async () => {
  for (const c of cases.splice(0)) {
    await deleteAttendanceOfClass(A, c.target.classId);
    await deleteMakeupSchedulingOf(A, c.home.students.map((s) => s.id));
    await deleteRosterFixture(A, c.target);
    await deleteRosterFixture(A, c.home);
  }
});

test("excused absence creates a credit, it is scheduled into another class's session, and that class's attendance uses it", async ({ page, baseURL }, info) => {
  test.setTimeout(150_000);
  await withMakeupSettingLock("shared", async () => {
    const tag = `${isDesktop(info) ? "D" : "P"}${Date.now().toString(36)}`;
    const now = new Date();
    const homeStart = new Date(now.getTime() - 20 * 60_000);
    // Short, so it is over before the target session starts (no clash for the student).
    const home = await insertTimetableFixture(A, {
      code: `E2E-W4M-H${tag}`.slice(0, 30),
      branchId: B1.id,
      courseId: starters.id,
      teacherId: T1.id,
      startDate: addDays(todayIn(VN, now), -7),
      names: [`Học Viên Bù Tuần 4 ${tag} (Mẫu)`],
      sessions: [{ startsAt: homeStart, endsAt: new Date(homeStart.getTime() + 10 * 60_000) }],
    });
    const targetStart = new Date(now.getTime() + 15 * 60_000);
    const targetCode = `E2E-W4M-T${tag}`.slice(0, 30);
    const target = await insertTimetableFixture(A, {
      code: targetCode,
      branchId: B1.id,
      courseId: starters.id,
      teacherId: T1.id,
      startDate: addDays(todayIn(VN, now), -7),
      names: [`Học Viên Lớp Đích Tuần 4 ${tag} (Mẫu)`],
      sessions: [{ startsAt: targetStart, endsAt: new Date(targetStart.getTime() + 90 * 60_000) }],
    });
    cases.push({ home, target });
    const [student] = home.students;
    const profile = centerUrl(baseURL, CENTER_A.label, `/staff/students/${student.id}`);
    const section = page.getByTestId("profile-makeup-credits");

    // 1. The teacher marks the student excused on the home sheet; one available credit appears.
    await signIn(page, baseURL, CENTER_A.label, "teacher");
    await page.goto(centerUrl(baseURL, CENTER_A.label, `/teacher/sessions/${home.sessionIds[0]}/attendance`));
    const row = page.locator("[data-student-id]").filter({ hasText: student.fullName });
    await expect(row).toHaveCount(1);
    await row.getByRole("radio", { name: "Vắng có phép", exact: true }).click();
    await expect(row.getByRole("radio", { name: "Vắng có phép", exact: true })).toHaveAttribute("aria-checked", "true");
    await page.getByTestId("attendance-save").click();
    await expect(page.getByText("Đã lưu điểm danh.")).toBeVisible();
    expect((await attendanceOf(A, home.sessionIds[0])).get(student.id)?.status).toBe("excused");
    const [credit] = await makeupCreditsOf(A, student.id);
    expect(await makeupCreditsOf(A, student.id)).toHaveLength(1);
    expect(credit).toMatchObject({ status: "available", kind: "excused" });
    await noOverflow(page);
    await page.context().clearCookies();

    // 2. The branch manager schedules the credit into the target class's session.
    await signIn(page, baseURL, CENTER_A.label, "branch_manager");
    await page.goto(profile);
    await expect(section.getByTestId("makeup-status")).toHaveText("Chưa dùng");
    await section.getByTestId("makeup-schedule").click();
    const dialog = page.getByTestId("makeup-dialog");
    const option = dialog.locator(`[data-testid="makeup-session"][data-class-code="${targetCode}"]`);
    await expect(option).toBeVisible();
    await option.click();
    await dialog.getByTestId("makeup-submit").click();
    await expect(dialog).toBeHidden();
    await expect(section.getByTestId("makeup-status")).toHaveText("Đã xếp lịch");
    expect(await makeupCreditPlace(A, credit.id)).toMatchObject({ status: "scheduled", classSessionId: target.sessionIds[0], roomBookingId: null });
    await noOverflow(page);
    await page.context().clearCookies();

    // 3. The target class's teacher sees the student on the ordinary sheet and marks them present: the credit is used.
    await signIn(page, baseURL, CENTER_A.label, "teacher");
    await page.goto(centerUrl(baseURL, CENTER_A.label, `/teacher/sessions/${target.sessionIds[0]}/attendance`));
    const madeUp = page.locator("[data-student-id]").filter({ hasText: student.fullName });
    await expect(madeUp).toHaveCount(1);
    await expect(page.locator("[data-student-id]")).toHaveCount(2);
    await page.getByTestId("attendance-mark-all").click();
    await expect(page.locator("[data-unmarked]")).toHaveCount(0);
    await expect(madeUp.getByRole("radio", { name: "Có mặt", exact: true })).toHaveAttribute("aria-checked", "true");
    await page.getByTestId("attendance-save").click();
    await expect(page.getByText("Đã lưu điểm danh.")).toBeVisible();
    expect(await makeupCreditPlace(A, credit.id)).toMatchObject({ status: "used", classSessionId: target.sessionIds[0] });
    expect((await attendanceOf(A, target.sessionIds[0])).get(student.id)?.status).toBe("present");
    await noOverflow(page);
    await page.context().clearCookies();

    // 4. The profile shows the credit as used.
    await signIn(page, baseURL, CENTER_A.label, "branch_manager");
    await page.goto(profile);
    await expect(section.getByTestId("makeup-status")).toHaveText("Đã học bù");
    await expect(section.getByTestId("makeup-schedule")).toHaveCount(0);
    await expect(section.getByTestId("makeup-unschedule")).toHaveCount(0);
  });
});
