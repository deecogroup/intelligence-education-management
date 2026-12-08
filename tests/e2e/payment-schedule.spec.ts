import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  auditEntriesOf,
  changeAgreedPrice,
  deleteScheduleFixture,
  insertScheduleFixture,
  instalmentsOf,
  SEED,
  seedUser,
  type ScheduleFixture,
} from "./db";
import { signIn } from "./sign-in";

// Payment schedule of an enrolment (issue #83) on the seeded fake center A, at 375 px and 1280 px
// (both projects run every test, AC7). Each test makes its own fake student and enrolment at
// branch 1 (removed afterwards with their audit entries), except the read-only AC3 check on the
// seeded enrolment whose first instalment is paid.
// - AC1: without a schedule the editor proposes one instalment of the whole price due on the start date.
// - AC2: amounts that do not add up are refused with the difference; a split that adds up saves.
// - AC3: a paid instalment cannot be removed nor lowered below what was paid.
// - AC4: after a price change the schedule is flagged until adjusted.
// - AC5: the enrolment page and the profile show due date, amount, paid and status; audit entry.
// - AC6: HR and teachers are refused; another branch's enrolment is a 404.
const A = SEED.A;
const [B1] = A.branches;
const COURSE = A.records.courses.find((c) => c.branchIds.includes(B1.id) && c.feeVnd > 0)!;
const PAID1 = A.records.enrolments.find((e) => e.id === A.records.payments.find((p) => p.branchId === B1.id)!.enrolmentId)!;
const PAY1 = A.records.payments.find((p) => p.enrolmentId === PAID1.id)!;
const FORBIDDEN_TEXT = "Bạn không có quyền xem trang này";
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const digits = (s: string) => s.replace(/\D/g, "");
const vnd = (n: number) => new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND", maximumFractionDigits: 0 }).format(n);
const dots = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ".");

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}

async function noOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

const fixtures: ScheduleFixture[] = [];
test.afterAll(async () => {
  for (const f of fixtures.splice(0)) await deleteScheduleFixture(A, f);
});

async function fixture(info: TestInfo, label: string, priceVnd: number, instalments?: { dueDate: string; amountVnd: number }[]) {
  const tag = `${label}${isDesktop(info) ? "D" : "P"}${Date.now().toString(36)}`;
  const f = await insertScheduleFixture(A, {
    code: `E2E-PS-${tag}`.slice(0, 40),
    fullName: `Học Viên Lịch Đóng ${tag} (mẫu)`,
    branchId: B1.id,
    courseId: COURSE.id,
    startDate: "2027-01-04",
    priceVnd,
    instalments,
  });
  fixtures.push(f);
  return f;
}

const schedulePath = (f: { studentId: string; enrolmentId: string }) => `/staff/students/${f.studentId}/enrolments/${f.enrolmentId}`;
const rows = (page: Page) => page.getByTestId("schedule-draft-row");

test("AC1, AC2, AC5: the branch manager splits the proposed instalment; a wrong total shows the difference", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "S", 6_000_000);
  const since = new Date(Date.now() - 1000);
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");

  // From the profile: no schedule yet, a link to the enrolment's schedule.
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${f.studentId}`));
  const payments = page.getByTestId("profile-payments");
  await expect(payments.getByRole("heading", { name: "Lịch đóng học phí" })).toBeVisible();
  await expect(payments).toContainText("Chưa có lịch đóng học phí.");
  await payments.getByTestId("profile-schedule-link").click();

  await expect(page.getByRole("heading", { level: 1, name: "Lịch đóng học phí" })).toBeVisible();
  expect(digits(await page.getByTestId("agreed-price").innerText())).toBe("6000000");
  // AC1: one instalment of the whole price, due on the start date.
  await expect(page.getByTestId("schedule-none")).toContainText("Đề xuất");
  await expect(rows(page)).toHaveCount(1);
  await expect(page.getByLabel("Hạn đóng")).toHaveValue("04/01/2027");
  await expect(page.getByLabel("Số tiền (đồng)")).toHaveValue("6.000.000");
  await expect(page.getByTestId("schedule-difference")).toHaveText("Đã khớp");
  await noOverflow(page);
  await shot(page, info, "payment-schedule-proposal");

  // AC2: split in two; the new row starts with what is left.
  await rows(page).nth(0).getByLabel("Số tiền (đồng)").fill("2.500.000");
  await expect(page.getByTestId("schedule-difference")).toHaveText(`Còn thiếu ${vnd(3_500_000)}`);
  await page.getByRole("button", { name: "Thêm đợt đóng" }).click();
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).nth(1).getByLabel("Số tiền (đồng)")).toHaveValue("3.500.000");
  await rows(page).nth(1).getByLabel("Hạn đóng").fill("04/02/2027");
  await rows(page).nth(1).getByLabel("Số tiền (đồng)").fill("3000000");
  await page.getByRole("button", { name: "Lưu lịch đóng học phí" }).click();
  const error = page.getByTestId("schedule-error");
  await expect(error).toContainText("không khớp học phí áp dụng");
  await expect(error).toContainText(`còn thiếu ${vnd(500_000)}`);
  await shot(page, info, "payment-schedule-mismatch-total");
  expect(await instalmentsOf(A, f.enrolmentId)).toEqual([]);

  // A date typed the wrong way round is refused on its row.
  await rows(page).nth(1).getByLabel("Hạn đóng").fill("31/02/2027");
  await rows(page).nth(1).getByLabel("Số tiền (đồng)").fill("3,500,000");
  await page.getByRole("button", { name: "Lưu lịch đóng học phí" }).click();
  await expect(rows(page).nth(1)).toContainText("Hạn đóng không hợp lệ");
  await rows(page).nth(1).getByLabel("Hạn đóng").fill("04/02/2027");
  await page.getByRole("button", { name: "Lưu lịch đóng học phí" }).click();
  await expect(page.getByText("Đã lưu lịch đóng học phí.")).toBeVisible();

  // AC5: the instalments with due date, amount, paid and status.
  const table = page.getByTestId("schedule-instalments");
  const shown = table.locator(isDesktop(info) ? "[data-testid=instalment-row]" : "[data-testid=instalment-card]");
  await expect(shown).toHaveCount(2);
  await expect(shown.nth(0)).toContainText("Đợt 1/2");
  await expect(shown.nth(0)).toContainText("04/01/2027");
  await expect(shown.nth(0)).toContainText(vnd(2_500_000));
  await expect(shown.nth(0)).toContainText(vnd(0));
  await expect(shown.nth(0)).toContainText("Chưa đóng");
  await expect(shown.nth(1)).toContainText("04/02/2027");
  await expect(shown.nth(1)).toContainText(vnd(3_500_000));
  expect(await instalmentsOf(A, f.enrolmentId)).toEqual([
    { due_date: "2027-01-04", amount_vnd: "2500000" },
    { due_date: "2027-02-04", amount_vnd: "3500000" },
  ]);
  const entries = (await auditEntriesOf(A, seedUser(A, "branch_manager").id, "payment_schedule.changed", since)).filter((e) => e.entity_id === f.enrolmentId);
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ entity_type: "enrolment", branch_id: B1.id, data: { instalmentCount: 2, added: 2, changed: 0, removed: 0, totalVnd: 6_000_000 } });
  await noOverflow(page);
  await shot(page, info, "payment-schedule-saved");

  // At most payments.max_instalments (default 6) rows.
  for (let i = 2; i < 6; i++) await page.getByRole("button", { name: "Thêm đợt đóng" }).click();
  await expect(rows(page)).toHaveCount(6);
  await expect(page.getByRole("button", { name: "Thêm đợt đóng" })).toBeDisabled();
  await expect(page.getByText("Tối đa 6 đợt đóng.")).toBeVisible();

  // AC5: the profile shows the same instalments.
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${f.studentId}`));
  const profileShown = page.getByTestId("profile-payments").locator(isDesktop(info) ? "[data-testid=instalment-row]" : "[data-testid=instalment-card]");
  await expect(profileShown).toHaveCount(2);
  await expect(profileShown.nth(1)).toContainText("04/02/2027");
  await expect(profileShown.nth(1)).toContainText(vnd(3_500_000));
  await expect(profileShown.nth(1)).toContainText("Chưa đóng");
  await noOverflow(page);
  await shot(page, info, "payment-schedule-profile");
});

test("AC4: after the agreed price changes the schedule is flagged until it is adjusted", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "M", 4_000_000, [
    { dueDate: "2027-01-04", amountVnd: 2_000_000 },
    { dueDate: "2027-02-04", amountVnd: 2_000_000 },
  ]);
  await changeAgreedPrice(A, f.enrolmentId, 3_600_000);
  await signIn(page, baseURL, CENTER_A.label, "accountant");

  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${f.studentId}`));
  await expect(page.getByTestId("profile-payments").getByTestId("schedule-mismatch")).toBeVisible();

  await page.goto(centerUrl(baseURL, CENTER_A.label, schedulePath(f)));
  const warning = page.getByTestId("schedule-mismatch");
  await expect(warning).toContainText("Lịch đóng học phí không khớp học phí áp dụng");
  await expect(warning).toContainText(vnd(3_600_000));
  await expect(warning).toContainText(vnd(4_000_000));
  await expect(page.getByText("Không khớp học phí áp dụng", { exact: true })).toBeVisible();
  await expect(page.getByTestId("schedule-difference")).toHaveText(`Thừa ${vnd(400_000)}`);
  await noOverflow(page);
  await shot(page, info, "payment-schedule-price-changed");

  await rows(page).nth(1).getByLabel("Số tiền (đồng)").fill(dots(1_600_000));
  await expect(page.getByTestId("schedule-difference")).toHaveText("Đã khớp");
  await page.getByRole("button", { name: "Lưu lịch đóng học phí" }).click();
  await expect(page.getByText("Đã lưu lịch đóng học phí.")).toBeVisible();
  await expect(page.getByTestId("schedule-mismatch")).toHaveCount(0);
  expect((await instalmentsOf(A, f.enrolmentId)).map((r) => r.amount_vnd)).toEqual(["2000000", "1600000"]);
});

test("AC3: a paid instalment can be neither removed nor lowered below what was paid", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(centerUrl(baseURL, CENTER_A.label, schedulePath({ studentId: PAID1.studentId, enrolmentId: PAID1.id })));
  await expect(page.getByRole("heading", { level: 1, name: "Lịch đóng học phí" })).toBeVisible();
  await expect(page.getByTestId("schedule-instalments").getByText("Đã đóng đủ").filter({ visible: true })).toHaveCount(1);
  const paid = rows(page).nth(0);
  const firstAmount = PAY1.instalments[0].amountVnd;
  await expect(paid).toContainText(`Đã đóng ${vnd(firstAmount)}`);
  await expect(paid.getByRole("button", { name: "Xóa đợt 1" })).toBeDisabled();
  await expect(rows(page).nth(1).getByRole("button", { name: "Xóa đợt 2" })).toBeEnabled();
  await paid.getByLabel("Số tiền (đồng)").fill(dots(firstAmount - 1000));
  await rows(page).nth(1).getByLabel("Số tiền (đồng)").fill(dots(PAY1.instalments[1].amountVnd + 1000));
  await page.getByRole("button", { name: "Lưu lịch đóng học phí" }).click();
  await expect(paid).toContainText("không được thấp hơn số đã đóng");
  await noOverflow(page);
});

test("AC6: HR and teachers are refused; sales of another branch get a 404", async ({ page, baseURL }, info) => {
  test.skip(!isDesktop(info), "permission checks run once (desktop project)");
  const target = centerUrl(baseURL, CENTER_A.label, schedulePath({ studentId: PAID1.studentId, enrolmentId: PAID1.id }));
  for (const role of ["hr", "teacher"]) {
    await page.context().clearCookies();
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(target);
    await expect(page.getByText(FORBIDDEN_TEXT)).toBeVisible();
    await expect(page.getByTestId("payment-schedule")).toHaveCount(0);
  }
  // Sales of center A work at branch 2 only: this branch-1 enrolment does not exist for them.
  await page.context().clearCookies();
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(target);
  await expect(page.getByText("Không tìm thấy trang")).toBeVisible();
  await expect(page.getByTestId("payment-schedule")).toHaveCount(0);
});
