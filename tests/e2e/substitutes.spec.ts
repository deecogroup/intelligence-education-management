import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { addDays, localToUtc } from "../../src/features/classes/plan";
import { todayIn } from "../../src/lib/format/date";
import { CENTER_A, centerUrl } from "./center-url";
import {
  deleteLeaveFixtures,
  deleteRosterFixture,
  deleteSubstituteAuditEntries,
  deleteTeacherLoginFixture,
  insertTeacherLoginFixture,
  insertTimetableFixture,
  SEED,
  submitLeaveFixture,
  type RosterFixture,
  type TeacherLoginFixture,
} from "./db";
import { fillSignIn, randomTestIp, SEED_PASSWORD, signIn } from "./sign-in";
import { contentLoaded } from "./loaded";

// Substitutes (issue #106) on the seeded fake center A, at phone (375 px) and desktop (1280 px), with
// FEATURE_LEAVE_REQUESTS=on and FEATURE_SUBSTITUTES=on. Each project makes its own teachers (logins) and classes
// (a class teacher on approved leave with one lesson at branch 1 at a quiet evening hour 13 or 14 days ahead, inside
// the cover list's 28-day window; substitute A free; substitute B busy with a class of its own at the same time),
// and removes everything at the end. Nothing is added to the seeded teachers or branches. The tests run in order:
//  - AC1, AC2: the manager opens the picker from the cover list row, sees A suggested, B with "Trùng lịch", a
//    seeded teacher of another branch labelled without the branch's name; assigns A; the lesson leaves the list.
//  - AC2: substitute A sees the lesson and its roster on the phone.
//  - AC3: the manager changes to B (a clash: the override reason is asked first); A loses the lesson, B sees it.
//  - AC3: the manager removes the substitute; the lesson is back on the cover list.
//  - AC6: HR, sales and the accountant are refused the picker (403); the owner opens it.
const VN = "Asia/Ho_Chi_Minh";
const [B1] = SEED.A.branches;
const [starters] = SEED.A.records.courses;
const FORBIDDEN_TEXT = "Bạn không có quyền xem trang này";
const NOT_FOUND = "Không tìm thấy trang";
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
if (process.env.SHOTS_DIR) test.use({ deviceScaleFactor: 2 });
test.describe.configure({ mode: "serial" });

type Login = TeacherLoginFixture & { fullName: string };
let leaver: Login;
let subA: Login;
let subB: Login;
let day: string;
let code: string;
let classFixture: RosterFixture & { sessionIds: string[] };
let busyFixture: RosterFixture & { sessionIds: string[] };
let partId: string;
const names = ["Học Viên Dạy Thay Một (Mẫu)", "Học Viên Dạy Thay Hai (Mẫu)"];
// Another center-A teacher of branch 2 only (seed): listed with the "Chi nhánh khác" label, never with the branch's name.
const SEED_OTHER_BRANCH = SEED.A.records.schedule.teachers.find((t) => t.homeBranchId !== B1.id && !t.branchIds.includes(B1.id))!;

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
async function asLogin(page: Page, baseURL: string | undefined, login: Login) {
  await page.context().clearCookies();
  await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
  await page.goto(url(baseURL, "/login"));
  await fillSignIn(page, login.email, SEED_PASSWORD);
  await expect(page).not.toHaveURL(/\/login/);
}
const candidate = (page: Page, name: string) => page.getByTestId("candidate").filter({ hasText: name });
const coverRow = (page: Page) => page.getByTestId("cover-item").filter({ hasText: code });

test.beforeAll(async ({}, info) => {
  const key = `${info.project.name}-${Date.now().toString(36)}`;
  const make = (label: string, branchIds: string[]) =>
    insertTeacherLoginFixture(SEED.A, {
      email: `gv.${label}.${key}@mau-a.example`,
      fullName: `Giáo Viên ${label.toUpperCase()} ${key} (Mẫu)`,
      branchId: B1.id,
      extraBranchIds: branchIds,
      password: SEED_PASSWORD,
      isActive: true,
    }).then((f) => ({ ...f, fullName: `Giáo Viên ${label.toUpperCase()} ${key} (Mẫu)` }));
  leaver = await make("nghi", []);
  subA = await make("thaya", []);
  subB = await make("thayb", []);
  day = addDays(todayIn(VN), isDesktop(info) ? 14 : 13);
  const stamp = Date.now().toString(36).slice(-5).toUpperCase();
  code = `DT${isDesktop(info) ? "D" : "P"}1${stamp}`;
  const at = { startsAt: localToUtc(day, "20:00", VN), endsAt: localToUtc(day, "21:30", VN) };
  classFixture = await insertTimetableFixture(SEED.A, { code, branchId: B1.id, courseId: starters.id, teacherId: leaver.teacherId, startDate: day, names, sessions: [at] });
  // Substitute B teaches another class of its own at the same hour.
  busyFixture = await insertTimetableFixture(SEED.A, {
    code: `DT${isDesktop(info) ? "D" : "P"}2${stamp}`,
    branchId: B1.id,
    courseId: starters.id,
    teacherId: subB.teacherId,
    startDate: day,
    names: [],
    sessions: [at],
  });
  const request = await submitLeaveFixture(SEED.A, leaver, [B1.id], { startsOn: day, endsOn: day, reason: "Việc gia đình (mẫu)" });
  partId = request.parts[B1.id];
});

test.afterAll(async () => {
  await deleteLeaveFixtures(SEED.A, leaver?.teacherId);
  await deleteSubstituteAuditEntries(SEED.A, { sessionIds: [...(classFixture?.sessionIds ?? []), ...(busyFixture?.sessionIds ?? [])], classIds: [classFixture?.classId, busyFixture?.classId].filter(Boolean) });
  await deleteRosterFixture(SEED.A, classFixture);
  await deleteRosterFixture(SEED.A, busyFixture);
  for (const f of [leaver, subA, subB]) await deleteTeacherLoginFixture(SEED.A, f);
});

test("the manager approves the leave, opens the picker from the cover list, sees the suggestions with their labels, and assigns a suggested teacher; the lesson leaves the list", async ({ page, baseURL }, info) => {
  await as(page, baseURL, "branch_manager");
  await page.goto(url(baseURL, `/staff/leave/parts/${partId}`));
  await page.getByTestId("leave-approve").click();
  await page.getByTestId("leave-decide-confirm").click();
  await expect(page.getByTestId("leave-part-status-badge")).toHaveText("Đã duyệt");

  await page.goto(url(baseURL, "/staff/leave/cover"));
  const row = coverRow(page);
  await expect(row).toHaveCount(1);
  await expect(row.getByTestId("cover-when")).toContainText("20:00–21:30");
  await expect(row.getByTestId("cover-pick")).toHaveText("Chọn giáo viên dạy thay");
  await noOverflow(page);
  await shot(page, info, "cover-list-with-link");

  await row.getByTestId("cover-pick").click();
  await expect(page).toHaveURL(url(baseURL, `/staff/leave/cover/${classFixture.sessionIds[0]}`));
  await expect(page.getByRole("heading", { level: 1, name: "Chọn giáo viên dạy thay" })).toBeVisible();
  await expect(page.getByTestId("picker-class")).toContainText(code);
  await expect(page.getByTestId("picker-teacher")).toHaveText(leaver.fullName);
  await expect(page.getByTestId("picker-current")).toHaveText("Chưa có giáo viên dạy thay");
  await expect(page.getByTestId("picker-when")).toContainText("20:00–21:30");

  // Suggested: A (free, teaches every level, no availability recorded). Not suggested: B (clash), the class teacher is absent.
  const suggested = page.getByTestId("picker-suggested");
  await expect(suggested.getByTestId("candidate").filter({ hasText: subA.fullName })).toHaveCount(1);
  await expect(suggested.getByTestId("candidate").filter({ hasText: subB.fullName })).toHaveCount(0);
  await expect(page.getByTestId("candidate").filter({ hasText: leaver.fullName })).toHaveCount(0);
  const a = candidate(page, subA.fullName);
  await expect(a).toHaveAttribute("data-suggested", "true");
  await expect(a.getByTestId("label-any-level")).toHaveText("Dạy mọi trình độ");
  await expect(a.getByTestId("label-not-recorded")).toHaveText("Chưa khai báo lịch rảnh");
  // #364 item 5: the fixture teacher has no pay rate at this branch, so the manager sees the unpriced label.
  await expect(a.getByTestId("label-no-pay-rate")).toHaveText("Chưa có đơn giá dạy");
  const b = page.getByTestId("picker-others").getByTestId("candidate").filter({ hasText: subB.fullName });
  await expect(b.getByTestId("label-clash")).toHaveText("Trùng lịch");
  // A teacher of branch 2 only: labelled "Chi nhánh khác", not suggested (the manager cannot add the branch), no branch name anywhere.
  const other = candidate(page, SEED_OTHER_BRANCH.fullName);
  await expect(other.getByTestId("label-other-branch")).toHaveText("Chi nhánh khác");
  await expect(other).toHaveAttribute("data-suggested", "false");
  await expect(other.getByTestId("candidate-assign")).toBeDisabled();
  await expect(page.getByText(SEED.A.branches[1].name)).toHaveCount(0);
  await noOverflow(page);
  await shot(page, info, "picker-suggestions");

  // The name search runs on the server and ignores accents and case (#364); clearing it brings the list back.
  const plain = subB.fullName.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/đ/gi, "d").toLowerCase();
  await page.getByRole("searchbox", { name: "Tìm giáo viên theo tên" }).fill(plain);
  await page.getByRole("button", { name: "Tìm", exact: true }).click();
  await expect(page).toHaveURL(/[?&]q=/);
  await expect(page.getByTestId("candidate")).toHaveCount(1);
  await expect(candidate(page, subB.fullName)).toBeVisible();
  await noOverflow(page);
  await page.getByTestId("picker-search-clear").click();
  await expect(page).not.toHaveURL(/[?&]q=/);
  await expect(candidate(page, subA.fullName)).toBeVisible();

  // Assigning asks first.
  await a.getByTestId("candidate-assign").click();
  const dialog = page.getByTestId("substitute-confirm-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText(subA.fullName);
  // A manager reads pay but cannot add rates: the prompt asks HR or the owner, with no link.
  await expect(dialog.getByTestId("substitute-unpriced")).toContainText("Vui lòng nhờ nhân sự hoặc chủ trung tâm thêm đơn giá dạy");
  await expect(dialog.getByTestId("substitute-unpriced-link")).toHaveCount(0);
  await shot(page, info, "picker-unpriced-prompt");
  await dialog.getByRole("button", { name: "Không" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("picker-current")).toHaveText("Chưa có giáo viên dạy thay");
  await a.getByTestId("candidate-assign").click();
  await dialog.getByTestId("substitute-note").fill("Giáo viên nghỉ có việc gia đình (mẫu)");
  await dialog.getByTestId("substitute-confirm").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("picker-current")).toHaveText(subA.fullName);
  await expect(candidate(page, subA.fullName)).toHaveAttribute("data-current", "true");
  await expect(page.getByTestId("substitute-remove")).toBeVisible();
  await noOverflow(page);
  await shot(page, info, "assigned-state");

  await page.goto(url(baseURL, "/staff/leave/cover"));
  await contentLoaded(page);
  await expect(coverRow(page)).toHaveCount(0);
});

test("the substitute sees the lesson and its roster (phone-first screens)", async ({ page, baseURL }, info) => {
  await asLogin(page, baseURL, subA);
  await page.goto(url(baseURL, `/teacher/timetable?week=${day}`));
  const card = page.getByTestId("timetable-session").filter({ hasText: code });
  await expect(card).toHaveCount(1);
  await expect(card).toContainText("20:00–21:30");
  await card.click();
  await expect(page).toHaveURL(url(baseURL, `/teacher/sessions/${classFixture.sessionIds[0]}`));
  await expect(page.getByRole("heading", { level: 1, name: code })).toBeVisible();
  const roster = page.getByTestId("session-roster");
  for (const n of names) await expect(roster.getByText(n)).toBeVisible();
  await noOverflow(page);
  expect(isDesktop(info) || (await page.viewportSize())!.width === 375).toBe(true);
});

test("changing to a teacher with a clash asks for a reason; the previous substitute loses the lesson and the new one sees it", async ({ page, baseURL }, info) => {
  await as(page, baseURL, "branch_manager");
  await page.goto(url(baseURL, `/staff/leave/cover/${classFixture.sessionIds[0]}`));
  await expect(page.getByTestId("picker-current")).toHaveText(subA.fullName);
  const b = candidate(page, subB.fullName);
  await b.getByTestId("candidate-assign").click();
  const dialog = page.getByTestId("substitute-confirm-dialog");
  await expect(dialog).toContainText(subA.fullName);
  await expect(dialog.getByTestId("substitute-clash")).toContainText("Trùng lịch");
  // The reason is required before saving.
  await dialog.getByTestId("substitute-confirm").click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("Vui lòng chọn lý do")).toBeVisible();
  await dialog.getByTestId("substitute-override-reason").click();
  await page.getByRole("option").first().click();
  await shot(page, info, "override-dialog");
  await dialog.getByTestId("substitute-confirm").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("picker-current")).toHaveText(subB.fullName);

  await asLogin(page, baseURL, subA);
  await page.goto(url(baseURL, `/teacher/timetable?week=${day}`));
  await expect(page.getByRole("heading", { level: 1, name: "Thời khóa biểu" })).toBeVisible();
  await expect(page.getByTestId("timetable-session").filter({ hasText: code })).toHaveCount(0);
  await page.goto(url(baseURL, `/teacher/sessions/${classFixture.sessionIds[0]}`));
  await expect(page.getByRole("heading", { level: 1, name: NOT_FOUND })).toBeVisible();

  await asLogin(page, baseURL, subB);
  await page.goto(url(baseURL, `/teacher/timetable?week=${day}`));
  await expect(page.getByTestId("timetable-session").filter({ hasText: code })).toHaveCount(1);
});

test("removing the substitute puts the lesson back on the cover list", async ({ page, baseURL }) => {
  await as(page, baseURL, "branch_manager");
  await page.goto(url(baseURL, "/staff/leave/cover"));
  await contentLoaded(page);
  await expect(coverRow(page)).toHaveCount(0);
  await page.goto(url(baseURL, `/staff/leave/cover/${classFixture.sessionIds[0]}`));
  await page.getByTestId("substitute-remove").click();
  const dialog = page.getByTestId("substitute-confirm-dialog");
  await expect(dialog).toContainText(subB.fullName);
  await dialog.getByTestId("substitute-confirm").click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("picker-current")).toHaveText("Chưa có giáo viên dạy thay");
  await expect(page.getByTestId("substitute-remove")).toHaveCount(0);
  await page.goto(url(baseURL, "/staff/leave/cover"));
  await expect(coverRow(page)).toHaveCount(1);
  await expect(page.getByText(subB.fullName)).toHaveCount(0);
});

test("HR, sales and the accountant are refused the picker; the owner opens it", async ({ page, baseURL }) => {
  for (const role of ["hr", "sales", "accountant"]) {
    await as(page, baseURL, role);
    await page.goto(url(baseURL, `/staff/leave/cover/${classFixture.sessionIds[0]}`));
    await expect(page.getByText(FORBIDDEN_TEXT), role).toBeVisible();
    await expect(page.getByText(subA.fullName)).toHaveCount(0);
  }
  await asLogin(page, baseURL, subB);
  await page.goto(url(baseURL, `/staff/leave/cover/${classFixture.sessionIds[0]}`));
  await expect(page.getByText(FORBIDDEN_TEXT)).toBeVisible();
  await as(page, baseURL, "owner");
  await page.goto(url(baseURL, `/staff/leave/cover/${classFixture.sessionIds[0]}`));
  await expect(page.getByTestId("picker-class")).toContainText(code);
  await expect(candidate(page, subA.fullName)).toHaveCount(1);
});

test("a branch 1 manager opening the cover list for branch 2 is refused and sees no items", async ({ page, baseURL }) => {
  const B2 = SEED.A.branches[1];
  await as(page, baseURL, "branch_manager");
  await page.goto(url(baseURL, `/staff/leave/cover?branch=${B1.id}`));
  await expect(coverRow(page)).toHaveCount(1);
  await page.goto(url(baseURL, `/staff/leave/cover?branch=${B2.id}`));
  await expect(page.getByText(FORBIDDEN_TEXT)).toBeVisible();
  await expect(page.getByTestId("cover-item")).toHaveCount(0);
  await expect(page.getByTestId("cover-list")).toHaveCount(0);
});
