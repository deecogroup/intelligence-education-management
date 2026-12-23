import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  deletePortalFamilyFixture,
  insertPortalAttendanceExtras,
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
import { contentLoaded } from "./loaded";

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
  await page.goto(url(baseURL, `/portal/schedule?child=${first.id}`));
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

test("moved, late and not-marked sessions, used and expired credits show with their dates", async ({ page, baseURL }) => {
  const f = fixture!;
  const [first] = f.children;
  const extras = await insertPortalAttendanceExtras(SEED.A, f, first.id, { moved: true, credits: true });
  await portalSignIn(page, baseURL, CENTER_A.label, f.guardianPhone);
  await grantPortalConsentIfAsked(page);
  await page.goto(url(baseURL, `/portal/attendance?child=${first.id}`));

  // AC3: the moved past session is marked on the attendance page.
  const moved = page.locator('[data-testid="portal-attendance-session"][data-session-status="moved"]');
  await expect(moved).toHaveCount(1);
  await expect(moved).toContainText("Đã dời");
  // Late and not marked.
  await expect(page.locator('[data-attendance="late"]')).toContainText("Đi trễ");
  await expect(page.locator('[data-attendance="late"]')).toHaveCount(1);
  // The moved and the taught-unmarked sessions both have no mark: 2 "Chưa điểm danh".
  await expect(page.getByTestId("portal-attendance-session").filter({ hasText: "Chưa điểm danh" })).toHaveCount(2);
  await expect(page.locator('[data-session-status="taught"][data-attendance="none"]')).toContainText("Chưa điểm danh");

  // AC2: four credits; used and expired show their dates, only an available one shows valid-until.
  await expect(page.getByTestId("portal-credit")).toHaveCount(4);
  const used = page.locator('[data-testid="portal-credit"][data-status="used"]');
  await expect(used).toContainText("Đã học bù");
  await expect(used.getByTestId("portal-credit-scheduled")).toContainText(/Đã học bù lúc \d{2}:\d{2}–\d{2}:\d{2} ngày \d{2}\/\d{2}\/\d{4}/);
  await expect(used).toContainText("Vắng ngày");
  await expect(used.getByTestId("portal-credit-valid")).toHaveCount(0);
  const expired = page.locator('[data-testid="portal-credit"][data-status="expired"]');
  await expect(expired).toContainText("Hết hạn");
  await expect(expired).toContainText("Vắng ngày");
  const scheduled = page.locator('[data-testid="portal-credit"][data-status="scheduled"]');
  await expect(scheduled.getByTestId("portal-credit-valid")).toHaveCount(0);
  await expect(page.locator('[data-testid="portal-credit"][data-status="available"]').getByTestId("portal-credit-valid")).toContainText("Dùng đến hết");
  await expectNoHorizontalScroll(page);

  // AC3: the upcoming moved session carries the mark on the home timetable.
  await page.goto(url(baseURL, `/portal/schedule?child=${first.id}`));
  const homeMoved = page.locator('[data-testid="portal-session"][data-moved]');
  await expect(homeMoved).toHaveCount(1);
  await expect(homeMoved).toContainText("Đã dời");
  expect(extras.movedUpcomingSessionId).not.toBe("");
});

test("older sessions: Xem thêm keeps the child and shows the rest", async ({ page, baseURL }) => {
  const f = fixture!;
  const [first] = f.children;
  await insertPortalAttendanceExtras(SEED.A, f, first.id, { olderSessions: 25 });
  await portalSignIn(page, baseURL, CENTER_A.label, f.guardianPhone);
  await grantPortalConsentIfAsked(page);
  await page.goto(url(baseURL, `/portal/attendance?child=${first.id}`));
  const sessions = page.getByTestId("portal-attendance-session");
  await expect(sessions).toHaveCount(20);
  // The credits are on the first page only.
  await expect(page.getByTestId("portal-credit")).toHaveCount(2);
  const older = page.getByTestId("portal-attendance-older");
  await expect(older).toHaveAttribute("href", new RegExp(`child=${first.id}&before=`));
  await older.click();
  await expect(page).toHaveURL(new RegExp(`child=${first.id}&before=`));
  await expect(page.getByRole("combobox", { name: "Đang xem điểm danh của" })).toHaveText(first.fullName);
  // 3 base + 25 older = 28 past sessions: 8 left, no further page, no credits again.
  await expect(sessions).toHaveCount(8);
  await expect(page.getByTestId("portal-attendance-older")).toHaveCount(0);
  await expect(page.getByTestId("portal-credit")).toHaveCount(0);
  await expectNoHorizontalScroll(page);
});

test("the home links to attendance and make-up credits", async ({ page, baseURL }) => {
  const f = fixture!;
  const [first] = f.children;
  await portalSignIn(page, baseURL, CENTER_A.label, f.guardianPhone);
  await grantPortalConsentIfAsked(page);
  await page.goto(url(baseURL, `/portal/schedule?child=${first.id}`));
  await page.getByRole("link", { name: "Điểm danh và lượt học bù" }).click();
  await expect(page).toHaveURL(new RegExp(`/portal/attendance\\?child=${first.id}`));
  await expect(page.getByTestId("portal-attendance-title")).toBeVisible();
});

test("consent comes first: a parent with no consent is sent to the consent screen", async ({ page, baseURL }) => {
  // A parent who has not confirmed consent (FEATURE_PORTAL_CONSENT=on) never reaches child data.
  const f = fixture!;
  await portalSignIn(page, baseURL, CENTER_A.label, f.emptyGuardianPhone);
  await page.goto(url(baseURL, "/portal/attendance"));
  await contentLoaded(page);
  await expect(page).toHaveURL(/\/portal\/consent$/);
  await expect(page.getByTestId("portal-attendance-title")).toHaveCount(0);
});
