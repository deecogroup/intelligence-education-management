import { mkdirSync } from "node:fs";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { addDays, localToUtc, mondayOf } from "../../src/features/classes/plan";
import { todayIn } from "../../src/lib/format/date";
import { CENTER_A, centerUrl } from "./center-url";
import {
  auditEntriesOf,
  deletePayrollFixtures,
  deleteTeacherLoginFixture,
  insertPaySessionsFixture,
  insertTeacherLoginFixture,
  SEED,
  sessionStatusOf,
  type TeacherLoginFixture,
} from "./db";
import { fillSignIn, randomTestIp, SEED_PASSWORD, signIn } from "./sign-in";

// Teacher weekly availability (issue #103) on the seeded fake center A, at phone (375 px) and desktop (1280 px),
// with FEATURE_TEACHER_AVAILABILITY=on (playwright.config.ts). Each project makes its own teacher (a login at both
// branches) and one future session at branch 1, so nothing the other specs read changes, and removes them at the
// end (the availability rows go with the teacher's branch links). The tests run in order on that one teacher:
//  - AC1/AC6: the teacher sets ranges, a second range and a day off on the phone; overlapping ranges are refused
//    next to the day; the plan is there after a reload; one audit entry without times.
//  - AC2: a range at the second branch closer than the travel buffer is refused with the reason and the other
//    branch's name; a branch-1 manager sees "another branch" instead of its name; a range well apart is saved.
//    center-rules.spec.ts (desktop) changes schedule.travel_buffer_minutes of center A for a moment (45 or 60), so
//    nothing here depends on the buffer's value: the refused gap (20 minutes) is shorter and the saved gap (2 hours)
//    longer than any value it sets. "Exactly the buffer is allowed" is checked in tests/db/availability-service.test.ts.
//  - AC4: hours that leave a session uncovered list it as a warning; saving anyway changes no session.
//  - AC3: the manager's week grid shows available, busy (times only) and off; AC5: the accountant and sales read
//    only; a teacher is refused the grid.
const VN = "Asia/Ho_Chi_Minh";
const [B1, B2] = SEED.A.branches;
const [starters] = SEED.A.records.courses;
const FORBIDDEN_TEXT = "Bạn không có quyền xem trang này";
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
if (process.env.SHOTS_DIR) test.use({ deviceScaleFactor: 2 });

test.describe.configure({ mode: "serial" });

const TODAY = todayIn(VN);
/** The Monday of the fixture session, two to three weeks ahead (after every day the form can start on). */
const SESSION_MONDAY = mondayOf(addDays(TODAY, 16));

let teacher: TeacherLoginFixture & { fullName: string };
let session: Awaited<ReturnType<typeof insertPaySessionsFixture>>;
let classCode = "";

test.beforeAll(async ({}, info) => {
  const key = `${info.project.name}-${Date.now().toString(36)}`;
  const fullName = `Giáo Viên Lịch Rảnh ${key} (Mẫu)`;
  const f = await insertTeacherLoginFixture(SEED.A, { email: `gv.lich.ranh.${key}@mau-a.example`, fullName, branchId: B1.id, extraBranchIds: [B2.id], password: SEED_PASSWORD, isActive: true });
  teacher = { ...f, fullName };
  classCode = `LR${isDesktop(info) ? "D" : "P"}${Date.now().toString(36).slice(-5)}`.toUpperCase();
  session = await insertPaySessionsFixture(SEED.A, {
    code: classCode,
    branchId: B1.id,
    courseId: starters.id,
    teacherId: f.teacherId,
    startDate: SESSION_MONDAY,
    sessions: [{ startsAt: localToUtc(SESSION_MONDAY, "18:00", VN), endsAt: localToUtc(SESSION_MONDAY, "19:30", VN), status: "scheduled" }],
  });
});

test.afterAll(async () => {
  if (session) await deletePayrollFixtures(SEED.A, { periodStarts: [], fixtures: [session], teacherIds: [] });
  await deleteTeacherLoginFixture(SEED.A, teacher);
});

const url = (baseURL: string | undefined, p: string) => centerUrl(baseURL, CENTER_A.label, p);
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.getByText("Đã lưu lịch rảnh.").waitFor({ state: "hidden", timeout: 15_000 }).catch(() => {});
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}

async function signInTeacher(page: Page, baseURL: string | undefined) {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
  await page.goto(url(baseURL, "/login"));
  await fillSignIn(page, teacher.email, SEED_PASSWORD);
  await expect(page).not.toHaveURL(/\/login/);
}

const card = (page: Page, branchName: string) => page.getByTestId("availability-branch").filter({ has: page.getByRole("heading", { level: 2, name: branchName, exact: true }) });
const dayOf = (c: Locator, weekday: number) => c.locator(`[data-testid="availability-day"][data-weekday="${weekday}"]`);
const DAY_NAMES = ["", "Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy", "Chủ nhật"];
const MODES = { none: "Không rảnh", ranges: "Có giờ rảnh", off: "Nghỉ cả ngày" } as const;

async function setMode(page: Page, c: Locator, weekday: number, mode: keyof typeof MODES) {
  // A day set to "Không rảnh" is one line until opened.
  const open = dayOf(c, weekday).getByRole("button", { name: `Sửa lịch rảnh ${DAY_NAMES[weekday]}` });
  const combo = dayOf(c, weekday).getByRole("combobox", { name: `Trạng thái ${DAY_NAMES[weekday]}` });
  // Retried: a click before the page has hydrated does nothing.
  await expect(async () => {
    if (await open.count()) await open.click();
    await expect(combo).toBeVisible({ timeout: 1000 });
  }).toPass();
  await combo.click();
  await page.getByRole("option", { name: MODES[mode], exact: true }).click();
}
/** Sets range `n` (1-based) of a day that is in "Có giờ rảnh". */
async function setRange(c: Locator, weekday: number, n: number, start: string, end: string) {
  const d = dayOf(c, weekday);
  await d.getByLabel(`Khung giờ ${n}: Từ`).fill(start);
  await d.getByLabel(`Khung giờ ${n}: Đến`).fill(end);
}
const saveButton = (c: Locator) => c.getByRole("button", { name: "Lưu lịch rảnh", exact: true });

test("a teacher sets ranges and a day off on the phone, overlapping ranges are refused, and the plan is there after a reload", async ({ page, baseURL }, info) => {
  const since = new Date(Date.now() - 1000);
  await signInTeacher(page, baseURL);
  await page.goto(url(baseURL, "/teacher/me"));
  await page.getByTestId("me-availability-link").click();
  await expect(page).toHaveURL(url(baseURL, "/teacher/availability"));
  await expect(page.getByRole("heading", { level: 1, name: "Lịch rảnh của tôi" })).toBeVisible();
  await expect(page.getByTestId("availability-branch")).toHaveCount(2);
  await noOverflow(page);

  const b1 = card(page, B1.name);
  await expect(b1.getByText("Chưa đăng ký lịch rảnh ở chi nhánh này.")).toBeVisible();
  // Overlapping ranges are refused next to the day, nothing is saved.
  // Days without hours are one line each until opened (#359); the remove-range "×" has a name and a 44 px target.
  await expect(b1.locator('[data-testid="availability-day"][data-collapsed="true"]')).toHaveCount(7);
  // Opening a day moves focus to its status control (the "Sửa" button is gone).
  await expect(async () => {
    await dayOf(b1, 4).getByRole("button", { name: "Sửa lịch rảnh Thứ Năm" }).click();
    await expect(dayOf(b1, 4).getByRole("combobox", { name: "Trạng thái Thứ Năm" })).toBeFocused({ timeout: 1000 });
  }).toPass();
  await setMode(page, b1, 4, "ranges");
  await expect(b1.locator('[data-testid="availability-day"][data-collapsed="true"]')).toHaveCount(6);
  const removeBox = await dayOf(b1, 4).getByRole("button", { name: "Xóa khung giờ 1 của Thứ Năm" }).boundingBox();
  expect(removeBox!.width).toBeGreaterThanOrEqual(43.5);
  expect(removeBox!.height).toBeGreaterThanOrEqual(43.5);
  await setRange(b1, 4, 1, "08:00", "10:00");
  await dayOf(b1, 4).getByRole("button", { name: "Thêm khung giờ" }).click();
  await setRange(b1, 4, 2, "09:30", "11:00");
  await saveButton(b1).click();
  await expect(dayOf(b1, 4).getByTestId("availability-day-error")).toHaveText(/chồng lên nhau/);
  // Remove the second range and the Thursday altogether; set Tuesday (two ranges) and Wednesday off.
  await dayOf(b1, 4).getByRole("button", { name: "Xóa khung giờ 2 của Thứ Năm" }).click();
  await dayOf(b1, 4).getByRole("button", { name: "Xóa khung giờ 1 của Thứ Năm" }).click();
  await expect(dayOf(b1, 4).getByTestId("availability-range")).toHaveCount(0);
  await setMode(page, b1, 2, "ranges");
  await setRange(b1, 2, 1, "09:00", "11:30");
  await dayOf(b1, 2).getByRole("button", { name: "Thêm khung giờ" }).click();
  await setRange(b1, 2, 2, "14:00", "16:00");
  await setMode(page, b1, 3, "off");
  // Monday evening too, so the branch's session of that day stays covered (no warning yet).
  await setMode(page, b1, 1, "ranges");
  await setRange(b1, 1, 1, "08:00", "20:00");
  await saveButton(b1).click();
  await expect(page.getByText("Đã lưu lịch rảnh.")).toBeVisible();
  await expect(b1.getByTestId("availability-warning")).toHaveCount(0);

  await page.reload();
  const again = card(page, B1.name);
  const plan = again.getByTestId("availability-plan");
  await expect(plan).toContainText("Đang áp dụng từ");
  await expect(plan).toContainText("09:00–11:30, 14:00–16:00");
  await expect(plan).toContainText("Nghỉ cả ngày");
  await expect(dayOf(again, 2).getByLabel("Khung giờ 1: Từ")).toHaveValue("09:00");
  await expect(dayOf(again, 2).getByLabel("Khung giờ 2: Đến")).toHaveValue("16:00");
  await expect(dayOf(again, 3).getByRole("combobox", { name: "Trạng thái Thứ Tư" })).toHaveText("Nghỉ cả ngày");
  // The other branch is untouched.
  await expect(card(page, B2.name).getByText("Chưa đăng ký lịch rảnh ở chi nhánh này.")).toBeVisible();
  await noOverflow(page);
  await shot(page, info, "availability-editor");

  // One audit entry: the date, counts and weekdays, never a time.
  const entries = await auditEntriesOf(SEED.A, teacher.userId, "availability.saved", since);
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ entity_type: "teacher", entity_id: teacher.teacherId, branch_id: B1.id });
  expect(entries[0].data).toMatchObject({ validFrom: TODAY, rangeCount: 3, dayOffWeekdays: [3], endedCount: 0, replacedCount: 0, conflictCount: 0 });
  expect(JSON.stringify(entries[0].data)).not.toMatch(/\d\d:\d\d/);
});

test("a range at the other branch closer than the travel time is refused with the reason; a range well apart is saved", async ({ page, baseURL }) => {
  await signInTeacher(page, baseURL);
  await page.goto(url(baseURL, "/teacher/availability"));
  // Branch 1: Thursday 09:00-12:00 added to the plan.
  const b1 = card(page, B1.name);
  await setMode(page, b1, 4, "ranges");
  await setRange(b1, 4, 1, "09:00", "12:00");
  await saveButton(b1).click();
  await expect(page.getByText("Đã lưu lịch rảnh.")).toBeVisible();

  // Branch 2: Thursday starting 20 minutes after: refused, naming branch 1 (the teacher holds it).
  await page.reload();
  const b2 = card(page, B2.name);
  await setMode(page, b2, 4, "ranges");
  await setRange(b2, 4, 1, "12:20", "14:00");
  await saveButton(b2).click();
  const clash = b2.getByTestId("availability-clash");
  await expect(clash).toBeVisible();
  await expect(clash).toContainText(/chưa đủ \d+ phút di chuyển/);
  await expect(clash).toContainText(`tại ${B1.name}`);
  // An overlap is a different reason.
  await setRange(b2, 4, 1, "11:00", "14:00");
  await saveButton(b2).click();
  await expect(b2.getByTestId("availability-clash")).toContainText("trùng với giờ rảnh");
  await expect(b2.getByTestId("availability-clash")).not.toContainText("chưa đủ");
  // Two hours apart is allowed (longer than any buffer another spec sets meanwhile).
  await setRange(b2, 4, 1, "14:00", "15:30");
  await saveButton(b2).click();
  await expect(page.getByText("Đã lưu lịch rảnh.")).toBeVisible();
  await expect(b2.getByTestId("availability-clash")).toHaveCount(0);
});

test("a branch manager sees another branch's hours only as 'another branch', and sessions left uncovered are a warning that changes nothing", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(url(baseURL, `/staff/teachers/${teacher.teacherId}/availability`));
  await expect(page.getByTestId("availability-teacher")).toHaveText(`Giáo viên: ${teacher.fullName}`);
  // Only the manager's own branch is shown: the second branch is neither named nor editable.
  await expect(page.getByTestId("availability-branch")).toHaveCount(1);
  await expect(page.getByText(B2.name)).toHaveCount(0);
  const b1 = card(page, B1.name);
  await expect(dayOf(b1, 4).getByLabel("Khung giờ 1: Từ")).toHaveValue("09:00");

  // Thursday until 14:30 overlaps branch 2's 14:00: refused as "another branch".
  await setRange(b1, 4, 1, "09:00", "14:30");
  await saveButton(b1).click();
  const clash = b1.getByTestId("availability-clash");
  await expect(clash).toContainText("ở chi nhánh khác");
  await expect(clash).not.toContainText(B2.name);
  await setRange(b1, 4, 1, "09:00", "12:00");

  // Monday 08:00-12:00 leaves the fixture session (18:00 on SESSION_MONDAY) uncovered: a warning first.
  await setRange(b1, 1, 1, "08:00", "12:00");
  await saveButton(b1).click();
  const warning = b1.getByTestId("availability-warning");
  await expect(warning).toBeVisible();
  await expect(warning).toContainText("Có 1 buổi học nằm ngoài lịch rảnh mới");
  await expect(warning.getByTestId("availability-conflict")).toContainText(classCode);
  await expect(warning.getByTestId("availability-conflict")).toContainText("18:00–19:30");
  await expect(warning.getByTestId("availability-conflict")).toContainText("Ngoài giờ rảnh");
  // Nothing was saved yet.
  expect(await sessionStatusOf(SEED.A, session.sessionIds[0])).toBe("scheduled");
  await expect(b1.getByTestId("availability-plan").first()).not.toContainText("08:00–12:00");
  await noOverflow(page);

  await b1.getByRole("button", { name: "Vẫn lưu lịch rảnh" }).click();
  await expect(page.getByText("Đã lưu lịch rảnh.")).toBeVisible();
  await expect(b1.getByTestId("availability-warning")).toContainText("Đã lưu. Có 1 buổi học nằm ngoài lịch rảnh mới");
  // The session is listed, not changed.
  expect(await sessionStatusOf(SEED.A, session.sessionIds[0])).toBe("scheduled");
  await shot(page, info, "availability-warning");
});

test("the manager's week grid shows available, busy (times only) and off for the branch's teachers", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(url(baseURL, "/staff/teachers/availability"));
  await expect(page.getByRole("heading", { level: 1, name: "Lịch rảnh giáo viên" })).toBeVisible();
  // The menu entry (sidebar on desktop; the phone menu has the same entries).
  if (isDesktop(info)) await expect(page.getByTestId("staff-sidebar").getByRole("link", { name: "Lịch rảnh giáo viên", exact: true })).toBeVisible();
  await page.goto(url(baseURL, `/staff/teachers/availability?branch=${B1.id}&week=${SESSION_MONDAY}`));
  const row = page.getByTestId("grid-row").filter({ hasText: teacher.fullName });
  await expect(row).toHaveCount(1);
  const cell = (date: string) => row.locator(`[data-testid="grid-cell"][data-date="${date}"]`);
  await expect(cell(SESSION_MONDAY).getByTestId("grid-available")).toHaveText("Rảnh 08:00–12:00");
  await expect(cell(SESSION_MONDAY).getByTestId("grid-busy")).toHaveText("Bận 18:00–19:30");
  await expect(cell(addDays(SESSION_MONDAY, 1)).getByTestId("grid-available")).toHaveText(["Rảnh 09:00–11:30", "Rảnh 14:00–16:00"]);
  await expect(cell(addDays(SESSION_MONDAY, 2)).getByTestId("grid-off")).toHaveText("Nghỉ");
  // Times only: not the class, and not the other branch.
  await expect(page.getByText(classCode)).toHaveCount(0);
  await expect(page.getByText(B2.name)).toHaveCount(0);
  await expect(page.getByTestId("grid-legend")).toBeVisible();
  await noOverflow(page);
  await shot(page, info, "availability-grid");

  // Next week has no session: the busy time is gone; the name opens the teacher's editor.
  await page.getByRole("link", { name: "Tuần sau" }).click();
  await expect(page.getByTestId("grid-row").filter({ hasText: teacher.fullName }).getByTestId("grid-busy")).toHaveCount(0);
  await page.getByRole("link", { name: `Xem lịch rảnh của ${teacher.fullName}` }).click();
  await expect(page).toHaveURL(new RegExp(`/staff/teachers/${teacher.teacherId}/availability$`));
});

for (const role of ["accountant", "sales"] as const) {
  test(`${role} reads the grid and the teacher's plans and has no way to change them`, async ({ page, baseURL }) => {
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(url(baseURL, `/staff/teachers/availability?week=${SESSION_MONDAY}`));
    const row = page.getByTestId("grid-row").filter({ hasText: teacher.fullName });
    await expect(row).toHaveCount(1);
    await row.getByRole("link", { name: `Xem lịch rảnh của ${teacher.fullName}` }).click();
    await expect(page.getByTestId("availability-teacher")).toHaveText(`Giáo viên: ${teacher.fullName}`);
    await expect(page.getByText("Bạn chỉ xem được lịch rảnh, không chỉnh sửa.")).toBeVisible();
    await expect(page.getByTestId("availability-plan").first()).toBeVisible();
    await expect(page.getByRole("button", { name: /Lưu lịch rảnh/ })).toHaveCount(0);
    await expect(page.getByTestId("availability-day")).toHaveCount(0);
    // Sales hold branch 2 only: branch 1 is not shown to them.
    if (role === "sales") {
      await expect(page.getByTestId("availability-branch")).toHaveCount(1);
      await expect(page.getByText(B1.name)).toHaveCount(0);
    }
  });
}

test("a teacher login is refused the branch grid and another teacher's editor, and opens their own", async ({ page, baseURL }) => {
  await signInTeacher(page, baseURL);
  await page.goto(url(baseURL, "/staff/teachers/availability"));
  await expect(page.getByText(FORBIDDEN_TEXT)).toBeVisible();
  const other = SEED.A.records.schedule.teachers[1];
  await page.goto(url(baseURL, `/staff/teachers/${other.id}/availability`));
  await expect(page.getByText(FORBIDDEN_TEXT)).toBeVisible();
  // Their own record through the staff screen opens.
  await page.goto(url(baseURL, `/staff/teachers/${teacher.teacherId}/availability`));
  await expect(page.getByTestId("availability-branch")).toHaveCount(2);
});
