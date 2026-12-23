import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { addDays, toLocal } from "../../src/features/classes/plan";
import { todayIn } from "../../src/lib/format/date";
import { CENTER_A, centerUrl } from "./center-url";
import {
  attendanceOf,
  bookMakeupPlace,
  deleteMakeupSchedulingOf,
  deleteAttendanceOfClass,
  deleteRosterFixture,
  insertAttendance,
  insertTimetableFixture,
  makeupCreditsOf,
  rebookMakeupCredit,
  SEED,
  syncMakeupMarks,
  withMakeupSettingLock,
  type RosterFixture,
} from "./db";
import { signIn } from "./sign-in";

// #422 item 6 on the seeded fake center A: correcting the mark of a make-up place whose credit was booked into
// another lesson is refused. The save stays all or nothing; the sheet marks that student's row and the message
// above the save button names the student (no cancel shortcut). Home class: the student was excused (a credit);
// a started lesson holds the make-up place (marked absent); the office then booked the credit into a later lesson.
const VN = "Asia/Ho_Chi_Minh";
const A = SEED.A;
const [B1] = A.branches;
const [T1] = A.records.schedule.teachers;
const [starters] = A.records.courses;
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const tag = (info: TestInfo) => (isDesktop(info) ? "D" : "P");
const MAKEUP_NAME = "Học Viên Học Bù Đã Xếp (Mẫu)";
const REGULAR_NAME = "Học Viên Lớp Thường (Mẫu)";

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}

const fixtures: RosterFixture[] = [];
let studentIds: string[] = [];
let classIds: string[] = [];
test.afterAll(async () => {
  for (const id of classIds) await deleteAttendanceOfClass(A, id);
  await deleteMakeupSchedulingOf(A, studentIds);
  for (const f of fixtures.splice(0).reverse()) await deleteRosterFixture(A, f);
});

test("a make-up place whose credit moved blocks the whole save: the row is marked and the message names the student", async ({ page, baseURL }, info) => {
  await withMakeupSettingLock("shared", async () => {
    const now = new Date();
    const stamp = Date.now().toString(36);
    const base = { branchId: B1.id, courseId: starters.id, teacherId: T1.id, startDate: addDays(todayIn(VN, now), -7) };
    const homeStart = new Date(now.getTime() - 3 * 3_600_000);
    const home = await insertTimetableFixture(A, { ...base, code: `E2E-MM-H${tag(info)}-${stamp}`.slice(0, 30), names: [MAKEUP_NAME], sessions: [{ startsAt: homeStart, endsAt: new Date(homeStart.getTime() + 3_600_000) }] });
    const startedAt = new Date(now.getTime() - 20 * 60_000);
    const started = await insertTimetableFixture(A, { ...base, code: `E2E-MM-S${tag(info)}-${stamp}`.slice(0, 30), names: [REGULAR_NAME], sessions: [{ startsAt: startedAt, endsAt: new Date(startedAt.getTime() + 10 * 60_000) }] });
    const laterAt = new Date(now.getTime() + 3 * 86_400_000);
    const later = await insertTimetableFixture(A, { ...base, code: `E2E-MM-L${tag(info)}-${stamp}`.slice(0, 30), names: ["Học Viên Lớp Sau (Mẫu)"], sessions: [{ startsAt: laterAt, endsAt: new Date(laterAt.getTime() + 90 * 60_000) }] });
    fixtures.push(home, started, later);
    classIds = [started.classId];
    const makeupStudent = home.students[0];
    studentIds = [makeupStudent.id];
    await insertAttendance(A, home.sessionIds[0], [{ studentId: makeupStudent.id, status: "excused" }]);
    await syncMakeupMarks(A, home.sessionIds[0], [makeupStudent.id]);
    const [credit] = await makeupCreditsOf(A, makeupStudent.id);
    await bookMakeupPlace(A, { creditId: credit.id, sessionId: started.sessionIds[0], day: toLocal(startedAt, VN).date });
    await insertAttendance(A, started.sessionIds[0], [
      { studentId: makeupStudent.id, status: "absent" },
      { studentId: started.students[0].id, status: "present" },
    ]);
    // The office books the credit into the later lesson.
    await rebookMakeupCredit(A, credit.id, later.sessionIds[0]);

    await signIn(page, baseURL, CENTER_A.label, "owner");
    await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/classes/${started.classId}/sessions/${started.sessionIds[0]}`));
    const sheet = page.getByTestId("attendance-sheet");
    await expect(sheet).toBeVisible();
    const row = (id: string) => page.locator(`[data-student-id="${id}"]`);
    // Change the regular student too: the save is all or nothing.
    await row(started.students[0].id).locator('[data-status-button="late"]').click();
    await row(makeupStudent.id).locator('[data-status-button="present"]').click();
    await page.getByTestId("attendance-save").click();

    const message = page.getByTestId("attendance-makeup-moved");
    await expect(message).toBeVisible();
    await expect(message).toContainText(`Lượt học bù của ${MAKEUP_NAME} đã được xếp vào buổi học khác`);
    await expect(message).toContainText("Nếu buổi học bù đã xếp đó đã diễn ra");
    await expect(row(makeupStudent.id)).toHaveAttribute("data-makeup-blocked", "true");
    await expect(row(makeupStudent.id).getByTestId("attendance-makeup-blocked-row")).toBeVisible();
    await expect(row(started.students[0].id)).not.toHaveAttribute("data-makeup-blocked", "true");
    // Text only: no button inside the message.
    await expect(message.getByRole("button")).toHaveCount(0);
    // The message sits above the save button.
    const m = (await message.boundingBox())!;
    const b = (await page.getByTestId("attendance-save").boundingBox())!;
    expect(m.y).toBeLessThan(b.y);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await shot(page, info, "attendance-makeup-moved");

    // Nothing was saved.
    const stored = await attendanceOf(A, started.sessionIds[0]);
    expect(stored.get(makeupStudent.id)?.status).toBe("absent");
    expect(stored.get(started.students[0].id)?.status).toBe("present");

    // Putting the student's mark back lets the other change save.
    await row(makeupStudent.id).locator('[data-status-button="absent"]').click();
    await expect(message).toHaveCount(0);
    await expect(row(makeupStudent.id)).not.toHaveAttribute("data-makeup-blocked", "true");
    await page.getByTestId("attendance-save").click();
    await expect.poll(async () => (await attendanceOf(A, started.sessionIds[0])).get(started.students[0].id)?.status).toBe("late");
  });
});
