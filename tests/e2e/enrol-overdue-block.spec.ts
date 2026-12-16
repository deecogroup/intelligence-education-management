import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { auditEntriesOfEntity, deleteEnrolmentsOf, deleteScheduleFixture, insertScheduleFixture, SEED, seedUser, type ScheduleFixture } from "./db";
import { signIn } from "./sign-in";
import { isoToDmy } from "./date-fields";

// Issue #120: a student with overdue tuition cannot be enrolled by sales; the owner or a branch
// manager goes ahead with a reason (audited), at 375 px and 1280 px. Fake student with one
// instalment of 3.000.000 due in 2026-10 (long past); removed after each test.
const A = SEED.A;
const NEW_START = "2026-12-15";
const isDesktop = (info: TestInfo) => info.project.name === "desktop";

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

let fixture: ScheduleFixture | undefined;
test.afterEach(async () => {
  if (!fixture) return;
  await deleteEnrolmentsOf(A, fixture.studentId, NEW_START);
  await deleteScheduleFixture(A, fixture);
  fixture = undefined;
});

async function overdueStudent(info: TestInfo, role: "sales" | "branch_manager") {
  const branchId = seedUser(A, role).branchIds[0];
  const course = A.records.courses.find((c) => c.branchIds.includes(branchId) && c.feeVnd > 0)!;
  const tag = `${isDesktop(info) ? "D" : "P"}${Date.now().toString(36)}`;
  fixture = await insertScheduleFixture(A, {
    code: `E2E-EB-${tag}`.slice(0, 40),
    fullName: `Học Viên Chặn Ghi Danh ${tag} (mẫu)`,
    branchId,
    courseId: course.id,
    startDate: "2026-09-01",
    priceVnd: 3_000_000,
    instalments: [{ dueDate: "2026-10-01", amountVnd: 3_000_000 }],
  });
  // Another course than the one they already study, so no duplicate warning gets in the way.
  const other = A.records.courses.find((c) => c.branchIds.includes(branchId) && c.id !== course.id && c.feeVnd > 0) ?? course;
  return { f: fixture, courseId: other.id };
}
const enrolUrl = (baseURL: string | undefined, studentId: string) => centerUrl(baseURL, CENTER_A.label, `/staff/students/${studentId}/enrol`);

test("sales sees the overdue amount up front and cannot save (AC1)", async ({ page, baseURL }, info) => {
  const { f, courseId } = await overdueStudent(info, "sales");
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(enrolUrl(baseURL, f.studentId));
  const box = page.getByTestId("enrol-overdue");
  await expect(box).toBeVisible();
  await expect(box).toContainText("Học viên đang có học phí quá hạn");
  await expect(page.getByTestId("enrol-overdue-detail")).toContainText("1 khóa ghi danh");
  await expect(page.getByTestId("enrol-overdue-detail")).toContainText("01/10/2026");
  expect((await page.getByTestId("enrol-overdue-detail").innerText()).replace(/\D/g, "")).toContain("3000000");
  await page.getByLabel("Khóa học").selectOption(courseId);
  await expect(page.getByRole("button", { name: "Lưu ghi danh" })).toBeDisabled();
  await noOverflow(page);
  await shot(page, info, "enrol-overdue-sales");
});

test("a branch manager goes ahead with a reason; the override is audited (AC2)", async ({ page, baseURL }, info) => {
  const { f, courseId } = await overdueStudent(info, "branch_manager");
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(enrolUrl(baseURL, f.studentId));
  await expect(page.getByTestId("enrol-overdue")).toBeVisible();
  await page.getByLabel("Khóa học").selectOption(courseId);
  await page.getByLabel("Ngày bắt đầu").fill(isoToDmy(NEW_START));
  await page.getByRole("button", { name: "Cho phép ghi danh" }).click();
  const dialog = page.getByTestId("enrol-overdue-dialog");
  await expect(dialog).toBeVisible();
  await noOverflow(page);
  await shot(page, info, "enrol-overdue-dialog");
  // The reason is required.
  await dialog.getByRole("button", { name: "Cho phép và lưu ghi danh" }).click();
  await expect(dialog.getByText("Vui lòng chọn lý do.")).toBeVisible();
  await dialog.getByLabel("Lý do cho phép").selectOption("payment_promised");
  await dialog.getByRole("button", { name: "Cho phép và lưu ghi danh" }).click();
  await expect(page.getByRole("heading", { level: 1, name: /Học Viên Chặn Ghi Danh/ })).toBeVisible();
  const entries = await auditEntriesOfEntity(A, "enrolment.overdue_override", f.studentId);
  expect(entries).toHaveLength(1);
  expect(entries[0].data).toMatchObject({ courseId, reasonCode: "payment_promised", overdueCount: 1, overdueSince: "2026-10-01", overdueVnd: 3_000_000 });
});
