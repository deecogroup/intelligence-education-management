import { mkdirSync } from "node:fs";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { addDays } from "../../src/features/classes/plan";
import { formatDate, todayIn } from "../../src/lib/format/date";
import { CENTER_A, centerUrl } from "./center-url";
import { deleteClassesCoded, deleteWaitingFixture, insertWaitingFixture, SEED, setClassStatus, type WaitingFixture } from "./db";
import { signIn } from "./sign-in";
import { contentLoaded } from "./loaded";
import { isoToDmy } from "./date-fields";

// Waiting list of a planned class and the class opening (issue #145) on the seeded fake center A, at
// 375 and 1280 px. The owner adds three leads to a planned class with a minimum of 3 (branch 1); the
// minimum alert shows in the branch manager's bell; the manager confirms the opening (start date,
// teacher, room, the clash panel, the students to offer), the sessions appear on the sessions tab,
// the offered students show "Đã mời ghi danh" with the enrol link (prefilled), the offer can be
// cleared and a student withdrawn. Sales (branch 2, which has no manager) reaches the minimum: the
// alert goes to the owner, and sales do not see "Xác nhận mở lớp". The accountant and HR get no tab
// (the server answers 403 for them on every action: tests/db/waiting-list-service.test.ts).
// A class made with "Xếp lịch sau" is listed as "Chưa xếp lịch". Each project builds its own class
// and fake students and removes them. Dates are tenant-local; the class starts on a Sunday two weeks
// away, when the seeded teachers have no lessons.
const [B1, B2] = SEED.A.branches;
const { teachers } = SEED.A.records.schedule;
const [starters] = SEED.A.records.courses;
const [T1] = teachers;
const TODAY = todayIn("Asia/Ho_Chi_Minh");
const START = (() => {
  const day = addDays(TODAY, 14);
  const weekday = new Date(`${day}T12:00:00Z`).getUTCDay() || 7;
  return addDays(day, (7 - weekday) % 7);
})();
/**
 * Each project and repeat has its own lesson hour on Sundays (the weekly sessions of every class stay):
 * the projects run in parallel and share the teacher, so one hour would clash.
 */
const slotIndex = (info: TestInfo) => (isDesktop(info) ? 1 : 0) + 2 * info.repeatEachIndex;
const hourOf = (info: TestInfo) => {
  const start = 7 + 2 * slotIndex(info);
  const pad = (n: number) => String(n).padStart(2, "0");
  return { start: `${pad(start)}:00`, end: `${pad(start + 1)}:30` };
};

const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const tag = (info: TestInfo) => (isDesktop(info) ? "D" : "P");

/** Optional screenshots for the PR (SHOTS_DIR=/tmp/shots/145). */
async function shot(page: Page, info: TestInfo, name: string, part?: Locator) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const path = `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`;
  if (part) {
    // The dialog scrolls inside the viewport: grow the viewport so the whole dialog (with its buttons) is captured.
    const size = page.viewportSize();
    await page.setViewportSize({ width: size?.width ?? 1280, height: 2000 });
    await part.screenshot({ path });
    await page.setViewportSize(size ?? { width: 1280, height: 800 });
  } else {
    // The page content without the sticky header and sidebar, which a full-page capture repeats mid-page.
    await page.addStyleTag({ content: "header, [data-sonner-toaster], [role=status] { visibility: hidden !important; }" });
    await page.locator("main").first().screenshot({ path });
  }
}
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
const entryRow = (page: Page, info: TestInfo, code: string) => (isDesktop(info) ? page.locator(`[data-waiting-row="${code}"]`) : page.locator(`[data-waiting-card="${code}"]`));
const waitingUrl = (baseURL: string | undefined, classId: string) => centerUrl(baseURL, CENTER_A.label, `/staff/classes/${classId}?tab=waiting`);

const fixtures: WaitingFixture[] = [];
const createdCodes: string[] = [];
test.afterAll(async () => {
  for (const f of fixtures.splice(0)) await deleteWaitingFixture(SEED.A, f);
  await deleteClassesCoded(SEED.A, createdCodes.splice(0));
});

async function fixture(info: TestInfo, name: string, branchId: string, min: number | null, students = 4) {
  const code = `E2E-W${name}-${tag(info)}-${Date.now().toString(36)}`.slice(0, 30);
  const names = Array.from({ length: students }, (_, i) => `Phạm Chờ Lớp ${tag(info)}${i + 1} (Mẫu)`);
  const f = await insertWaitingFixture(SEED.A, { code, branchId, courseId: starters.id, startDate: START, startTime: hourOf(info).start, endTime: hourOf(info).end, min, max: 10, names });
  fixtures.push(f);
  return f;
}

async function pick(page: Page, scope: ReturnType<Page["getByRole"]>, label: string, option: string) {
  await scope.getByRole("combobox", { name: label }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

async function addThree(page: Page, info: TestInfo, f: WaitingFixture) {
  await page.getByTestId("waiting-add").click();
  const dialog = page.getByTestId("waiting-add-dialog");
  await expect(dialog.getByRole("heading", { name: `Thêm vào danh sách chờ của lớp ${f.code}` })).toBeVisible();
  // Search by the students' code prefix: the fixture's four leads.
  await dialog.getByLabel("Tìm học viên").fill(f.code);
  const list = dialog.getByTestId("waiting-candidates");
  await expect(list.locator("li")).toHaveCount(4);
  await expect(list.locator("li").first().getByTestId("waiting-student-status")).toHaveText("Tiềm năng");
  await noOverflow(page);
  for (const s of f.students.slice(0, 3)) await list.locator(`[data-candidate-code="${s.code}"]`).check();
  await expect(dialog.getByTestId("waiting-selected")).toHaveText("Đã chọn 3 học viên");
  await dialog.getByLabel("Ghi chú (không bắt buộc)").fill("Học buổi tối");
  await shot(page, info, "waiting-add-dialog", dialog);
  await dialog.getByTestId("waiting-add-submit").click();
  await expect(dialog).toBeHidden();
}

test("the owner adds leads to a planned class; the manager gets the minimum alert, confirms the opening and offers enrolment", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "OP", B1.id, 3);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(waitingUrl(baseURL, f.classId));
  await expect(page.getByTestId("class-tabs").getByRole("link", { name: "Danh sách chờ" })).toHaveAttribute("aria-current", "page");
  await expect(page.getByTestId("waiting-count")).toHaveText("Đang chờ 0/3 học viên (sĩ số tối thiểu để mở lớp)");
  await expect(page.getByTestId("waiting-unscheduled-note")).toContainText("Lớp chưa xếp lịch");
  await expect(page.getByText("Danh sách chờ đang trống")).toBeVisible();
  await noOverflow(page);

  await addThree(page, info, f);
  // The page shows the new entries without a reload (the action revalidated it).
  await expect(page.getByTestId("waiting-count")).toHaveText("Đang chờ 3/3 học viên (sĩ số tối thiểu để mở lớp)");
  await expect(page.getByTestId("waiting-minimum-reached")).toHaveText("Đã đủ sĩ số tối thiểu");
  for (const s of f.students.slice(0, 3)) await expect(entryRow(page, info, s.code)).toContainText(s.fullName);
  await expect(entryRow(page, info, f.students[3].code)).toHaveCount(0);
  await expect(entryRow(page, info, f.students[0].code).getByTestId("waiting-student-status").filter({ visible: true })).toHaveText("Tiềm năng");
  await expect(entryRow(page, info, f.students[0].code)).toContainText("Học buổi tối");
  await expect(page.getByRole("heading", { name: "Danh sách chờ" })).toBeVisible();
  await noOverflow(page);
  await shot(page, info, "waiting-tab");

  // The manager of branch 1 is alerted (the owner, who added, is not).
  await page.context().clearCookies();
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await expect(page.getByTestId("notification-bell-count")).toBeVisible();
  const dir = process.env.SHOTS_DIR;
  if (dir) {
    mkdirSync(dir, { recursive: true });
    await page.locator("header").first().screenshot({ path: `${dir}/bell-count-${isDesktop(info) ? 1280 : 375}.png` });
  }
  await page.getByTestId("notification-bell").click();
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/staff/notifications"));
  const alert = page.getByTestId("notification").filter({ hasText: `Lớp ${f.code}` });
  await expect(alert).toHaveText(new RegExp(`Lớp ${f.code} tại ${B1.name.replace(/[()]/g, "\\$&")} đã đủ sĩ số tối thiểu để mở\\.`));
  await expect(alert).toHaveAttribute("data-kind", "waiting_list.minimum_reached");
  await noOverflow(page);
  await shot(page, info, "bell-alert");
  await alert.getByTestId("notification-open").click();
  await expect(page).toHaveURL(waitingUrl(baseURL, f.classId));

  // Confirm the opening: start date, teacher, room, the clash panel, who to offer.
  await page.getByTestId("waiting-confirm-opening").click();
  const dialog = page.getByTestId("opening-dialog");
  await expect(dialog.getByRole("heading", { name: `Xác nhận mở lớp ${f.code}` })).toBeVisible();
  await expect(dialog.getByTestId("opening-below-minimum")).toHaveCount(0);
  await expect(dialog.getByLabel("Ngày khai giảng")).toHaveValue(isoToDmy(START));
  await expect(dialog.getByTestId("opening-submit")).toBeDisabled();
  await pick(page, dialog, "Giáo viên", T1.fullName);
  await pick(page, dialog, "Phòng học", `Phòng ${f.code} (12 chỗ)`);
  await expect(dialog.getByTestId("clash-panel")).toBeVisible();
  await expect(dialog.getByTestId("opening-submit")).toBeEnabled();
  // The first students up to the free places (10) are ticked; untick the third.
  const offers = dialog.getByTestId("opening-offers");
  await expect(offers.locator("input:checked")).toHaveCount(3);
  await expect(dialog.getByTestId("opening-offered-count")).toHaveText("Mời 3 học viên");
  await offers.locator(`[data-offer-code="${f.students[2].code}"]`).uncheck();
  await expect(dialog.getByTestId("opening-offered-count")).toHaveText("Mời 2 học viên");
  await noOverflow(page);
  await shot(page, info, "opening-dialog", dialog);
  await dialog.getByTestId("opening-submit").click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("waiting-confirm-opening")).toHaveCount(0);
  await expect(page.getByTestId("waiting-unscheduled-note")).toHaveCount(0);

  // Two entries are marked "Đã mời ghi danh" (the page revalidated, no reload).
  const offered = isDesktop(info) ? page.locator("[data-waiting-row]") : page.locator("[data-waiting-card]");
  await expect(offered.locator("[data-testid=waiting-offered]").filter({ visible: true })).toHaveCount(2);
  await expect(entryRow(page, info, f.students[2].code).getByTestId("waiting-offered")).toHaveCount(0);
  await shot(page, info, "waiting-offered");

  // The sessions were generated with the manager's teacher and room.
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/classes/${f.classId}`));
  await contentLoaded(page);
  await expect(page.getByTestId("class-session-count")).not.toHaveText("0 buổi");
  await expect(page.getByTestId("class-summary")).toContainText(T1.fullName);
  await expect(page.getByTestId("class-summary")).toContainText(`Phòng ${f.code}`);
  await expect(page.getByTestId("class-summary")).toContainText(formatDate(START));
  await expect(page.getByRole("heading", { level: 1 }).locator("xpath=following-sibling::*[1]")).toHaveText("Chờ mở lớp");
  const first = isDesktop(info) ? page.locator("[data-session='1']") : page.locator("[data-session-card='1']");
  await expect(first).toContainText(formatDate(START));
  await expect(first).toContainText(hourOf(info).start);

  // The offer: the enrol link prefilled with the class's course and start date; the mark is reversible.
  await page.goto(waitingUrl(baseURL, f.classId));
  const row = entryRow(page, info, f.students[0].code);
  const link = row.getByRole("link", { name: `Ghi danh cho ${f.students[0].fullName}` });
  await expect(link).toHaveAttribute("href", `/staff/students/${f.students[0].id}/enrol?courseId=${starters.id}&startDate=${START}`);
  await link.click();
  await expect(page).toHaveURL(new RegExp(`/staff/students/${f.students[0].id}/enrol\\?courseId=${starters.id}&startDate=${START}$`));
  await expect(page.getByLabel("Ngày bắt đầu")).toHaveValue(isoToDmy(START));
  await expect(page.getByRole("combobox", { name: "Khóa học" })).toContainText(starters.name);
  await page.goBack();
  await row.getByRole("button", { name: `Bỏ đánh dấu đã mời ghi danh của ${f.students[0].fullName}` }).click();
  await expect(row.getByTestId("waiting-offered")).toHaveCount(0);
  await expect(row.getByRole("link", { name: /^Ghi danh cho/ })).toHaveCount(0);

  // Withdraw a student: the entry leaves the queue and is listed under "Đã xếp lớp hoặc đã rút".
  await row.getByRole("button", { name: `Rút ${f.students[0].fullName} khỏi danh sách chờ` }).click();
  await page.getByTestId("waiting-withdraw-submit").click();
  await expect(entryRow(page, info, f.students[0].code)).toHaveCount(0);
  await expect(page.getByTestId("waiting-past")).toContainText("Đã xếp lớp hoặc đã rút (1)");
  await noOverflow(page);
});

test("sales reaches the minimum at a branch without a manager: the owner is alerted and only managers confirm the opening", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "SA", B2.id, 2);
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(waitingUrl(baseURL, f.classId));
  await expect(page.getByTestId("class-tabs").getByRole("link", { name: "Danh sách chờ" })).toBeVisible();
  await page.getByTestId("waiting-add").click();
  const dialog = page.getByTestId("waiting-add-dialog");
  await dialog.getByLabel("Tìm học viên").fill(f.code);
  const list = dialog.getByTestId("waiting-candidates");
  await expect(list.locator("li")).toHaveCount(4);
  for (const s of f.students.slice(0, 2)) await list.locator(`[data-candidate-code="${s.code}"]`).check();
  await dialog.getByTestId("waiting-add-submit").click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("waiting-minimum-reached")).toBeVisible();
  // Sales plan and fill the list but do not confirm the opening.
  await expect(page.getByTestId("waiting-confirm-opening")).toHaveCount(0);
  await expect(page.getByTestId("waiting-add")).toBeVisible();
  await noOverflow(page);
  // The adder gets no alert for their own add.
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/notifications"));
  await contentLoaded(page);
  await expect(page.getByTestId("notification").filter({ hasText: `Lớp ${f.code}` })).toHaveCount(0);

  await page.context().clearCookies();
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/notifications"));
  const alert = page.getByTestId("notification").filter({ hasText: `Lớp ${f.code}` });
  await expect(alert).toHaveCount(1);
  await alert.getByTestId("notification-open").click();
  await expect(page).toHaveURL(waitingUrl(baseURL, f.classId));
  await expect(page.getByTestId("waiting-confirm-opening")).toBeVisible();
  // Below the minimum the dialog warns but still confirms: remove one student first.
  await entryRow(page, info, f.students[0].code).getByRole("button", { name: `Rút ${f.students[0].fullName} khỏi danh sách chờ` }).click();
  await page.getByTestId("waiting-withdraw-submit").click();
  await expect(entryRow(page, info, f.students[0].code)).toHaveCount(0);
  await page.getByTestId("waiting-confirm-opening").click();
  await expect(page.getByTestId("opening-below-minimum")).toHaveText("Danh sách chờ mới có 1/2 học viên, chưa đủ sĩ số tối thiểu để mở lớp. Bạn vẫn có thể xác nhận mở lớp.");
  await noOverflow(page);
});

test("the accountant and HR have no waiting list tab", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "RO", B1.id, 3, 1);
  for (const role of ["accountant", "hr"]) {
    await page.context().clearCookies();
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(waitingUrl(baseURL, f.classId));
    await expect(page.getByTestId("class-summary")).toBeVisible();
    await expect(page.getByTestId("class-tabs").getByRole("link", { name: "Danh sách chờ" })).toHaveCount(0);
    await expect(page.getByTestId("class-waiting")).toHaveCount(0);
  }
});

test("a class made with \"Xếp lịch sau\" has no teacher, room or sessions and is listed as not scheduled", async ({ page, baseURL }, info) => {
  const code = `E2E-WL-${tag(info)}-${Date.now().toString(36)}`.slice(0, 30);
  createdCodes.push(code);
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/classes"));
  await page.getByRole("button", { name: "Thêm lớp học" }).first().click();
  const dialog = page.getByRole("dialog");
  await pick(page, dialog, "Khóa học", starters.name);
  await dialog.getByLabel("Mã lớp").fill(code);
  await dialog.getByLabel("Tên lớp").fill("Lớp Xếp Lịch Sau E2E");
  await dialog.getByLabel("Ngày khai giảng").fill(isoToDmy(START));
  const slot = dialog.getByRole("group", { name: "Khung giờ 1" });
  await pick(page, slot, "Thứ", "Chủ nhật");
  await slot.getByLabel("Giờ bắt đầu").fill(hourOf(info).start);
  await slot.getByLabel("Giờ kết thúc").fill(hourOf(info).end);
  await dialog.getByLabel("Sĩ số tối đa").fill("10");
  await dialog.getByLabel("Sĩ số tối thiểu để mở lớp").fill("3");
  // Without the option a teacher and a room are required.
  await dialog.getByRole("button", { name: "Lưu" }).click();
  await expect(dialog.getByText("Vui lòng chọn một mục trong danh sách.").first()).toBeVisible();
  await dialog.getByTestId("schedule-later").getByRole("checkbox").check();
  await expect(dialog.getByTestId("clash-panel")).toHaveCount(0);
  await noOverflow(page);
  await shot(page, info, "class-form-schedule-later", dialog);
  await dialog.getByRole("button", { name: "Lưu" }).click();
  await expect(dialog).toBeHidden();

  const row = isDesktop(info) ? page.locator(`[data-class="${code}"]`) : page.locator(`[data-class-card="${code}"]`);
  await expect(row).toContainText("Lớp Xếp Lịch Sau E2E");
  await expect(row).toContainText("Chưa xếp lịch");
  await expect(row).toContainText("Chờ mở lớp");
  await row.getByRole("link", { name: `Xem buổi học của lớp ${code}` }).first().click();
  await expect(page.getByText("Lớp chưa xếp lịch")).toBeVisible();
  await expect(page.getByTestId("class-session-count")).toHaveText("0 buổi");
  await expect(page.getByTestId("class-tabs").getByRole("link", { name: "Danh sách chờ" })).toBeVisible();
  await noOverflow(page);
});

test("a class that is no longer planned keeps the withdraw button only, with the note (#395 item 4)", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "CL", B1.id, null);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(waitingUrl(baseURL, f.classId));
  await addThree(page, info, f);
  await expect(page.getByTestId("waiting-count")).toBeVisible();
  await setClassStatus(SEED.A, f.classId, "finished");
  await page.goto(waitingUrl(baseURL, f.classId));
  await expect(page.getByTestId("waiting-note")).toHaveText(
    "Lớp đang ở trạng thái “Đã kết thúc” nên không thêm học viên hay mời ghi danh từ danh sách chờ được. Bạn vẫn rút học viên khỏi danh sách chờ được.",
  );
  await expect(page.getByTestId("waiting-add")).toHaveCount(0);
  const row = entryRow(page, info, f.students[0].code);
  await expect(row.locator("[data-offer-toggle]")).toHaveCount(0);
  await expect(row.getByRole("button", { name: `Rút ${f.students[0].fullName} khỏi danh sách chờ` })).toHaveText("Rút khỏi danh sách chờ");
  await noOverflow(page);
  await shot(page, info, "waiting-closed-class");
  await row.getByRole("button", { name: `Rút ${f.students[0].fullName} khỏi danh sách chờ` }).click();
  await shot(page, info, "waiting-closed-class-dialog");
  await page.getByTestId("waiting-withdraw-submit").click();
  await expect(entryRow(page, info, f.students[0].code)).toHaveCount(0);
  await expect(page.getByTestId("waiting-past")).toContainText("Đã xếp lớp hoặc đã rút (1)");
});
