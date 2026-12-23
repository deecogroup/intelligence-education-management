import { mkdirSync } from "node:fs";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { auditEntriesOf, deletePaymentFixture, insertScheduleFixture, paymentsOf, SEED, seedUser, type ScheduleFixture } from "./db";
import { signIn } from "./sign-in";
import { contentLoaded } from "./loaded";

// Record a payment against an enrolment (issue #84) on the seeded fake center A, at 375 px and
// 1280 px (both projects run every test, AC8). Each test makes its own fake student and
// enrolment (removed afterwards with their payments, receipts and audit entries).
// - AC1: amount typed as `1.500.000`, `1,500,000 đ` or `1500000`, method, date, optional note;
//   applied to the oldest unpaid instalment first.
// - AC2: more than the balance asks for confirmation; the surplus shows as a credit.
// - AC3: paid, balance and tuition status on the enrolment page and the profile (the ledger
//   screen is #89).
// - AC4: payment.recorded audit entry; receipt number shown.
// - AC5: a future date is refused; more than 30 days back needs a note.
// - AC6: HR and teachers get no button and no amounts; another branch's enrolment is a 404.
// - AC7: a double click records one payment.
const A = SEED.A;
const [B1, B2] = A.branches;
const courseAt = (branchId: string) => A.records.courses.find((c) => c.branchIds.includes(branchId) && c.feeVnd > 0)!;
const TZ = "Asia/Ho_Chi_Minh";
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const vnd = (n: number) => new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND", maximumFractionDigits: 0 }).format(n);
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const shiftDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const dmy = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;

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

async function fixture(info: TestInfo, label: string, priceVnd: number, opts: { branchId?: string; instalments?: { dueDate: string; amountVnd: number }[] } = {}) {
  const branchId = opts.branchId ?? B1.id;
  const tag = `${label}${isDesktop(info) ? "D" : "P"}${Date.now().toString(36)}`;
  const f = await insertScheduleFixture(A, {
    code: `E2E-RP-${tag}`.slice(0, 40),
    fullName: `Học Viên Thanh Toán ${tag} (mẫu)`,
    branchId,
    courseId: courseAt(branchId).id,
    startDate: "2027-01-04",
    priceVnd,
    instalments: opts.instalments,
  });
  fixtures.push(f);
  return f;
}

const enrolmentPath = (f: { studentId: string; enrolmentId: string }) => `/staff/students/${f.studentId}/enrolments/${f.enrolmentId}`;
const dialog = (page: Page) => page.getByTestId("record-payment-dialog");

async function chooseMethod(page: Page, name: string) {
  await dialog(page).getByLabel("Hình thức thanh toán").click();
  await page.getByRole("option", { name }).click();
}

async function expectSummary(scope: Locator, paid: number, balanceLabel: string, balance: number, status: string) {
  await expect(scope.getByTestId("tuition-paid")).toHaveText(vnd(paid));
  await expect(scope.getByTestId("tuition-summary")).toContainText(balanceLabel);
  await expect(scope.getByTestId("tuition-balance")).toHaveText(vnd(balance));
  await expect(scope.getByTestId("tuition-status")).toHaveText(status);
}

const instalmentsShown = (scope: Locator, info: TestInfo) => scope.locator(isDesktop(info) ? "[data-testid=instalment-row]" : "[data-testid=instalment-card]");

test("AC1, AC3, AC4: the accountant records payments; the oldest instalment is paid first", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "S", 6_000_000, {
    instalments: [
      { dueDate: "2027-01-04", amountVnd: 3_000_000 },
      { dueDate: "2027-02-04", amountVnd: 3_000_000 },
    ],
  });
  const since = new Date(Date.now() - 1000);
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(centerUrl(baseURL, CENTER_A.label, enrolmentPath(f)));
  const tuition = page.getByTestId("enrolment-tuition");
  await expectSummary(tuition, 0, "Còn phải đóng", 6_000_000, "Chưa đóng");

  await tuition.getByTestId("record-payment").click();
  await expect(dialog(page).getByRole("heading", { name: "Ghi nhận thanh toán" })).toBeVisible();
  // The date defaults to today in the center's time zone; the note is optional.
  await expect(dialog(page).getByLabel("Ngày thanh toán")).toHaveValue(dmy(today()));
  await expect(dialog(page).getByText("Ghi chú (không bắt buộc)")).toBeVisible();
  // AC1: a typed amount is read whatever the separators; method and amount are required.
  await dialog(page).getByRole("button", { name: "Ghi nhận", exact: true }).click();
  await expect(dialog(page)).toContainText("Vui lòng nhập thông tin này.");
  await dialog(page).getByLabel("Số tiền (đồng)").fill(isDesktop(info) ? "1,500,000 đ" : "1.500.000");
  await expect(dialog(page).getByTestId("amount-preview")).toHaveText(vnd(1_500_000));
  await chooseMethod(page, "Chuyển khoản");
  await noOverflow(page);
  await shot(page, info, "record-payment-dialog");
  await dialog(page).getByRole("button", { name: "Ghi nhận", exact: true }).click();

  // AC4: the receipt number and the new balance.
  const done = dialog(page).getByTestId("record-payment-done");
  await expect(dialog(page).getByRole("heading", { name: "Đã ghi nhận thanh toán" })).toBeVisible();
  await expect(done.getByTestId("receipt-number")).toHaveText(/^Phiếu thu số CS1-\d{4}-\d{5,}$/);
  await expect(done.getByTestId("balance-after")).toHaveText(`Còn phải đóng: ${vnd(4_500_000)}`);
  await shot(page, info, "record-payment-done");
  await dialog(page).getByRole("button", { name: "Đóng", exact: true }).first().click();
  await expect(dialog(page)).toHaveCount(0);

  // AC3: the enrolment page shows the payment; AC1: on the oldest instalment.
  await expectSummary(tuition, 1_500_000, "Còn phải đóng", 4_500_000, "Đóng một phần");
  const shown = instalmentsShown(page.getByTestId("schedule-instalments"), info);
  await expect(shown.nth(0)).toContainText("Đóng một phần");
  await expect(shown.nth(0)).toContainText(vnd(1_500_000));
  await expect(shown.nth(1)).toContainText("Chưa đóng");
  await noOverflow(page);
  await shot(page, info, "record-payment-enrolment");

  const stored = await paymentsOf(A, f.enrolmentId);
  expect(stored.map((p) => [p.amount_vnd, p.method, p.note, p.paid_on])).toEqual([["1500000", "bank_transfer", null, today()]]);
  const entries = (await auditEntriesOf(A, seedUser(A, "accountant").id, "payment.recorded", since)).filter((e) => e.entity_id === stored[0].id);
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ entity_type: "payment", branch_id: B1.id, data: { enrolmentId: f.enrolmentId, amountVnd: 1_500_000, method: "bank_transfer", overpaid: false } });

  // From the student profile's payments section.
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${f.studentId}`));
  const section = page.getByTestId("profile-payments");
  await expectSummary(section, 1_500_000, "Còn phải đóng", 4_500_000, "Đóng một phần");
  await section.getByTestId("record-payment").click();
  await dialog(page).getByLabel("Số tiền (đồng)").fill("1500000");
  await chooseMethod(page, "Tiền mặt");
  await dialog(page).getByRole("button", { name: "Ghi nhận", exact: true }).click();
  await expect(dialog(page).getByTestId("balance-after")).toHaveText(`Còn phải đóng: ${vnd(3_000_000)}`);
  await dialog(page).getByRole("button", { name: "Đóng", exact: true }).first().click();
  await expectSummary(section, 3_000_000, "Còn phải đóng", 3_000_000, "Đóng một phần");
  const profileShown = instalmentsShown(section, info);
  await expect(profileShown.nth(0)).toContainText("Đã đóng đủ");
  await expect(profileShown.nth(1)).toContainText("Chưa đóng");
  await noOverflow(page);
  await shot(page, info, "record-payment-profile");
  expect((await paymentsOf(A, f.enrolmentId)).map((p) => [p.amount_vnd, p.method])).toEqual([
    ["1500000", "bank_transfer"],
    ["1500000", "cash"],
  ]);
});

test("AC2: a payment above the balance needs confirmation and leaves a credit", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "O", 2_000_000);
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(centerUrl(baseURL, CENTER_A.label, enrolmentPath(f)));
  const tuition = page.getByTestId("enrolment-tuition");
  await tuition.getByTestId("record-payment").click();
  await dialog(page).getByLabel("Số tiền (đồng)").fill("2.500.000");
  await chooseMethod(page, "Thẻ");
  await dialog(page).getByRole("button", { name: "Ghi nhận", exact: true }).click();

  const confirm = dialog(page).getByTestId("overpayment-confirm");
  await expect(confirm).toContainText("Xác nhận đóng dư");
  await expect(confirm).toContainText(vnd(2_000_000));
  await expect(confirm).toContainText(vnd(500_000));
  await noOverflow(page);
  await shot(page, info, "record-payment-overpayment");
  expect(await paymentsOf(A, f.enrolmentId)).toEqual([]);

  // Back to the amount, then confirm on the second try.
  await confirm.getByRole("button", { name: "Sửa số tiền" }).click();
  await expect(confirm).toHaveCount(0);
  await dialog(page).getByRole("button", { name: "Ghi nhận", exact: true }).click();
  await dialog(page).getByTestId("overpayment-confirm").getByRole("button", { name: "Vẫn ghi nhận" }).click();
  await expect(dialog(page).getByTestId("balance-after")).toHaveText(`Đóng dư: ${vnd(500_000)}`);
  await dialog(page).getByRole("button", { name: "Đóng", exact: true }).first().click();

  await expectSummary(tuition, 2_500_000, "Đóng dư", 500_000, "Đã đóng đủ");
  expect((await paymentsOf(A, f.enrolmentId)).map((p) => [p.amount_vnd, p.method])).toEqual([["2500000", "card"]]);
});

test("AC5: a future date is refused; more than 30 days back needs a note", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "D", 3_000_000);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(centerUrl(baseURL, CENTER_A.label, enrolmentPath(f)));
  await page.getByTestId("enrolment-tuition").getByTestId("record-payment").click();
  await dialog(page).getByLabel("Số tiền (đồng)").fill("1000000");
  await chooseMethod(page, "Tiền mặt");

  await dialog(page).getByLabel("Ngày thanh toán").fill(dmy(shiftDays(today(), 1)));
  await dialog(page).getByRole("button", { name: "Ghi nhận", exact: true }).click();
  await expect(dialog(page)).toContainText("Ngày thanh toán không được ở tương lai.");

  const old = shiftDays(today(), -31);
  await dialog(page).getByLabel("Ngày thanh toán").fill(dmy(old));
  await expect(dialog(page)).toContainText("Bắt buộc khi ngày thanh toán cách hôm nay hơn 30 ngày.");
  await dialog(page).getByRole("button", { name: "Ghi nhận", exact: true }).click();
  await expect(dialog(page)).toContainText("Ngày thanh toán cách hôm nay hơn 30 ngày. Vui lòng nhập ghi chú giải thích.");
  await noOverflow(page);
  await shot(page, info, "record-payment-note-required");
  expect(await paymentsOf(A, f.enrolmentId)).toEqual([]);

  await dialog(page).getByLabel("Ghi chú").fill("Nhập bù phiếu thu giấy (mẫu)");
  await dialog(page).getByRole("button", { name: "Ghi nhận", exact: true }).click();
  await expect(dialog(page).getByTestId("record-payment-done")).toBeVisible();
  expect((await paymentsOf(A, f.enrolmentId)).map((p) => [p.amount_vnd, p.paid_on, p.note])).toEqual([["1000000", old, "Nhập bù phiếu thu giấy (mẫu)"]]);
});

test("AC7: a double click on save records one payment", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "K", 3_000_000);
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(centerUrl(baseURL, CENTER_A.label, enrolmentPath(f)));
  await page.getByTestId("enrolment-tuition").getByTestId("record-payment").click();
  await dialog(page).getByLabel("Số tiền (đồng)").fill("700.000");
  await chooseMethod(page, "Tiền mặt");
  await dialog(page).getByTestId("record-payment-save").dblclick();
  await expect(dialog(page).getByTestId("record-payment-done")).toBeVisible();
  await dialog(page).getByRole("button", { name: "Đóng", exact: true }).first().click();
  await expect(page.getByTestId("enrolment-tuition").getByTestId("tuition-paid")).toHaveText(vnd(700_000));
  expect((await paymentsOf(A, f.enrolmentId)).map((p) => p.amount_vnd)).toEqual(["700000"]);
});

test("AC6: HR and teachers get no button and no amounts; another branch's enrolment is a 404", async ({ page, baseURL }, info) => {
  test.skip(!isDesktop(info), "permission checks run once (desktop project)");
  const f = await fixture(info, "P", 3_000_000);
  const own = await fixture(info, "Q", 3_000_000, { branchId: B2.id });
  for (const role of ["hr", "teacher"]) {
    await page.context().clearCookies();
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(centerUrl(baseURL, CENTER_A.label, enrolmentPath(f)));
    await expect(page.getByText("Bạn không có quyền xem trang này")).toBeVisible();
    await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${f.studentId}`));
    await contentLoaded(page);
    await expect(page.getByTestId("record-payment")).toHaveCount(0);
    await expect(page.getByTestId("tuition-summary")).toHaveCount(0);
    await expect(page.getByText(vnd(3_000_000))).toHaveCount(0);
  }
  // Sales of center A work at branch 2 only: the branch-1 enrolment does not exist for them.
  await page.context().clearCookies();
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(centerUrl(baseURL, CENTER_A.label, enrolmentPath(f)));
  await expect(page.getByText("Không tìm thấy trang")).toBeVisible();
  await expect(page.getByTestId("record-payment")).toHaveCount(0);
  // At their own branch they record.
  await page.goto(centerUrl(baseURL, CENTER_A.label, enrolmentPath(own)));
  await page.getByTestId("enrolment-tuition").getByTestId("record-payment").click();
  await dialog(page).getByLabel("Số tiền (đồng)").fill("500000");
  await chooseMethod(page, "Tiền mặt");
  await dialog(page).getByRole("button", { name: "Ghi nhận", exact: true }).click();
  await expect(dialog(page).getByTestId("receipt-number")).toHaveText(/^Phiếu thu số CS2-/);
});
