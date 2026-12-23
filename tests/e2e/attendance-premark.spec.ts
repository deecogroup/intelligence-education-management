import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { addDays, toLocal } from "../../src/features/classes/plan";
import { todayIn } from "../../src/lib/format/date";
import { CENTER_A, centerUrl } from "./center-url";
import { absentNoticesOf, attendanceOf, deleteAbsencesOf, deleteRosterFixture, insertTimetableFixture, SEED, type RosterFixture } from "./db";
import { signIn } from "./sign-in";
import { isoToDmy } from "./date-fields";
import { startedTodayAt } from "./local-date";

// Issue #438 (#96 AC2): a student whose family announced an absence for a session is pre-marked
// "Vắng có phép" on the teacher's attendance sheet while nothing is saved. The teacher can change
// it; saving keeps the mark and queues no absent notice for the student. Own fixture class
// (teacher 1, branch 1) with a session that started 20 minutes ago; the absence is recorded by the
// branch manager on the student's profile (the real path), and everything is removed afterwards.
const VN = "Asia/Ho_Chi_Minh";
const [B1] = SEED.A.branches;
const [T1] = SEED.A.records.schedule.teachers;
const [starters] = SEED.A.records.courses;
const NAMES = ["Học Viên Báo Vắng An (Mẫu)", "Học Viên Báo Vắng Bình (Mẫu)", "Học Viên Báo Vắng Chi (Mẫu)"];
const isDesktop = (info: TestInfo) => info.project.name === "desktop";

/** Screenshots for the PR (SHOTS_DIR). */
async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}

const fixtures: RosterFixture[] = [];
test.afterAll(async () => {
  for (const f of fixtures.splice(0)) {
    await deleteAbsencesOf(SEED.A, f.students.map((s) => s.id));
    await deleteRosterFixture(SEED.A, f);
  }
});

const row = (page: Page, name: string) => page.locator("[data-student-id]").filter({ hasText: name });
const choice = (page: Page, name: string, label: string) => row(page, name).getByRole("radio", { name: label, exact: true });

test("an announced absence is pre-marked excused; the teacher can change it, and saving keeps it with no absent notice", async ({ page, baseURL }, info) => {
  // 20 minutes ago, but on the center's current day: just after local midnight the absence form would refuse yesterday.
  const startsAt = startedTodayAt(20);
  const f = await insertTimetableFixture(SEED.A, {
    code: `E2E-PM-${info.project.name}-${Date.now().toString(36)}`.slice(0, 30),
    branchId: B1.id,
    courseId: starters.id,
    teacherId: T1.id,
    startDate: addDays(todayIn(VN, startsAt), -7),
    names: NAMES,
    sessions: [{ startsAt, endsAt: new Date(startsAt.getTime() + 90 * 60_000) }],
  });
  fixtures.push(f);
  const sessionId = f.sessionIds[0];
  const [an, binh, chi] = f.students;
  const day = toLocal(startsAt, VN).date;

  // The branch manager records the announced absence for An (today's lesson).
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${an.id}/absences`));
  await page.getByLabel("Từ ngày").fill(isoToDmy(day));
  await page.getByLabel("Lý do", { exact: true }).fill("Con bị sốt (mẫu)");
  await page.getByRole("button", { name: "Lưu", exact: true }).click();
  await expect(page.getByTestId("absence-saved")).toBeVisible();

  // The teacher's sheet: An is pre-selected "Vắng có phép" with the hint, nobody else is marked.
  await page.context().clearCookies();
  await signIn(page, baseURL, CENTER_A.label, "teacher");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/teacher/sessions/${sessionId}/attendance`));
  await expect(page.locator("[data-student-id]")).toHaveCount(3);
  await expect(choice(page, NAMES[0], "Vắng có phép")).toHaveAttribute("aria-checked", "true");
  await expect(row(page, NAMES[0]).getByTestId("attendance-announced")).toHaveText("Đã báo vắng");
  await expect(row(page, NAMES[1]).getByTestId("attendance-announced")).toHaveCount(0);
  await expect(page.getByTestId("attendance-progress")).toHaveText("Đã điểm danh 1/3 học viên");
  expect((await attendanceOf(SEED.A, sessionId)).size).toBe(0);
  await shot(page, info, "premarked");

  // The teacher can change it (An present), then change back; the pre-mark is only a default.
  await choice(page, NAMES[0], "Có mặt").click();
  await expect(choice(page, NAMES[0], "Có mặt")).toHaveAttribute("aria-checked", "true");
  await choice(page, NAMES[0], "Vắng có phép").click();
  await expect(choice(page, NAMES[0], "Vắng có phép")).toHaveAttribute("aria-checked", "true");

  // Mark the rest (Chi absent: the only notice) and save; An's excused mark is stored, no notice for An.
  await choice(page, NAMES[1], "Có mặt").click();
  await choice(page, NAMES[2], "Vắng không phép").click();
  await page.getByTestId("attendance-save").click();
  await expect(page.getByText("Đã lưu điểm danh.")).toBeVisible();
  const stored = await attendanceOf(SEED.A, sessionId);
  expect(stored.get(an.id)?.status).toBe("excused");
  expect(stored.get(binh.id)?.status).toBe("present");
  expect(stored.get(chi.id)?.status).toBe("absent");
  const notices = await absentNoticesOf(SEED.A, sessionId);
  expect(notices.map((n) => n.student_id)).not.toContain(an.id);

  // After a reload the saved mark shows (not the pre-mark logic), still excused.
  await page.reload();
  await expect(choice(page, NAMES[0], "Vắng có phép")).toHaveAttribute("aria-checked", "true");
});
