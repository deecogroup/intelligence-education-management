import { expect, test, type Page } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  absentNoticesOf,
  attendanceOf,
  deleteClassAuditEntries,
  deleteMessageConsentOf,
  deleteMessagesOf,
  deletePortalFamilyFixture,
  deliverMessagesOf,
  exercisesOf,
  grantMessageConsent,
  insertPortalFamilyFixture,
  insertSoonSession,
  lessonReportMessagesOf,
  lessonReportOf,
  SEED,
  type PortalFamilyFixture,
} from "./db";
import { grantPortalConsentIfAsked, portalSignIn, unknownFakePhone } from "./portal";
import { randomTestIp, signIn } from "./sign-in";

// Issue #113 AC2 and AC6 on the phone (375 px). The teacher opens today's attendance sheet, marks
// everyone present and saves, then saves the pre-filled lesson report; one parent message request is
// queued per student (AC2). The delivery job runs with a faked clock: inside quiet hours it is held (AC6),
// after the window it goes out through the fake channel and appears in the center's outbox (AC2). The
// parent signs in to the portal and opens that lesson page (AC2). The fixture family's students stay as
// `left` rows by the portal fixtures' design; everything else is removed.
//
// AC3 (a pre-announced absence shows as excused on the teacher's sheet, saving it queues no absent
// notice) is covered by tests/e2e/attendance-premark.spec.ts (#438), not repeated here.
const A = SEED.A;
const B1 = A.branches[0].id;
const COURSE = A.records.courses.find((c) => c.branchIds.includes(B1))!;
const [T1] = A.records.schedule.teachers;
const LESSON1 = A.records.schedule.syllabusLessons.find((l) => l.courseId === COURSE.id && l.sequenceNo === 1)!;
const HOUR = 3_600_000;

let fixture: PortalFamilyFixture | undefined;
test.afterEach(async () => {
  const f = fixture;
  fixture = undefined;
  if (!f) return;
  await deleteMessagesOf(A, f.studentIds);
  await deleteMessageConsentOf(A, f.studentIds);
  await deleteClassAuditEntries(A, f.classId);
  await deletePortalFamilyFixture(A, f);
});

const row = (page: Page, name: string) => page.locator("[data-student-id]").filter({ hasText: name });
const choice = (page: Page, name: string, label: string) => row(page, name).getByRole("radio", { name: label, exact: true });

/** The first 22:00 local (quiet hours, defaults row) at least an hour from now, and 10:00 local the next morning. */
function quietClock() {
  let at = new Date(Math.ceil((Date.now() + HOUR) / (24 * HOUR)) * 24 * HOUR + 15 * HOUR);
  if (at.getTime() - 24 * HOUR >= Date.now() + HOUR) at = new Date(at.getTime() - 24 * HOUR);
  return { night: at, morning: new Date(at.getTime() + 12 * HOUR) };
}

test("the teacher takes attendance and saves the report; the parent's message is held in quiet hours, then sent, and the portal lesson page shows it", async ({ page, baseURL, browser }) => {
  test.setTimeout(180_000);
  const tag = `W3${Date.now() % 1_000_000}${Math.floor(Math.random() * 100)}`;
  const f = (fixture = await insertPortalFamilyFixture(A, {
    tag,
    branchId: B1,
    courseId: COURSE.id,
    teacherDisplayName: `Cô Lan ${tag}`,
    phones: [unknownFakePhone(), unknownFakePhone(), unknownFakePhone()],
  }));
  const [noConsentChild, present] = f.children;
  const session = await insertSoonSession(A, f, { teacherId: T1.id, courseId: COURSE.id, lessonNo: 1, minutesFromNow: -10 });
  await grantMessageConsent(A, present.id);

  // The teacher marks everyone present on the phone and saves.
  await signIn(page, baseURL, CENTER_A.label, "teacher");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/teacher/sessions/${session.sessionId}/attendance`));
  await expect(page.locator("[data-student-id]")).toHaveCount(4);
  for (const s of [noConsentChild, present, f.classmate, f.adult]) await choice(page, s.fullName, "Có mặt").click();
  await page.getByTestId("attendance-save").click();
  await expect(page.getByText("Đã lưu điểm danh.")).toBeVisible();
  const marks = await attendanceOf(A, session.sessionId);
  expect(marks.get(present.id)?.status).toBe("present");
  expect(await absentNoticesOf(A, session.sessionId)).toEqual([]);

  // AC2: the report, pre-filled from the lesson, with one exercise; saved.
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/teacher/sessions/${session.sessionId}/report`));
  await expect(page.getByLabel("Chủ đề bài học")).toHaveValue(LESSON1.title);
  const planned = LESSON1.plannedExercises[0];
  const exerciseTick = page.getByTestId("lesson-report-exercises").locator("label").filter({ hasText: planned.title }).getByRole("checkbox");
  await expect(exerciseTick).toBeChecked();
  await page.getByLabel("Nhận xét của giáo viên (không bắt buộc)").fill("Cả lớp tham gia tốt (mẫu)");
  await page.getByTestId("lesson-report-save").click();
  await expect(page.getByText("Đã lưu báo cáo buổi học.")).toBeVisible();
  expect((await lessonReportOf(A, session.sessionId))?.topic).toBe(LESSON1.title);
  expect((await exercisesOf(A, session.sessionId)).map((e) => e.title)).toContain(planned.title);
  const queued = await lessonReportMessagesOf(A, session.sessionId);
  expect(queued.map((m) => m.student_id)).toEqual(expect.arrayContaining([noConsentChild.id, present.id]));
  expect(queued.every((m) => m.status === "queued")).toBe(true);
  expect(await absentNoticesOf(A, session.sessionId)).toEqual([]);

  // AC6: the worker's clock inside quiet hours holds the message; after the window it goes out.
  const clock = quietClock();
  const held = await deliverMessagesOf(A, f.studentIds, clock.night);
  expect(held.length).toBeGreaterThan(0);
  expect(held, "outcomes").toContain("held_quiet_hours");
  expect(held).not.toContain("sent");
  const entries = page.locator(`[data-testid="queue-outbox-entry"][data-type="lesson_report_ready"][data-phone="${f.guardianPhone}"]`);
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/dev/outbox"));
  await expect(page.getByTestId("outbox-list").or(page.getByTestId("queue-outbox-empty")).or(page.getByTestId("queue-outbox-list")).first()).toBeVisible();
  await expect(entries).toHaveCount(0);
  const sent = await deliverMessagesOf(A, f.studentIds, clock.morning);
  expect(sent).toContain("sent");
  expect(sent).not.toContain("held_quiet_hours");

  // AC2: the parent's message is in the fake channel's outbox, once, with a link to the lesson portal.
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/dev/outbox"));
  await expect(entries).toHaveCount(1);
  await expect(entries.getByTestId("queue-outbox-text")).toContainText(`Vương Học Viên Một ${tag}`);
  await expect(entries.getByTestId("queue-outbox-text")).not.toContainText(`Vương Học Viên Hai ${tag}`);

  // AC2: the parent opens the lesson page of the portal.
  const parent = await browser.newContext({ viewport: { width: 375, height: 812 } });
  try {
    const pp = await parent.newPage();
    await pp.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
    await portalSignIn(pp, baseURL, CENTER_A.label, f.guardianPhone);
    await grantPortalConsentIfAsked(pp);
    await pp.goto(centerUrl(baseURL, CENTER_A.label, `/portal/learning/${session.sessionId}?child=${present.id}`));
    const detail = pp.getByTestId("portal-lesson-detail");
    await expect(detail.getByRole("heading", { level: 1 })).toHaveText(LESSON1.title);
    await expect(pp.getByTestId("portal-exercise").filter({ hasText: planned.title })).toHaveCount(1);
    await expect(pp.getByTestId("portal-lesson-note")).toHaveText("Cả lớp tham gia tốt (mẫu)");
    await expect(pp.getByTestId("portal-lesson-attendance")).toContainText("Có mặt");
    expect(await pp.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  } finally {
    await parent.close();
  }
});
