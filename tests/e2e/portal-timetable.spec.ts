import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { deletePortalFamilyFixture, insertPortalFamilyFixture, SEED, type PortalFamilyFixture } from "./db";
import { grantPortalConsentIfAsked, portalSignIn, unknownFakePhone } from "./portal";
import { randomTestIp, signIn } from "./sign-in";

// Issue #44: the portal home shows a parent's children with a switcher and the selected child's
// classes and next 10 sessions; a student account sees itself; an unlinked student id is a 404;
// a staff session gets 403. FEATURE_PORTAL_CONSENT=on (playwright.config.ts), so a parent passes
// the consent step first (AC6). Each test has its own fixture family with fresh fake phones.

const NOT_FOUND = "Không tìm thấy trang";
const TZ = "Asia/Ho_Chi_Minh";
const SHOTS = "/tmp/shots/44";
const WEEKDAYS = ["Chủ nhật", "Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy"];

const B1 = SEED.A.branches[0].id;
const COURSE = SEED.A.records.courses.find((c) => c.branchIds.includes(B1))!;

/** `Thứ Hai, 07/12/2026` and `18:00–19:30` in the center's time zone, from the UTC instants. */
function expectedLine(startsAt: Date, endsAt: Date): { date: string; time: string } {
  const part = (d: Date, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, ...o }).format(d);
  const ymd = part(startsAt, { day: "2-digit", month: "2-digit", year: "numeric" });
  const weekday = new Date(`${new Intl.DateTimeFormat("en-CA", { timeZone: TZ }).format(startsAt)}T00:00:00Z`).getUTCDay();
  const hm = (d: Date) => part(d, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return { date: `${WEEKDAYS[weekday]}, ${ymd}`, time: `${hm(startsAt)}–${hm(endsAt)}` };
}

async function expectNoHorizontalScroll(page: Page) {
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(page.viewportSize()!.width);
}

async function shot(page: Page, info: TestInfo, name: string) {
  if (info.project.name !== "phone") return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
}

let fixture: PortalFamilyFixture | undefined;

test.beforeEach(async ({ page }, info) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
  const tag = `PT${info.project.name === "phone" ? "P" : "D"}${Date.now() % 1_000_000}${Math.floor(Math.random() * 100)}`;
  fixture = await insertPortalFamilyFixture(SEED.A, {
    tag,
    branchId: B1,
    courseId: COURSE.id,
    teacherDisplayName: `Cô Lan ${tag}`,
    phones: [unknownFakePhone(), unknownFakePhone(), unknownFakePhone()],
  });
});

test.afterEach(async () => {
  await deletePortalFamilyFixture(SEED.A, fixture);
  fixture = undefined;
});

const home = (baseURL: string | undefined, query = "") => centerUrl(baseURL, CENTER_A.label, `/portal/schedule${query}`);

test("a parent with two children passes consent, sees the timetable and switches child", async ({ page, baseURL }, info) => {
  const f = fixture!;
  const [first, second] = f.children;
  await portalSignIn(page, baseURL, CENTER_A.label, f.guardianPhone);
  // AC6: no consent yet, so the consent step comes before any child data.
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/portal/consent"));
  await grantPortalConsentIfAsked(page);
  await page.goto(home(baseURL));

  // AC1, AC7: the switcher with both names, under a visible label; the center's colours in the header.
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Lịch học");
  await expect(page.getByText("Đang xem lịch học của")).toBeVisible();
  await expect(page.locator("header.bg-primary")).toHaveCSS("background-color", CENTER_A.primaryRgb);
  const switcher = page.getByRole("combobox", { name: "Đang xem lịch học của" });
  await expect(switcher).toHaveText(first.fullName);
  const box = (await switcher.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(info.project.name === "phone" ? 44 : 40);

  // AC2: the class with course, branch, room and the teacher's display name.
  const card = page.getByTestId("portal-class");
  await expect(card).toHaveCount(1);
  await expect(card).toContainText(f.className);
  await expect(card).toContainText(f.courseName);
  await expect(card).toContainText(SEED.A.branches[0].name);
  await expect(card).toContainText(f.roomName);
  await expect(card).toContainText(`Cô Lan`);

  // AC2: the next 10 sessions, date with weekday and 24-hour local time; the cancelled one marked.
  const sessions = page.getByTestId("portal-session");
  await expect(sessions).toHaveCount(10);
  for (const i of [0, 9]) {
    const s = f.sessions[i];
    const line = expectedLine(s.startsAt, s.endsAt);
    await expect(sessions.nth(i)).toContainText(line.date);
    await expect(sessions.nth(i)).toContainText(line.time);
  }
  const cancelled = sessions.nth(f.cancelledIndex);
  await expect(cancelled).toHaveAttribute("data-cancelled", "true");
  await expect(cancelled).toContainText("Đã hủy");
  await expect(page.locator('[data-testid="portal-session"][data-cancelled]')).toHaveCount(1);

  // AC5: no other student, no staff full name, no money.
  const main = page.locator("main");
  await expect(main).not.toContainText(f.classmate.fullName);
  await expect(main).not.toContainText("Họ Tên Đầy Đủ");
  await expect(main).not.toContainText("₫");
  await expect(main.getByRole("button", { name: /Lưu|Xóa|Sửa/ })).toHaveCount(0);
  await expectNoHorizontalScroll(page);
  await shot(page, info, "parent-home-switcher");

  // AC1: switching child opens that child's timetable.
  await switcher.click();
  await page.getByRole("option", { name: second.fullName }).click();
  await expect(page).toHaveURL(home(baseURL, `?child=${second.id}`));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Lịch học");
  await expect(page.getByRole("combobox", { name: "Đang xem lịch học của" })).toHaveText(second.fullName);
  await expect(page.getByRole("combobox", { name: "Đang xem lịch học của" })).toBeEnabled();
  await expect(page.getByTestId("portal-session")).toHaveCount(10);

  // AC4: a student not linked to this parent, in this center or another, or a malformed id: 404.
  for (const id of [f.classmate.id, f.adult.id, SEED.A.records.students[0].id, SEED.B.records.students[0].id, "khong-phai-ma"]) {
    await page.goto(home(baseURL, `?child=${id}`));
    await expect(page.getByRole("heading", { level: 1, name: NOT_FOUND })).toBeVisible();
    await expect(page.getByTestId("portal-home-title")).toHaveCount(0);
  }
});

test("a student account sees only itself, without a switcher", async ({ page, baseURL }, info) => {
  const f = fixture!;
  await portalSignIn(page, baseURL, CENTER_A.label, f.adult.phone);
  await page.goto(home(baseURL));
  // AC3: the student's own timetable, addressed as "bạn", no switcher.
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Lịch học của bạn");
  await expect(page.getByRole("combobox")).toHaveCount(0);
  await expect(page.getByTestId("portal-class")).toHaveCount(1);
  await expect(page.getByTestId("portal-session")).toHaveCount(10);
  await expect(page.locator("main")).not.toContainText(f.children[0].fullName);
  await expectNoHorizontalScroll(page);
  await shot(page, info, "student-home");

  // Another student of the same class: 404.
  await page.goto(home(baseURL, `?child=${f.children[0].id}`));
  await expect(page.getByRole("heading", { level: 1, name: NOT_FOUND })).toBeVisible();
});

test("a parent of one child in no class sees no switcher and the empty states", async ({ page, baseURL }, info) => {
  const f = fixture!;
  await portalSignIn(page, baseURL, CENTER_A.label, f.emptyGuardianPhone);
  await grantPortalConsentIfAsked(page);
  await page.goto(home(baseURL));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Lịch học của ${f.emptyChild.fullName}`);
  await expect(page.getByRole("combobox")).toHaveCount(0);
  await expect(page.getByText("Chưa có lớp đang học")).toBeVisible();
  // One empty state only: no empty sessions section under a child in no class.
  await expect(page.getByRole("heading", { name: "Buổi học sắp tới" })).toHaveCount(0);
  await expect(page.getByText("Phụ huynh có thể liên hệ trung tâm nếu cần hỏi thêm.")).toBeVisible();
  await expectNoHorizontalScroll(page);
  await shot(page, info, "parent-home-empty");
});

test("a staff session gets 403 on the portal home", async ({ page, baseURL }) => {
  // AC8: signed in as staff only.
  await signIn(page, baseURL, CENTER_A.label, "owner");
  const res = await page.goto(home(baseURL));
  expect(res?.status()).toBe(403);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Trang này dành cho phụ huynh và học viên");
  await expect(page.getByRole("link", { name: "Đăng nhập cổng thông tin" })).toHaveAttribute("href", "/portal/sign-in");
  // The child parameter changes nothing.
  const withChild = await page.goto(home(baseURL, `?child=${fixture!.children[0].id}`));
  expect(withChild?.status()).toBe(403);
});
