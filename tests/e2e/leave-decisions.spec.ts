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
  submitLeaveFixture,
  type TeacherLoginFixture,
} from "./db";
import { fillSignIn, randomTestIp, SEED_PASSWORD, signIn } from "./sign-in";
import { contentLoaded } from "./loaded";

// Leave decisions (issue #105) on the seeded fake center A, at phone (375 px) and desktop (1280 px), with
// FEATURE_LEAVE_REQUESTS=on. Each project makes its own teacher (a login at both branches) with one class session
// at each branch on fixed days far ahead, submits one request over both branches (the app's own database function,
// so the managers are told as in the app) and a second one that has already started, and removes everything at the
// end. The tests run in order on those requests:
//  - AC1/AC2/AC6: the branch-1 manager opens the notice, sees the teacher, dates, reason and their session, approves
//    with a note; the session is flagged and appears on the branch's "needs substitute" list.
//  - AC4: the branch-1 manager gets 403 on branch 2's part and sees only their branch's row in the inbox.
//  - AC3/AC5: the owner (branch 2 has no manager) declines with a note; the owner sees "partly approved" overall, the
//    manager only their own part, HR sees every decision and decides none and is refused the cover list.
//  - AC3: the teacher reads the decision and the note in their notifications page (teacher shell) and in My leave.
//  - #353: the teacher cannot cancel a request that has started; HR and the owner can, from the staff request page.
const VN = "Asia/Ho_Chi_Minh";
const [B1, B2] = SEED.A.branches;
const [starters] = SEED.A.records.courses;
const FORBIDDEN_TEXT = "Bạn không có quyền xem trang này";
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
if (process.env.SHOTS_DIR) test.use({ deviceScaleFactor: 2 });

test.describe.configure({ mode: "serial" });

const DAYS = {
  phone: { day1: "2031-07-08", day2: "2031-07-09" },
  desktop: { day1: "2031-08-12", day2: "2031-08-13" },
} as const;

let teacher: TeacherLoginFixture & { fullName: string };
let fixtures: Awaited<ReturnType<typeof insertPaySessionsFixture>>[] = [];
let codes: [string, string] = ["", ""];
let request: Awaited<ReturnType<typeof submitLeaveFixture>>;
let started: Awaited<ReturnType<typeof submitLeaveFixture>>;
const addDay = (iso: string) => new Date(Date.parse(`${iso}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
const days = (info: TestInfo) => DAYS[isDesktop(info) ? "desktop" : "phone"];

/** Today's local date in the tenant zone: a leave that begins today has started (00:00). */
const todayVN = () => new Intl.DateTimeFormat("en-CA", { timeZone: VN, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

test.beforeAll(async ({}, info) => {
  const key = `${info.project.name}-${Date.now().toString(36)}`;
  const fullName = `Giáo Viên Duyệt Nghỉ ${key} (Mẫu)`;
  const f = await insertTeacherLoginFixture(SEED.A, { email: `gv.duyet.nghi.${key}@mau-a.example`, fullName, branchId: B1.id, extraBranchIds: [B2.id], password: SEED_PASSWORD, isActive: true });
  teacher = { ...f, fullName };
  const d = days(info);
  const stamp = Date.now().toString(36).slice(-5).toUpperCase();
  codes = [`DN${isDesktop(info) ? "D" : "P"}1${stamp}`, `DN${isDesktop(info) ? "D" : "P"}2${stamp}`];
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
  request = await submitLeaveFixture(SEED.A, f, [B1.id, B2.id], { startsOn: d.day1, endsOn: d.day2, reason: "Việc gia đình (mẫu)" });
  // No session today: the request goes to the home branch, and has started.
  started = await submitLeaveFixture(SEED.A, f, [B1.id, B2.id], { startsOn: todayVN(), endsOn: todayVN(), reason: "Đã bắt đầu (mẫu)" });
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

async function as(page: Page, baseURL: string | undefined, role: string) {
  await page.context().clearCookies();
  await signIn(page, baseURL, CENTER_A.label, role);
}

test("the branch-1 manager opens the notice, sees the teacher, dates, reason and their session, and approves with a note; the session lands on the cover list", async ({ page, baseURL }, info) => {
  const d = days(info);
  await as(page, baseURL, "branch_manager");
  await page.goto(url(baseURL, "/staff/notifications"));
  const notice = page.getByTestId("notification").filter({ hasText: teacher.fullName }).filter({ hasText: "xin nghỉ" });
  await expect(notice.first()).toBeVisible();

  // The inbox: this teacher's pending part of branch 1 only (branch 2's part is not shown), phone and desktop.
  await page.goto(url(baseURL, "/staff/leave"));
  await expect(page.getByRole("heading", { level: 1, name: "Đơn xin nghỉ cần duyệt" })).toBeVisible();
  const mine = page.getByTestId("leave-inbox-item").filter({ hasText: teacher.fullName });
  await expect(mine.filter({ has: page.getByTestId("leave-inbox-range").filter({ hasText: "2031" }) })).toHaveCount(1);
  await expect(mine.filter({ hasText: B2.name })).toHaveCount(0);
  await noOverflow(page);
  await shot(page, info, "leave-inbox");

  await page.goto(url(baseURL, "/staff/notifications"));
  await notice.filter({ hasText: "2031" }).first().getByTestId("notification-open").click();
  await expect(page).toHaveURL(/\/staff\/leave\/parts\/[0-9a-f-]{36}$/);
  await expect(page.getByTestId("leave-part-title")).toContainText(teacher.fullName);
  await expect(page.getByTestId("leave-part-teacher")).toHaveText(teacher.fullName);
  await expect(page.getByTestId("leave-part-range")).toContainText(d.day1.slice(8) + "/" + d.day1.slice(5, 7));
  await expect(page.getByTestId("leave-part-reason")).toHaveText("Việc gia đình (mẫu)");
  await expect(page.getByTestId("leave-part-branch-name")).toHaveText(B1.name);
  await expect(page.getByTestId("leave-part-status-badge")).toHaveText("Chờ duyệt");
  // Only branch 1's session, not yet flagged.
  await expect(page.getByTestId("leave-part-session")).toHaveCount(1);
  await expect(page.getByTestId("leave-part-session")).toContainText(codes[0]);
  await expect(page.getByTestId("leave-part-session")).toContainText("18:00–19:30");
  await expect(page.getByTestId("leave-session-needs")).toHaveCount(0);
  await expect(page.getByText(codes[1])).toHaveCount(0);
  // A manager sees no overall status of a request that spans other branches.
  await expect(page.getByTestId("leave-overall-hidden")).toBeVisible();
  await expect(page.getByTestId("leave-overall-status")).toHaveCount(0);
  await noOverflow(page);
  await shot(page, info, "leave-part");

  // Approving asks first, with an optional note; "Quay lại" changes nothing.
  await page.getByTestId("leave-approve").click();
  const dialog = page.getByTestId("leave-decide-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Quay lại" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("leave-part-status-badge")).toHaveText("Chờ duyệt");
  await page.getByTestId("leave-approve").click();
  await dialog.getByTestId("leave-decide-note").fill("Nhớ bàn giao giáo án (mẫu)");
  await dialog.getByTestId("leave-decide-confirm").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("leave-part-status-badge")).toHaveText("Đã duyệt");
  await expect(page.getByTestId("leave-part-note")).toHaveText("Nhớ bàn giao giáo án (mẫu)");
  await expect(page.getByTestId("leave-approve")).toHaveCount(0);
  await expect(page.getByTestId("leave-session-needs")).toHaveText("Cần dạy thay");
  await noOverflow(page);
  await shot(page, info, "leave-part-approved");

  // AC2: the session is on the branch's to-do list.
  await page.getByTestId("leave-part-cover-link").click();
  await expect(page).toHaveURL(url(baseURL, "/staff/leave/cover"));
  await expect(page.getByRole("heading", { level: 1, name: "Buổi cần dạy thay" })).toBeVisible();
  const item = page.getByTestId("cover-item").filter({ hasText: codes[0] });
  await expect(item).toHaveCount(0); // 2031 is beyond the 28-day window of the list
  await noOverflow(page);
});

test("a part decided by someone else meanwhile is refused in words; the approved session shows on the cover list inside its window", async ({ page, baseURL, browser }, info) => {
  // Own fixture: the request in the first test is years ahead, so this one makes a near session of its own.
  const near = new Intl.DateTimeFormat("en-CA", { timeZone: VN, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(Date.now() + 10 * 86_400_000));
  const stamp = Date.now().toString(36).slice(-5).toUpperCase();
  const code = `DN${isDesktop(info) ? "D" : "P"}3${stamp}`;
  const near1 = await insertPaySessionsFixture(SEED.A, {
    code,
    branchId: B1.id,
    courseId: starters.id,
    teacherId: teacher.teacherId,
    startDate: near,
    sessions: [{ startsAt: localToUtc(near, "09:15", VN), endsAt: localToUtc(near, "10:45", VN), status: "scheduled" }],
  });
  fixtures.push(near1);
  const nearRequest = await submitLeaveFixture(SEED.A, teacher, [B1.id, B2.id], { startsOn: near, endsOn: near, reason: "Khám sức khỏe (mẫu)" });
  await as(page, baseURL, "branch_manager");
  await page.goto(url(baseURL, `/staff/leave/parts/${nearRequest.parts[B1.id]}`));
  await expect(page.getByTestId("leave-part-session")).toContainText(code);
  await page.getByTestId("leave-approve").click();
  await expect(page.getByTestId("leave-decide-dialog")).toBeVisible();

  // The owner decides the same part first, in another browser context.
  const other = await browser.newContext({ viewport: page.viewportSize() });
  try {
    const ownerPage = await other.newPage();
    await signIn(ownerPage, baseURL, CENTER_A.label, "owner");
    await ownerPage.goto(url(baseURL, `/staff/leave/parts/${nearRequest.parts[B1.id]}`));
    await ownerPage.getByTestId("leave-decline").click();
    await ownerPage.getByTestId("leave-decide-confirm").click();
    await expect(ownerPage.getByTestId("leave-part-status-badge")).toHaveText("Đã từ chối");
  } finally {
    await other.close();
  }
  // The manager's dialog is still open on the old version: refused in words, nothing changes.
  await page.getByTestId("leave-decide-confirm").click();
  await expect(page.getByTestId("leave-decide-error")).toContainText("đã được duyệt hoặc từ chối trước đó");
  await page.reload();
  await expect(page.getByTestId("leave-part-status-badge")).toHaveText("Đã từ chối");
  await expect(page.getByTestId("leave-approve")).toHaveCount(0);

  // A fresh request over the same day, approved by the manager: its session is on the list inside the window.
  const second = await submitLeaveFixture(SEED.A, teacher, [B1.id, B2.id], { startsOn: near, endsOn: addDay(near), reason: "Khám sức khỏe lần hai (mẫu)" });
  await page.goto(url(baseURL, `/staff/leave/parts/${second.parts[B1.id]}`));
  await page.getByTestId("leave-approve").click();
  await page.getByTestId("leave-decide-confirm").click();
  await expect(page.getByTestId("leave-part-status-badge")).toHaveText("Đã duyệt");
  await page.getByTestId("leave-part-cover-link").click();
  await expect(page).toHaveURL(url(baseURL, "/staff/leave/cover"));
  const item = page.getByTestId("cover-item").filter({ hasText: code });
  await expect(item).toHaveCount(1);
  await expect(item.getByTestId("cover-when")).toContainText("09:15–10:45");
  await expect(item.getByTestId("cover-teacher")).toContainText(teacher.fullName);
  await expect(item.getByTestId("cover-teacher")).toContainText(B1.name);
  await noOverflow(page);
  await shot(page, info, "leave-cover");
  // #359 item 3: a one-branch manager has no branch filter; the owner narrows the list to a branch.
  await expect(page.getByTestId("cover-branch")).toHaveCount(0);
  await as(page, baseURL, "owner");
  await page.goto(url(baseURL, "/staff/leave/cover"));
  await expect(page.getByTestId("cover-item").filter({ hasText: code })).toHaveCount(1);
  await page.getByTestId("cover-branch").selectOption(B2.id);
  await page.getByRole("button", { name: "Áp dụng" }).click();
  await expect(page).toHaveURL(new RegExp(`branch=${B2.id}`));
  await expect(page.getByTestId("cover-item").filter({ hasText: code })).toHaveCount(0);
  await page.getByTestId("cover-branch").selectOption(B1.id);
  await page.getByRole("button", { name: "Áp dụng" }).click();
  await expect(page.getByTestId("cover-item").filter({ hasText: code })).toHaveCount(1);
  await noOverflow(page);
  await as(page, baseURL, "branch_manager");
  // #375: the approved leave at this branch is a "Nghỉ" block on the teacher's line of the weekly calendar (times only).
  const calendarUrl = `/staff/schedule?branch=${B1.id}&view=teacher&week=${near}`;
  await page.goto(url(baseURL, calendarUrl));
  const block = page.locator('[data-testid="calendar-leave"]:visible').first();
  await expect(block).toContainText("Nghỉ");
  await expect(block).toContainText("Cả ngày");
  await expect(page.getByText("Khám sức khỏe")).toHaveCount(0);
  await noOverflow(page);
  await shot(page, info, "calendar-leave");
  // Sales read the calendar but not leave: no block, and nothing says why.
  await as(page, baseURL, "sales");
  await page.goto(url(baseURL, calendarUrl));
  await expect(page.getByTestId("calendar-views")).toBeVisible();
  await expect(page.getByTestId("calendar-leave")).toHaveCount(0);
  // #553: the same hours are a neutral "Bận" block (no "Nghỉ", no reason).
  await expect(page.locator('[data-testid="calendar-busy"]:visible').filter({ hasText: "Cả ngày" }).first()).toBeVisible();
  await shot(page, info, "calendar-busy-sales");
  await as(page, baseURL, "branch_manager");
  // Decided parts move to the "Đã xử lý" tab.
  await page.goto(url(baseURL, "/staff/leave?tab=decided"));
  await expect(page.getByTestId("leave-inbox-item").filter({ hasText: teacher.fullName }).filter({ hasText: "Đã duyệt" }).first()).toBeVisible();
  await noOverflow(page);
  await shot(page, info, "leave-inbox-decided");
});

test("the branch-1 manager gets a 403 on branch 2's part and the inbox lists only their branch", async ({ page, baseURL }) => {
  await as(page, baseURL, "branch_manager");
  await page.goto(url(baseURL, `/staff/leave/parts/${request.parts[B2.id]}`));
  await expect(page.getByText(FORBIDDEN_TEXT)).toBeVisible();
  await expect(page.getByText(codes[1])).toHaveCount(0);
  // An unknown id looks the same.
  await page.goto(url(baseURL, "/staff/leave/parts/00000000-0000-4000-8000-00000000dead"));
  await expect(page.getByText(FORBIDDEN_TEXT)).toBeVisible();
  await page.goto(url(baseURL, "/staff/leave"));
  await contentLoaded(page);
  await expect(page.getByTestId("leave-inbox-item").filter({ hasText: B2.name })).toHaveCount(0);
});

test("the owner declines branch 2's part with a note; the owner sees 'Duyệt một phần' overall, the manager only their own part", async ({ page, baseURL }, info) => {
  await as(page, baseURL, "owner");
  // Approve branch 1's part is the manager's job (first test); the owner decides branch 2 (no manager there).
  await page.goto(url(baseURL, `/staff/leave/parts/${request.parts[B2.id]}`));
  await expect(page.getByTestId("leave-part-branch-name")).toHaveText(B2.name);
  await expect(page.getByTestId("leave-part-session")).toContainText(codes[1]);
  await expect(page.getByTestId("leave-overall-status")).toHaveText("Chờ duyệt");
  await page.getByTestId("leave-decline").click();
  const dialog = page.getByTestId("leave-decide-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("leave-decide-note").fill("Tuần đó có kiểm tra giữa kỳ (mẫu)");
  await expect(dialog).toContainText("33/500");
  await shot(page, info, "leave-decline-dialog");
  await dialog.getByTestId("leave-decide-confirm").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("leave-part-status-badge")).toHaveText("Đã từ chối");
  await expect(page.getByTestId("leave-part-note")).toHaveText("Tuần đó có kiểm tra giữa kỳ (mẫu)");
  // The sessions stay unchanged: not flagged.
  await expect(page.getByTestId("leave-session-needs")).toHaveCount(0);
  await expect(page.getByTestId("leave-decline")).toHaveCount(0);
  await expect(page.getByTestId("leave-overall-status")).toHaveText("Duyệt một phần");
  await noOverflow(page);
  await shot(page, info, "leave-overall-status");
  // The whole request page says the same, with a link to each part.
  await page.getByTestId("leave-part-request-link").click();
  await expect(page.getByTestId("leave-overall-status")).toHaveText("Duyệt một phần");
  await expect(page.getByTestId("leave-part-open")).toHaveCount(2);
  // Both parts are decided: the links read "Xem", not "Duyệt".
  await expect(page.getByTestId("leave-part-open")).toHaveText(["Xem phần của chi nhánh", "Xem phần của chi nhánh"]);

  // The manager sees their own part's status and no overall.
  await as(page, baseURL, "branch_manager");
  await page.goto(url(baseURL, `/staff/leave/parts/${request.parts[B1.id]}`));
  await expect(page.getByTestId("leave-part-status-badge")).toHaveText("Đã duyệt");
  await expect(page.getByTestId("leave-overall-status")).toHaveCount(0);
  await expect(page.getByTestId("leave-overall-hidden")).toBeVisible();
  // The whole request page shows the manager no overall status either (only branch 1's part is theirs).
  await page.goto(url(baseURL, `/staff/leave/${request.requestId}`));
  await expect(page.getByTestId("leave-detail-title")).toContainText(teacher.fullName);
  await expect(page.getByTestId("leave-part")).toHaveCount(1);
  await expect(page.getByTestId("leave-overall-status")).toHaveCount(0);
  await expect(page.getByTestId("leave-overall-hidden")).toBeVisible();
});

test("HR sees every decision of the request and decides none, and is refused the cover list", async ({ page, baseURL }) => {
  await as(page, baseURL, "hr");
  await page.goto(url(baseURL, `/staff/leave/${request.requestId}`));
  await expect(page.getByTestId("leave-overall-status")).toHaveText("Duyệt một phần");
  await expect(page.getByTestId("leave-part")).toHaveCount(2);
  await expect(page.getByTestId("leave-part").filter({ hasText: B1.name }).getByTestId("leave-part-status")).toHaveText("Đã duyệt");
  await expect(page.getByTestId("leave-part").filter({ hasText: B2.name }).getByTestId("leave-part-status")).toHaveText("Đã từ chối");
  await expect(page.getByTestId("leave-part").filter({ hasText: B2.name })).toContainText("Tuần đó có kiểm tra giữa kỳ (mẫu)");
  // The part page opens read-only for HR; the cover list is refused.
  await page.goto(url(baseURL, `/staff/leave/parts/${request.parts[B1.id]}`));
  await expect(page.getByTestId("leave-part-status-badge")).toHaveText("Đã duyệt");
  await expect(page.getByTestId("leave-approve")).toHaveCount(0);
  await expect(page.getByTestId("leave-overall-status")).toHaveText("Duyệt một phần");
  await page.goto(url(baseURL, "/staff/leave?tab=decided"));
  await expect(page.getByTestId("leave-inbox-item").filter({ hasText: teacher.fullName }).first()).toBeVisible();
  await page.goto(url(baseURL, "/staff/leave/cover"));
  await expect(page.getByText(FORBIDDEN_TEXT)).toBeVisible();
});

test("sales and the accountant are refused the inbox, a part and the cover list", async ({ page, baseURL }) => {
  for (const role of ["sales", "accountant"]) {
    await as(page, baseURL, role);
    for (const path of ["/staff/leave", `/staff/leave/parts/${request.parts[B1.id]}`, "/staff/leave/cover"]) {
      await page.goto(url(baseURL, path));
      await expect(page.getByText(FORBIDDEN_TEXT), `${role} ${path}`).toBeVisible();
    }
    await expect(page.getByText(teacher.fullName)).toHaveCount(0);
  }
});

test("the teacher reads both decisions and the manager's note in their own notifications page, and in My leave", async ({ page, baseURL }, info) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
  await page.goto(url(baseURL, "/login"));
  await fillSignIn(page, teacher.email, SEED_PASSWORD);
  await expect(page).not.toHaveURL(/\/login/);
  await page.goto(url(baseURL, "/teacher"));
  await expect(page.getByTestId("notification-bell-count")).toBeVisible();
  await page.getByTestId("notification-bell").click();
  await expect(page).toHaveURL(url(baseURL, "/teacher/notifications"));
  await expect(page.getByRole("heading", { level: 1, name: "Thông báo" })).toBeVisible();
  const approved = page.getByTestId("notification").filter({ hasText: "đã duyệt đơn xin nghỉ" }).filter({ hasText: B1.name }).filter({ hasText: "2031" });
  const declined = page.getByTestId("notification").filter({ hasText: "đã từ chối đơn xin nghỉ" }).filter({ hasText: B2.name }).filter({ hasText: "2031" });
  await expect(approved).toHaveCount(1);
  await expect(approved.getByTestId("notification-note")).toHaveText("Ghi chú: Nhớ bàn giao giáo án (mẫu)");
  await expect(declined).toHaveCount(1);
  await expect(declined.getByTestId("notification-note")).toHaveText("Ghi chú: Tuần đó có kiểm tra giữa kỳ (mẫu)");
  await expect(declined).toHaveAttribute("data-kind", "leave.declined");
  await noOverflow(page);
  await shot(page, info, "teacher-notifications");
  await declined.getByTestId("notification-open").click();
  await expect(page).toHaveURL(url(baseURL, "/teacher/leave"));
  const card = page.getByTestId("leave-request").filter({ hasText: "Việc gia đình (mẫu)" });
  await expect(card.getByTestId("leave-overall-status")).toHaveText("Duyệt một phần");
  await expect(card.getByTestId("leave-part").filter({ hasText: B2.name })).toContainText("Tuần đó có kiểm tra giữa kỳ (mẫu)");
  await noOverflow(page);
  // A request that has started cannot be cancelled by the teacher.
  const startedCard = page.getByTestId("leave-request").filter({ hasText: "Đã bắt đầu (mẫu)" });
  await expect(startedCard).toHaveCount(1);
  await expect(startedCard.getByTestId("leave-cancel")).toHaveCount(0);
});

test("HR and the owner can withdraw a request that has started, from the staff request page", async ({ page, baseURL }, info) => {
  await as(page, baseURL, "hr");
  await page.goto(url(baseURL, `/staff/leave/${started.requestId}`));
  await expect(page.getByTestId("leave-detail-reason")).toHaveText("Đã bắt đầu (mẫu)");
  await expect(page.getByTestId("leave-cancel")).toBeVisible();
  // A branch manager cannot withdraw.
  await as(page, baseURL, "branch_manager");
  await page.goto(url(baseURL, `/staff/leave/${started.requestId}`));
  await expect(page.getByTestId("leave-detail-title")).toContainText(teacher.fullName);
  await expect(page.getByTestId("leave-cancel")).toHaveCount(0);

  await as(page, baseURL, "owner");
  await page.goto(url(baseURL, `/staff/leave/${started.requestId}`));
  await page.getByTestId("leave-cancel").click();
  const dialog = page.getByTestId("leave-cancel-dialog");
  await expect(dialog).toContainText("kể cả khi thời gian nghỉ đã bắt đầu");
  await shot(page, info, "leave-withdraw-started");
  await page.getByTestId("leave-cancel-confirm").click();
  await expect(page.getByTestId("leave-overall-status")).toHaveText("Đã hủy");
  await expect(page.getByTestId("leave-cancel")).toHaveCount(0);
  await noOverflow(page);
});
