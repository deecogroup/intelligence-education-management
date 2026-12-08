import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { auditEntriesOf, deletePaymentFixture, insertScheduleFixture, recordPaymentFixture, refundCommissionJobsOf, SEED, seedUser, type ScheduleFixture } from "./db";
import { signIn } from "./sign-in";

// Refund flow (issue #121) on the seeded fake center A, at 375 px and 1280 px (both projects run
// the visible tests). Each test makes its own fake student, enrolment and payment (removed
// afterwards with the refunds, their commission requests and audit entries). A basic happy path;
// qa extends it.
// - AC1, AC2, AC6: the accountant asks for a refund (the proposal is shown and prefilled, a reason
//   is required), a branch manager approves with a method and a date, the balance changes and the
//   enrolment shows "Đã hoàn học phí".
// - AC4: the manager is asked whether the student has left and answers with a reason.
// - AC5: sales may only request (no approve button); HR sees a refusal.
const A = SEED.A;
const [B1] = A.branches;
const courseAt = (branchId: string) => A.records.courses.find((c) => c.branchIds.includes(branchId) && c.billingUnit === "sessions" && c.feeVnd > 0)!;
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

async function fixture(info: TestInfo, label: string) {
  const tag = `${label}${isDesktop(info) ? "D" : "P"}${Date.now().toString(36)}`;
  const f = await insertScheduleFixture(A, {
    code: `E2E-RF-${tag}`.slice(0, 40),
    fullName: `Học Viên Hoàn Học Phí ${tag} (mẫu)`,
    branchId: B1.id,
    courseId: courseAt(B1.id).id,
    startDate: "2027-01-04",
    priceVnd: 6_000_000,
  });
  fixtures.push(f);
  await recordPaymentFixture(A, f.enrolmentId, { amountVnd: 3_000_000 });
  return f;
}

const enrolmentUrl = (baseURL: string | undefined, f: ScheduleFixture) => centerUrl(baseURL, CENTER_A.label, `/staff/students/${f.studentId}/enrolments/${f.enrolmentId}`);

test("AC1, AC2, AC4, AC6: the accountant requests, the branch manager approves, the enrolment ends and the manager says the student left", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "H");
  const since = new Date(Date.now() - 1000);
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(enrolmentUrl(baseURL, f));
  const card = page.getByTestId("enrolment-refund");
  await expect(card.getByTestId("refund-paid")).toHaveText(vnd(3_000_000));
  await expect(card.getByTestId("refund-list-empty")).toBeVisible();
  await shot(page, info, "refund-card");
  await noOverflow(page);

  await card.getByTestId("request-refund").click();
  const dialog = page.getByTestId("request-refund-dialog");
  await expect(dialog.getByTestId("refund-proposal")).toContainText("Còn");
  // Prefilled from the proposal: nothing has been attended, so the unused value is the whole price and
  // the money back is what was paid.
  await expect(dialog.getByLabel("Số tiền hoàn")).toHaveValue("3.000.000");
  await shot(page, info, "refund-request");
  await noOverflow(page);
  // The reason is required.
  await dialog.getByTestId("request-refund-save").click();
  await expect(dialog.getByText("Vui lòng nhập lý do hoàn học phí.")).toBeVisible();
  await dialog.getByTestId("refund-reason").fill("Gia đình chuyển nhà");
  await dialog.getByTestId("request-refund-save").click();
  await expect(dialog.getByTestId("request-refund-done")).toContainText("đang chờ duyệt");
  await dialog.getByTestId("request-refund-done").getByRole("button", { name: "Đóng" }).click();
  await expect(card.getByTestId("refund-status")).toHaveText("Chờ duyệt");
  // The accountant is not an approver while approval is required.
  await expect(card.getByTestId("approve-refund")).toHaveCount(0);
  await expect(card.getByTestId("refund-paid")).toHaveText(vnd(3_000_000));
  const requested = await auditEntriesOf(A, seedUser(A, "accountant").id, "refund.requested", since);
  expect(requested[0]).toMatchObject({ entity_type: "refund", branch_id: B1.id, data: { enrolmentId: f.enrolmentId, endsEnrolment: true, approvedAtOnce: false } });

  // The branch manager approves (a new session).
  await page.context().clearCookies();
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(enrolmentUrl(baseURL, f));
  await page.getByTestId("approve-refund").click();
  const approve = page.getByTestId("approve-refund-dialog");
  await approve.getByLabel("Hình thức hoàn tiền").click();
  await page.getByRole("option", { name: "Chuyển khoản" }).click();
  await shot(page, info, "refund-approve");
  await approve.getByTestId("decide-refund-confirm").click();
  await expect(approve.getByTestId("decide-refund-done")).toBeVisible();
  await approve.getByTestId("decide-refund-done").getByRole("button", { name: "Đóng" }).click();
  const after = page.getByTestId("enrolment-refund");
  await expect(after.getByTestId("refund-status")).toHaveText("Đã duyệt");
  await expect(after.getByTestId("refund-paid")).toHaveText(vnd(0));
  await expect(page.getByTestId("enrolment-status")).toHaveText("Đã hoàn học phí");
  expect(await refundCommissionJobsOf(A, f.enrolmentId)).toBe(1);

  // AC4: no other active enrolment, so the manager is asked whether the student has left.
  const prompt = page.getByTestId("leave-prompt");
  await expect(prompt).toBeVisible();
  await prompt.getByLabel("Lý do nghỉ học").click();
  await page.getByRole("option", { name: "Chuyển nơi ở" }).click();
  await shot(page, info, "refund-leave");
  await prompt.getByTestId("leave-yes").click();
  await expect(page.getByTestId("leave-done")).toBeVisible();
  const approved = await auditEntriesOf(A, seedUser(A, "branch_manager").id, "refund.approved", since);
  expect(approved[0]).toMatchObject({ entity_type: "refund", data: { enrolmentId: f.enrolmentId, method: "bank_transfer", endsEnrolment: true } });
  await noOverflow(page);
});

test("AC5: HR is refused; the refund card is not shown", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "R");
  await signIn(page, baseURL, CENTER_A.label, "hr");
  await page.goto(enrolmentUrl(baseURL, f));
  await expect(page.getByTestId("enrolment-refund")).toHaveCount(0);
});
