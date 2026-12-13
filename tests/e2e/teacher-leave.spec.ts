import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { localToUtc } from "../../src/features/classes/plan";
import { CENTER_A, centerUrl } from "./center-url";
import {
  deleteLeaveFixtures,
  deletePayrollFixtures,
  deleteTeacherLoginFixture,
  insertPaySessionsFixture,
  insertTeacherLoginFixture,
  SEED,
  type TeacherLoginFixture,
} from "./db";
import { fillSignIn, randomTestIp, SEED_PASSWORD, signIn } from "./sign-in";
import { isoToDmy } from "./date-fields";

// Teacher leave requests (issue #104) on the seeded fake center A, at phone (375 px) and desktop (1280 px),
// with FEATURE_LEAVE_REQUESTS=on (playwright.config.ts). Each project makes its own teacher (a login at both
// branches) with one class session at each branch on fixed days far ahead (the leave-started rule is date based, so
// the days must not turn into the past), and removes everything it made at the end. The tests run in order on that
// teacher's one request:
//  - AC1/AC2/AC3/AC7: on the phone the teacher fills the form (whole days over two branches), previews the sessions
//    grouped by branch, submits and sees one pending part per branch; a part day that misses every session says it
//    goes to the home branch; a bad time is refused next to the field.
//  - AC5: HR sees the whole request, the reason and every part (also at 375 px).
//  - AC2/AC6: the branch-1 manager and the owner (branch 2 has no manager) get a notification and a bell count; the
//    manager's view of the request holds only branch 1's part.
//  - Denied roles: sales and the accountant are refused the request page, the form and the list.
//  - AC4: cancelling asks first, then every part reads "Đã hủy" and the manager gets the withdrawal notice.
const VN = "Asia/Ho_Chi_Minh";
const [B1, B2] = SEED.A.branches;
const [starters] = SEED.A.records.courses;
const FORBIDDEN_TEXT = "Bạn không có quyền xem trang này";
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
if (process.env.SHOTS_DIR) test.use({ deviceScaleFactor: 2 });

test.describe.configure({ mode: "serial" });

// Fixed days, far from other specs and from today; one set per project so the two never meet.
const DAYS = {
  phone: { day1: "2031-03-10", day2: "2031-03-11", partDay: "2031-03-12" },
  desktop: { day1: "2031-04-14", day2: "2031-04-15", partDay: "2031-04-16" },
} as const;

let teacher: TeacherLoginFixture & { fullName: string };
let fixtures: Awaited<ReturnType<typeof insertPaySessionsFixture>>[] = [];
let codes: [string, string] = ["", ""];
let requestId = "";

const days = (info: TestInfo) => DAYS[isDesktop(info) ? "desktop" : "phone"];

test.beforeAll(async ({}, info) => {
  const key = `${info.project.name}-${Date.now().toString(36)}`;
  const fullName = `Giáo Viên Xin Nghỉ ${key} (Mẫu)`;
  const f = await insertTeacherLoginFixture(SEED.A, { email: `gv.xin.nghi.${key}@mau-a.example`, fullName, branchId: B1.id, extraBranchIds: [B2.id], password: SEED_PASSWORD, isActive: true });
  teacher = { ...f, fullName };
  const d = days(info);
  const stamp = Date.now().toString(36).slice(-5).toUpperCase();
  codes = [`XN${isDesktop(info) ? "D" : "P"}1${stamp}`, `XN${isDesktop(info) ? "D" : "P"}2${stamp}`];
  fixtures = [
    await insertPaySessionsFixture(SEED.A, {
      code: codes[0],
      branchId: B1.id,
      courseId: starters.id,
      teacherId: f.teacherId,
      startDate: d.day1,
      sessions: [{ startsAt: localToUtc(d.day1, "18:00", VN), endsAt: localToUtc(d.day1, "19:30", VN), status: "scheduled" }],
    }),
    await insertPaySessionsFixture(SEED.A, {
      code: codes[1],
      branchId: B2.id,
      courseId: starters.id,
      teacherId: f.teacherId,
      startDate: d.day2,
      sessions: [{ startsAt: localToUtc(d.day2, "17:30", VN), endsAt: localToUtc(d.day2, "19:00", VN), status: "scheduled" }],
    }),
  ];
});

test.afterAll(async () => {
  await deleteLeaveFixtures(SEED.A, teacher?.teacherId);
  if (fixtures.length) await deletePayrollFixtures(SEED.A, { periodStarts: [], fixtures, teacherIds: [] });
  await deleteTeacherLoginFixture(SEED.A, teacher);
});

const url = (baseURL: string | undefined, p: string) => centerUrl(baseURL, CENTER_A.label, p);
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}

async function signInTeacher(page: Page, baseURL: string | undefined) {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
  await page.goto(url(baseURL, "/login"));
  await fillSignIn(page, teacher.email, SEED_PASSWORD);
  await expect(page).not.toHaveURL(/\/login/);
}

test("on the phone the teacher previews the sessions by branch, submits, and sees one pending part per branch", async ({ page, baseURL }, info) => {
  const d = days(info);
  await signInTeacher(page, baseURL);
  await page.goto(url(baseURL, "/teacher/me"));
  await page.getByTestId("me-leave-link").click();
  await expect(page).toHaveURL(url(baseURL, "/teacher/leave"));
  await expect(page.getByRole("heading", { level: 1, name: "Đơn xin nghỉ của tôi" })).toBeVisible();
  await expect(page.getByText("Chưa có đơn xin nghỉ")).toBeVisible();
  await page.getByTestId("leave-new-link").click();
  await expect(page).toHaveURL(url(baseURL, "/teacher/leave/new"));
  await expect(page.getByRole("heading", { level: 1, name: "Xin nghỉ" })).toBeVisible();
  await noOverflow(page);

  // One-handed: the main button is a full-width 44 px target inside the viewport, the fields stack in one column.
  const previewButton = page.getByTestId("leave-preview-button");
  const box = (await previewButton.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  if (!isDesktop(info)) {
    expect(box.width).toBeGreaterThan(300);
    expect(box.x + box.width).toBeLessThanOrEqual(375);
  }

  await page.getByLabel("Từ ngày").fill(isoToDmy(d.day1));
  await page.getByLabel("Đến ngày").fill(isoToDmy(d.day2));
  await page.getByLabel("Lý do (không bắt buộc)").fill("Việc gia đình (mẫu)");
  await shot(page, info, "leave-form");
  await previewButton.click();
  const preview = page.getByTestId("leave-preview");
  await expect(preview).toBeVisible();
  await expect(preview.getByTestId("leave-preview-branch")).toHaveCount(2);
  await expect(preview.getByTestId("leave-preview-total")).toContainText("2 buổi dạy trong thời gian nghỉ");
  const b1 = preview.getByTestId("leave-preview-branch").filter({ has: page.getByRole("heading", { level: 3, name: `${B1.name} (1 buổi)` }) });
  const b2 = preview.getByTestId("leave-preview-branch").filter({ has: page.getByRole("heading", { level: 3, name: `${B2.name} (1 buổi)` }) });
  await expect(b1.getByTestId("leave-preview-session")).toHaveCount(1);
  await expect(b1.getByTestId("leave-preview-session")).toContainText(codes[0]);
  await expect(b1.getByTestId("leave-preview-session")).toContainText("18:00–19:30");
  await expect(b2.getByTestId("leave-preview-session")).toHaveCount(1);
  await expect(b2.getByTestId("leave-preview-session")).toContainText(codes[1]);
  await expect(b2.getByTestId("leave-preview-session")).toContainText("17:30–19:00");
  await noOverflow(page);
  await shot(page, info, "leave-preview");

  // The reason does not change what is affected, so the preview stays; changing the days or times goes back to the form
  // and the server is asked again.
  await page.getByLabel("Lý do (không bắt buộc)").fill("Việc gia đình (mẫu)!");
  await expect(preview).toBeVisible();
  await page.getByLabel("Nghỉ một phần ngày").check();
  await expect(preview).toHaveCount(0);
  await page.getByLabel("Nghỉ cả ngày").check();
  await previewButton.click();
  await expect(preview).toBeVisible();
  await page.getByTestId("leave-submit").click();

  await expect(page).toHaveURL(url(baseURL, "/teacher/leave"));
  const card = page.getByTestId("leave-request");
  await expect(card).toHaveCount(1);
  requestId = (await card.getAttribute("data-request-id"))!;
  await expect(card.getByTestId("leave-overall-status")).toHaveText("Chờ duyệt");
  await expect(card.getByTestId("leave-part")).toHaveCount(2);
  await expect(card.getByTestId("leave-part").filter({ hasText: B1.name }).getByTestId("leave-part-status")).toHaveText("Chờ duyệt");
  await expect(card.getByTestId("leave-part").filter({ hasText: B2.name }).getByTestId("leave-part-status")).toHaveText("Chờ duyệt");
  await expect(card).toContainText("Việc gia đình (mẫu)!");
  await expect(card.getByTestId("leave-cancel")).toBeVisible();
  await noOverflow(page);
  await shot(page, info, "leave-my-list");

  // The same days again are refused as a duplicate (a double tap), with the reason in words.
  await page.getByTestId("leave-new-link").click();
  await page.getByLabel("Từ ngày").fill(isoToDmy(d.day1));
  await page.getByLabel("Đến ngày").fill(isoToDmy(d.day2));
  await page.getByTestId("leave-preview-button").click();
  await page.getByTestId("leave-submit").click();
  await expect(page.getByTestId("leave-error")).toContainText("Bạn đã gửi đơn xin nghỉ đúng thời gian này rồi");
});

test("a part day that misses every session goes to the home branch, and a bad time is refused next to the field (no request is made)", async ({ page, baseURL }, info) => {
  const d = days(info);
  await signInTeacher(page, baseURL);
  await page.goto(url(baseURL, "/teacher/leave/new"));
  await page.getByLabel("Từ ngày").fill(isoToDmy(d.partDay));
  await page.getByLabel("Đến ngày").fill(isoToDmy(d.partDay));
  // Days refused before the times are looked at (the first day is past by more than 30 days).
  await page.getByLabel("Từ ngày").fill(isoToDmy("2020-01-01"));
  await page.getByLabel("Đến ngày").fill(isoToDmy("2020-01-02"));
  await page.getByTestId("leave-preview-button").click();
  await expect(page.getByTestId("leave-date-error")).toBeVisible();
  await page.getByLabel("Từ ngày").fill(isoToDmy(d.partDay));
  await page.getByLabel("Đến ngày").fill(isoToDmy(d.partDay));
  await page.getByLabel("Nghỉ một phần ngày").check();
  await page.getByLabel("Từ giờ (ngày đầu)").fill("10:00");
  await page.getByLabel("Đến giờ (ngày cuối)").fill("09:00");
  await page.getByTestId("leave-preview-button").click();
  await expect(page.getByTestId("leave-time-error")).toBeVisible();
  await expect(page.getByTestId("leave-preview")).toHaveCount(0);
  await page.getByLabel("Đến giờ (ngày cuối)").fill("12:00");
  await page.getByTestId("leave-preview-button").click();
  const home = page.getByTestId("leave-preview-home-only");
  await expect(home).toBeVisible();
  await expect(home).toContainText(B1.name);
  await expect(page.getByTestId("leave-preview-branch")).toHaveCount(0);
  await noOverflow(page);
  await shot(page, info, "leave-preview-home-only");
});

test("HR sees the whole request with the reason and every part", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "hr");
  await page.goto(url(baseURL, `/staff/leave/${requestId}`));
  await expect(page.getByTestId("leave-detail-title")).toContainText(teacher.fullName);
  await expect(page.getByTestId("leave-detail-range")).toContainText("2031");
  await expect(page.getByTestId("leave-detail-reason")).toHaveText("Việc gia đình (mẫu)!");
  await expect(page.getByTestId("leave-overall-status")).toHaveText("Chờ duyệt");
  await expect(page.getByTestId("leave-part")).toHaveCount(2);
  await expect(page.getByTestId("leave-part").filter({ hasText: B1.name })).toBeVisible();
  await expect(page.getByTestId("leave-part").filter({ hasText: B2.name })).toBeVisible();
  await noOverflow(page);
  await shot(page, info, "leave-hr-view");
});

test("the branch manager and the owner are notified, with a bell count; the manager sees only branch 1's part", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await expect(page.getByTestId("notification-bell-count")).toBeVisible();
  await page.getByTestId("notification-bell").click();
  await expect(page).toHaveURL(url(baseURL, "/staff/notifications"));
  await expect(page.getByRole("heading", { level: 1, name: "Thông báo" })).toBeVisible();
  const mine = page.getByTestId("notification").filter({ hasText: teacher.fullName });
  await expect(mine).toHaveCount(1);
  await expect(mine).toHaveAttribute("data-kind", "leave.requested");
  await expect(mine).toContainText("xin nghỉ");
  await expect(mine).toContainText("Chưa đọc");
  await noOverflow(page);
  await shot(page, info, "notifications");
  // From #105 the manager's notice opens their branch's part; the whole request is one click further (their part only).
  await mine.getByTestId("notification-open").click();
  await expect(page).toHaveURL(/\/staff\/leave\/parts\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId("leave-part-branch-name")).toHaveText(B1.name);
  await page.getByTestId("leave-part-request-link").click();
  await expect(page).toHaveURL(url(baseURL, `/staff/leave/${requestId}`));
  await expect(page.getByTestId("leave-part")).toHaveCount(1);
  await expect(page.getByTestId("leave-part").first()).toContainText(B1.name);
  await expect(page.getByText(B2.name)).toHaveCount(0);

  // Branch 2 has no manager: the owner is told for that part, and sees the whole request from it.
  await page.context().clearCookies();
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL, "/staff/notifications"));
  const ownerMine = page.getByTestId("notification").filter({ hasText: teacher.fullName });
  await expect(ownerMine).toHaveCount(1);
  await ownerMine.getByTestId("notification-open").click();
  await expect(page.getByTestId("leave-part-branch-name")).toHaveText(B2.name);
  await page.getByTestId("leave-part-request-link").click();
  await expect(page.getByTestId("leave-part")).toHaveCount(2);

  // The teacher is not told of their own request.
  await page.context().clearCookies();
  await signInTeacher(page, baseURL);
  await page.goto(url(baseURL, "/teacher/notifications"));
  await expect(page.getByText("Chưa có thông báo")).toBeVisible();
  await expect(page.getByTestId("notification-bell-count")).toHaveCount(0);
});

test("sales and the accountant are refused the request, the form and the list", async ({ page, baseURL }) => {
  for (const role of ["sales", "accountant"]) {
    await page.context().clearCookies();
    await signIn(page, baseURL, CENTER_A.label, role);
    for (const path of [`/staff/leave/${requestId}`, "/teacher/leave/new", "/teacher/leave"]) {
      await page.goto(url(baseURL, path));
      await expect(page.getByText(FORBIDDEN_TEXT), `${role} ${path}`).toBeVisible();
    }
    await expect(page.getByText(teacher.fullName)).toHaveCount(0);
  }
});

test("cancelling asks first, then every part reads 'Đã hủy' and the manager gets the withdrawal notice", async ({ page, baseURL }, info) => {
  await signInTeacher(page, baseURL);
  await page.goto(url(baseURL, "/teacher/leave"));
  const card = page.getByTestId("leave-request");
  await card.getByTestId("leave-cancel").click();
  const dialog = page.getByTestId("leave-cancel-dialog");
  await expect(dialog).toBeVisible();
  await shot(page, info, "leave-cancel");
  // Keeping the request changes nothing.
  await dialog.getByRole("button", { name: "Giữ đơn" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(card.getByTestId("leave-overall-status")).toHaveText("Chờ duyệt");
  await card.getByTestId("leave-cancel").click();
  await page.getByTestId("leave-cancel-confirm").click();
  await expect(card.getByTestId("leave-overall-status")).toHaveText("Đã hủy");
  await expect(card.getByTestId("leave-part-status")).toHaveText(["Đã hủy", "Đã hủy"]);
  await expect(card.getByTestId("leave-cancel")).toHaveCount(0);

  await page.context().clearCookies();
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(url(baseURL, "/staff/notifications"));
  const notes = page.getByTestId("notification").filter({ hasText: teacher.fullName });
  await expect(notes).toHaveCount(2);
  await expect(notes.filter({ hasText: "đã hủy đơn xin nghỉ" })).toHaveCount(1);
  await page.context().clearCookies();
  await signIn(page, baseURL, CENTER_A.label, "hr");
  await page.goto(url(baseURL, `/staff/leave/${requestId}`));
  await expect(page.getByTestId("leave-overall-status")).toHaveText("Đã hủy");
  await expect(page.getByTestId("leave-part-status")).toHaveText(["Đã hủy", "Đã hủy"]);
});
