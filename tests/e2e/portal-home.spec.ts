import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  clearSettings,
  deletePortalFamilyFixture,
  deletePortalPaymentsFixture,
  insertPortalAttendanceFixture,
  insertPortalFamilyFixture,
  insertPortalLessonFixture,
  insertPortalPaymentsFixture,
  putSetting,
  SEED,
  withStudentPaymentsSettingLock,
  type PortalFamilyFixture,
  type PortalLessonFixture,
} from "./db";
import { grantPortalConsentIfAsked, portalSignIn, unknownFakePhone } from "./portal";
import { randomTestIp } from "./sign-in";
import { contentLoaded } from "./loaded";

// Issue #176: the portal home is a summary (next session, newest lesson report, homework due this
// week, make-up credits, and the balance only where payments are allowed); an empty card says why;
// at 375 px the bottom bar reaches Home, Lịch học, Học tập, Học phí and Thêm with 44 px targets, and
// "Thêm" holds the rest. Fixture: the #95 portal family with a lesson (homework due in three days), the
// #133 attendance extras (an available make-up credit for child 1) and #132 tuition (child 1 owes and
// is overdue, child 2 paid in full). No seed tenant is changed.

const SETTING = "portal.students_see_payments";
const B1 = SEED.A.branches[0].id;
const COURSE = SEED.A.records.courses.find((c) => c.branchIds.includes(B1))!;

async function expectNoHorizontalScroll(page: Page) {
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(page.viewportSize()!.width);
}
async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${info.project.name}-${name}.png`, fullPage: true });
}
const url = (baseURL: string | undefined, p: string) => centerUrl(baseURL, CENTER_A.label, p);

let fixture: PortalFamilyFixture | undefined;
let lesson: PortalLessonFixture | undefined;

test.beforeEach(async ({ page }, info) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
  const tag = `PH${info.project.name === "phone" ? "P" : "D"}${Date.now() % 1_000_000}${Math.floor(Math.random() * 100)}`;
  fixture = await insertPortalFamilyFixture(SEED.A, {
    tag,
    branchId: B1,
    courseId: COURSE.id,
    teacherDisplayName: `Cô Mai ${tag}`,
    phones: [unknownFakePhone(), unknownFakePhone(), unknownFakePhone()],
  });
  lesson = await insertPortalLessonFixture(SEED.A, fixture, { courseId: COURSE.id, lessonNo: 1, absentId: fixture.children[0].id, tag });
  await insertPortalAttendanceFixture(SEED.A, fixture, lesson.sessionId, fixture.children[0].id, tag);
});

test.afterEach(async () => {
  await deletePortalPaymentsFixture(SEED.A, fixture);
  await deletePortalFamilyFixture(SEED.A, fixture);
  fixture = undefined;
  lesson = undefined;
});

test("a parent sees the summary cards for each child and the bottom bar reaches every page", async ({ page, baseURL }, info) => {
  const f = fixture!;
  const l = lesson!;
  const money = await insertPortalPaymentsFixture(SEED.A, f);
  const [first, second] = f.children;
  await portalSignIn(page, baseURL, CENTER_A.label, f.guardianPhone);
  await grantPortalConsentIfAsked(page);
  await page.goto(url(baseURL, "/portal"));

  await expect(page.getByTestId("portal-home-title")).toHaveText("Trang chủ");
  await expect(page.getByRole("combobox", { name: "Đang xem thông tin của" })).toHaveText(first.fullName);
  // Next session: the class's first session that is not cancelled.
  await expect(page.getByTestId("home-card-next")).toContainText(f.className);
  // Newest lesson report with a link to it.
  const lessonCard = page.getByTestId("home-card-lesson");
  await expect(lessonCard).toContainText(l.topic);
  await expect(lessonCard.getByRole("link", { name: "Xem bài học" })).toHaveAttribute("href", `/portal/learning/${l.sessionId}?child=${first.id}`);
  // Homework due within the week (three days after the lesson, the lesson was yesterday: two days away).
  await expect(page.getByTestId("home-card-homework").getByTestId("home-homework")).toContainText(l.exercise);
  // Make-up credit and balance (child 1 owes 2 600 000 of which 600 000 is overdue).
  await expect(page.getByTestId("home-credits-count")).toContainText("lượt học bù chưa dùng");
  await expect(page.getByTestId("home-balance")).toHaveText("Còn phải đóng 2.600.000 ₫");
  await expect(page.getByTestId("home-balance-overdue")).toHaveText("Quá hạn 600.000 ₫");
  await expectNoHorizontalScroll(page);
  await shot(page, info, "home");

  // Second child: paid in full, no credits (a card that says why).
  await page.getByRole("combobox", { name: "Đang xem thông tin của" }).click();
  await page.getByRole("option", { name: second.fullName }).click();
  await expect(page).toHaveURL(new RegExp(`/portal\\?child=${second.id}`));
  await expect(page.getByTestId("home-balance")).toHaveText("Đã đóng đủ");
  await expect(page.getByTestId("home-card-credits").getByTestId("home-card-empty")).toContainText("Chưa có lượt học bù nào");
  void money;

  // Another family's child is a 404 on the home too.
  await page.goto(url(baseURL, `/portal?child=${f.classmate.id}`));
  await expect(page.getByRole("heading", { level: 1, name: "Không tìm thấy trang" })).toBeVisible();
});

test("a parent whose child has no class sees an empty reason on every card", async ({ page, baseURL }) => {
  const f = fixture!;
  await portalSignIn(page, baseURL, CENTER_A.label, f.emptyGuardianPhone);
  await grantPortalConsentIfAsked(page);
  await page.goto(url(baseURL, "/portal"));
  await expect(page.getByTestId("home-card-next").getByTestId("home-card-empty")).toContainText("Chưa có buổi học sắp tới");
  await expect(page.getByTestId("home-card-lesson").getByTestId("home-card-empty")).toContainText("Chưa có báo cáo buổi học");
  await expect(page.getByTestId("home-card-homework").getByTestId("home-card-empty")).toContainText("Không có bài tập nào đến hạn trong tuần này");
  await expect(page.getByTestId("home-card-credits").getByTestId("home-card-empty")).toContainText("Chưa có lượt học bù nào");
  await expect(page.getByTestId("home-card-balance").getByTestId("home-card-empty")).toContainText("Chưa có học phí áp dụng");
});

test("the bottom bar: five entries with 44 px targets at 375 px, and Thêm holds the rest", async ({ page, baseURL }, info) => {
  test.skip(info.project.name !== "phone", "375 px");
  const f = fixture!;
  await portalSignIn(page, baseURL, CENTER_A.label, f.guardianPhone);
  await grantPortalConsentIfAsked(page);
  await page.goto(url(baseURL, "/portal"));
  const nav = page.getByRole("navigation", { name: "Điều hướng chính" });
  for (const name of ["Trang chủ", "Lịch học", "Học tập", "Học phí", "Thêm"]) {
    const box = (await nav.getByRole("link", { name }).boundingBox())!;
    expect(box.height, name).toBeGreaterThanOrEqual(44);
    expect(box.width, name).toBeGreaterThanOrEqual(44);
  }
  // One tap each.
  await nav.getByRole("link", { name: "Lịch học" }).click();
  await expect(page).toHaveURL(/\/portal\/schedule$/);
  await nav.getByRole("link", { name: "Học tập" }).click();
  await expect(page).toHaveURL(/\/portal\/learning$/);
  await nav.getByRole("link", { name: "Học phí" }).click();
  await expect(page).toHaveURL(/\/portal\/payments$/);
  await nav.getByRole("link", { name: "Thêm" }).click();
  await expect(page).toHaveURL(/\/portal\/more$/);
  await expect(page.getByTestId("portal-more-title")).toHaveText("Thêm");
  for (const id of ["more-absence", "more-attendance", "more-results", "more-syllabus", "more-sign-out"]) {
    const box = (await page.getByTestId(id).boundingBox())!;
    expect(box.height, id).toBeGreaterThanOrEqual(44);
  }
  await expectNoHorizontalScroll(page);
  await shot(page, info, "more");
  await page.getByTestId("more-results").click();
  await expect(page).toHaveURL(/\/portal\/learning\/results/);
  await page.goto(url(baseURL, "/portal/more"));
  await page.getByTestId("more-sign-out").click();
  await expect(page).toHaveURL(/\/portal\/sign-in/);
});

test("a student account sees its own home, and no balance card while the center hides payments from students", async ({ page, baseURL }) => {
  const f = fixture!;
  await insertPortalPaymentsFixture(SEED.A, f);
  await withStudentPaymentsSettingLock("exclusive", async () => {
    try {
      await portalSignIn(page, baseURL, CENTER_A.label, f.adult.phone);
      await grantPortalConsentIfAsked(page);
      await page.goto(url(baseURL, "/portal"));
      await contentLoaded(page);
      await expect(page.getByRole("combobox")).toHaveCount(0);
      await expect(page.getByTestId("home-card-balance")).toHaveCount(1);
      await putSetting(SEED.A, SETTING, false);
      await page.goto(url(baseURL, "/portal"));
      await expect(page.getByTestId("home-card-next")).toBeVisible();
      await expect(page.getByTestId("home-card-balance")).toHaveCount(0);
      await expect(page.getByRole("navigation", { name: "Điều hướng chính" }).getByRole("link", { name: "Học phí" })).toHaveCount(0);
      await expectNoHorizontalScroll(page);
    } finally {
      await clearSettings(SEED.A, [SETTING]);
    }
  });
});
