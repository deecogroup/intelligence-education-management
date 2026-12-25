import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { deleteTeachersNamed, insertTeacher, SEED } from "./db";
import { signIn } from "./sign-in";

// Teacher profiles (issue #36) on the seeded fake center A, at 375 and 1280 px: the owner adds
// a teacher at two branches and deactivates them; the manager of branch 1 sees a teacher whose
// home is branch 2 read-only; sales are refused. No pay data on the screen (AC7).
const [B1, B2] = SEED.A.branches;
const [T1] = SEED.A.records.schedule.teachers;
const FORBIDDEN_TEXT = "Bạn không có quyền xem trang này";

const created: string[] = [];
test.afterAll(async () => {
  await deleteTeachersNamed(SEED.A, created);
});

/** Optional screenshots for the PR (SHOTS_DIR=/tmp/shots/36). */
async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const width = info.project.name === "phone" ? 375 : 1280;
  await page.screenshot({ path: `${dir}/${name}-${width}.png`, fullPage: true });
}

const rowOf = (page: Page, info: TestInfo, name: string) =>
  info.project.name === "desktop" ? page.locator(`[data-teacher="${name}"]`) : page.locator(`[data-teacher-card="${name}"]`);

test("the owner adds a teacher at two branches, then deactivates them", async ({ page, baseURL }, info) => {
  const name = `Giáo Viên Kiểm Thử ${info.project.name} ${Date.now().toString(36)}`;
  created.push(name);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/teachers"));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Giáo viên");
  await expect(rowOf(page, info, T1.fullName)).toBeVisible();
  await shot(page, info, "list");

  await page.getByRole("button", { name: "Thêm giáo viên" }).first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Điền thông tin giáo viên. Các mục ghi “không bắt buộc” có thể để trống.");
  await dialog.getByLabel("Họ và tên").fill(name);
  await dialog.getByLabel("Tên hiển thị với phụ huynh").fill("Cô Kiểm Thử");
  await dialog.getByLabel("Chi nhánh chính").click();
  await page.getByRole("option", { name: B1.name }).click();
  await dialog.getByRole("checkbox", { name: B2.name }).check();
  await dialog.getByLabel("Trình độ").fill("Starters, B1");
  await dialog.getByLabel("Hình thức làm việc").click();
  await page.getByRole("option", { name: "Bán thời gian" }).click();
  // Linking a login is optional; the seed teacher's login is already linked, so not offered.
  await expect(dialog.getByLabel("Người dùng liên kết")).toContainText("Chưa liên kết");
  await shot(page, info, "form");
  await dialog.getByRole("button", { name: "Lưu" }).click();
  await expect(dialog).toBeHidden();

  const row = rowOf(page, info, name);
  await expect(row).toContainText(`${B1.name}, ${B2.name}`);
  await expect(row).toContainText("Starters, B1");
  await expect(row).toContainText("Bán thời gian");
  await expect(row).toContainText("Tên hiển thị: Cô Kiểm Thử");
  await expect(row).toContainText("Đang dạy");

  await row.getByRole("button", { name: `Sửa hồ sơ giáo viên ${name}` }).click();
  await dialog.getByLabel("Trạng thái").click();
  await page.getByRole("option", { name: "Ngừng dạy" }).click();
  await dialog.getByRole("button", { name: "Lưu" }).click();
  await expect(dialog).toBeHidden();
  await expect(row).toContainText("Ngừng dạy");
  // AC7: no pay rate or pay figure anywhere on the screen.
  // Scoped to the main content: the staff menu legitimately has a "Lương và hoa hồng" report link.
  const main = page.getByRole("main");
  await expect(main.getByText("₫")).toHaveCount(0);
  await expect(main.getByText(/Lương/)).toHaveCount(0);
  // The owner may open the pay-rates screen from a link, but no rate figure is shown on the list.
  const payLinks = page.getByRole("main").getByRole("link", { name: /đơn giá dạy/i });
  await expect(payLinks.first()).toHaveAttribute("href", /\/staff\/teachers\/[^/]+\/pay-rates$/);
});

test("a branch manager sees a teacher of another home branch read-only", async ({ page, baseURL }, info) => {
  const name = `Giáo Viên Chi Nhánh Hai ${info.project.name} ${Date.now().toString(36)}`;
  created.push(name);
  await insertTeacher(SEED.A, { fullName: name, homeBranchId: B2.id, branchIds: [B1.id] });
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/teachers"));
  const other = rowOf(page, info, name);
  await expect(other).toBeVisible();
  await expect(other).toContainText("Chi nhánh khác");
  await expect(other.getByRole("button", { name: /Sửa/ })).toHaveCount(0);
  await expect(other).toContainText("Chỉ chi nhánh chính của giáo viên sửa được hồ sơ này.");
  // A teacher whose home is branch 1 (the manager's) can be edited.
  const editT1 = rowOf(page, info, T1.fullName).getByRole("button", { name: `Sửa hồ sơ giáo viên ${T1.fullName}` });
  await expect(editT1).toBeVisible();
  // Phone: tap targets of at least 44 px.
  if (info.project.name === "phone") expect((await editT1.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await shot(page, info, "read-only");
});

test("sales are refused the teachers screen", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/teachers"));
  await expect(page.getByText(FORBIDDEN_TEXT)).toBeVisible();
  await expect(page.getByText(T1.fullName)).toHaveCount(0);
  await shot(page, info, "forbidden");
});
