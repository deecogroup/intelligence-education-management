import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  deletePortalFamilyFixture,
  insertPortalAttendanceFixture,
  insertPortalFamilyFixture,
  insertPortalLessonFixture,
  SEED,
  type PortalAttendanceFixture,
  type PortalFamilyFixture,
  type PortalLessonFixture,
} from "./db";
import { grantPortalConsentIfAsked, portalSignIn, unknownFakePhone } from "./portal";
import { randomTestIp } from "./sign-in";

// Issue #133: a parent opens Điểm danh and sees each past session with its status (absent,
// excused, cancelled, not marked), the class's report note and a lesson link, plus the child's
// make-up credits with dates; switches child; another family's child is a 404; the home marks a
// make-up session. The attendance mark's note and a credit's reason never show. Fixture: the #95
// portal family and lesson (child 1 absent, child 2 present), plus an excused session, a cancelled
// session, an available and a scheduled make-up credit for child 1.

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
  await page.screenshot({ path: `${dir}/${info.project.name}-${name}.png`, fullPage: true });
}
const url = (baseURL: string | undefined, path: string) => centerUrl(baseURL, CENTER_A.label, path);

let fixture: PortalFamilyFixture | undefined;
let lesson: PortalLessonFixture | undefined;
let att: (PortalAttendanceFixture & { makeupSessionId: string }) | undefined;

test.beforeEach(async ({ page }, info) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
  const tag = `PA${info.project.name === "phone" ? "P" : "D"}${Date.now() % 1_000_000}${Math.floor(Math.random() * 100)}`;
  fixture = await insertPortalFamilyFixture(SEED.A, {
    tag,
    branchId: B1,
    courseId: COURSE.id,
    teacherDisplayName: `Cô Mai ${tag}`,
    phones: [unknownFakePhone(), unknownFakePhone(), unknownFakePhone()],
  });
  lesson = await insertPortalLessonFixture(SEED.A, fixture, { courseId: COURSE.id, lessonNo: 1, absentId: fixture.children[0].id, tag });
  att = await insertPortalAttendanceFixture(SEED.A, fixture, lesson.sessionId, fixture.children[0].id, tag);
});

test.afterEach(async () => {
  await deletePortalFamilyFixture(SEED.A, fixture);
  fixture = undefined;
  lesson = undefined;
  att = undefined;
});

test("a parent sees attendance and make-up credits, switches child, and the home marks the make-up", async ({ page, baseURL }, info) => {
  const f = fixture!;
  const l = lesson!;
  const a = att!;
  const [first, second] = f.children;
  await portalSignIn(page, baseURL, CENTER_A.label, f.guardianPhone);
  await grantPortalConsentIfAsked(page);

  // The learning page links to it.
  await page.goto(url(baseURL, "/portal/learning"));
  await page.getByTestId("portal-attendance-link").click();
  await expect(page).toHaveURL(new RegExp(`/portal/attendance\\?child=${first.id}`));

  await expect(page.getByTestId("portal-attendance-title")).toHaveText("Điểm danh");
  await expect(page.getByRole("combobox", { name: "Đang xem điểm danh của" })).toHaveText(first.fullName);
  const sessions = page.getByTestId("portal-attendance-session");
  await expect(sessions).toHaveCount(3);
  await expect(sessions.filter({ has: page.locator('[data-slot="badge"]', { hasText: "Vắng không phép" }) })).toHaveCount(1);
  await expect(page.locator('[data-attendance="excused"]')).toContainText("Vắng có phép");
  await expect(page.locator('[data-session-status="cancelled"]')).toContainText("Đã hủy");
  const absent = page.locator('[data-attendance="absent"]');
  await expect(absent.getByTestId("portal-attendance-note")).toContainText(l.note);
  await expect(absent.getByTestId("portal-attendance-lesson")).toHaveAttribute("href", `/portal/learning/${l.sessionId}?child=${first.id}`);

  // Credits: available (valid until) and scheduled (date), no reason, no staff note.
  const credits = page.getByTestId("portal-credit");
  await expect(credits).toHaveCount(2);
  await expect(page.locator('[data-testid="portal-credit"][data-status="available"]')).toContainText("Chưa dùng");
  await expect(page.locator('[data-testid="portal-credit"][data-status="available"]').getByTestId("portal-credit-valid")).toContainText("Dùng đến hết");
  await expect(page.locator('[data-testid="portal-credit"][data-status="scheduled"]').getByTestId("portal-credit-scheduled")).toContainText("Học bù lúc");
  await expect(page.locator("main")).not.toContainText(a.reason);
  await expect(page.locator("main")).not.toContainText(a.staffNote);
  await expect(page.locator("main")).not.toContainText("Ghi chú nội bộ");
  await expectNoHorizontalScroll(page);
  await shot(page, info, "attendance");

  // The booked make-up session shows on the home with its mark.
  await page.goto(url(baseURL, `/portal?child=${first.id}`));
  await expect(page.locator('[data-testid="portal-session"][data-makeup]')).toHaveCount(1);
  await expect(page.locator('[data-testid="portal-session"][data-makeup]')).toContainText("Học bù");
  await expect(page.locator('[data-testid="portal-session"][data-cancelled]')).toContainText("Đã hủy");
  await page.waitForLoadState("networkidle");
  await shot(page, info, "home");

  // The second child: present, no credits.
  await page.goto(url(baseURL, `/portal/attendance?child=${second.id}`));
  await expect(page.getByRole("combobox", { name: "Đang xem điểm danh của" })).toHaveText(second.fullName);
  await expect(page.locator('[data-attendance="present"]')).toHaveCount(1);
  await expect(page.getByTestId("portal-credit")).toHaveCount(0);
  await expect(page.getByText("Chưa có lượt học bù nào")).toBeVisible();
  await expectNoHorizontalScroll(page);

  // AC4: another family's child, another center's child, an adult account's id, a malformed id: 404.
  for (const id of [f.classmate.id, f.adult.id, SEED.B.records.students[0].id, "khong-phai-ma"]) {
    await page.goto(url(baseURL, `/portal/attendance?child=${id}`));
    await expect(page.getByRole("heading", { level: 1, name: NOT_FOUND })).toBeVisible();
  }
});

test("a student account sees its own attendance", async ({ page, baseURL }) => {
  const f = fixture!;
  await portalSignIn(page, baseURL, CENTER_A.label, f.adult.phone);
  await grantPortalConsentIfAsked(page);
  await page.goto(url(baseURL, "/portal/attendance"));
  await expect(page.getByTestId("portal-attendance-title")).toHaveText("Điểm danh của bạn");
  await expect(page.getByRole("combobox")).toHaveCount(0);
  await expect(page.locator('[data-attendance="present"]')).toHaveCount(1);
  await expect(page.getByTestId("portal-credit")).toHaveCount(0);
  await page.goto(url(baseURL, `/portal/attendance?child=${f.children[0].id}`));
  await expect(page.getByRole("heading", { level: 1, name: NOT_FOUND })).toBeVisible();
});
