import { mkdirSync } from "node:fs";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { deleteClassesCoded, deleteHolidays, insertHoliday, SEED } from "./db";
import { signIn } from "./sign-in";
import { isoToDmy } from "./date-fields";

// Session generation and the class detail (issue #38) on the seeded fake center A, at 375 and
// 1280 px: a branch manager creates a far-future class and sees its 24 sessions, a center-wide
// closure the test adds on its first Wednesday skipped (AC1, AC3, AC6); the desktop calendar
// shows the first week; on phones the list is shown (next session highlighted) and the calendar
// hidden; a teacher opens their own class but not
// another teacher's (404); the accountant reads it without edit hints (AC8). No tuition shown.
const [B1] = SEED.A.branches;
const { teachers, rooms, classes } = SEED.A.records.schedule;
const [starters] = SEED.A.records.courses;
const [T1, T2] = teachers;
const room102 = rooms.find((r) => r.branchId === B1.id && r.capacity === 16)!;
const tn1a = classes.find((c) => c.code === "TN1-A")!;
const gtb1 = classes.find((c) => c.code === "GT-B1")!;
const NOT_FOUND = "Không tìm thấy trang";

/**
 * Years must be unique across specs (grep tests/ before adding one) and per project and repeat (phone and desktop run in parallel,
 * and since 0086 two classes cannot share Phòng 102 at the same time); 1 January is a Monday in each of them, none is a leap year (the expected end date counts 24 sessions to 26 March), all in the future.
 */
const MONDAY_YEARS = { desktop: [2085, 2103, 2114], phone: [2125, 2131, 2142] };
const year = (info: TestInfo) => {
  const years = MONDAY_YEARS[isDesktop(info) ? "desktop" : "phone"];
  if (info.repeatEachIndex >= years.length) throw new Error(`class-sessions.spec has years for ${years.length} repeats only`);
  return years[info.repeatEachIndex];
};

const created: string[] = [];
test.beforeAll(async ({}, info) => {
  await deleteHolidays(SEED.A, { years: [year(info)] });
  // Center-wide closure on the first Wednesday of the class.
  await insertHoliday(SEED.A, { name: `Nghỉ E2E ${year(info)}`, branchId: null, startDate: `${year(info)}-01-03` });
});
test.afterAll(async ({}, info) => {
  await deleteClassesCoded(SEED.A, created);
  await deleteHolidays(SEED.A, { years: [year(info)] });
});

/** Optional screenshots for the PR (SHOTS_DIR=/tmp/shots/38). */
async function shot(page: Page, info: TestInfo, name: string, part?: Locator) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const path = `${dir}/${name}-${info.project.name === "phone" ? 375 : 1280}.png`;
  await (part ? part.screenshot({ path }) : page.screenshot({ path, fullPage: true }));
}

const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const sessionRow = (page: Page, info: TestInfo, n: number) =>
  isDesktop(info) ? page.locator(`[data-session="${n}"]`) : page.locator(`[data-session-card="${n}"]`);

async function pick(page: Page, scope: ReturnType<Page["getByRole"]>, label: string, option: string) {
  await scope.getByRole("combobox", { name: label }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

test("a branch manager creates a class and sees its sessions, the closed day skipped and pushed to the end", async ({ page, baseURL }, info) => {
  const code = `E2E-SG-${info.project.name}-${Date.now().toString(36)}`.slice(0, 30);
  created.push(code);
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/classes"));
  await page.getByRole("button", { name: "Thêm lớp học" }).first().click();
  const dialog = page.getByRole("dialog");
  await pick(page, dialog, "Khóa học", starters.name);
  await dialog.getByLabel("Mã lớp").fill(code);
  await dialog.getByLabel("Tên lớp").fill("Lớp Sinh Buổi E2E");
  const y = year(info);
  // Monday 01/01; the test closed the whole center on Wednesday 03/01.
  await dialog.getByLabel("Ngày khai giảng").fill(isoToDmy(`${y}-01-01`));
  const slot1 = dialog.getByRole("group", { name: "Khung giờ 1" });
  await pick(page, slot1, "Thứ", "Thứ Hai");
  await slot1.getByLabel("Giờ bắt đầu").fill("18:00");
  await slot1.getByLabel("Giờ kết thúc").fill("19:30");
  await dialog.getByRole("button", { name: "Thêm khung giờ" }).click();
  const slot2 = dialog.getByRole("group", { name: "Khung giờ 2" });
  await pick(page, slot2, "Thứ", "Thứ Tư");
  await slot2.getByLabel("Giờ bắt đầu").fill("18:00");
  await slot2.getByLabel("Giờ kết thúc").fill("19:30");
  await pick(page, dialog, "Giáo viên", T2.fullName);
  await pick(page, dialog, "Phòng học", `${room102.name} (16 chỗ)`);
  await dialog.getByLabel("Sĩ số tối đa").fill("12");
  await dialog.getByRole("button", { name: "Lưu" }).click();
  await expect(dialog).toBeHidden();

  await page.getByRole("link", { name: `Xem buổi học của lớp ${code}` }).click();
  await expect(page).toHaveURL(/\/staff\/classes\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(code);
  await expect(page.getByTestId("class-session-count")).toHaveText("24 buổi");
  // 24 Mondays and Wednesdays from 01/01 without 03/01: the last is Monday 26/03.
  await expect(page.getByTestId("class-planned-end")).toHaveText(`26/03/${y}`);
  const note = page.getByTestId("class-detail-note");
  await expect(note.getByRole("link", { name: "danh sách lớp học" })).toHaveAttribute("href", "/staff/classes");

  const first = sessionRow(page, info, 1);
  await expect(first).toContainText(`01/01/${y}`);
  await expect(first).toContainText("Thứ Hai");
  await expect(first).toContainText("18:00–19:30");
  await expect(first).toContainText(room102.name);
  await expect(first).toContainText("Đã lên lịch");
  if (isDesktop(info)) {
    await expect(first).toContainText(T2.fullName);
  } else {
    // Cards name the teacher only when it is not the class teacher; the next session stands out.
    await expect(first).not.toContainText("Giáo viên:");
    await expect(first).toHaveAttribute("data-next", "true");
    await expect(first).toContainText("Buổi tiếp theo");
    await expect(page.locator("[data-next]")).toHaveCount(1);
    // Opened by a link inside the app: the page scrolls to the next session.
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    await expect(first).toBeInViewport();
  }
  // AC3: Wednesday 03/01 is closed; session 2 is the next Monday.
  await expect(sessionRow(page, info, 2)).toContainText(`08/01/${y}`);
  await expect(page.getByTestId("class-sessions").getByText(`03/01/${y}`)).toHaveCount(0);
  await expect(sessionRow(page, info, 24)).toContainText(`26/03/${y}`);
  await expect(page.getByText("₫")).toHaveCount(0);
  // #99 AC1: sessions take the course's syllabus lessons in order; past the last lesson, none.
  await expect(sessionRow(page, info, 1).locator("[data-lesson]")).toContainText("Bài học 1:");
  await expect(sessionRow(page, info, 2).locator("[data-lesson]")).toContainText("Bài học 2:");
  await expect(sessionRow(page, info, 24).locator("[data-lesson]")).toContainText("—");
  // AC2: planners can link again; nothing changes for a freshly generated class.
  await page.getByTestId("relink-lessons").click();
  await expect(page.getByText(/^Không có buổi học nào cần đổi bài học/)).toBeVisible();

  const calendar = page.getByTestId("class-calendar");
  if (isDesktop(info)) {
    await expect(calendar).toBeVisible();
    // A class that has not started opens on the week of its first session.
    const week = page.getByTestId("class-calendar-week");
    await expect(week).toHaveText(`Tuần 01/01 – 07/01/${y}`);
    await expect(page.getByRole("button", { name: "Tuần trước" })).toBeDisabled();
    await expect(calendar.locator(`[data-calendar-day="${y}-01-01"]`)).toContainText("Buổi 1");
    await expect(calendar.locator(`[data-calendar-day="${y}-01-01"]`)).toContainText("18:00–19:30");
    await expect(calendar.locator(`[data-calendar-day="${y}-01-03"] [data-calendar-session]`)).toHaveCount(0);
    await expect(calendar.locator("[aria-current]")).toHaveCount(0);
    await page.getByRole("button", { name: "Tuần sau" }).click();
    await expect(week).toHaveText(`Tuần 08/01 – 14/01/${y}`);
    await expect(calendar.locator(`[data-calendar-day="${y}-01-10"]`)).toContainText("Buổi 3");
    await shot(page, info, "detail");
    await shot(page, info, "calendar", calendar);
  } else {
    // AC6: at 375 px the list is shown; the calendar is hidden.
    await expect(calendar).toBeHidden();
    await expect(first).toBeVisible();
    await shot(page, info, "detail");
    // #539: a full load scrolls before hydration, so the page never moves under a tap later on.
    // With the app's scripts blocked nothing hydrates, and the page still scrolls.
    await page.route("**/_next/static/**/*.js*", (route) => route.abort());
    await page.goto(page.url());
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
    await expect(first).toBeInViewport();
  }
});

test("a teacher opens their own class's sessions read-only, and another teacher's class is not found", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "teacher");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/classes"));
  await page.getByRole("link", { name: "Xem buổi học của lớp TN1-A" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("TN1-A");
  await expect(page.getByTestId("class-detail-note")).toHaveText("Chỉ hiện các buổi học bạn dạy.");
  // The teacher column (desktop); cards leave out the class teacher's own name.
  if (isDesktop(info)) await expect(sessionRow(page, info, 1)).toContainText(T1.fullName);
  else await expect(sessionRow(page, info, 1)).not.toContainText("Giáo viên:");
  await expect(sessionRow(page, info, 1)).toContainText("Đã dạy");
  // No way to edit: no link to the class list's edit form in the note.
  await expect(page.getByTestId("class-detail-note").getByRole("link")).toHaveCount(0);
  await expect(page.getByTestId("relink-lessons")).toHaveCount(0);
  await shot(page, info, "detail-teacher");

  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/classes/${gtb1.id}`));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(NOT_FOUND);
});

test("the accountant reads a class's sessions; a branch-1 manager cannot open a branch-2 class (404)", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/classes/${tn1a.id}`));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("TN1-A");
  await expect(page.getByTestId("class-detail-note")).toHaveText(
    "Chỉ chủ trung tâm, quản lý chi nhánh và tư vấn viên sửa được lớp học. Các buổi học được tạo tự động từ lịch học hằng tuần, bỏ qua ngày nghỉ.",
  );
  await expect(sessionRow(page, info, 1)).toBeVisible();
  await expect(page.getByText("₫")).toHaveCount(0);
  await expect(page.getByTestId("relink-lessons")).toHaveCount(0);

  await page.context().clearCookies();
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  const b2Class = classes.find((c) => c.branchId !== B1.id)!;
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/classes/${b2Class.id}`));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(NOT_FOUND);
});
