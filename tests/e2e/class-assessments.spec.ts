import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { addDays } from "../../src/features/classes/plan";
import { todayIn } from "../../src/lib/format/date";
import { CENTER_A, centerUrl } from "./center-url";
import {
  assessmentSheetOf,
  assessmentSheetsOfClass,
  auditEntriesOf,
  deleteRosterFixture,
  ensureAssessmentSheetFixture,
  insertAssessmentResult,
  insertAssessmentSheet,
  insertTimetableFixture,
  SEED,
  seedUser,
  type RosterFixture,
} from "./db";
import { signIn } from "./sign-in";
import { contentLoaded } from "./loaded";
import { isoToDmy } from "./date-fields";

// Class tests and scores (issue #173) on the seeded fake center A, with its own fixture classes (teacher 1,
// branch 1) removed afterwards with their sheets, results and audit entries.
// Phone (375 px): the teacher opens the class's tests from the session page, adds a mid-course test (AC1),
// types score, level and comment per roster student on one column with a sticky save button, is refused
// a score outside the scale (AC2) and saves a valid one; another teacher's class is a 404 (AC4).
// Desktop (1280 px): a branch manager opens Class -> Bài kiểm tra, enters and changes scores in the grid
// and edits the test; the student profile lists the results for the owner and the manager (AC3) and HR
// is refused the profile and the tests page, sales at another branch get a 404.
// SHOTS_DIR: screenshots at 375 and 1280 px for the pull request.
const VN = "Asia/Ho_Chi_Minh";
const [B1] = SEED.A.branches;
const [T1] = SEED.A.records.schedule.teachers;
const [starters] = SEED.A.records.courses;
// A class the teacher login does not teach: not the class teacher and not the teacher or substitute of any session
// (a substitute teaches the class too, migration 0063 app_teacher_teaches_class).
const TEACHER_PROFILE = SEED.A.records.schedule.teachers.find((t) => t.appUserId === seedUser(SEED.A, "teacher").id)!;
const OTHERS_CLASS = SEED.A.records.schedule.classes.find(
  (c) =>
    c.teacherId !== TEACHER_PROFILE.id &&
    !SEED.A.records.schedule.sessions.some((s) => s.classId === c.id && (s.teacherId === TEACHER_PROFILE.id || s.substituteTeacherId === TEACHER_PROFILE.id)),
)!;
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const STUDENTS = ["Học Viên Điểm An (Mẫu)", "Học Viên Điểm Bình (Mẫu)"];

async function shot(page: Page, info: TestInfo, name: string, fullPage = true) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage });
}

const fixtures: RosterFixture[] = [];
test.afterAll(async () => {
  for (const f of fixtures.splice(0)) await deleteRosterFixture(SEED.A, f);
});

/** A fixture class of teacher 1 at branch 1 with two roster students and one session today. */
async function classFixture(label: string) {
  // The session starts now, so it is always on the current local day: the add-test form defaults to the
  // tenant's today, and an offset such as "+ 60 minutes" would make f.today tomorrow between 23:00 and 24:00.
  const startsAt = new Date();
  const code = `E2E-AS-${label}-${Date.now().toString(36)}`.slice(0, 30);
  const today = todayIn(VN, startsAt);
  const f = await insertTimetableFixture(SEED.A, {
    code,
    branchId: B1.id,
    courseId: starters.id,
    teacherId: T1.id,
    startDate: addDays(today, -14),
    names: STUDENTS,
    sessions: [{ startsAt, endsAt: new Date(startsAt.getTime() + 90 * 60_000) }],
  });
  fixtures.push(f);
  return { ...f, code, sessionId: f.sessionIds[0], today };
}

const score = (page: Page, name: string) => page.getByRole("textbox", { name: `Điểm ${name}` });
const level = (page: Page, name: string) => page.getByRole("textbox", { name: `Trình độ ${name}` });
const comment = (page: Page, name: string) => page.getByRole("textbox", { name: `Nhận xét ${name}` });

test("phone: the teacher adds a mid-course test, is refused a score above the scale and saves the scores", async ({ page, baseURL }, info) => {
  test.skip(isDesktop(info), "phone-first screen (375 px)");
  const f = await classFixture("P");
  const since = new Date(Date.now() - 1000);
  await signIn(page, baseURL, CENTER_A.label, "teacher");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/teacher/sessions/${f.sessionId}`));
  // The teacher reaches the class's tests from the session screen.
  await page.getByTestId("assessments-action").click();
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, `/teacher/classes/${f.classId}/assessments`));
  await expect(page.getByRole("heading", { level: 1, name: "Bài kiểm tra" })).toBeVisible();
  await expect(page.getByText("Chưa có bài kiểm tra")).toBeVisible();
  await shot(page, info, "assessments-list-empty", true);

  // AC1: add the test (kind, day, scale).
  await page.getByTestId("assessment-add").click();
  await page.getByTestId("assessment-kind").click();
  await page.getByRole("option", { name: "Kiểm tra giữa khóa" }).click();
  await expect(page.getByTestId("assessment-date")).toHaveValue(isoToDmy(f.today));
  await page.getByTestId("assessment-max").fill("10");
  await page.getByTestId("assessment-scale").fill("Thang điểm 10 (mẫu)");
  await shot(page, info, "assessment-add-dialog", false);
  await page.getByTestId("assessment-form-save").click();
  await expect(page).toHaveURL(new RegExp(`/teacher/classes/${f.classId}/assessments/[0-9a-f-]{36}$`));
  await expect(page.getByRole("heading", { level: 1, name: "Nhập điểm" })).toBeVisible();
  await expect(page.getByTestId("score-sheet-scale")).toHaveText("Thang điểm 10 (mẫu) (tối đa 10)");
  await expect(page.getByTestId("score-sheet-progress")).toHaveText("0 / 2 học viên đã có điểm");

  // Score, level and comment per roster student, one column at 375 px.
  const [an, binh] = STUDENTS;
  await score(page, an).fill("8,5");
  await level(page, an).fill("B1");
  await comment(page, an).fill("Phát âm tốt (mẫu)");
  await score(page, binh).fill("11");
  // AC2: above the scale: the row is marked with the reason on the field and nothing is saved.
  await page.getByTestId("score-sheet-save").click();
  await expect(page.getByTestId("score-error")).toHaveText("Điểm không được lớn hơn 10.");
  await expect(page.getByTestId("score-sheet-error")).toContainText("Có điểm ngoài thang điểm");
  await page.getByTestId("score-error").scrollIntoViewIfNeeded();
  await shot(page, info, "assessment-out-of-scale", false);
  const sheetId = page.url().split("/").pop()!;
  expect((await assessmentSheetOf(SEED.A, sheetId))!.results).toEqual([]);

  // Layout (AC1): one column, 44 px inputs and buttons, no horizontal scroll, sticky save above the nav.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const boxes = await page
    .locator("main button:visible, main input:visible")
    .evaluateAll((els) => els.map((e) => ({ id: e.getAttribute("aria-label") || e.textContent, h: e.getBoundingClientRect().height })));
  for (const b of boxes) expect(b.h, `${b.id}`).toBeGreaterThanOrEqual(44);
  await expect(page.getByTestId("score-sheet-save-bar")).toHaveCSS("position", "sticky");
  const saveBox = (await page.getByTestId("score-sheet-save").boundingBox())!;
  const nav = (await page.getByRole("navigation", { name: "Điều hướng chính" }).boundingBox())!;
  expect(saveBox.y + saveBox.height).toBeLessThanOrEqual(nav.y + 1);

  // Fixed: saved with the stored decimals, one audit entry with counts only.
  await score(page, binh).fill("9,5");
  await page.getByTestId("score-sheet-save").click();
  await expect(page.getByText("Đã lưu điểm.")).toBeVisible();
  await expect.poll(async () => (await assessmentSheetOf(SEED.A, sheetId))?.results.length).toBe(2);
  const stored = (await assessmentSheetOf(SEED.A, sheetId))!;
  expect(stored).toMatchObject({ kind: "mid_course", assessedOn: f.today, maxScore: "10.00", scale: "Thang điểm 10 (mẫu)" });
  const byStudent = new Map(stored.results.map((r) => [r.studentId, r]));
  expect(byStudent.get(f.students[0].id)).toMatchObject({ score: "8.50", level: "B1", comment: "Phát âm tốt (mẫu)" });
  expect(byStudent.get(f.students[1].id)).toMatchObject({ score: "9.50", level: null, comment: null });
  const teacher = seedUser(SEED.A, "teacher");
  const audits = (await auditEntriesOf(SEED.A, teacher.id, "class_assessment.results_saved", since)).filter((a) => a.data?.classId === f.classId);
  expect(audits).toHaveLength(1);
  expect(audits[0]).toMatchObject({ entity_type: "class_assessment", branch_id: B1.id, data: { addedCount: 2, changedCount: 0, removedCount: 0, maxScore: "10.00" } });
  expect(JSON.stringify(audits[0].data)).not.toMatch(/8[.,]5|9[.,]5|Phát âm|Thang/);
  await expect(page.getByTestId("score-sheet-progress")).toHaveText("2 / 2 học viên đã có điểm");
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot(page, info, "assessment-score-entry", false);

  // The list shows the test with its results.
  await page.getByRole("link", { name: "Danh sách bài kiểm tra" }).click();
  await expect(page.getByTestId("assessment-card")).toHaveCount(1);
  await expect(page.getByTestId("assessment-card")).toContainText("2 học viên đã có điểm");
  await shot(page, info, "assessments-list", true);
});

test("phone: the student profile lists the results as cards for the owner", async ({ page, baseURL }, info) => {
  test.skip(isDesktop(info), "phone-first screen (375 px)");
  const f = await classFixture("C");
  const sheetId = await insertAssessmentSheet(SEED.A, f.classId, { scale: "Thang điểm 10 (mẫu)", day: f.today });
  await insertAssessmentResult(SEED.A, sheetId, f.students[0].id, { score: "7.5", level: "B1", comment: "Tiến bộ đều (mẫu)" });
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${f.students[0].id}`));
  const section = page.getByTestId("profile-assessments-section");
  await expect(section.getByRole("heading", { name: "Bài kiểm tra" })).toBeVisible();
  const card = section.getByTestId("profile-assessment-card");
  await expect(card).toHaveCount(1);
  await expect(card).toContainText("Kiểm tra giữa khóa");
  await expect(card).toContainText("Điểm: 7,5 / 10");
  await expect(card).toContainText("B1");
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await shot(page, info, "assessment-student-profile", true);
});

test("phone: another teacher's class and its tests are a 404", async ({ page, baseURL }, info) => {
  test.skip(isDesktop(info), "phone-first screen (375 px)");
  const sheetId = await ensureAssessmentSheetFixture(SEED.A, OTHERS_CLASS.id);
  await signIn(page, baseURL, CENTER_A.label, "teacher");
  for (const path of [`/teacher/classes/${OTHERS_CLASS.id}/assessments`, `/teacher/classes/${OTHERS_CLASS.id}/assessments/${sheetId}`, `/staff/classes/${OTHERS_CLASS.id}/assessments`, `/staff/classes/${OTHERS_CLASS.id}/assessments/${sheetId}`]) {
    const res = await page.goto(centerUrl(baseURL, CENTER_A.label, path));
    await expect(page.getByRole("heading", { level: 1, name: "Không tìm thấy trang" }), path).toBeVisible();
    expect(res?.status() === 404 || res?.status() === 200, path).toBe(true);
  }
  // A sheet id of the teacher's own class under another class's URL is a 404 too.
  const mine = await classFixture("X");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/teacher/classes/${mine.classId}/assessments/${sheetId}`));
  await expect(page.getByRole("heading", { level: 1, name: "Không tìm thấy trang" })).toBeVisible();
});

test("desktop: a branch manager enters and changes scores and edits the test; the student profile lists them; HR sees none; sales at another branch get a 404", async ({ page, baseURL, browser }, info) => {
  test.skip(!isDesktop(info), "desktop screens (1280 px)");
  test.setTimeout(90_000);
  const f = await classFixture("D");
  const sheetId = await insertAssessmentSheet(SEED.A, f.classId, { scale: "Thang điểm 10 (mẫu)", day: f.today });
  const since = new Date(Date.now() - 1000);
  const [an, binh] = STUDENTS;

  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/classes/${f.classId}`));
  // Class -> Bài kiểm tra tab.
  await page.getByTestId("class-tabs").getByRole("link", { name: "Bài kiểm tra" }).click();
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, `/staff/classes/${f.classId}/assessments`));
  await expect(page.getByTestId("assessment-card")).toHaveCount(1);
  await expect(page.getByTestId("assessment-card")).toContainText("Kiểm tra giữa khóa");
  await expect(page.getByTestId("assessment-card")).toContainText("Thang điểm 10 (mẫu) · tối đa 10");
  await shot(page, info, "assessments-list", true);

  // The add dialog (a second test).
  await page.getByTestId("assessment-add").click();
  await expect(page.getByTestId("assessment-form")).toBeVisible();
  await shot(page, info, "assessment-add-dialog", false);
  await page.getByRole("button", { name: "Hủy" }).click();

  // Score entry as a grid: enter, refuse above the scale, save.
  await page.getByTestId("assessment-card").click();
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, `/staff/classes/${f.classId}/assessments/${sheetId}`));
  await score(page, an).fill("7,25");
  await level(page, an).fill("A2");
  await comment(page, an).fill("Cần luyện thêm ngữ pháp (mẫu)");
  await score(page, binh).fill("10,5");
  await page.getByTestId("score-sheet-save").click();
  await expect(page.getByTestId("score-error")).toHaveText("Điểm không được lớn hơn 10.");
  await shot(page, info, "assessment-out-of-scale", true);
  await score(page, binh).fill("10");
  await page.getByTestId("score-sheet-save").click();
  await expect(page.getByText("Đã lưu điểm.")).toBeVisible();
  await expect.poll(async () => (await assessmentSheetOf(SEED.A, sheetId))?.results.length).toBe(2);
  const bm = seedUser(SEED.A, "branch_manager");
  expect((await auditEntriesOf(SEED.A, bm.id, "class_assessment.results_saved", since)).filter((a) => a.data?.classId === f.classId)).toHaveLength(1);
  await shot(page, info, "assessment-score-entry", true);

  // Change one score and clear the other; the stored rows follow.
  await score(page, an).fill("8");
  await score(page, binh).fill("");
  await page.getByTestId("score-sheet-save").click();
  await expect(page.getByText("Đã lưu điểm.")).toBeVisible();
  await expect.poll(async () => (await assessmentSheetOf(SEED.A, sheetId))?.results.length).toBe(1);
  expect((await assessmentSheetOf(SEED.A, sheetId))!.results[0]).toMatchObject({ studentId: f.students[0].id, score: "8.00", level: "A2" });

  // Edit the test: a top score below a stored score is refused, then the scale changes for the results.
  await page.getByTestId("assessment-edit").click();
  await page.getByTestId("assessment-max").fill("7");
  await page.getByTestId("assessment-form-save").click();
  await expect(page.getByText("Đã có điểm cao hơn mức tối đa mới.").first()).toBeVisible();
  await page.getByTestId("assessment-max").fill("100");
  await page.getByTestId("assessment-scale").fill("Thang điểm 100 (mẫu)");
  await page.getByTestId("assessment-form-save").click();
  await expect(page.getByText("Đã lưu bài kiểm tra.")).toBeVisible();
  await expect(page.getByTestId("score-sheet-scale")).toHaveText("Thang điểm 100 (mẫu) (tối đa 100)");
  expect(await assessmentSheetOf(SEED.A, sheetId)).toMatchObject({ maxScore: "100.00", scale: "Thang điểm 100 (mẫu)" });

  // AC3: the student profile lists the result for the branch manager.
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${f.students[0].id}`));
  const section = page.getByTestId("profile-assessments-section");
  await expect(section.getByRole("heading", { name: "Bài kiểm tra" })).toBeVisible();
  const row = section.getByTestId("profile-assessment-row");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Kiểm tra giữa khóa");
  await expect(row).toContainText("8 / 100");
  await expect(row).toContainText("A2");
  await expect(row).toContainText(f.code);
  await shot(page, info, "assessment-student-profile", true);

  // HR: refused the student profile (no assessments) and the tests page; no hint of the class's tests.
  const hr = await browser.newContext();
  try {
    const hrPage = await hr.newPage();
    await signIn(hrPage, baseURL, CENTER_A.label, "hr");
    await hrPage.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${f.students[0].id}`));
    await expect(hrPage.getByText("Bạn không có quyền xem trang này")).toBeVisible();
    await expect(hrPage.getByText("Kiểm tra giữa khóa")).toHaveCount(0);
    await hrPage.goto(centerUrl(baseURL, CENTER_A.label, `/staff/classes/${f.classId}/assessments`));
    await expect(hrPage.getByText("Bạn không có quyền xem trang này")).toBeVisible();
    await expect(hrPage.getByTestId("assessment-card")).toHaveCount(0);
    // The class page has no tests tab for HR.
    await hrPage.goto(centerUrl(baseURL, CENTER_A.label, `/staff/classes/${f.classId}`));
    await contentLoaded(hrPage);
    await expect(hrPage.getByRole("link", { name: "Bài kiểm tra" })).toHaveCount(0);
  } finally {
    await hr.close();
  }

  // Sales works at branch 2 only: the branch-1 class and test are a 404.
  const sales = await browser.newContext();
  try {
    const salesPage = await sales.newPage();
    await signIn(salesPage, baseURL, CENTER_A.label, "sales");
    for (const path of [`/staff/classes/${f.classId}/assessments`, `/staff/classes/${f.classId}/assessments/${sheetId}`]) {
      await salesPage.goto(centerUrl(baseURL, CENTER_A.label, path));
      await expect(salesPage.getByRole("heading", { level: 1, name: "Không tìm thấy trang" }), path).toBeVisible();
    }
  } finally {
    await sales.close();
  }
  expect((await assessmentSheetsOfClass(SEED.A, f.classId)).length).toBe(1);
});
