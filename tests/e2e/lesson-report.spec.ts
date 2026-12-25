import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { addDays } from "../../src/features/classes/plan";
import { formatDateTime, todayIn } from "../../src/lib/format/date";
import { CENTER_A, centerUrl } from "./center-url";
import { auditEntriesOf, deleteRosterFixture, exercisesOf, insertTimetableFixture, lessonReportMessagesOf, lessonReportOf, SEED, seedUser, setSessionLesson, type RosterFixture } from "./db";
import { localDaysAgo, localDaysFromNow } from "./local-date";
import { signIn } from "./sign-in";
import { isoToDmy } from "./date-fields";

// Lesson report (issue #92) on the seeded fake center A, with its own fixture classes (teacher 1,
// branch 1) removed afterwards with their reports and audit entries. Phone (375 px): before
// attendance the session page says the report opens after attendance; after it the teacher opens
// the report pre-filled from the syllabus lesson (AC1), marks it partly covered with the grammar
// left over (AC3), adds a note and saves: stored with who saved it, one lesson_report.saved
// entry (AC4); one column, 44 px inputs and a sticky save button (AC7). Desktop (1280 px): a
// session without a lesson starts empty and needs a topic (AC5); a branch manager saves after the
// teacher's window with a reason code (AC2).
const VN = "Asia/Ho_Chi_Minh";
const [B1] = SEED.A.branches;
const [T1] = SEED.A.records.schedule.teachers;
const [starters] = SEED.A.records.courses;
const LESSON1 = SEED.A.records.schedule.syllabusLessons.find((l) => l.courseId === starters.id && l.sequenceNo === 1)!;
const isDesktop = (info: TestInfo) => info.project.name === "desktop";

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

/** A fixture class of teacher 1 at branch 1 with one session starting `minutes` from now. */
async function sessionFixture(minutes: number, label: string, nextInDays?: number) {
  const startsAt = new Date(Date.now() + minutes * 60_000);
  const next = nextInDays === undefined ? [] : [new Date(startsAt.getTime() + nextInDays * 24 * 60 * 60_000)];
  const code = `E2E-LR-${label}-${Date.now().toString(36)}`.slice(0, 30);
  const f = await insertTimetableFixture(SEED.A, {
    code,
    branchId: B1.id,
    courseId: starters.id,
    teacherId: T1.id,
    startDate: addDays(todayIn(VN, startsAt), -7),
    names: ["Học Viên Báo Cáo An (Mẫu)"],
    sessions: [startsAt, ...next].map((at) => ({ startsAt: at, endsAt: new Date(at.getTime() + 90 * 60_000) })),
  });
  fixtures.push(f);
  return { ...f, code, sessionId: f.sessionIds[0], nextDay: next[0] ? formatDateTime(next[0], VN).split(" ")[0] : null };
}

test("phone: after attendance the teacher saves the pre-filled report, partly covered", async ({ page, baseURL }, info) => {
  test.skip(isDesktop(info), "phone-first screen (375 px)");
  const f = await sessionFixture(-20, "P", 7);
  await setSessionLesson(SEED.A, f.sessionId, LESSON1.id, "scheduled");
  const since = new Date(Date.now() - 1000);

  await signIn(page, baseURL, CENTER_A.label, "teacher");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/teacher/sessions/${f.sessionId}`));
  // Not taught yet: the report opens after attendance.
  await expect(page.getByTestId("lesson-report-action")).toBeDisabled();
  await expect(page.getByText("Báo cáo buổi học mở sau khi điểm danh.")).toBeVisible();

  // Attendance saved (the session is taught): the report opens.
  await setSessionLesson(SEED.A, f.sessionId, LESSON1.id, "taught");
  await page.reload();
  await page.getByTestId("lesson-report-action").click();
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, `/teacher/sessions/${f.sessionId}/report`));
  await expect(page.getByRole("heading", { level: 1, name: "Báo cáo buổi học" })).toBeVisible();

  // AC1: pre-filled from the lesson.
  await expect(page.getByTestId("lesson-report-lesson")).toHaveText(`Bài học 1: ${LESSON1.title}`);
  await expect(page.getByLabel("Chủ đề bài học")).toHaveValue(LESSON1.title);
  await expect(page.getByLabel("Từ vựng")).toHaveValue(LESSON1.vocabulary);
  await expect(page.getByLabel("Ngữ pháp")).toHaveValue(LESSON1.grammar);
  await expect(page.getByLabel("Kỹ năng")).toHaveValue(LESSON1.skills);
  await expect(page.getByLabel("Tên tài liệu")).toHaveValue(LESSON1.materials[0].label);
  await expect(page.getByLabel("Học hết bài")).toBeChecked();

  // #93: the planned exercise is ticked, due on the next session's day; one more is added.
  const [dd, mm, yyyy] = f.nextDay!.split("/");
  const exercises = page.getByTestId("lesson-report-exercises");
  await expect(exercises.getByRole("checkbox", { name: LESSON1.plannedExercises[0].title })).toBeChecked();
  await expect(exercises.getByLabel("Hạn nộp").first()).toHaveValue(`${dd}/${mm}/${yyyy}`);
  await exercises.getByRole("button", { name: "Thêm bài tập" }).click();
  await exercises.getByLabel("Tên bài tập").nth(1).fill("Đọc trước bài 2 (mẫu)");

  // AC3: partly covered, the grammar left over.
  await page.getByLabel("Học chưa hết bài").check();
  await page.getByTestId("lesson-report-save").click();
  await expect(page.getByText("Học chưa hết bài: vui lòng chọn phần chưa dạy hoặc ghi chú phần còn lại.")).toBeVisible();
  await page.getByTestId("lesson-report-not-covered").getByLabel("Ngữ pháp").check();
  await page.getByLabel("Nhận xét của giáo viên (không bắt buộc)").fill("Cả lớp tham gia tốt (mẫu)");

  // AC7: one column, 44 px inputs and buttons, no horizontal scroll, sticky save above the nav.
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
  const boxes = await page
    .locator("main button:visible, main input:visible, main textarea:visible")
    .evaluateAll((els) => els.filter((e) => !(e instanceof HTMLInputElement && (e.type === "radio" || e.type === "checkbox"))).map((e) => ({ id: e.id || e.textContent, h: e.getBoundingClientRect().height })));
  for (const b of boxes) expect(b.h, `${b.id}`).toBeGreaterThanOrEqual(44);
  const choices = await page.locator("main label:has(input[type=radio]), main label:has(input[type=checkbox])").evaluateAll((els) => els.map((e) => e.getBoundingClientRect().height));
  for (const h of choices) expect(h).toBeGreaterThanOrEqual(44);
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(page.getByTestId("lesson-report-save-bar")).toHaveCSS("position", "sticky");
  const save = (await page.getByTestId("lesson-report-save").boundingBox())!;
  const nav = (await page.getByRole("navigation", { name: "Điều hướng chính" }).boundingBox())!;
  expect(save.y + save.height).toBeLessThanOrEqual(nav.y + 1);
  await shot(page, info, "report", true);

  // AC4: saved with who saved it, one audit entry.
  await page.getByTestId("lesson-report-save").click();
  await expect(page.getByText("Đã lưu báo cáo buổi học.")).toBeVisible();
  await expect.poll(async () => (await lessonReportOf(SEED.A, f.sessionId))?.coverage).toBe("partial");
  const stored = (await lessonReportOf(SEED.A, f.sessionId))!;
  const teacher = seedUser(SEED.A, "teacher");
  expect(stored).toMatchObject({
    topic: LESSON1.title,
    covered_content: { vocabulary: LESSON1.vocabulary, skills: LESSON1.skills },
    carry_over: { grammar: LESSON1.grammar },
    teacher_note: "Cả lớp tham gia tốt (mẫu)",
    saved_by: teacher.id,
  });
  await expect(page.getByText(/^Đã lưu lúc /)).toBeVisible();
  expect(await exercisesOf(SEED.A, f.sessionId)).toEqual([
    { title: LESSON1.plannedExercises[0].title, due_date: `${yyyy}-${mm}-${dd}`, instructions: LESSON1.plannedExercises[0].instructions },
    { title: "Đọc trước bài 2 (mẫu)", due_date: `${yyyy}-${mm}-${dd}`, instructions: null },
  ]);
  const audits = (await auditEntriesOf(SEED.A, teacher.id, "lesson_report.saved", since)).filter((a) => a.data?.classId === f.classId);
  expect(audits).toHaveLength(1);
  expect(audits[0]).toMatchObject({ entity_type: "lesson_report", branch_id: B1.id, data: { coverage: "partial", created: true } });
  expect(JSON.stringify(audits[0].data)).not.toContain("tham gia");

  // #94 AC1: one parent message request per student on the roster, filed by the save, queued for the worker.
  const queued = await lessonReportMessagesOf(SEED.A, f.sessionId);
  expect(queued).toHaveLength(1);
  expect(queued[0]).toMatchObject({ student_id: f.students[0].id, status: "queued", recipient_kind: "student", requested_by: teacher.id });

  // The session page now offers to edit it.
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/teacher/sessions/${f.sessionId}`));
  await expect(page.getByTestId("lesson-report-action")).toHaveText("Sửa báo cáo buổi học");
});

test("desktop: without a lesson the topic is required; a branch manager saves after the window with a reason", async ({ page, baseURL }, info) => {
  test.skip(!isDesktop(info), "office screen (1280 px)");
  const f = await sessionFixture(-3 * 24 * 60, "M");
  await setSessionLesson(SEED.A, f.sessionId, null, "taught");
  const since = new Date(Date.now() - 1000);

  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/classes/${f.classId}/sessions/${f.sessionId}`));
  await page.getByTestId("attendance-report-link").click();
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, `/staff/classes/${f.classId}/sessions/${f.sessionId}/report`));
  await expect(page.getByRole("heading", { level: 1, name: "Báo cáo buổi học" })).toBeVisible();

  // AC5: empty, topic required.
  await expect(page.getByTestId("lesson-report-no-lesson")).toBeVisible();
  await expect(page.getByLabel("Chủ đề bài học")).toHaveValue("");
  await expect(page.getByTestId("lesson-report-after-window")).toBeVisible();
  await page.getByTestId("lesson-report-save").click();
  await expect(page.getByText("Vui lòng nhập thông tin này.")).toBeVisible();
  await page.getByLabel("Chủ đề bài học").fill("Ôn tập (mẫu)");

  // #93 AC3: an exercise due before the session is refused; no next session = no default.
  const exercises = page.getByTestId("lesson-report-exercises");
  await exercises.getByRole("button", { name: "Thêm bài tập" }).click();
  await expect(exercises.getByText("Lớp chưa có buổi học sau. Vui lòng chọn hạn nộp.")).toBeVisible();
  await exercises.getByLabel("Tên bài tập").fill("Ôn từ vựng (mẫu)");
  const day = localDaysAgo(4);
  await exercises.getByLabel("Hạn nộp").fill(isoToDmy(day));
  await page.getByTestId("lesson-report-save").click();
  await expect(exercises.getByText(/^Hạn nộp không được trước ngày học/)).toBeVisible();
  await exercises.getByLabel("Hạn nộp").fill(isoToDmy(localDaysFromNow(2)));

  // AC2: after the window, a reason first.
  await page.getByTestId("lesson-report-save").click();
  const dialog = page.getByTestId("lesson-report-reason-dialog");
  await expect(dialog.getByRole("heading", { name: "Lý do sửa báo cáo" })).toBeVisible();
  await dialog.getByRole("button", { name: "Lưu báo cáo" }).click();
  await expect(dialog.getByText("Vui lòng chọn lý do.")).toBeVisible();
  await dialog.getByRole("combobox", { name: "Lý do" }).click();
  await page.getByRole("option", { name: "Báo muộn" }).click();
  await shot(page, info, "reason", false);
  await dialog.getByRole("button", { name: "Lưu báo cáo" }).click();
  await expect(page.getByText("Đã lưu báo cáo buổi học.")).toBeVisible();
  await expect.poll(async () => (await lessonReportOf(SEED.A, f.sessionId))?.topic).toBe("Ôn tập (mẫu)");

  const audits = (await auditEntriesOf(SEED.A, seedUser(SEED.A, "branch_manager").id, "lesson_report.corrected", since)).filter((a) => a.data?.classId === f.classId);
  expect(audits).toHaveLength(1);
  expect(audits[0].data).toMatchObject({ syllabusLessonId: null, coverage: "full", created: true, afterWindow: true, reasonCode: "late_report", previousCoverage: null });
});
