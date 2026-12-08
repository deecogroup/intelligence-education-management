import { expect, test } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { auditEntriesOf, SEED, seedUser } from "./db";
import { signIn } from "./sign-in";

// Issue #34: sales enrols a student in a course from the profile, at 375 px and 1280 px. The
// student is made here (fresh fake phone), so seed records stay as other specs expect them.
const A = SEED.A;
const COURSE = A.records.courses.find((c) => c.branchIds.length === 2)!;
const freshPhone = () => `0100${String(800000 + Math.floor(Math.random() * 99999)).padStart(6, "0")}`;
const digits = (s: string) => s.replace(/\D/g, "");

test("sales enrols a new lead at the course fee; a second enrolment in the same course is warned", async ({ page, baseURL }) => {
  const since = new Date(Date.now() - 1000);
  await signIn(page, baseURL, CENTER_A.label, "sales");
  const name = `Học Viên Ghi Danh ${Date.now() % 100000} (Mẫu)`;
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/new"));
  await page.getByLabel("Họ tên học viên").fill(name);
  await page.getByLabel("Số điện thoại phụ huynh").fill(freshPhone());
  await page.getByLabel("Họ tên phụ huynh").fill("Phụ Huynh Ghi Danh (Mẫu)");
  await page.getByRole("button", { name: "Lưu" }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  await expect(page.getByTestId("profile-enrolments")).toContainText("Chưa");

  await page.locator("main").getByRole("link", { name: "Ghi danh", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Ghi danh khóa học" })).toBeVisible();
  await page.getByLabel("Khóa học").selectOption(COURSE.id);
  await expect(page.getByTestId("enrol-summary")).toContainText(`${COURSE.sessionCount} buổi`);
  expect(digits(await page.getByTestId("enrol-list-price").innerText())).toBe(String(COURSE.feeVnd));
  expect(digits(await page.getByTestId("enrol-agreed-price").innerText())).toBe(String(COURSE.feeVnd));
  // Sales cannot type another price (defaults row 21); the salesperson defaults to them.
  await expect(page.getByLabel("Học phí áp dụng")).toHaveCount(0);
  await expect(page.getByLabel("Tư vấn viên ghi nhận")).toHaveValue(seedUser(A, "sales").id);
  await page.getByRole("button", { name: "Lưu ghi danh" }).click();

  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  await expect(page.getByText("Đang học").first()).toBeVisible();
  await expect(page.getByTestId("profile-enrolments")).toContainText(COURSE.name);
  const entries = await auditEntriesOf(A, seedUser(A, "sales").id, "enrolment.created", since);
  expect(entries.length).toBeGreaterThanOrEqual(1);

  // AC5: the same course again is warned first, then saved on confirmation.
  await page.locator("main").getByRole("link", { name: "Ghi danh", exact: true }).click();
  await page.getByLabel("Khóa học").selectOption(COURSE.id);
  await expect(page.getByTestId("enrol-duplicate")).toBeVisible();
  await page.getByRole("button", { name: "Lưu ghi danh" }).click();
  await expect(page.getByRole("button", { name: "Vẫn ghi danh thêm" })).toBeVisible();
  await page.getByRole("button", { name: "Vẫn ghi danh thêm" }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  await expect(page.getByTestId("profile-enrolments").getByText(COURSE.name).filter({ visible: true })).toHaveCount(2);
});

test("the accountant sees no enrol button and is refused on the enrol page", async ({ page, baseURL }) => {
  const student = A.records.students.find((s) => s.branchId === A.branches[0].id)!;
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${student.id}`));
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.locator("main").getByRole("link", { name: "Ghi danh", exact: true })).toHaveCount(0);
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${student.id}/enrol`));
  await expect(page.getByText("Bạn không có quyền", { exact: false })).toBeVisible();
});
