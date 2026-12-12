import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { deletePaymentFixture, removeGuardiansOf, enrolmentFixtureOfStudent, expirePromotion, insertPromotionFixture, instalmentsOf, paymentsOf, promotionUse, receiptOfEnrolment, SEED, seedUser, type ScheduleFixture } from "./db";
import { uniqueFakePhone } from "./fake-phone";
import { signIn } from "./sign-in";

// Issue #113 AC1: one journey through the week-3 money screens, at 375 px and 1280 px. Sales
// enrols a fresh fake student with two combinable promotions; the owner splits the agreed price
// into two instalments; the accountant records a payment on the first, opens the receipt, downloads
// its PDF, and the tuition balance on the enrolment page and the profile follows. Each screen is
// covered in detail by enrol-promotions, payment-schedule, record-payment and receipt specs; this
// one proves they hand over to each other. The student, its payment and the promotions are removed
// afterwards (promotions: ended, a used promotion cannot be deleted).
const A = SEED.A;
const SALES = seedUser(A, "sales");
const BRANCH = SALES.branchIds[0];
const COURSE = A.records.courses.find((c) => c.branchIds.includes(BRANCH) && c.branchIds.length === 2)!;
const FEE = COURSE.feeVnd;
const percentOf = (bp: number) => Math.floor((FEE * bp) / 10000 + 0.5);
const digits = (s: string) => Number(s.replace(/\D/g, ""));
const vnd = (n: number) => new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND", maximumFractionDigits: 0 }).format(n);
const isDesktop = (info: TestInfo) => info.project.name === "desktop";

const promotionIds: string[] = [];
const fixtures: ScheduleFixture[] = [];
test.afterAll(async () => {
  for (const id of promotionIds.splice(0)) await expirePromotion(A, id);
  for (const f of fixtures.splice(0)) {
    await removeGuardiansOf(A, f.studentId);
    await deletePaymentFixture(A, f);
  }
});

async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

test("sales enrols with promotions, the owner sets two instalments, the accountant records a payment, opens the receipt PDF and the balance updates", async ({ page, baseURL }, info) => {
  const tag = `${isDesktop(info) ? "D" : "P"}${Date.now().toString(36)}`;
  const names = { pct: `Giảm 10% hành trình ${tag} (mẫu)`, amt: `Giảm 50.000 hành trình ${tag} (mẫu)` };
  const base = { status: "active" as const, branchIds: [BRANCH], validFrom: "2026-01-01", combinable: true };
  const pctId = await insertPromotionFixture(A, { ...base, name: names.pct, percentBp: 1000 });
  promotionIds.push(pctId);
  const amtId = await insertPromotionFixture(A, { ...base, name: names.amt, amountVnd: 50_000 });
  promotionIds.push(amtId);
  const agreed = FEE - percentOf(1000) - 50_000;
  const first = Math.round(agreed / 2 / 1000) * 1000;
  const second = agreed - first;

  // 1. Sales: a fresh student, enrolled with both promotions.
  await signIn(page, baseURL, CENTER_A.label, "sales");
  const name = `Học Viên Hành Trình ${tag} (Mẫu)`;
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/new"));
  await page.getByLabel("Họ tên học viên").fill(name);
  await page.getByLabel("Số điện thoại phụ huynh").fill(uniqueFakePhone());
  await page.getByLabel("Họ tên phụ huynh").fill("Phụ Huynh Hành Trình (Mẫu)");
  await page.getByRole("button", { name: "Lưu" }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  const studentId = page.url().split("/").pop()!;
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${studentId}/enrol`));
  await page.getByLabel("Khóa học").selectOption(COURSE.id);
  const offer = (n: string) => page.getByTestId("enrol-promotion").filter({ hasText: n });
  await offer(names.pct).getByRole("checkbox").check();
  await offer(names.amt).getByRole("checkbox").check();
  expect(digits(await page.getByTestId("enrol-final-amount").innerText())).toBe(agreed);
  await noOverflow(page);
  await page.getByRole("button", { name: "Lưu ghi danh" }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  await expect(page.getByTestId("profile-enrolments")).toContainText(COURSE.name);
  const f = await enrolmentFixtureOfStudent(A, studentId);
  fixtures.push(f);
  expect(f.priceVnd).toBe(agreed);
  expect((await promotionUse(A, pctId)).lines.map((l) => l.enrolmentId)).toContain(f.enrolmentId);
  expect((await promotionUse(A, amtId)).lines.map((l) => l.enrolmentId)).toContain(f.enrolmentId);

  // 2. The owner splits the discounted price into two instalments.
  await page.context().clearCookies();
  await signIn(page, baseURL, CENTER_A.label, "owner");
  const enrolmentUrl = centerUrl(baseURL, CENTER_A.label, `/staff/students/${studentId}/enrolments/${f.enrolmentId}`);
  await page.goto(enrolmentUrl);
  await expect(page.getByTestId("agreed-price")).toBeVisible();
  expect(digits(await page.getByTestId("agreed-price").innerText())).toBe(agreed);
  const rows = page.getByTestId("schedule-draft-row");
  await expect(rows).toHaveCount(1);
  await rows.nth(0).getByLabel("Số tiền (đồng)").fill(String(first));
  await page.getByRole("button", { name: "Thêm đợt đóng" }).click();
  await expect(rows).toHaveCount(2);
  await rows.nth(1).getByLabel("Hạn đóng").fill("31/12/2030");
  await rows.nth(1).getByLabel("Số tiền (đồng)").fill(String(second));
  await expect(page.getByTestId("schedule-difference")).toHaveText("Đã khớp");
  await page.getByRole("button", { name: "Lưu lịch đóng học phí" }).click();
  await expect(page.getByText("Đã lưu lịch đóng học phí.")).toBeVisible();
  const stored = await instalmentsOf(A, f.enrolmentId);
  expect(stored.map((i) => i.amount_vnd)).toEqual([String(first), String(second)]);
  await noOverflow(page);

  // 3. The accountant records a payment of the first instalment.
  await page.context().clearCookies();
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(enrolmentUrl);
  const tuition = page.getByTestId("enrolment-tuition");
  await expect(tuition.getByTestId("tuition-balance")).toHaveText(vnd(agreed));
  await tuition.getByTestId("record-payment").click();
  const dialog = page.getByTestId("record-payment-dialog");
  await dialog.getByLabel("Số tiền (đồng)").fill(String(first));
  await dialog.getByLabel("Hình thức thanh toán").click();
  await page.getByRole("option", { name: "Chuyển khoản" }).click();
  await dialog.getByRole("button", { name: "Ghi nhận", exact: true }).click();
  await expect(dialog.getByTestId("balance-after")).toHaveText(`Còn phải đóng: ${vnd(second)}`);

  // 4. The receipt opens from the dialog, shows the figures, and its PDF downloads.
  await dialog.getByTestId("receipt-link").click();
  const receipt = await receiptOfEnrolment(A, f.enrolmentId);
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, `/staff/receipts/${receipt.id}`));
  await expect(page.getByTestId("receipt-amount")).toHaveText(vnd(first));
  await expect(page.getByTestId("receipt-student")).toContainText(name);
  await expect(page.getByTestId("receipt-balance")).toContainText(`Còn phải đóng: ${vnd(second)}`);
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("receipt-download").click()]);
  expect(download.suggestedFilename()).toBe(`${receipt.number}.pdf`);
  const pdf = await page.evaluate(async (id) => {
    const r = await fetch(`/api/receipts/${id}/pdf`);
    const bytes = new Uint8Array(await r.arrayBuffer());
    return { status: r.status, type: r.headers.get("content-type"), head: String.fromCharCode(...bytes.slice(0, 5)), size: bytes.length };
  }, receipt.id);
  expect(pdf).toMatchObject({ status: 200, type: "application/pdf", head: "%PDF-" });
  expect(pdf.size).toBeGreaterThan(5_000);
  await noOverflow(page);

  // 5. The balance on the enrolment page and the profile followed the payment.
  expect((await paymentsOf(A, f.enrolmentId)).map((p) => [p.amount_vnd, p.method])).toEqual([[String(first), "bank_transfer"]]);
  await page.goto(enrolmentUrl);
  await expect(page.getByTestId("enrolment-tuition").getByTestId("tuition-paid")).toHaveText(vnd(first));
  await expect(page.getByTestId("enrolment-tuition").getByTestId("tuition-balance")).toHaveText(vnd(second));
  await expect(page.getByTestId("enrolment-tuition").getByTestId("tuition-status")).toHaveText("Đóng một phần");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${studentId}`));
  await expect(page.getByTestId("profile-payments").getByTestId("tuition-balance")).toHaveText(vnd(second));
});
