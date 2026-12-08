import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { deleteClassesCoded, SEED } from "./db";
import { signIn } from "./sign-in";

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
test.afterAll(async () => {
  await deleteClassesCoded(SEED.A, created);
});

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
const codeFor = (info: TestInfo, who: string) => `E2E-${who}-${info.project.name}-${Date.now().toString(36)}`.slice(0, 30);

async function pick(page: Page, scope: ReturnType<Page["getByRole"]>, label: string, option: string) {
  await scope.getByRole("combobox", { name: label }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

test("a branch manager creates a class: room smaller than the maximum warns, overlapping slots are refused", async ({ page, baseURL }, info) => {
  const code = codeFor(info, "bm");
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
  await dialog.getByLabel("Ngày khai giảng").fill("2027-01-04");
  const slot1 = dialog.getByRole("group", { name: "Khung giờ 1" });
  await pick(page, slot1, "Thứ", "Thứ Hai");
  await slot1.getByLabel("Giờ bắt đầu").fill("18:00");
  await slot1.getByLabel("Giờ kết thúc").fill("19:30");
  await dialog.getByRole("button", { name: "Thêm khung giờ" }).click();
  const slot2 = dialog.getByRole("group", { name: "Khung giờ 2" });
  // A second slot on the same Monday that overlaps the first.
  await pick(page, slot2, "Thứ", "Thứ Hai");
  await slot2.getByLabel("Giờ bắt đầu").fill("19:00");
  await slot2.getByLabel("Giờ kết thúc").fill("20:00");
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

  // Move the second slot to Wednesday, same times as the first.
  await pick(page, slot2, "Thứ", "Thứ Tư");
  await slot2.getByLabel("Giờ bắt đầu").fill("18:00");
  await slot2.getByLabel("Giờ kết thúc").fill("19:30");
  await dialog.getByRole("button", { name: "Lưu" }).click();
  await expect(dialog).toBeHidden();

  const row = rowOf(page, info, code);
  await expect(row).toContainText("Lớp Kiểm Thử E2E");
  await expect(row).toContainText(starters.name);
  await expect(row).toContainText(T1.fullName);
  await expect(row).toContainText(room101.name);
  await expect(row).toContainText("T2, T4 18:00–19:30");
  await expect(row).toContainText("04/01/2027");
  await expect(row).toContainText("0/12");
  await expect(row).toContainText("Chờ mở lớp");
  await expect(page.getByText("₫")).toHaveCount(0);
  await shot(page, info, "list");

  // AC6: the user sets the class open.
  await row.getByRole("button", { name: `Sửa lớp học ${code}` }).click();
  // #38: sessions were generated on save; 24 Mondays and Wednesdays from 04/01/2027.
  await expect(dialog.getByText("24/03/2027")).toBeVisible();
  await pick(page, dialog, "Trạng thái", "Đã mở lớp");
  await dialog.getByRole("button", { name: "Lưu" }).click();
  await expect(dialog).toBeHidden();
  await expect(row).toContainText("Đã mở lớp");
});

test("sales create a class at their branch", async ({ page, baseURL }, info) => {
  const code = codeFor(info, "sales");
  created.push(code);
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/classes"));
  await page.getByRole("button", { name: "Thêm lớp học" }).first().click();
  const dialog = page.getByRole("dialog");
  await pick(page, dialog, "Khóa học", monthly.name);
  await dialog.getByLabel("Mã lớp").fill(code);
  await dialog.getByLabel("Tên lớp").fill("Lớp Luyện Thi E2E");
  await dialog.getByLabel("Ngày khai giảng").fill("2027-01-09");
  const slot1 = dialog.getByRole("group", { name: "Khung giờ 1" });
  await pick(page, slot1, "Thứ", "Thứ Bảy");
  await slot1.getByLabel("Giờ bắt đầu").fill("08:00");
  await slot1.getByLabel("Giờ kết thúc").fill("10:00");
  await pick(page, dialog, "Giáo viên", T3.fullName);
  await pick(page, dialog, "Phòng học", `${room201.name} (12 chỗ)`);
  await dialog.getByLabel("Sĩ số tối đa").fill("10");
  await expect(dialog.getByTestId("class-over-room")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Lưu" }).click();
  await expect(dialog).toBeHidden();
  await expect(rowOf(page, info, code)).toContainText("T7 08:00–10:00");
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
