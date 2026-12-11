import { expect, test } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { deleteCoursesNamed, SEED } from "./db";
import { signIn } from "./sign-in";

// Course catalogue (issue #29) on the seeded fake center A: the owner adds a course with a
// list price; a teacher sees course names without any price; a branch manager adds a course
// at their branch and is told only the owner sets prices.
const seedCourse = SEED.A.records.courses[0];
const OWNER_PREFIX = "Khóa Kiểm Thử ";
const MANAGER_PREFIX = "Khóa Chi Nhánh ";

// Courses this worker created, removed afterwards (only its own: workers run in parallel).
const created: string[] = [];
test.afterAll(async () => {
  await deleteCoursesNamed(SEED.A, created);
});

test("the owner adds a course with a list price and edits it", async ({ page, baseURL }, testInfo) => {
  const name = `${OWNER_PREFIX}${testInfo.project.name} ${Date.now().toString(36)}`;
  created.push(name);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/courses"));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Khóa học");
  await page.getByRole("button", { name: "Thêm khóa học" }).first().click();

  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Tên khóa học").fill(name);
  await dialog.getByLabel("Số buổi").fill("24");
  await dialog.getByLabel("Học phí niêm yết (₫)").fill("4.500.000");
  await dialog.getByRole("checkbox", { name: SEED.A.branches[0].name }).check();
  await dialog.getByRole("button", { name: "Lưu" }).click();
  await expect(dialog).toBeHidden();

  const desktop = testInfo.project.name === "desktop";
  const row = desktop ? page.locator(`[data-course="${name}"]`) : page.locator(`[data-course-card="${name}"]`);
  await expect(row).toContainText("Theo buổi · 24 buổi");
  await expect(row).toContainText(/4\.500\.000\s₫/);

  await row.getByRole("button", { name: `Sửa khóa học ${name}` }).click();
  await dialog.getByLabel("Học phí niêm yết (₫)").fill("5000000");
  await dialog.getByRole("button", { name: "Lưu" }).click();
  await expect(dialog).toBeHidden();
  await expect(row).toContainText(/5\.000\.000\s₫/);
});

test("a teacher sees course names but no list prices", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "teacher");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/courses"));
  await expect(page.getByText(seedCourse.name).filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText("Học phí niêm yết")).toHaveCount(0);
  await expect(page.getByText("₫")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Thêm khóa học" })).toHaveCount(0);
});

test("a branch manager adds a course at their branch; only the owner sets the price", async ({ page, baseURL }, testInfo) => {
  const name = `${MANAGER_PREFIX}${testInfo.project.name} ${Date.now().toString(36)}`;
  created.push(name);
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/courses"));
  await page.getByRole("button", { name: "Thêm khóa học" }).first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Chỉ chủ trung tâm đặt học phí niêm yết.", { exact: false })).toBeVisible();
  await expect(dialog.getByLabel("Học phí niêm yết (₫)")).toHaveCount(0);
  await dialog.getByLabel("Tên khóa học").fill(name);
  await dialog.getByLabel("Số buổi").fill("12");
  await dialog.getByRole("button", { name: "Lưu" }).click();
  await expect(dialog).toBeHidden();
  const desktop = testInfo.project.name === "desktop";
  const row = desktop ? page.locator(`[data-course="${name}"]`) : page.locator(`[data-course-card="${name}"]`);
  await expect(row).toContainText("Chưa có");
});
