import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { isoToDmy } from "./date-fields";
import { auditEntriesOf, insertVoucherFixture, SEED, seedUser, voucherByCode, withdrawVoucherFixture } from "./db";
import { uniqueFakePhone } from "./fake-phone";
import { signIn } from "./sign-in";

// Issue #148: vouchers and gifts, at 375 px and 1280 px. The owner creates codes on Promotions > Vouchers;
// sales enters a code on the enrol form; the code shows as a discount line, the use is counted and the gift
// is recorded on the enrolment and shown on the registration form. Fake codes carry this run's tag and are
// withdrawn afterwards (a used code cannot be deleted: money rows).
const A = SEED.A;
const SALES = seedUser(A, "sales");
const OWNER = seedUser(A, "owner");
const BRANCH = SALES.branchIds[0];
const COURSE = A.records.courses.find((c) => c.branchIds.includes(BRANCH) && c.branchIds.length === 2)!;
const FEE = COURSE.feeVnd;
const digits = (s: string) => Number(s.replace(/\D/g, ""));
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

const made: string[] = [];
test.afterEach(async () => {
  for (const code of made.splice(0)) await withdrawVoucherFixture(A, code);
});
const newCode = (info: TestInfo, p = "E2E") => {
  const code = `${p}-${info.project.name}-${Date.now().toString(36)}`.toUpperCase();
  made.push(code);
  return code;
};

/** Sales adds a fresh student and opens the enrol form for the course. */
async function openEnrol(page: Page, baseURL: string | undefined, signedIn = false) {
  if (!signedIn) await signIn(page, baseURL, CENTER_A.label, "sales");
  const name = `Học Viên Mã Ưu Đãi ${Date.now() % 1000000} (Mẫu)`;
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/new"));
  await page.getByLabel("Họ tên học viên").fill(name);
  await page.getByLabel("Số điện thoại phụ huynh").fill(uniqueFakePhone());
  await page.getByLabel("Họ tên phụ huynh").fill("Phụ Huynh Mã Ưu Đãi (Mẫu)");
  await page.getByRole("button", { name: "Lưu" }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  const studentId = page.url().split("/").pop()!;
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${studentId}/enrol`));
  await page.getByLabel("Khóa học").selectOption(COURSE.id);
  await expect(page.getByTestId("enrol-vouchers")).toBeVisible();
  return { name, studentId };
}

test("AC1: the owner creates a code, a batch and a taken code is refused; the list shows used / limit", async ({ page, baseURL }, info) => {
  const since = new Date(Date.now() - 1000);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/promotions"));
  await page.getByTestId("tab-vouchers").click();
  await expect(page.getByRole("heading", { level: 1, name: "Mã ưu đãi" })).toBeVisible();
  await shot(page, info, "vouchers-list-before-create");

  const first = newCode(info, "A");
  const second = newCode(info, "B");
  await page.getByTestId("voucher-add").click();
  const dialog = page.getByTestId("voucher-dialog");
  await dialog.getByTestId("voucher-branch").selectOption(BRANCH);
  await dialog.getByTestId("voucher-codes").fill(`${first.toLowerCase()}\n${second}`);
  await dialog.getByTestId("voucher-type").selectOption("amount");
  await dialog.getByTestId("voucher-amount").fill("50000");
  await dialog.getByTestId("voucher-usage-limit").fill("3");
  // The expiry is required: saving without it shows the field error.
  await dialog.getByTestId("voucher-save").click();
  await expect(dialog.getByTestId("voucher-error-expiresOn")).toBeVisible();
  await dialog.getByTestId("voucher-expires-on").fill(isoToDmy(day(30)));
  await noOverflow(page);
  await shot(page, info, "vouchers-form");
  await dialog.getByTestId("voucher-save").click();
  await expect(page.getByTestId("voucher-dialog")).toHaveCount(0);
  const row = page.getByTestId("voucher-row").filter({ hasText: first });
  await expect(row).toBeVisible();
  await expect(row.getByTestId("voucher-used")).toHaveText("0 / 3 lượt");
  await expect(row.getByTestId("voucher-state")).toHaveText("Dùng được");
  await noOverflow(page);
  await shot(page, info, "vouchers-list-after-create");

  const stored = await voucherByCode(A, first);
  expect(stored).toMatchObject({ usedCount: 0, usageLimit: 3, status: "active", branchId: BRANCH });
  // One audit entry per code, with batchCount 2 and never the code.
  const entries = (await auditEntriesOf(A, OWNER.id, "voucher.created", since)).filter((e) => e.entity_id === stored!.id);
  expect(entries).toHaveLength(1);
  expect(entries[0].data).toMatchObject({ batchCount: 2, usageLimit: 3, amountVnd: 50_000 });
  expect(JSON.stringify(entries[0].data)).not.toContain(first);

  // The same code again is refused with a message.
  await page.getByTestId("voucher-add").click();
  await dialog.getByTestId("voucher-codes").fill(first);
  await dialog.getByTestId("voucher-percent").fill("10");
  await dialog.getByTestId("voucher-expires-on").fill(isoToDmy(day(30)));
  await dialog.getByTestId("voucher-save").click();
  await expect(dialog.getByTestId("voucher-error-codes")).toContainText("đã có trong trung tâm");
  await shot(page, info, "vouchers-form-code-taken");
});

test("AC2: sales enters a code on the enrol form; the discount is applied, saved, and one use is counted", async ({ page, baseURL }, info) => {
  const since = new Date(Date.now() - 1000);
  const code = newCode(info);
  const voucherId = await insertVoucherFixture(A, { code, branchId: BRANCH, amountVnd: 150_000, expiresOn: day(30), usageLimit: 1 });
  const { name } = await openEnrol(page, baseURL);
  await shot(page, info, "enrol-voucher-field");

  // An unknown code is "Mã ưu đãi chưa đúng" and changes nothing.
  await page.getByTestId("enrol-voucher-input").fill("KHONG-CO-MA");
  await page.getByTestId("enrol-voucher-apply").click();
  await expect(page.getByTestId("enrol-voucher-error")).toHaveText("Mã ưu đãi chưa đúng. Vui lòng kiểm tra lại mã.");
  expect(digits(await page.getByTestId("enrol-list-price").innerText())).toBe(FEE);
  await expect(page.getByTestId("enrol-voucher")).toHaveCount(0);

  // The real code, typed in lower case, applies and the final price follows.
  await page.getByTestId("enrol-voucher-input").fill(code.toLowerCase());
  await page.getByTestId("enrol-voucher-apply").click();
  await expect(page.getByTestId("enrol-voucher")).toContainText(code);
  expect(digits(await page.getByTestId("enrol-voucher-amount").innerText())).toBe(150_000);
  await expect.poll(async () => digits(await page.getByTestId("enrol-final-amount").innerText())).toBe(FEE - 150_000);
  await noOverflow(page);
  await shot(page, info, "enrol-voucher-applied");

  await page.getByRole("button", { name: "Lưu ghi danh" }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  const stored = await voucherByCode(A, code);
  expect(stored).toMatchObject({ id: voucherId, usedCount: 1 });
  expect(stored!.lines).toHaveLength(1);
  expect(stored!.lines[0].amountVnd).toBe(150_000);
  const entry = (await auditEntriesOf(A, SALES.id, "enrolment.created", since)).find((e) => e.entity_id === stored!.lines[0].enrolmentId);
  expect(entry?.data).toMatchObject({ voucherIds: [voucherId], discountVnd: 150_000, agreedPriceVnd: FEE - 150_000 });
  expect(JSON.stringify(entry?.data)).not.toContain(code);
});

test("a used-up code is refused with its own message on the next enrol form", async ({ page, baseURL }, info) => {
  const code = newCode(info, "U");
  await insertVoucherFixture(A, { code, branchId: BRANCH, amountVnd: 100_000, expiresOn: day(10), usageLimit: 1 });
  await openEnrol(page, baseURL);
  await page.getByTestId("enrol-voucher-input").fill(code);
  await page.getByTestId("enrol-voucher-apply").click();
  await expect(page.getByTestId("enrol-voucher")).toBeVisible();
  await page.getByRole("button", { name: "Lưu ghi danh" }).click();
  await expect(page.getByTestId("profile-enrolments")).toContainText(COURSE.name);
  // Second student, same code.
  await openEnrol(page, baseURL, true);
  await page.getByTestId("enrol-voucher-input").fill(code);
  await page.getByTestId("enrol-voucher-apply").click();
  await expect(page.getByTestId("enrol-voucher-error")).toHaveText("Mã này đã hết lượt dùng.");
  await shot(page, info, "enrol-voucher-used-up");
});

test("AC3: a gift is recorded on the enrolment, marked given and shown on the registration form", async ({ page, baseURL }, info) => {
  await openEnrol(page, baseURL);
  await page.getByRole("button", { name: "Lưu ghi danh" }).click();
  await expect(page.getByTestId("profile-enrolments")).toContainText(COURSE.name);
  await page.getByTestId("profile-schedule-link").first().click();
  const card = page.getByTestId("enrolment-gifts");
  await expect(card).toBeVisible();
  await expect(card.getByTestId("gift-empty")).toBeVisible();
  await card.getByTestId("gift-input").fill("Sách giáo trình (mẫu)");
  await card.getByTestId("gift-value").fill("120000");
  await card.getByTestId("gift-add").click();
  const item = card.getByTestId("gift-item").filter({ hasText: "Sách giáo trình (mẫu)" });
  await expect(item).toBeVisible();
  await expect(item.getByTestId("gift-status")).toHaveText("Chưa trao");
  await noOverflow(page);
  await shot(page, info, "enrolment-gift-recorded");
  await item.getByTestId("gift-mark-given").click();
  await expect(item.getByTestId("gift-status")).toHaveText("Đã trao");
  await expect(item.getByTestId("gift-mark-given")).toHaveCount(0);
  await expect(item.getByTestId("gift-remove")).toHaveCount(0);
  await shot(page, info, "enrolment-gift-given");

  await page.goto(`${page.url()}/registration-form`);
  await expect(page.getByTestId("registration-form-gifts")).toContainText("Sách giáo trình (mẫu)");
  await noOverflow(page);
  await shot(page, info, "registration-form-gift");
});

test("sales sees the vouchers read-only: no create, no withdraw", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/promotions/vouchers"));
  await expect(page.getByRole("heading", { level: 1, name: "Mã ưu đãi" })).toBeVisible();
  await expect(page.getByTestId("voucher-add")).toHaveCount(0);
  await expect(page.getByTestId("voucher-withdraw")).toHaveCount(0);
});
