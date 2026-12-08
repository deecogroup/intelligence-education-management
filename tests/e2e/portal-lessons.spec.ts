import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  deletePortalFamilyFixture,
  insertPortalFamilyFixture,
  insertPortalLessonFixture,
  SEED,
  type PortalFamilyFixture,
  type PortalLessonFixture,
} from "./db";
import { grantPortalConsentIfAsked, portalSignIn, unknownFakePhone } from "./portal";
import { randomTestIp } from "./sign-in";

// Issue #95: a parent sees each lesson their child had (newest first, with topic and exercise
// count), opens one (content, materials in a new tab, the teacher's note, homework with due
// dates, the child's attendance: a child who missed it still sees it), and the syllabus progress
// of the class (done, next, upcoming). Another family's lesson is a 404; a student account sees
// itself only. Fixture: the #44 portal family plus one taught lesson yesterday (lesson 1 of the
// course, fully covered), the first child absent with a staff note families never see.

const NOT_FOUND = "Không tìm thấy trang";
const B1 = SEED.A.branches[0].id;
const COURSE = SEED.A.records.courses.find((c) => c.branchIds.includes(B1))!;
const LESSONS = SEED.A.records.schedule.syllabusLessons.filter((l) => l.courseId === COURSE.id);
const LESSON1 = LESSONS.find((l) => l.sequenceNo === 1)!;

async function expectNoHorizontalScroll(page: Page) {
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(page.viewportSize()!.width);
}

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir || info.project.name !== "phone") return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}.png`, fullPage: true });
}

const ddmmyyyy = (iso: string) => iso.split("-").reverse().join("/");
const url = (baseURL: string | undefined, path: string) => centerUrl(baseURL, CENTER_A.label, path);

let fixture: PortalFamilyFixture | undefined;
let lesson: PortalLessonFixture | undefined;

test.beforeEach(async ({ page }, info) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
  const tag = `PL${info.project.name === "phone" ? "P" : "D"}${Date.now() % 1_000_000}${Math.floor(Math.random() * 100)}`;
  fixture = await insertPortalFamilyFixture(SEED.A, {
    tag,
    branchId: B1,
    courseId: COURSE.id,
    teacherDisplayName: `Cô Mai ${tag}`,
    phones: [unknownFakePhone(), unknownFakePhone(), unknownFakePhone()],
  });
  lesson = await insertPortalLessonFixture(SEED.A, fixture, { courseId: COURSE.id, lessonNo: 1, absentId: fixture.children[0].id, tag });
});

test.afterEach(async () => {
  await deletePortalFamilyFixture(SEED.A, fixture);
  fixture = undefined;
  lesson = undefined;
});

test("a parent sees the lessons, opens one their child missed, and the syllabus progress", async ({ page, baseURL }, info) => {
  const f = fixture!;
  const l = lesson!;
  const [first, second] = f.children;
  await portalSignIn(page, baseURL, CENTER_A.label, f.guardianPhone);
  await grantPortalConsentIfAsked(page);

  // AC1: from the bottom navigation, the lessons list of the first child.
  await page.goto(url(baseURL, "/portal/learning"));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Bài học");
  await expect(page.getByRole("combobox", { name: "Đang xem lịch học của" })).toHaveText(first.fullName);
  const items = page.getByTestId("portal-lesson");
  await expect(items).toHaveCount(1);
  await expect(items.first()).toContainText(l.topic);
  await expect(items.first()).toContainText("1 bài tập");
  await expect(items.first()).toContainText("Vắng không phép");
  await expectNoHorizontalScroll(page);
  await shot(page, info, "lessons");

  // AC2, AC4: the lesson, though the child was absent; the staff note never shows.
  await items.first().click();
  await expect(page).toHaveURL(url(baseURL, `/portal/learning/${l.sessionId}?child=${first.id}`));
  const detail = page.getByTestId("portal-lesson-detail");
  await expect(detail.getByRole("heading", { level: 1 })).toHaveText(l.topic);
  await expect(detail).toContainText(`Bài học 1: ${LESSON1.title}`);
  await expect(page.getByTestId("portal-lesson-attendance")).toContainText("Vắng không phép");
  await expect(detail).toContainText("Học viên vắng buổi này.");
  await expect(detail).toContainText(LESSON1.vocabulary);
  await expect(detail).toContainText(LESSON1.grammar);
  await expect(page.getByTestId("portal-lesson-note")).toHaveText(l.note);
  const material = detail.getByRole("link", { name: LESSON1.materials[0].label });
  await expect(material).toHaveAttribute("target", "_blank");
  await expect(material).toHaveAttribute("href", LESSON1.materials[0].url);
  const ex = page.getByTestId("portal-exercise");
  await expect(ex).toHaveCount(1);
  await expect(ex).toContainText(l.exercise);
  await expect(ex).toContainText(`Hạn nộp: ${ddmmyyyy(l.dueDate)}`);
  await expect(ex.getByRole("link", { name: "Mở đường dẫn" })).toHaveAttribute("target", "_blank");
  await expect(page.locator("main")).not.toContainText("Ghi chú nội bộ");
  await expect(page.locator("main")).not.toContainText(f.classmate.fullName);
  await expectNoHorizontalScroll(page);
  await shot(page, info, "lesson");

  // AC3: the syllabus progress: lesson 1 done, the rest upcoming.
  await page.goto(url(baseURL, `/portal/learning/syllabus?child=${second.id}`));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Chương trình học");
  const cls = page.getByTestId("portal-progress-class");
  await expect(cls).toHaveCount(1);
  await expect(cls).toContainText(`Đã học xong 1/${LESSONS.length} bài học`);
  await expect(cls.locator("li").first()).toHaveAttribute("data-mark", "done");
  await expect(cls.locator("li").first()).toContainText("Đã học");
  await expect(cls.locator('li[data-mark="upcoming"]')).toHaveCount(LESSONS.length - 1);
  await expectNoHorizontalScroll(page);
  await shot(page, info, "syllabus");

  // AC4: the second child was present.
  await page.goto(url(baseURL, `/portal/learning/${l.sessionId}?child=${second.id}`));
  await expect(page.getByTestId("portal-lesson-attendance")).toContainText("Có mặt");

  // AC5: another family's child, or a malformed id: 404.
  for (const path of [
    `/portal/learning/${l.sessionId}?child=${f.classmate.id}`,
    `/portal/learning?child=${f.adult.id}`,
    `/portal/learning/syllabus?child=${SEED.B.records.students[0].id}`,
    `/portal/learning/khong-phai-ma`,
  ]) {
    await page.goto(url(baseURL, path));
    await expect(page.getByRole("heading", { level: 1, name: NOT_FOUND })).toBeVisible();
  }
});

test("a student account sees its own lessons; another family's lesson is a 404", async ({ page, baseURL }) => {
  const f = fixture!;
  const l = lesson!;
  await portalSignIn(page, baseURL, CENTER_A.label, f.adult.phone);
  await grantPortalConsentIfAsked(page);
  await page.goto(url(baseURL, "/portal/learning"));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Bài học của bạn");
  await expect(page.getByRole("combobox")).toHaveCount(0);
  await page.getByTestId("portal-lesson").first().click();
  await expect(page.getByTestId("portal-lesson-attendance")).toContainText("Có mặt");
  await expect(page.getByTestId("portal-lesson-detail")).not.toContainText("vắng buổi này");

  // A parent whose child is in no class: the lesson does not exist for them.
  await page.context().clearCookies();
  await portalSignIn(page, baseURL, CENTER_A.label, f.emptyGuardianPhone);
  await grantPortalConsentIfAsked(page);
  await page.goto(url(baseURL, `/portal/learning/${l.sessionId}`));
  await expect(page.getByRole("heading", { level: 1, name: NOT_FOUND })).toBeVisible();
  await page.goto(url(baseURL, "/portal/learning"));
  await expect(page.getByText("Chưa có bài học nào")).toBeVisible();
});
