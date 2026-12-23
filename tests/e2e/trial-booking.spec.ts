import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { addDays } from "../../src/features/classes/plan";
import { todayIn } from "../../src/lib/format/date";
import { CENTER_A, centerUrl } from "./center-url";
import {
  attendanceOf,
  auditEntriesAboutStudent,
  deleteTrialFixtures,
  insertLeadFixture,
  insertTimetableFixture,
  leadStageOf,
  SEED,
  trialPlacesOf,
  type RosterFixture,
} from "./db";
import { signIn } from "./sign-in";
import { contentLoaded } from "./loaded";

// Trial lessons (issue #154) on the seeded fake center A. Sales (branch 2) book a lead into a real
// session of a fixture class (teacher 1, branch 2) that starts in 20 minutes, so the teacher's
// attendance window (30 minutes before the start) is open: the dialog lists the session with its
// places, says no confirmation will be sent (no consent recorded), the lead moves to "Học thử"
// and appears on the class roster and on the teacher's session with the tag (AC1, AC3). The
// teacher marks the trial present on the phone and the lead moves to "Đã học thử" (AC4). Sales
// cancel an unmarked trial from the lead's list. The accountant sees the trial list without the
// booking button; HR and teachers have no lead screen (AC5; the service refuses them with 403,
// tests/db/trial-service.test.ts). Fixtures are removed afterwards, with the trial audit entries.
// Set SHOTS_DIR to save screenshots.
const VN = "Asia/Ho_Chi_Minh";
const [, B2] = SEED.A.branches;
const [T1] = SEED.A.records.schedule.teachers;
const [starters] = SEED.A.records.courses;
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const project = (info: TestInfo) => (isDesktop(info) ? "D" : "P");

async function shot(page: Page, info: TestInfo, name: string, fullPage = true) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage });
}

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

// Sharp screenshots for the PR.
test.use({ deviceScaleFactor: 2 });

const classes: RosterFixture[] = [];
const leadNames: string[] = [];
test.afterAll(async () => {
  await deleteTrialFixtures(SEED.A, { leadNames: leadNames.splice(0), classes: classes.splice(0) });
});

let counter = 0;
/** A fixture class of teacher 1 at branch 2 with one session starting in `minutes`, no regular students, and a fresh lead there. */
async function fixture(info: TestInfo, minutes: number) {
  const startsAt = new Date(Date.now() + minutes * 60_000);
  const tag = `${project(info)}${Date.now().toString(36)}${++counter}`;
  const code = `E2E-TR-${tag}`.slice(0, 30);
  const f = await insertTimetableFixture(SEED.A, {
    code,
    branchId: B2.id,
    courseId: starters.id,
    teacherId: T1.id,
    startDate: addDays(todayIn(VN, startsAt), -7),
    names: [],
    // The room and the time are this fixture's own: the project and the run are in the code and the minute offset.
    sessions: [{ startsAt, endsAt: new Date(startsAt.getTime() + 90 * 60_000) }],
  });
  classes.push(f);
  const leadName = `Học Viên Học Thử ${tag} (Mẫu)`;
  leadNames.push(leadName);
  const leadId = await insertLeadFixture(SEED.A, { name: leadName, branchId: B2.id, assignee: null });
  return { ...f, code, sessionId: f.sessionIds[0], leadName, leadId, startsAt };
}

const leadPage = (baseURL: string | undefined, id: string) => centerUrl(baseURL, CENTER_A.label, `/staff/students/${id}`);

test("sales book a lead into a trial: the dialog, the stage, the roster tag, and cancel", async ({ page, baseURL }, info) => {
  const f = await fixture(info, 20);
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(leadPage(baseURL, f.leadId));
  await expect(page.getByRole("heading", { level: 1, name: f.leadName })).toBeVisible();
  await expect(page.getByTestId("lead-trials-empty")).toHaveText("Chưa đặt lịch học thử nào.");

  // AC1: the dialog offers the session of this branch with its places left; the no-consent hint shows.
  await page.getByTestId("book-trial").click();
  const dialog = page.getByTestId("book-trial-dialog");
  await expect(dialog.getByRole("heading", { name: "Đặt lịch học thử" })).toBeVisible();
  const option = dialog.locator(`[data-testid="trial-session"][data-class-code="${f.code}"]`);
  await expect(option).toBeVisible();
  await expect(option).toContainText("Sĩ số 0/12");
  await expect(dialog.getByTestId("trial-no-consent")).toContainText("Chưa ghi nhận đồng ý nhận tin nhắn");
  await expect(dialog.getByTestId("trial-send")).toBeDisabled();
  await expect(dialog.getByTestId("book-trial-submit")).toBeDisabled();
  await option.click();
  await expect(dialog.getByTestId("book-trial-submit")).toBeEnabled();
  await shot(page, info, "book-dialog", false);
  await expectNoHorizontalScroll(page);
  await dialog.getByTestId("book-trial-submit").click();
  await expect(page.getByText("Đã đặt lịch học thử. Chưa gửi tin nhắn xác nhận vì chưa ghi nhận đồng ý nhận tin nhắn.")).toBeVisible();

  // AC3: the trial is listed, the lead moved to the trial stage, the booking is audited.
  const trial = page.getByTestId("lead-trial").filter({ hasText: f.code });
  await expect(trial).toBeVisible();
  await expect(trial.getByTestId("lead-trial-state")).toHaveText("Đã đặt lịch");
  await expect(page.getByTestId("lead-history")).toContainText("Chuyển từ Mới liên hệ sang Học thử");
  expect(await leadStageOf(SEED.A, f.leadId)).toBe("trial");
  const places = await trialPlacesOf(SEED.A, f.leadId);
  expect(places).toHaveLength(1);
  expect(places[0].class_id).toBe(f.classId);
  const [booked] = await auditEntriesAboutStudent(SEED.A, "trial.booked", f.leadId);
  expect(booked.data).toMatchObject({ classId: f.classId, fromStage: "enquiry", stageMoved: true, confirmation: "no_consent", overMaximum: false });
  await expectNoHorizontalScroll(page);
  await shot(page, info, "lead-trials");

  // AC1: the lead is on the class roster tagged "Học thử" and counts toward the places.
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/classes/${f.classId}?tab=roster`));
  const rosterRow = page.locator(isDesktop(info) ? `[data-roster-row]` : `[data-roster-card]`).filter({ hasText: f.leadName });
  await expect(rosterRow).toBeVisible();
  await expect(rosterRow.getByTestId("trial-tag")).toHaveText("Học thử");
  await expect(page.getByTestId("roster-count")).toHaveText("Sĩ số 1/12");
  await expectNoHorizontalScroll(page);
  await shot(page, info, "roster-tag");

  // Cancel an unmarked trial: the place goes, the stage stays.
  await page.goto(leadPage(baseURL, f.leadId));
  await page.getByTestId("lead-trial").filter({ hasText: f.code }).getByTestId("cancel-trial").click();
  await page.getByTestId("cancel-trial-confirm").click();
  await expect(page.getByText("Đã hủy lịch học thử.")).toBeVisible();
  await expect(page.getByTestId("lead-trials-empty")).toBeVisible();
  expect(await trialPlacesOf(SEED.A, f.leadId)).toHaveLength(0);
  expect(await leadStageOf(SEED.A, f.leadId)).toBe("trial");
  expect(await auditEntriesAboutStudent(SEED.A, "trial.cancelled", f.leadId)).toHaveLength(1);
});

test("the teacher sees the trial tag and marks it present: the lead moves to trial done", async ({ page, browser, baseURL }, info) => {
  const f = await fixture(info, 20);
  // Book as sales through the screen, then switch to the teacher.
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(leadPage(baseURL, f.leadId));
  await page.getByTestId("book-trial").click();
  await page.getByTestId("book-trial-dialog").locator(`[data-testid="trial-session"][data-class-code="${f.code}"]`).click();
  await page.getByTestId("book-trial-submit").click();
  await expect(page.getByTestId("lead-trial").filter({ hasText: f.code })).toBeVisible();
  expect(await leadStageOf(SEED.A, f.leadId)).toBe("trial");

  const context = await browser.newContext({ baseURL, viewport: page.viewportSize() ?? undefined, deviceScaleFactor: 2 });
  const teacher = await context.newPage();
  try {
    await signIn(teacher, baseURL, CENTER_A.label, "teacher");
    await teacher.goto(centerUrl(baseURL, CENTER_A.label, `/teacher/sessions/${f.sessionId}`));
    const rosterName = teacher.locator(`[data-roster-name="${f.leadName}"]`);
    await expect(rosterName).toBeVisible();
    await expect(rosterName.getByTestId("trial-tag")).toHaveText("Học thử");
    await shot(teacher, info, "teacher-session");

    await teacher.getByTestId("attendance-action").click();
    const row = teacher.locator(`[data-student-id="${f.leadId}"]`);
    await expect(row).toBeVisible();
    await expect(row.getByTestId("trial-tag")).toHaveText("Học thử");
    await row.getByRole("radio", { name: "Có mặt", exact: true }).click();
    await expectNoHorizontalScroll(teacher);
    await shot(teacher, info, "attendance-tag", false);
    await teacher.getByTestId("attendance-save").click();
    await expect(teacher.getByText("Đã lưu điểm danh.")).toBeVisible();
    await expect.poll(async () => (await attendanceOf(SEED.A, f.sessionId)).get(f.leadId)?.status).toBe("present");
  } finally {
    await context.close();
  }

  // AC4: the lead moved to trial done, with the automatic entry; the list shows the trial done.
  await expect.poll(() => leadStageOf(SEED.A, f.leadId)).toBe("trial_done");
  const moved = await auditEntriesAboutStudent(SEED.A, "lead.moved", f.leadId);
  expect(moved.at(-1)?.data).toMatchObject({ fromStage: "trial", toStage: "trial_done", automatic: true });
  await page.reload();
  const trial = page.getByTestId("lead-trial").filter({ hasText: f.code });
  await expect(trial.getByTestId("lead-trial-state")).toHaveText("Đã học thử");
  await expect(trial.getByTestId("cancel-trial")).toHaveCount(0); // attendance exists: no cancel
  await expect(page.getByTestId("lead-history")).toContainText("Chuyển từ Học thử sang Đã học thử");
});

test("AC5: the accountant sees the trial list without the booking button; HR and teachers have no lead screen", async ({ page, baseURL }, info) => {
  const f = await fixture(info, 20);
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(leadPage(baseURL, f.leadId));
  await page.getByTestId("book-trial").click();
  await page.getByTestId("book-trial-dialog").locator(`[data-testid="trial-session"][data-class-code="${f.code}"]`).click();
  await page.getByTestId("book-trial-submit").click();
  await expect(page.getByTestId("lead-trial").filter({ hasText: f.code })).toBeVisible();

  for (const [role, label] of [["accountant", "accountant"], ["hr", "hr"], ["teacher", "teacher"]] as const) {
    const context = await page.context().browser()!.newContext({ baseURL, viewport: page.viewportSize() ?? undefined });
    const other = await context.newPage();
    try {
      await signIn(other, baseURL, CENTER_A.label, label);
      await other.goto(leadPage(baseURL, f.leadId));
      await contentLoaded(other);
      // The booking button is only for lead writers; the accountant reads the list, the others no lead data.
      await expect(other.getByTestId("book-trial")).toHaveCount(0);
      await expect(other.getByTestId("cancel-trial")).toHaveCount(0);
      if (role === "accountant") {
        await expect(other.getByTestId("lead-trial").filter({ hasText: f.code })).toBeVisible();
      } else {
        await expect(other.getByTestId("lead-trials")).toHaveCount(0);
        await expect(other.getByTestId("profile-lead-trials")).toHaveCount(0);
      }
    } finally {
      await context.close();
    }
  }
});
