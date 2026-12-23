import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  auditEntriesOf,
  deletePaymentFixture,
  insertScheduleFixture,
  makePaymentOlder,
  paymentsOf,
  receiptOfEnrolment,
  recordPaymentFixture,
  SEED,
  seedUser,
  type ScheduleFixture,
} from "./db";
import { signIn } from "./sign-in";
import { contentLoaded } from "./loaded";

// Void or correct a payment with a reason (issue #86) on the seeded fake center A, at 375 px and
// 1280 px (both projects run the visible tests). Each test makes its own fake student, enrolment
// and payments (removed afterwards with receipts and audit entries).
// - AC1: void with a required reason; the payment stays, struck through, the reason shows on tap
//   (and as a tooltip on hover); the balance no longer counts it; payment.voided is audited.
// - AC2: correct = void plus a new payment with a new receipt, linked both ways; an amount above
//   the balance asks for confirmation.
// - AC4: sales may void or correct only their own payment of today; the dialog explains a refusal.
// - AC5: HR and teachers see no payment list and no buttons.
const A = SEED.A;
const [B1, B2] = A.branches;
const courseAt = (branchId: string) => A.records.courses.find((c) => c.branchIds.includes(branchId) && c.feeVnd > 0)!;
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const vnd = (n: number) => new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND", maximumFractionDigits: 0 }).format(n);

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
  for (const f of fixtures.splice(0)) await deletePaymentFixture(A, f);
});

async function fixture(info: TestInfo, label: string, o: { branchId?: string; priceVnd?: number } = {}) {
  const branchId = o.branchId ?? B1.id;
  const tag = `${label}${isDesktop(info) ? "D" : "P"}${Date.now().toString(36)}`;
  const f = await insertScheduleFixture(A, {
    code: `E2E-PV-${tag}`.slice(0, 40),
    fullName: `Học Viên Hủy Thanh Toán ${tag} (mẫu)`,
    branchId,
    courseId: courseAt(branchId).id,
    startDate: "2027-01-04",
    priceVnd: o.priceVnd ?? 6_000_000,
  });
  fixtures.push(f);
  return f;
}

const enrolmentUrl = (baseURL: string | undefined, f: ScheduleFixture) => centerUrl(baseURL, CENTER_A.label, `/staff/students/${f.studentId}/enrolments/${f.enrolmentId}`);
const items = (page: Page) => page.getByTestId("payment-list").getByTestId("payment-item");

test("AC1, AC6: the accountant voids a payment with a reason; it stays struck through and the reason shows on tap", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "V");
  const receipt = await recordPaymentFixture(A, f.enrolmentId, { amountVnd: 1_500_000 });
  const since = new Date(Date.now() - 1000);
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(enrolmentUrl(baseURL, f));
  const tuition = page.getByTestId("enrolment-tuition");
  await expect(tuition.getByTestId("tuition-paid")).toHaveText(vnd(1_500_000));
  await expect(items(page)).toHaveCount(1);
  const item = items(page).first();
  await expect(item.getByTestId("payment-amount")).toHaveText(vnd(1_500_000));
  await expect(item).toContainText("Tiền mặt");
  await expect(item).toContainText(`Người ghi nhận: ${seedUser(A, "owner").fullName}`);
  await expect(item.getByTestId("payment-receipt-link")).toHaveAttribute("href", `/staff/receipts/${receipt.id}`);
  await expect(item.getByTestId("payment-reason-toggle")).toHaveCount(0);
  await shot(page, info, "payment-list");

  await item.getByTestId("void-payment").click();
  const dialog = page.getByTestId("void-payment-dialog");
  await expect(dialog.getByRole("heading", { name: "Hủy thanh toán" })).toBeVisible();
  // The reason is required.
  await dialog.getByTestId("void-payment-confirm").click();
  await expect(dialog).toContainText("Vui lòng nhập thông tin này.");
  await dialog.getByLabel("Lý do hủy").fill("Nhập nhầm số tiền, chuyển khoản chưa về");
  await noOverflow(page);
  await shot(page, info, "void-payment-dialog");
  await dialog.getByTestId("void-payment-confirm").click();
  await expect(dialog.getByTestId("void-payment-done")).toBeVisible();
  await dialog.getByRole("button", { name: "Đóng", exact: true }).first().click();
  await expect(dialog).toHaveCount(0);

  // The row stays, struck through; the amount no longer counts.
  await expect(items(page)).toHaveCount(1);
  const voided = items(page).first();
  await expect(voided).toHaveAttribute("data-voided", "true");
  await expect(voided.getByTestId("payment-amount")).toHaveCSS("text-decoration-line", "line-through");
  await expect(voided).toContainText("Đã hủy");
  await expect(tuition.getByTestId("tuition-paid")).toHaveText(vnd(0));
  await expect(voided.getByTestId("void-payment")).toHaveCount(0);
  // AC6: the reason is behind a button (tap or keyboard), and also a tooltip on hover.
  const toggle = voided.getByTestId("payment-reason-toggle");
  await expect(toggle).toHaveAttribute("title", "Nhập nhầm số tiền, chuyển khoản chưa về");
  await expect(voided.getByTestId("payment-void-reason")).toHaveCount(0);
  await toggle.click();
  await expect(voided.getByTestId("payment-void-reason")).toHaveText("Lý do hủy: Nhập nhầm số tiền, chuyển khoản chưa về");
  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await noOverflow(page);
  await shot(page, info, "payment-list-voided");

  // The profile shows the same list.
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${f.studentId}`));
  await expect(page.getByTestId("profile-payment-list").getByTestId("payment-item")).toHaveCount(1);
  await expect(page.getByTestId("profile-payment-list").getByTestId("payment-amount")).toHaveCSS("text-decoration-line", "line-through");
  await noOverflow(page);

  const stored = await paymentsOf(A, f.enrolmentId);
  expect(stored.map((p) => p.voided)).toEqual([true]);
  const entries = (await auditEntriesOf(A, seedUser(A, "accountant").id, "payment.voided", since)).filter((e) => e.entity_id === stored[0].id);
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ entity_type: "payment", branch_id: B1.id, data: { enrolmentId: f.enrolmentId, amountVnd: 1_500_000 } });
  expect(JSON.stringify(entries[0].data)).not.toContain("Nhập nhầm");
});

test("AC2: correcting a payment records a new one with a new receipt, linked both ways", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "C");
  const old = await recordPaymentFixture(A, f.enrolmentId, { amountVnd: 1_500_000 });
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(enrolmentUrl(baseURL, f));
  await items(page).first().getByTestId("correct-payment").click();
  const dialog = page.getByTestId("correct-payment-dialog");
  // Pre-filled with the original's values.
  await expect(dialog.getByLabel("Số tiền (đồng)")).toHaveValue("1500000");
  await expect(dialog.getByLabel("Hình thức thanh toán")).toContainText("Tiền mặt");
  // Nothing changed: refused before it is sent; the reason is required.
  await dialog.getByTestId("correct-payment-save").click();
  await expect(dialog).toContainText("Vui lòng nhập thông tin này.");
  await dialog.getByLabel("Lý do sửa").fill("Nhập sai số tiền");
  await dialog.getByTestId("correct-payment-save").click();
  await expect(dialog.getByTestId("correct-payment-error")).toContainText("Chưa có thay đổi nào");
  await dialog.getByLabel("Số tiền (đồng)").fill("1.200.000");
  await dialog.getByLabel("Hình thức thanh toán").click();
  await page.getByRole("option", { name: "Chuyển khoản" }).click();
  await noOverflow(page);
  await shot(page, info, "correct-payment-dialog");
  await dialog.getByTestId("correct-payment-save").click();

  const done = dialog.getByTestId("correct-payment-done");
  await expect(done.getByTestId("receipt-number")).toHaveText(/^Phiếu thu mới số CS1-\d{4}-\d{5,}$/);
  await expect(done.getByTestId("balance-after")).toHaveText(`Còn phải đóng: ${vnd(4_800_000)}`);
  const newNumber = ((await done.getByTestId("receipt-number").textContent()) ?? "").replace("Phiếu thu mới số ", "");
  expect(newNumber).not.toBe(old.number);
  await shot(page, info, "correct-payment-done");
  await dialog.getByRole("button", { name: "Đóng", exact: true }).first().click();
  await expect(dialog).toHaveCount(0);

  // Both payments are listed, linked to each other.
  await expect(items(page)).toHaveCount(2);
  const original = page.locator("[data-testid=payment-item][data-voided=true]");
  const replacement = page.locator("[data-testid=payment-item][data-voided=false]");
  await expect(original.getByTestId("payment-amount")).toHaveText(vnd(1_500_000));
  await expect(replacement.getByTestId("payment-amount")).toHaveText(vnd(1_200_000));
  await expect(replacement).toContainText("Chuyển khoản");
  await expect(page.getByTestId("enrolment-tuition").getByTestId("tuition-paid")).toHaveText(vnd(1_200_000));
  await expect(original.getByTestId("payment-corrected-by-link")).toHaveText(`Được thay thế bởi phiếu thu ${newNumber}`);
  await expect(replacement.getByTestId("payment-corrects-link")).toHaveText(`Thanh toán thay thế cho phiếu thu ${old.number}`);
  await replacement.getByTestId("payment-corrects-link").click();
  await expect(page).toHaveURL(new RegExp(`#payment-${old.paymentId}$`));
  await original.getByTestId("payment-corrected-by-link").click();
  await expect(page).toHaveURL(/#payment-[0-9a-f-]+$/);
  // The reason of the correction is kept on the original.
  await original.getByTestId("payment-reason-toggle").click();
  await expect(original.getByTestId("payment-void-reason")).toHaveText("Lý do hủy: Nhập sai số tiền");
  // The new receipt opens from its link; the old one is marked voided.
  await replacement.getByTestId("payment-receipt-link").click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Phiếu thu số ${newNumber}`);
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/receipts/${(await receiptOfEnrolment(A, f.enrolmentId)).id}`));
  await expect(page.getByTestId("receipt-voided")).toContainText("Đã hủy");
  await noOverflow(page);
});

test("AC2: a corrected amount above the balance asks for confirmation", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "O", { priceVnd: 3_000_000 });
  await recordPaymentFixture(A, f.enrolmentId, { amountVnd: 1_000_000 });
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(enrolmentUrl(baseURL, f));
  await items(page).first().getByTestId("correct-payment").click();
  const dialog = page.getByTestId("correct-payment-dialog");
  await dialog.getByLabel("Số tiền (đồng)").fill("3.500.000");
  await dialog.getByLabel("Lý do sửa").fill("Nhập sai số tiền");
  await dialog.getByTestId("correct-payment-save").click();
  const confirm = dialog.getByTestId("overpayment-confirm");
  await expect(confirm).toContainText(vnd(3_000_000));
  await expect(confirm).toContainText(vnd(500_000));
  expect((await paymentsOf(A, f.enrolmentId)).filter((p) => p.voided)).toHaveLength(0);
  await shot(page, info, "correct-payment-overpayment");
  await dialog.getByTestId("correct-payment-confirm-overpayment").click();
  await expect(dialog.getByTestId("balance-after")).toHaveText(`Đóng dư: ${vnd(500_000)}`);
  expect((await paymentsOf(A, f.enrolmentId)).map((p) => [p.amount_vnd, p.voided])).toEqual([["1000000", true], ["3500000", false]]);
});

test("AC4: sales may void or correct only their own payment of today; a refusal is explained in the dialog", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "S", { branchId: B2.id });
  const others = await recordPaymentFixture(A, f.enrolmentId, { amountVnd: 1_000_000, role: "owner" });
  const own = await recordPaymentFixture(A, f.enrolmentId, { amountVnd: 700_000, role: "sales" });
  const older = await recordPaymentFixture(A, f.enrolmentId, { amountVnd: 400_000, role: "sales" });
  await makePaymentOlder(A, older.paymentId);
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(enrolmentUrl(baseURL, f));
  await expect(items(page)).toHaveCount(3);
  const row = (amount: number) => items(page).filter({ has: page.getByTestId("payment-amount").filter({ hasText: vnd(amount) }) });
  // Someone else's payment and an older payment of their own: listed, no buttons.
  await expect(row(1_000_000)).toHaveCount(1);
  await expect(row(1_000_000).getByTestId("void-payment")).toHaveCount(0);
  await expect(row(1_000_000).getByTestId("correct-payment")).toHaveCount(0);
  await expect(row(400_000).getByTestId("void-payment")).toHaveCount(0);
  await expect(row(400_000).getByTestId("correct-payment")).toHaveCount(0);
  // Their own payment of today: both buttons.
  await expect(row(700_000).getByTestId("void-payment")).toBeVisible();
  await expect(row(700_000).getByTestId("correct-payment")).toBeVisible();
  void others;
  await shot(page, info, "payment-list-sales");

  // The page was loaded while the payment was still today's; it becomes older before the save:
  // the database refuses and the dialog explains why (not a generic 403 page).
  await makePaymentOlder(A, own.paymentId);
  await row(700_000).getByTestId("void-payment").click();
  const dialog = page.getByTestId("void-payment-dialog");
  await dialog.getByLabel("Lý do hủy").fill("Nhập nhầm");
  await dialog.getByTestId("void-payment-confirm").click();
  await expect(dialog.getByTestId("void-payment-error")).toContainText("có vai trò chỉ được hủy khoản do mình ghi nhận trong ngày hôm nay");
  await expect(dialog).toBeVisible();
  await noOverflow(page);
  await shot(page, info, "void-payment-forbidden");
  expect((await paymentsOf(A, f.enrolmentId)).filter((p) => p.voided)).toHaveLength(0);
  await dialog.getByRole("button", { name: "Không hủy", exact: true }).click();
  await page.reload();
  await contentLoaded(page);
  await expect(row(700_000).getByTestId("void-payment")).toHaveCount(0);
});

test("AC4: sales voids their own payment of today", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "T", { branchId: B2.id });
  await recordPaymentFixture(A, f.enrolmentId, { amountVnd: 700_000, role: "sales" });
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(enrolmentUrl(baseURL, f));
  await items(page).first().getByTestId("void-payment").click();
  const dialog = page.getByTestId("void-payment-dialog");
  await dialog.getByLabel("Lý do hủy").fill("Nhập nhầm");
  await dialog.getByTestId("void-payment-confirm").click();
  await expect(dialog.getByTestId("void-payment-done")).toBeVisible();
  expect((await paymentsOf(A, f.enrolmentId)).map((p) => p.voided)).toEqual([true]);
});

test("AC5: HR and teachers see no payment list and no buttons", async ({ page, baseURL }, info) => {
  test.skip(!isDesktop(info), "permission checks run once (desktop project)");
  const f = await fixture(info, "P");
  await recordPaymentFixture(A, f.enrolmentId, { amountVnd: 1_500_000 });
  for (const role of ["hr", "teacher"]) {
    await page.context().clearCookies();
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(enrolmentUrl(baseURL, f));
    await expect(page.getByText("Bạn không có quyền xem trang này")).toBeVisible();
    await expect(page.getByTestId("payment-list")).toHaveCount(0);
    await expect(page.getByTestId("void-payment")).toHaveCount(0);
    await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${f.studentId}`));
    await contentLoaded(page);
    await expect(page.getByTestId("profile-payment-list")).toHaveCount(0);
    await expect(page.getByTestId("void-payment")).toHaveCount(0);
    await expect(page.getByTestId("correct-payment")).toHaveCount(0);
    await expect(page.getByText(vnd(1_500_000))).toHaveCount(0);
  }
  // Sales of center A work at branch 2 only: a branch-1 enrolment does not exist for them.
  await page.context().clearCookies();
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(enrolmentUrl(baseURL, f));
  await expect(page.getByText("Không tìm thấy trang")).toBeVisible();
  await expect(page.getByTestId("payment-list")).toHaveCount(0);
});
