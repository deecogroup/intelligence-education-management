import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { addDays } from "../../src/features/classes/plan";
import { todayIn } from "../../src/lib/format/date";
import { CENTER_A, centerUrl } from "./center-url";
import {
  deletePortalFamilyFixture,
  deleteRosterFixture,
  insertPortalFamilyFixture,
  insertPortalSessionForTeacher,
  insertTimetableFixture,
  lessonReportOf,
  putSetting,
  SEED,
  setSessionLesson,
  type PortalFamilyFixture,
  type RosterFixture,
} from "./db";
import { grantPortalConsentIfAsked, portalSignIn, unknownFakePhone } from "./portal";
import { randomTestIp, signIn } from "./sign-in";

// "Viết tóm tắt" on the teacher's lesson report (issue #138, ADR 0031 sections 4, 5 and 7), with the fake AI. Needs
// FEATURE_LESSON_SUMMARY=on, which the default e2e server keeps off (the isolation spec relies on 404 with it off), so
// this spec runs only with E2E_LESSON_SUMMARY=on (playwright.config.ts; its own step in CI). A local server already running without the flag is reused (reuseExistingServer), so stop it and let Playwright start a fresh one with E2E_LESSON_SUMMARY=on. At 375 and 1280 px:
// write, edit, accept, save; discard; error under the button and the report still saved; names removed notice; no
// topic. The setting `lesson_summary.ai_enabled` is switched on for the seed center (it only matters with the flag on).
test.skip(process.env.E2E_LESSON_SUMMARY !== "on", "needs FEATURE_LESSON_SUMMARY=on (E2E_LESSON_SUMMARY=on)");

const VN = "Asia/Ho_Chi_Minh";
const [B1] = SEED.A.branches;
const [T1] = SEED.A.records.schedule.teachers;
const [starters] = SEED.A.records.courses;
const NOTE = "Cả lớp học tốt phần từ vựng (mẫu)";
const isDesktop = (info: TestInfo) => info.project.name === "desktop";

async function shot(page: Page, info: TestInfo, name: string, fullPage = true) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  // Let the page paint after navigation: a shot taken at once can come out blank.
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage });
}

const fixtures: RosterFixture[] = [];
test.afterAll(async () => {
  for (const f of fixtures.splice(0)) await deleteRosterFixture(SEED.A, f);
});

/** A taught session of teacher 1 (a report can be written) with a topic to fill in. */
async function openReport(page: Page, baseURL: string | undefined, label: string) {
  await putSetting(SEED.A, "lesson_summary.ai_enabled", true);
  const startsAt = new Date(Date.now() - 20 * 60_000);
  const f = await insertTimetableFixture(SEED.A, {
    code: `E2E-LS-${label}-${Date.now().toString(36)}`.slice(0, 30),
    branchId: B1.id,
    courseId: starters.id,
    teacherId: T1.id,
    startDate: addDays(todayIn(VN, startsAt), -7),
    names: ["Học Viên Báo Cáo An (Mẫu)"],
    sessions: [{ startsAt, endsAt: new Date(startsAt.getTime() + 90 * 60_000) }],
  });
  fixtures.push(f);
  const sessionId = f.sessionIds[0];
  await setSessionLesson(SEED.A, sessionId, null, "taught");
  await signIn(page, baseURL, CENTER_A.label, "teacher");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/teacher/sessions/${sessionId}/report`));
  await page.getByLabel("Chủ đề bài học").fill("Đồ ăn và thức uống (mẫu)");
  await page.getByLabel("Nhận xét của giáo viên (không bắt buộc)").fill(NOTE);
  return sessionId;
}

const note = (page: Page) => page.getByLabel("Nhận xét của giáo viên (không bắt buộc)");
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);

test("write, edit, accept, save: nothing is stored until Lưu báo cáo", async ({ page, baseURL }, info) => {
  const sessionId = await openReport(page, baseURL, "A");
  const write = page.getByRole("button", { name: "Viết tóm tắt" });
  await expect(write).toBeVisible();
  await shot(page, info, "button");
  await write.click();
  const draft = page.getByTestId("lesson-summary-draft");
  await expect(draft).toBeVisible();
  await expect(draft.getByTestId("lesson-summary-text")).toHaveValue(/Đồ ăn và thức uống \(mẫu\)/);
  // The note is untouched and nothing is saved by the draft.
  await expect(note(page)).toHaveValue(NOTE);
  expect(await lessonReportOf(SEED.A, sessionId)).toBeNull();
  await shot(page, info, "draft");
  expect(await noOverflow(page)).toBeLessThanOrEqual(0);

  await draft.getByTestId("lesson-summary-text").fill("Bản tóm tắt đã sửa (mẫu).");
  await draft.getByRole("button", { name: "Dùng bản này" }).click();
  await expect(draft).toHaveCount(0);
  await expect(note(page)).toHaveValue("Bản tóm tắt đã sửa (mẫu).");
  expect(await lessonReportOf(SEED.A, sessionId)).toBeNull();

  await page.getByTestId("lesson-report-save").click();
  await expect(page.getByText("Đã lưu báo cáo buổi học.")).toBeVisible();
  await expect.poll(async () => (await lessonReportOf(SEED.A, sessionId))?.teacher_note).toBe("Bản tóm tắt đã sửa (mẫu).");
});

test("discard leaves the note as it was", async ({ page, baseURL }) => {
  const sessionId = await openReport(page, baseURL, "D");
  await page.getByRole("button", { name: "Viết tóm tắt" }).click();
  await expect(page.getByTestId("lesson-summary-draft")).toBeVisible();
  await page.getByRole("button", { name: "Bỏ bản này" }).click();
  await expect(page.getByTestId("lesson-summary-draft")).toHaveCount(0);
  await expect(note(page)).toHaveValue(NOTE);
  expect(await lessonReportOf(SEED.A, sessionId)).toBeNull();
});

test("an error shows under the button, and the report can still be saved", async ({ page, baseURL }, info) => {
  const sessionId = await openReport(page, baseURL, "E");
  await page.route("**/api/lesson-reports/*/summary", (route) =>
    route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "lesson_summary.unavailable" } }) }),
  );
  await page.getByRole("button", { name: "Viết tóm tắt" }).click();
  const error = page.getByTestId("lesson-summary-error");
  await expect(error).toHaveText("Chưa viết được tóm tắt. Bạn vẫn có thể tự viết nhận xét và lưu báo cáo.");
  await expect(page.getByTestId("lesson-summary-draft")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Viết tóm tắt" })).toBeEnabled();
  await shot(page, info, "error");
  await page.getByTestId("lesson-report-save").click();
  await expect(page.getByText("Đã lưu báo cáo buổi học.")).toBeVisible();
  await expect.poll(async () => (await lessonReportOf(SEED.A, sessionId))?.teacher_note).toBe(NOTE);
});

test("the writing state locks the button, the form stays usable", async ({ page, baseURL }, info) => {
  await openReport(page, baseURL, "W");
  let release: () => void = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route("**/api/lesson-reports/*/summary", async (route) => {
    await held;
    await route.continue();
  });
  await page.getByRole("button", { name: "Viết tóm tắt" }).click();
  await expect(page.getByRole("button", { name: "Đang viết tóm tắt…" })).toBeDisabled();
  await expect(page.getByTestId("lesson-summary-writing")).toBeVisible();
  await expect(page.getByTestId("lesson-report-save")).toBeEnabled();
  await shot(page, info, "writing");
  release();
  await expect(page.getByTestId("lesson-summary-draft")).toBeVisible();
});

test("a student's name is replaced and the teacher is told", async ({ page, baseURL }, info) => {
  await openReport(page, baseURL, "N");
  await note(page).fill("Học Viên Báo Cáo An làm bài rất tốt (mẫu)");
  await page.getByRole("button", { name: "Viết tóm tắt" }).click();
  await expect(page.getByTestId("lesson-summary-names-removed")).toHaveText(
    'Tên học viên trong nội dung đã được thay bằng "học viên". Vui lòng đọc lại bản tóm tắt.',
  );
  const text = await page.getByTestId("lesson-summary-text").inputValue();
  expect(text).toContain("học viên");
  expect(text).not.toContain("Báo Cáo An");
  await shot(page, info, "names-removed");
});

test("without a topic nothing is sent", async ({ page, baseURL }) => {
  await openReport(page, baseURL, "T");
  let calls = 0;
  await page.route("**/api/lesson-reports/*/summary", (route) => {
    calls++;
    return route.continue();
  });
  await page.getByLabel("Chủ đề bài học").fill("");
  await page.getByRole("button", { name: "Viết tóm tắt" }).click();
  await expect(page.getByTestId("lesson-summary-error")).toHaveText("Vui lòng nhập chủ đề bài học trước khi viết tóm tắt.");
  expect(calls).toBe(0);
});

// #699 items 1 to 4: the phone fixes. Keep the old draft until a new one arrives, ask before replacing an edited one,
// ask before saving with a draft open, bring the draft or the error into view above the save bar, focus the note.
const inView = (page: Page, testId: string) =>
  page.evaluate((id) => {
    const el = document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect();
    const bar = document.querySelector('[data-testid="lesson-report-save-bar"]')!.getBoundingClientRect();
    // Fully inside the window and not under the save bar (which is sticky on the phone, static on the desktop).
    return el.top >= 0 && el.bottom <= window.innerHeight && (el.bottom <= bar.top || bar.top >= window.innerHeight || bar.top >= el.bottom);
  }, testId);

test("a new draft and an error are scrolled into view above the save bar", async ({ page, baseURL }, info) => {
  await openReport(page, baseURL, "S");
  await page.getByRole("button", { name: "Viết tóm tắt" }).click();
  await expect(page.getByTestId("lesson-summary-draft")).toBeVisible();
  await expect.poll(() => inView(page, "lesson-summary-draft-actions")).toBe(true);
  await shot(page, info, "scroll-draft", false);
  await page.getByRole("button", { name: "Bỏ bản này" }).click();
  await page.route("**/api/lesson-reports/*/summary", (route) =>
    route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "lesson_summary.unavailable" } }) }),
  );
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.getByRole("button", { name: "Viết tóm tắt" }).click();
  await expect(page.getByTestId("lesson-summary-error")).toBeVisible();
  await expect.poll(() => inView(page, "lesson-summary-error")).toBe(true);
  await shot(page, info, "scroll-error", false);
});

test("focus goes to the note after Dùng bản này and Bỏ bản này", async ({ page, baseURL }, info) => {
  await openReport(page, baseURL, "F");
  for (const button of ["Dùng bản này", "Bỏ bản này"]) {
    await page.getByRole("button", { name: "Viết tóm tắt" }).click();
    await page.getByRole("button", { name: button }).click();
    await expect(page.getByTestId("lesson-summary-draft")).toHaveCount(0);
    await expect(note(page)).toBeFocused();
    // A visible ring: the textarea's focus style sets a ring (box-shadow) and a border colour.
    expect(await note(page).evaluate((el) => getComputedStyle(el).boxShadow)).not.toBe("none");
    if (button === "Dùng bản này") await shot(page, info, "focus-after");
  }
});

test("Viết tóm tắt with a draft open: untouched is replaced silently, edited asks first, a failure keeps it", async ({ page, baseURL }, info) => {
  await openReport(page, baseURL, "R");
  const text = page.getByTestId("lesson-summary-text");
  const sheet = page.getByTestId("lesson-summary-replace-confirm");
  let calls = 0;
  await page.route("**/api/lesson-reports/*/summary", (route) => {
    calls++;
    return route.continue();
  });
  await page.getByTestId("lesson-summary-write").click();
  await expect(text).toBeVisible();
  // Untouched: the new call replaces it without a question.
  await page.getByTestId("lesson-summary-write").click();
  await expect(sheet).toHaveCount(0);
  await expect.poll(() => calls).toBe(2);
  await expect(text).toBeVisible();
  await expect(page.getByTestId("lesson-summary-write")).toBeEnabled();

  // Edited: the sheet asks; "Giữ bản hiện tại" keeps the edit and does not call.
  await text.fill("Bản đã sửa (mẫu).");
  await page.getByTestId("lesson-summary-write").click();
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole("heading", { name: "Thay bản tóm tắt hiện tại?" })).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Giữ bản hiện tại" })).toBeFocused();
  await shot(page, info, "replace-confirm");
  await sheet.getByRole("button", { name: "Giữ bản hiện tại" }).click();
  await expect(sheet).toHaveCount(0);
  await expect(text).toBeFocused();
  await expect(text).toHaveValue("Bản đã sửa (mẫu).");
  expect(calls).toBe(2);

  // Edited and the call fails: the old draft stays with the edit, and the error shows.
  await page.unroute("**/api/lesson-reports/*/summary");
  await page.route("**/api/lesson-reports/*/summary", (route) =>
    route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "lesson_summary.unavailable" } }) }),
  );
  await page.getByTestId("lesson-summary-write").click();
  await sheet.getByRole("button", { name: "Thay bằng bản mới" }).click();
  await expect(page.getByTestId("lesson-summary-error")).toBeVisible();
  await expect(text).toHaveValue("Bản đã sửa (mẫu).");

  // Edited and the call works: the new draft replaces it.
  await page.unroute("**/api/lesson-reports/*/summary");
  await page.getByTestId("lesson-summary-write").click();
  await sheet.getByRole("button", { name: "Thay bằng bản mới" }).click();
  await expect(text).toHaveValue(/Đồ ăn và thức uống \(mẫu\)/);
  await expect(page.getByTestId("lesson-summary-error")).toHaveCount(0);
});

test("saving with a draft open asks first: go back keeps everything, save without drops the draft only", async ({ page, baseURL }, info) => {
  const sessionId = await openReport(page, baseURL, "V");
  await page.getByTestId("lesson-summary-write").click();
  await expect(page.getByTestId("lesson-summary-draft")).toBeVisible();
  await page.getByTestId("lesson-report-save").click();
  const confirm = page.getByTestId("lesson-summary-save-confirm");
  await expect(confirm.getByRole("heading", { name: "Còn một bản tóm tắt chưa dùng" })).toBeVisible();
  await expect(confirm.getByRole("button", { name: "Quay lại xem bản tóm tắt" })).toBeFocused();
  await shot(page, info, "save-confirm");
  await confirm.getByRole("button", { name: "Quay lại xem bản tóm tắt" }).click();
  await expect(confirm).toHaveCount(0);
  await expect(page.getByTestId("lesson-summary-draft")).toBeVisible();
  await expect(page.getByTestId("lesson-summary-text")).toBeFocused();
  expect(await lessonReportOf(SEED.A, sessionId)).toBeNull();

  await page.getByTestId("lesson-report-save").click();
  await confirm.getByRole("button", { name: "Lưu không kèm bản tóm tắt" }).click();
  await expect(page.getByText("Đã lưu báo cáo buổi học.")).toBeVisible();
  await expect.poll(async () => (await lessonReportOf(SEED.A, sessionId))?.teacher_note).toBe(NOTE);
});

test("an edit typed while a new draft is being written is not lost: the draft box is read-only then", async ({ page, baseURL }) => {
  await openReport(page, baseURL, "L");
  const text = page.getByTestId("lesson-summary-text");
  await page.getByTestId("lesson-summary-write").click();
  await expect(text).toBeVisible();
  await expect(page.getByTestId("lesson-summary-write")).toBeEnabled();
  let release: () => void = () => {};
  const held = new Promise<void>((r) => (release = r));
  await page.route("**/api/lesson-reports/*/summary", async (route) => {
    await held;
    await route.continue();
  });
  await page.getByTestId("lesson-summary-write").click();
  await expect(page.getByTestId("lesson-summary-writing")).toBeVisible();
  await expect(text).toHaveAttribute("readonly", "");
  await expect(text).toBeEnabled();
  release();
  await expect(page.getByTestId("lesson-summary-writing")).toHaveCount(0);
  await expect(text).not.toHaveAttribute("readonly", "");
});

// #699 item 5 (ADR 0031 section 9): the parent is told when a draft was accepted. One session of a portal family,
// written by the seeded teacher at the phone or desktop width; then the parent's lesson page and attendance list.
test.describe("label for parents (#699)", () => {
  let family: PortalFamilyFixture | undefined;
  test.afterEach(async () => {
    await deletePortalFamilyFixture(SEED.A, family);
    family = undefined;
  });

  async function writeReport(page: Page, baseURL: string | undefined, sessionId: string, how: "draft" | "typed") {
    await signIn(page, baseURL, CENTER_A.label, "teacher");
    await page.goto(centerUrl(baseURL, CENTER_A.label, `/teacher/sessions/${sessionId}/report`));
    await page.getByLabel("Chủ đề bài học").fill("Đồ ăn và thức uống (mẫu)");
    if (how === "draft") {
      await page.getByRole("button", { name: "Viết tóm tắt" }).click();
      await page.getByRole("button", { name: "Dùng bản này" }).click();
    } else {
      await note(page).fill(NOTE);
    }
    await page.getByTestId("lesson-report-save").click();
    await expect(page.getByText("Đã lưu báo cáo buổi học.")).toBeVisible();
  }

  for (const how of ["draft", "typed"] as const) {
    test(`a note from an accepted draft shows the label to the parent; a typed note does not (${how})`, async ({ page, baseURL }, info) => {
      await putSetting(SEED.A, "lesson_summary.ai_enabled", true);
      const tag = `LB${info.project.name === "phone" ? "P" : "D"}${how === "draft" ? "1" : "2"}${Date.now() % 1_000_000}`;
      family = await insertPortalFamilyFixture(SEED.A, {
        tag,
        branchId: B1.id,
        courseId: starters.id,
        teacherDisplayName: `Cô Mai ${tag}`,
        phones: [unknownFakePhone(), unknownFakePhone(), unknownFakePhone()],
      });
      const { sessionId } = await insertPortalSessionForTeacher(SEED.A, family, T1.id);
      await writeReport(page, baseURL, sessionId, how);
      const stored = await lessonReportOf(SEED.A, sessionId);
      expect(stored?.teacher_note).not.toBeNull();

      // The parent signs in on the same page after the teacher's session is dropped.
      await page.context().clearCookies();
      await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
      const p = page;
      await portalSignIn(p, baseURL, CENTER_A.label, family.guardianPhone);
      await grantPortalConsentIfAsked(p);
      const child = family.children[0].id;
      const label = "Tóm tắt có sự hỗ trợ của AI, giáo viên đã duyệt";
      await p.goto(centerUrl(baseURL, CENTER_A.label, `/portal/learning/${sessionId}?child=${child}`));
      await expect(p.getByTestId("portal-lesson-note")).toBeVisible();
      await p.goto(centerUrl(baseURL, CENTER_A.label, `/portal/attendance?child=${child}`));
      await expect(p.getByTestId("portal-attendance-note").first()).toBeVisible();
      await p.goto(centerUrl(baseURL, CENTER_A.label, `/portal/learning/${sessionId}?child=${child}`));
      if (how === "draft") {
        await expect(p.getByTestId("portal-lesson-ai-label")).toHaveText(label);
        expect(await noOverflow(p)).toBeLessThanOrEqual(0);
        await shot(p, info, "portal-lesson-ai");
        await p.goto(centerUrl(baseURL, CENTER_A.label, `/portal/attendance?child=${child}`));
        await expect(p.getByTestId("portal-attendance-ai-label").first()).toHaveText(label);
        expect(await noOverflow(p)).toBeLessThanOrEqual(0);
        await shot(p, info, "portal-attendance-ai");
      } else {
        await expect(p.getByTestId("portal-lesson-ai-label")).toHaveCount(0);
        await shot(p, info, "portal-lesson-typed");
        await p.goto(centerUrl(baseURL, CENTER_A.label, `/portal/attendance?child=${child}`));
        await expect(p.getByTestId("portal-attendance-ai-label")).toHaveCount(0);
      }
    });
  }
});
