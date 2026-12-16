import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { deleteClassesCoded, deleteClassesCodedLike, SEED } from "./db";
import { signIn } from "./sign-in";
import { isoToDmy } from "./date-fields";

// Classes (issue #37) on the seeded fake center A, at 375 and 1280 px: a branch manager
// creates a class with two weekly slots, is warned that the room is smaller than the maximum
// and blocked on overlapping slots; sales create a class at their branch; the accountant only
// reads; a teacher sees only their own classes, read-only. No tuition figures on the screen.
const [B1] = SEED.A.branches;
const { teachers, rooms, classes } = SEED.A.records.schedule;
const [starters, , monthly] = SEED.A.records.courses;
const [T1, , T3] = teachers;
const room101 = rooms.find((r) => r.branchId === B1.id && r.capacity === 12)!;
const room201 = rooms.find((r) => r.branchId !== B1.id && r.capacity === 12)!;

const created: string[] = [];
// A killed run leaves its classes (and so its room windows) behind: remove this project's and repeat's own
// leftovers first. The prefix includes the project and repeat, so a parallel project's classes stay.
test.beforeAll(async ({}, info) => {
  for (const who of ["bm", "sales"]) await deleteClassesCodedLike(SEED.A, `E2E-${who}-${info.project.name}${info.repeatEachIndex}-`);
});
// Each class is removed when its test ends, so a repeated run finds the room free again.
test.afterEach(async () => {
  await deleteClassesCoded(SEED.A, created.splice(0));
});

// Since 0086 (#76) a room cannot be double booked. Phòng 101 holds TN1-A on Monday and Wednesday
// 18:00-19:30 and Phòng 201 holds LT-T on Saturday 08:00-10:00 until the end of March 2027, and the
// phone and desktop projects (and repeated runs) run this file in parallel. So each project and
// repeat creates its classes in its own window of the same two rooms, free of seeded sessions.
const windowIndex = (info: TestInfo) => {
  if (!["phone", "desktop"].includes(info.project.name)) throw new Error(`classes.spec has no window for the project ${info.project.name}`);
  const i = (info.project.name === "phone" ? 0 : 1) + 2 * info.repeatEachIndex;
  // One window per project and repeat; more would share a window and collide in the room (0086).
  if (i >= WEEKLY.length || i >= SATURDAY.length) throw new Error(`classes.spec has windows for ${Math.min(WEEKLY.length, SATURDAY.length) / 2} repeats; add windows to run more with --repeat-each`);
  return i;
};
const WEEKLY = [
  { days: [1, 3], start: "20:00", end: "21:30", clashStart: "20:30", clashEnd: "21:30" },
  { days: [2, 4], start: "18:00", end: "19:30", clashStart: "19:00", clashEnd: "20:00" },
  { days: [2, 4], start: "20:00", end: "21:30", clashStart: "20:30", clashEnd: "21:30" },
  // Teacher 1 also teaches TN1-B at branch 2 on Fridays until 19:00 (#100: an hour is more than the travel buffer).
  { days: [5, 6], start: "20:00", end: "21:30", clashStart: "20:30", clashEnd: "21:30" },
];
const SATURDAY = [
  { start: "10:30", end: "12:30" },
  { start: "13:00", end: "15:00" },
  { start: "15:30", end: "17:30" },
  { start: "18:00", end: "20:00" },
];
const DAY_NAME: Record<number, string> = { 1: "Thứ Hai", 2: "Thứ Ba", 3: "Thứ Tư", 4: "Thứ Năm", 5: "Thứ Sáu", 6: "Thứ Bảy" };
const DAY_SHORT: Record<number, string> = { 1: "T2", 2: "T3", 3: "T4", 4: "T5", 5: "T6", 6: "T7" };
/** The n-th session date (dd/mm/yyyy) of a weekly pattern starting on Monday 4 January 2027 (no closures then). */
function nthSessionDate(days: number[], n: number): string {
  const d = new Date(Date.UTC(2027, 0, 4));
  let seen = 0;
  for (;;) {
    const iso = d.getUTCDay() === 0 ? 7 : d.getUTCDay();
    if (days.includes(iso) && ++seen === n) break;
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${d.getUTCFullYear()}`;
}

/** Optional screenshots for the PR (SHOTS_DIR=/tmp/shots/37). */
async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const width = info.project.name === "phone" ? 375 : 1280;
  await page.screenshot({ path: `${dir}/${name}-${width}.png`, fullPage: true });
}

const rowOf = (page: Page, info: TestInfo, code: string) =>
  info.project.name === "desktop" ? page.locator(`[data-class="${code}"]`) : page.locator(`[data-class-card="${code}"]`);
const codeFor = (info: TestInfo, who: string) => `E2E-${who}-${info.project.name}${info.repeatEachIndex}-${Date.now().toString(36)}`.slice(0, 30);

async function pick(page: Page, scope: ReturnType<Page["getByRole"]>, label: string, option: string) {
  await scope.getByRole("combobox", { name: label }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

test("a branch manager creates a class: room smaller than the maximum warns, overlapping slots are refused", async ({ page, baseURL }, info) => {
  const code = codeFor(info, "bm");
  const w = WEEKLY[windowIndex(info)];
  const [d1, d2] = w.days;
  const label = `${DAY_SHORT[d1]}, ${DAY_SHORT[d2]} ${w.start}–${w.end}`;
  created.push(code);
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/classes"));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Lớp học");
  await expect(rowOf(page, info, "TN1-A")).toContainText("T2, T4 18:00–19:30");

  await page.getByRole("button", { name: "Thêm lớp học" }).first().click();
  const dialog = page.getByRole("dialog");
  // One branch: no branch picker.
  await expect(dialog.getByRole("combobox", { name: "Chi nhánh" })).toHaveCount(0);
  await pick(page, dialog, "Khóa học", starters.name);
  await dialog.getByLabel("Mã lớp").fill(code);
  await dialog.getByLabel("Tên lớp").fill("Lớp Kiểm Thử E2E");
  await dialog.getByLabel("Ngày khai giảng").fill(isoToDmy("2027-01-04"));
  const slot1 = dialog.getByRole("group", { name: "Khung giờ 1" });
  await pick(page, slot1, "Thứ", DAY_NAME[d1]);
  await slot1.getByLabel("Giờ bắt đầu").fill(w.start);
  await slot1.getByLabel("Giờ kết thúc").fill(w.end);
  await dialog.getByRole("button", { name: "Thêm khung giờ" }).click();
  const slot2 = dialog.getByRole("group", { name: "Khung giờ 2" });
  // A second slot on the same day that overlaps the first.
  await pick(page, slot2, "Thứ", DAY_NAME[d1]);
  await slot2.getByLabel("Giờ bắt đầu").fill(w.clashStart);
  await slot2.getByLabel("Giờ kết thúc").fill(w.clashEnd);
  await pick(page, dialog, "Giáo viên", T1.fullName);
  await pick(page, dialog, "Phòng học", `${room101.name} (12 chỗ)`);
  await dialog.getByLabel("Sĩ số tối đa").fill("14");
  await dialog.getByLabel("Sĩ số tối thiểu để mở lớp").fill("5");
  // AC2: warned, not blocked.
  await expect(dialog.getByTestId("class-over-room")).toHaveText("Sĩ số tối đa lớn hơn sức chứa phòng (12 chỗ). Lớp vẫn được lưu nhưng chỉ nhận tối đa 12 học viên.");
  await dialog.getByTestId("class-over-room").scrollIntoViewIfNeeded();
  await shot(page, info, "form-warning");

  await dialog.getByRole("button", { name: "Lưu" }).click();
  const overlap = slot2.getByText("Khung giờ này trùng với khung giờ 1 trong cùng ngày. Vui lòng đổi giờ hoặc xóa một khung giờ.");
  await expect(overlap).toBeVisible();
  await overlap.scrollIntoViewIfNeeded();
  await shot(page, info, "validation");

  // Move the second slot to the pattern's other day, same times as the first.
  await pick(page, slot2, "Thứ", DAY_NAME[d2]);
  await slot2.getByLabel("Giờ bắt đầu").fill(w.start);
  await slot2.getByLabel("Giờ kết thúc").fill(w.end);
  await dialog.getByRole("button", { name: "Lưu" }).click();
  await expect(dialog).toBeHidden();

  const row = rowOf(page, info, code);
  await expect(row).toContainText("Lớp Kiểm Thử E2E");
  await expect(row).toContainText(starters.name);
  await expect(row).toContainText(T1.fullName);
  await expect(row).toContainText(room101.name);
  await expect(row).toContainText(label);
  await expect(row).toContainText("04/01/2027");
  await expect(row).toContainText("0/12");
  await expect(row).toContainText("Chờ mở lớp");
  await expect(page.getByText("₫")).toHaveCount(0);
  await shot(page, info, "list");

  // AC6: the user sets the class open.
  await row.getByRole("button", { name: `Sửa lớp học ${code}` }).click();
  // #38: sessions were generated on save; the 24th one is on this date.
  await expect(dialog.getByText(nthSessionDate(w.days, 24))).toBeVisible();
  await pick(page, dialog, "Trạng thái", "Đã mở lớp");
  await dialog.getByRole("button", { name: "Lưu" }).click();
  await expect(dialog).toBeHidden();
  await expect(row).toContainText("Đã mở lớp");
});

test("sales create a class at their branch", async ({ page, baseURL }, info) => {
  const code = codeFor(info, "sales");
  const sat = SATURDAY[windowIndex(info)];
  created.push(code);
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/classes"));
  await page.getByRole("button", { name: "Thêm lớp học" }).first().click();
  const dialog = page.getByRole("dialog");
  await pick(page, dialog, "Khóa học", monthly.name);
  await dialog.getByLabel("Mã lớp").fill(code);
  await dialog.getByLabel("Tên lớp").fill("Lớp Luyện Thi E2E");
  await dialog.getByLabel("Ngày khai giảng").fill(isoToDmy("2027-01-09"));
  const slot1 = dialog.getByRole("group", { name: "Khung giờ 1" });
  await pick(page, slot1, "Thứ", "Thứ Bảy");
  await slot1.getByLabel("Giờ bắt đầu").fill(sat.start);
  await slot1.getByLabel("Giờ kết thúc").fill(sat.end);
  await pick(page, dialog, "Giáo viên", T3.fullName);
  await pick(page, dialog, "Phòng học", `${room201.name} (12 chỗ)`);
  await dialog.getByLabel("Sĩ số tối đa").fill("10");
  await expect(dialog.getByTestId("class-over-room")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Lưu" }).click();
  await expect(dialog).toBeHidden();
  await expect(rowOf(page, info, code)).toContainText(`T7 ${sat.start}–${sat.end}`);
});

test("the accountant reads the class list without add or edit buttons", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/classes"));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Lớp học");
  await expect(page.getByTestId("classes-read-only")).toHaveText("Chỉ chủ trung tâm, quản lý chi nhánh và tư vấn viên thêm hoặc sửa được lớp học.");
  await expect(page.getByRole("button", { name: "Thêm lớp học" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Sửa lớp học/ })).toHaveCount(0);
});

test("a teacher sees only their own classes, read-only", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "teacher");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/classes"));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Lớp học");
  await expect(page.getByText("Các lớp bạn được phân công dạy.")).toBeVisible();
  for (const c of classes) {
    await expect(rowOf(page, info, c.code), c.code).toHaveCount(c.teacherId === T1.id ? 1 : 0);
  }
  // The intro says it; the note for other read-only staff is not shown to teachers.
  await expect(page.getByTestId("classes-read-only")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Thêm lớp học" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /^Sửa lớp học/ })).toHaveCount(0);
  await shot(page, info, "teacher");
});
