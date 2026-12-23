import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  deletePortalFamilyFixture,
  insertAssessmentResult,
  insertAssessmentSheet,
  insertPortalFamilyFixture,
  SEED,
  type PortalFamilyFixture,
} from "./db";
import { grantPortalConsentIfAsked, portalSignIn, unknownFakePhone } from "./portal";
import { randomTestIp } from "./sign-in";
import { contentLoaded } from "./loaded";

// Issue #174: a parent opens Học tập -> Kết quả and sees each class test of the selected child
// (date dd/MM/yyyy, kind, score out of the maximum with the scale label and the decimal comma,
// level, teacher comment), newest first; a placement never shows; switches child; another family's
// child is a 404; a student account sees its own; the empty state; no sideways scroll at 375 px.
// SHOTS_DIR: screenshots at 375 and 1280 px for the pull request.

const NOT_FOUND = "Không tìm thấy trang";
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
  await page.screenshot({ path: `${dir}/${name}-${info.project.name === "phone" ? 375 : 1280}.png`, fullPage: true });
}
const url = (baseURL: string | undefined, path: string) => centerUrl(baseURL, CENTER_A.label, path);

let fixture: PortalFamilyFixture | undefined;
let tag = "";

test.beforeEach(async ({ page }, info) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
  tag = `PR${info.project.name === "phone" ? "P" : "D"}${Date.now() % 1_000_000}${Math.floor(Math.random() * 100)}`;
  fixture = await insertPortalFamilyFixture(SEED.A, {
    tag,
    branchId: B1,
    courseId: COURSE.id,
    teacherDisplayName: `Cô Mai ${tag}`,
    phones: [unknownFakePhone(), unknownFakePhone(), unknownFakePhone()],
  });
});

test.afterEach(async () => {
  await deletePortalFamilyFixture(SEED.A, fixture);
  fixture = undefined;
});

async function addTests() {
  const f = fixture!;
  const [hai, mot] = f.children;
  const mid = await insertAssessmentSheet(SEED.A, f.classId, { scale: `Thang điểm 10 ${tag}`, kind: "mid_course", day: "2026-10-15", maxScore: 10 });
  const end = await insertAssessmentSheet(SEED.A, f.classId, { scale: `Thang điểm 100 ${tag}`, kind: "end_of_course", day: "2026-12-01", maxScore: 100 });
  await insertAssessmentResult(SEED.A, mid, hai.id, { score: "7.5", comment: `Tiến bộ đều ${tag} (mẫu)` });
  await insertAssessmentResult(SEED.A, end, hai.id, { score: "88.25", level: `Trung cấp ${tag}`, comment: `Cần luyện nghe thêm, một nhận xét rất dài để kiểm tra việc xuống dòng trên màn hình điện thoại ${tag} (mẫu)` });
  await insertAssessmentResult(SEED.A, mid, mot.id, { score: "9" });
  await insertAssessmentResult(SEED.A, mid, f.classmate.id, { score: "5", comment: `Nhận xét của bạn khác ${tag}` });
  await insertAssessmentResult(SEED.A, mid, f.adult.id, { score: "6.5", level: `Sơ cấp ${tag}`, comment: `Nhận xét học viên lớn ${tag}` });
}

test("a parent sees a child's class tests, switches child, another family's child is a 404", async ({ page, baseURL }, info) => {
  const f = fixture!;
  await addTests();
  const [hai, mot] = f.children;
  await portalSignIn(page, baseURL, CENTER_A.label, f.guardianPhone);
  await grantPortalConsentIfAsked(page);

  // The learning page's tabs lead to it and keep the child.
  await page.goto(url(baseURL, `/portal/learning?child=${hai.id}`));
  await page.getByRole("navigation", { name: "Học tập" }).getByRole("link", { name: "Kết quả" }).click();
  await expect(page).toHaveURL(new RegExp(`/portal/learning/results\\?child=${hai.id}`));

  await expect(page.getByTestId("portal-results-title")).toHaveText("Kết quả học tập");
  await expect(page.getByRole("combobox", { name: "Đang xem kết quả của" })).toHaveText(hai.fullName);
  const cards = page.getByTestId("portal-result");
  await expect(cards).toHaveCount(2);
  // Newest first: the end-of-course test, then the mid-course one.
  await expect(cards.nth(0).getByTestId("portal-result-date")).toHaveText("01/12/2026");
  await expect(cards.nth(0)).toContainText("Kiểm tra cuối khóa");
  await expect(cards.nth(0).getByTestId("portal-result-score")).toContainText("88,25 / 100");
  await expect(cards.nth(0).getByTestId("portal-result-score")).toContainText(`Thang điểm 100 ${tag}`);
  await expect(cards.nth(0).getByTestId("portal-result-level")).toContainText(`Trung cấp ${tag}`);
  await expect(cards.nth(0).getByTestId("portal-result-comment")).toContainText("Cần luyện nghe thêm");
  await expect(cards.nth(1).getByTestId("portal-result-date")).toHaveText("15/10/2026");
  await expect(cards.nth(1)).toContainText("Kiểm tra giữa khóa");
  await expect(cards.nth(1).getByTestId("portal-result-score")).toContainText("7,5 / 10");
  await expect(cards.nth(1).getByTestId("portal-result-level")).toHaveCount(0);
  // Nothing of another family's child.
  await expect(page.locator("main")).not.toContainText("Nhận xét của bạn khác");
  await expect(page.locator("main")).not.toContainText("Nhận xét học viên lớn");
  await expectNoHorizontalScroll(page);
  await shot(page, info, "results");

  // The other child.
  await page.goto(url(baseURL, `/portal/learning/results?child=${mot.id}`));
  await expect(page.getByRole("combobox", { name: "Đang xem kết quả của" })).toHaveText(mot.fullName);
  await expect(page.getByTestId("portal-result")).toHaveCount(1);
  await expect(page.getByTestId("portal-result-score")).toContainText("9 / 10");
  await expect(page.getByTestId("portal-result-comment")).toHaveCount(0);
  await expectNoHorizontalScroll(page);

  // AC2: another family's child, an adult account's id, another center's child, a malformed id: 404.
  for (const id of [f.classmate.id, f.adult.id, SEED.B.records.students[0].id, "khong-phai-ma"]) {
    await page.goto(url(baseURL, `/portal/learning/results?child=${id}`));
    await expect(page.getByRole("heading", { level: 1, name: NOT_FOUND })).toBeVisible();
    await expect(page.locator("body")).not.toContainText("Nhận xét của bạn khác");
  }
  await shot(page, info, "not-found");
});

test("a child with no class test shows the empty state", async ({ page, baseURL }, info) => {
  const f = fixture!;
  await portalSignIn(page, baseURL, CENTER_A.label, f.guardianPhone);
  await grantPortalConsentIfAsked(page);
  await page.goto(url(baseURL, `/portal/learning/results?child=${f.children[0].id}`));
  await expect(page.getByText("Chưa có kết quả học tập")).toBeVisible();
  await expect(page.getByTestId("portal-result")).toHaveCount(0);
  await expectNoHorizontalScroll(page);
  await shot(page, info, "empty");
});

test("a student account sees its own results only", async ({ page, baseURL }) => {
  const f = fixture!;
  await addTests();
  await portalSignIn(page, baseURL, CENTER_A.label, f.adult.phone);
  await grantPortalConsentIfAsked(page);
  await page.goto(url(baseURL, "/portal/learning/results"));
  await expect(page.getByTestId("portal-results-title")).toHaveText("Kết quả học tập của bạn");
  await expect(page.getByRole("combobox")).toHaveCount(0);
  await expect(page.getByTestId("portal-result")).toHaveCount(1);
  await expect(page.getByTestId("portal-result-score")).toContainText("6,5 / 10");
  await expect(page.getByTestId("portal-result-level")).toContainText(`Sơ cấp ${tag}`);
  await expect(page.getByTestId("portal-result-comment")).toContainText(`Nhận xét học viên lớn ${tag}`);
  await expect(page.locator("main")).not.toContainText("Tiến bộ đều");
  await page.goto(url(baseURL, `/portal/learning/results?child=${f.children[0].id}`));
  await expect(page.getByRole("heading", { level: 1, name: NOT_FOUND })).toBeVisible();
});

test("a signed-out visitor is sent to sign-in, and consent comes first", async ({ page, baseURL }) => {
  await page.goto(url(baseURL, "/portal/learning/results"));
  await expect(page).toHaveURL(/\/portal\/sign-in/);
  const f = fixture!;
  await portalSignIn(page, baseURL, CENTER_A.label, f.emptyGuardianPhone);
  await page.goto(url(baseURL, "/portal/learning/results"));
  await contentLoaded(page);
  await expect(page).toHaveURL(/\/portal\/consent$/);
  await expect(page.getByTestId("portal-results-title")).toHaveCount(0);
});
