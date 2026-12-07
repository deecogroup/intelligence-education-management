import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { deleteHolidays, deleteRoomsNamed, SEED } from "./db";
import { signIn } from "./sign-in";

// Rooms and holiday calendar (issue #35) on the seeded fake center A, at phone and desktop
// widths: the owner adds, edits, deactivates and deletes a room and cannot delete a room used
// by a class; a branch manager adds a closure for their branch (not center-wide) and sees that
// sessions are not moved; the owner adds suggested public holidays after confirming; sales
// only read. Each project uses its own names and years, so the two runs never meet.
const NOT_MOVED = "Các buổi học đã xếp chưa được tự động dời theo lịch nghỉ.";
const [branch1, branch2] = SEED.A.branches;
const usedRoom = SEED.A.records.schedule.rooms[0];

const desktop = (info: TestInfo) => info.project.name === "desktop";
/** The row (desktop table) or card (phone list) of an item. */
const item = (page: Page, info: TestInfo, kind: "room" | "holiday", name: string) =>
  page.locator(desktop(info) ? `[data-${kind}="${name}"]` : `[data-${kind}-card="${name}"]`);
/** Years of this project only (phone and desktop run in parallel). */
const years = (info: TestInfo) => (desktop(info) ? { closure: 2080, suggest: 2090 } : { closure: 2081, suggest: 2091 });

const createdRooms: string[] = [];
const createdHolidays: string[] = [];
test.beforeAll(async ({}, info) => {
  await deleteHolidays(SEED.A, { years: [years(info).closure, years(info).suggest] });
});
test.afterAll(async ({}, info) => {
  await deleteRoomsNamed(SEED.A, createdRooms);
  await deleteHolidays(SEED.A, { names: createdHolidays, years: [years(info).closure, years(info).suggest] });
});

test("the owner adds, edits, deactivates and deletes a room; a room used by a class cannot be deleted", async ({ page, baseURL }, info) => {
  const name = `Phòng Kiểm Thử ${info.project.name} ${Date.now().toString(36)}`;
  createdRooms.push(name);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/rooms"));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Phòng học");

  await page.getByRole("button", { name: "Thêm phòng học" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("combobox", { name: "Chi nhánh" }).click();
  await page.getByRole("option", { name: branch2.name }).click();
  await dialog.getByLabel("Tên phòng").fill(name);
  await dialog.getByLabel("Sức chứa phòng").fill("0");
  await dialog.getByRole("button", { name: "Lưu" }).click();
  await expect(dialog.getByText("Sức chứa phòng phải là số nguyên lớn hơn 0")).toBeVisible();
  await dialog.getByLabel("Sức chứa phòng").fill("14");
  await dialog.getByLabel("Thiết bị").fill("Máy chiếu");
  await dialog.getByRole("button", { name: "Lưu" }).click();
  await expect(dialog).toBeHidden();

  const row = item(page, info, "room", name);
  await expect(row).toContainText("14 chỗ");
  await expect(row).toContainText("Máy chiếu");
  await expect(row).toContainText(branch2.name);
  await expect(row).toContainText("Hoạt động");

  // Edit and deactivate.
  await row.getByRole("button", { name: `Sửa phòng học ${name}` }).click();
  await dialog.getByLabel("Sức chứa phòng").fill("16");
  await dialog.getByRole("combobox", { name: "Trạng thái" }).click();
  await page.getByRole("option", { name: "Ngừng sử dụng" }).click();
  await dialog.getByRole("button", { name: "Lưu" }).click();
  await expect(dialog).toBeHidden();
  await expect(row).toContainText("16 chỗ");
  await expect(row).toContainText("Ngừng sử dụng");

  // Delete the unused room after confirming.
  await row.getByRole("button", { name: `Xóa phòng học ${name}` }).click();
  await expect(dialog.getByRole("heading", { name: `Xóa phòng ${name}?` })).toBeVisible();
  await dialog.getByRole("button", { name: "Xóa phòng" }).click();
  await expect(dialog).toBeHidden();
  await expect(row).toHaveCount(0);

  // A room used by a class: the dialog explains it cannot be deleted and offers no delete.
  const used = item(page, info, "room", usedRoom.name);
  await expect(used).toContainText("Đang xếp lớp");
  await used.getByRole("button", { name: `Xóa phòng học ${usedRoom.name}` }).click();
  await expect(dialog.getByText("có thể chuyển sang “Ngừng sử dụng” nhưng không xóa được")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Xóa phòng" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Đóng" }).first().click();
  await expect(dialog).toBeHidden();
});

test("a branch manager adds a closure for their own branch only and is told sessions are not moved", async ({ page, baseURL }, info) => {
  const year = years(info).closure;
  const name = `Nghỉ Kiểm Thử ${info.project.name} ${Date.now().toString(36)}`;
  createdHolidays.push(name);
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/holidays?year=${year}`));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Lịch nghỉ");
  await expect(page.getByText(NOT_MOVED).first()).toBeVisible();
  await expect(page.getByText(`Chưa có ngày nghỉ nào trong năm ${year}`)).toBeVisible();
  // Suggested public holidays are center-wide: the owner's.
  await expect(page.getByRole("button", { name: "Thêm ngày lễ" })).toHaveCount(0);

  await page.getByRole("button", { name: "Thêm ngày nghỉ" }).first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Ngày nghỉ toàn trung tâm do chủ trung tâm thêm.")).toBeVisible();
  await dialog.getByRole("combobox", { name: "Áp dụng cho" }).click();
  await expect(page.getByRole("option")).toHaveText([branch1.name]);
  await page.keyboard.press("Escape");
  await dialog.getByLabel("Tên ngày nghỉ").fill(name);
  await dialog.getByLabel("Từ ngày").fill(`${year}-03-12`);
  await dialog.getByLabel("Đến ngày").fill(`${year}-03-10`);
  await dialog.getByRole("button", { name: "Lưu" }).click();
  await expect(dialog.getByText("Ngày kết thúc phải bằng hoặc sau ngày bắt đầu.")).toBeVisible();
  await dialog.getByLabel("Đến ngày").fill(`${year}-03-14`);
  await dialog.getByRole("button", { name: "Lưu" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator("[data-sonner-toast]").getByText(NOT_MOVED)).toBeVisible();

  const row = item(page, info, "holiday", name);
  await expect(row).toContainText(`12/03 – 14/03/${year}`);
  await expect(row).toContainText("3 ngày");
  await expect(row).toContainText(branch1.name);

  await row.getByRole("button", { name: `Xóa ngày nghỉ ${name}` }).click();
  await dialog.getByRole("button", { name: "Xóa ngày nghỉ" }).click();
  await expect(dialog).toBeHidden();
  await expect(row).toHaveCount(0);
});

test("the owner adds suggested public holidays only after confirming; lunar holidays are not offered", async ({ page, baseURL }, info) => {
  const year = years(info).suggest;
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/holidays?year=${year}`));
  await page.getByRole("button", { name: "Thêm ngày lễ" }).first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: `Thêm ngày lễ năm ${year}` })).toBeVisible();
  await expect(dialog.getByText("Tết Nguyên đán, Giỗ Tổ Hùng Vương (âm lịch)")).toBeVisible();
  await expect(dialog.getByRole("checkbox")).toHaveCount(6);
  // Closing without confirming adds nothing.
  await dialog.getByRole("button", { name: "Hủy" }).click();
  await expect(page.getByText(`Chưa có ngày nghỉ nào trong năm ${year}`)).toBeVisible();

  await page.getByRole("button", { name: "Thêm ngày lễ" }).first().click();
  await dialog.getByRole("checkbox", { name: /Nghỉ liền kề Quốc khánh \(3\/9\)/ }).check();
  await dialog.getByRole("button", { name: "Thêm ngày lễ đã chọn" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Đã thêm 5 ngày lễ.")).toBeVisible();
  await expect(item(page, info, "holiday", "Tết Dương lịch")).toContainText(`01/01/${year}`);
  await expect(item(page, info, "holiday", "Quốc khánh (2/9)")).toContainText("Toàn trung tâm");
  await expect(item(page, info, "holiday", "Nghỉ liền kề Quốc khánh (3/9)")).toBeVisible();
  await expect(item(page, info, "holiday", "Nghỉ liền kề Quốc khánh (1/9)")).toHaveCount(0);

  // Added ones show as already in the calendar.
  await page.getByRole("button", { name: "Thêm ngày lễ" }).first().click();
  await expect(dialog.locator('[data-suggestion="new_year"]')).toContainText("Đã có");
  await expect(dialog.locator('[data-suggestion="national_day_before"]').getByRole("checkbox")).toBeEnabled();
});

test("sales read rooms and closures of their branch without any way to change them", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/rooms"));
  const branch2Room = SEED.A.records.schedule.rooms.find((r) => r.branchId === branch2.id)!;
  await expect(page.getByText(branch2Room.name).filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText(usedRoom.name)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Thêm phòng học|Sửa|Xóa/ })).toHaveCount(0);

  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/holidays?year=2026"));
  const b2Closure = SEED.A.records.schedule.holidays.find((h) => h.branchId === branch2.id)!;
  await expect(page.getByText(b2Closure.name).filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: /Thêm ngày nghỉ|Thêm ngày lễ|Sửa|Xóa/ })).toHaveCount(0);
});
