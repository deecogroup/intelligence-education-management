import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  auditEntriesOf,
  currentPriceOf,
  deleteDiscountFixture,
  deniedEntriesOf,
  discountNoticesOf,
  discountRequestsOf,
  insertDiscountRequestFixture,
  insertScheduleFixture,
  SEED,
  seedUser,
  type ScheduleFixture,
} from "./db";
import { signIn } from "./sign-in";
import { contentLoaded } from "./loaded";

// Issue #147: manual discounts, at 375 px and 1280 px (both projects run every test). A branch manager proposes
// an amount and a reason on an enrolment (the card "Giảm giá ngoài chính sách"); the enrolment and its payment
// schedule show "Giá chờ duyệt"; the owner decides on Duyệt giảm giá (approve for the amount or less, or decline
// with a note); an approval writes the next price. Permission checks for every role: sales see only their own
// enrolments' requests, the accountant and the branch manager (default setting) cannot decide, HR and teachers
// are refused (403, audited). Each test makes its own fake student and enrolment (removed afterwards with the
// requests, notices and audit entries). FEATURE_MANUAL_DISCOUNTS is on in playwright.config.ts.
const A = SEED.A;
const OWNER = seedUser(A, "owner");
const BM = seedUser(A, "branch_manager");
const SALES = seedUser(A, "sales");
const BM_BRANCH = BM.branchIds[0];
const SALES_BRANCH = SALES.branchIds[0];
const courseAt = (branchId: string) => A.records.courses.find((c) => c.branchIds.includes(branchId) && c.feeVnd > 0)!;
const FORBIDDEN_TEXT = "Bạn không có quyền xem trang này";
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const digits = (s: string) => Number(s.replace(/\D/g, ""));
const REASON = "Gia đình mẫu có hai con học cùng lúc (FAKE)";

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

const fixtures: ScheduleFixture[] = [];
test.afterAll(async () => {
  for (const f of fixtures.splice(0)) await deleteDiscountFixture(A, f);
});

type Fx = ScheduleFixture & { name: string; fee: number };
async function fixture(info: TestInfo, label: string, branchId = BM_BRANCH, salespersonUserId: string | null = null): Promise<Fx> {
  const tag = `${label}${isDesktop(info) ? "D" : "P"}${Date.now().toString(36)}`;
  const course = courseAt(branchId);
  const name = `Học Viên Giảm Giá ${tag} (Mẫu)`;
  const f = await insertScheduleFixture(A, { code: `E2E-MD-${tag}`.slice(0, 40), fullName: name, branchId, courseId: course.id, startDate: "2027-03-01", priceVnd: course.feeVnd, salespersonUserId });
  fixtures.push(f);
  return { ...f, name, fee: course.feeVnd };
}
const enrolmentUrl = (baseURL: string | undefined, f: ScheduleFixture) => centerUrl(baseURL, CENTER_A.label, `/staff/students/${f.studentId}/enrolments/${f.enrolmentId}`);
const approvalsUrl = (baseURL: string | undefined, query = "") => centerUrl(baseURL, CENTER_A.label, `/staff/approvals${query}`);
const itemOf = (page: Page, info: TestInfo, name: string) => page.getByTestId(isDesktop(info) ? "approval-row" : "approval-card").filter({ hasText: name });

test("AC1, AC3, AC5: a branch manager proposes; the enrolment shows 'Giá chờ duyệt' and the schedule is flagged; the owner is told; the proposer can withdraw", async ({ page, baseURL }, info) => {
  const since = new Date(Date.now() - 1000);
  const f = await fixture(info, "P");
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(enrolmentUrl(baseURL, f));
  await contentLoaded(page);
  await expect(page.getByTestId("price-pending")).toHaveCount(0);
  await expect(page.getByTestId("discount-card")).toBeVisible();
  await shot(page, info, "enrolment-before-request");

  await page.getByTestId("discount-request-open").click();
  const dialog = page.getByTestId("discount-request-dialog");
  // An empty form is refused with field errors; an amount above the price names the price.
  await dialog.getByTestId("discount-submit").click();
  await expect(dialog.getByTestId("discount-amount-error")).toBeVisible();
  await dialog.getByTestId("discount-amount").fill(String(f.fee + 1));
  await dialog.getByTestId("discount-reason").fill(REASON);
  await dialog.getByTestId("discount-submit").click();
  await expect(dialog.getByTestId("discount-amount-error")).toContainText("không được vượt quá học phí áp dụng hiện tại");
  await noOverflow(page);
  await shot(page, info, "enrolment-request-dialog");
  await dialog.getByTestId("discount-amount").fill("300.000");
  await dialog.getByTestId("discount-submit").click();
  await expect(page.getByTestId("discount-request-dialog")).toHaveCount(0);

  // AC3: the badge on the enrolment, the flag on the schedule, the waiting request; the button is gone (one at a time).
  await expect(page.getByTestId("price-pending")).toHaveText("Giá chờ duyệt");
  await expect(page.getByTestId("schedule-price-pending")).toBeVisible();
  await expect(page.getByTestId("discount-pending-amount")).toContainText("300.000");
  await expect(page.getByTestId("discount-request-open")).toHaveCount(0);
  await expect(page.getByTestId("agreed-price")).toContainText(String(f.fee).replace(/\B(?=(\d{3})+(?!\d))/g, "."));
  await noOverflow(page);
  await shot(page, info, "enrolment-price-pending");

  const [req] = await discountRequestsOf(A, f.enrolmentId);
  expect(req).toMatchObject({ status: "pending", requested: 300_000, decided: null, revision: null });
  // The price is untouched until the owner decides; the owner (not the proposer) is notified.
  expect(await currentPriceOf(A, f.enrolmentId)).toEqual({ agreedVnd: f.fee, revisions: 1 });
  expect(await discountNoticesOf(A, req.id)).toEqual([{ kind: "discount_request.proposed", recipient: OWNER.id }]);
  // Audit: ids and the amount, never the reason.
  const entries = (await auditEntriesOf(A, BM.id, "discount_request.proposed", since)).filter((e) => e.entity_id === req.id);
  expect(entries).toHaveLength(1);
  expect(entries[0].data).toEqual({ enrolmentId: f.enrolmentId, requestedAmountVnd: 300_000 });
  expect(JSON.stringify(entries[0].data)).not.toContain("Gia đình");

  // The proposer withdraws it: the badge goes, the request is in the history, the button is back.
  await page.getByTestId("discount-withdraw").click();
  await expect(page.getByTestId("price-pending")).toHaveCount(0);
  await expect(page.getByTestId("discount-request-open")).toBeVisible();
  await expect(page.getByTestId("discount-history-status")).toHaveText("Đã rút");
  expect((await discountRequestsOf(A, f.enrolmentId))[0].status).toBe("withdrawn");
  await shot(page, info, "enrolment-after-withdraw");
});

test("AC2: the owner approves for less than asked; a new price is written; the proposer is told", async ({ page, baseURL }, info) => {
  const since = new Date(Date.now() - 1000);
  const f = await fixture(info, "A");
  const id = await insertDiscountRequestFixture(A, { enrolmentId: f.enrolmentId, amountVnd: 400_000, reason: REASON });
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(approvalsUrl(baseURL));
  await expect(page.getByRole("heading", { level: 1, name: "Duyệt giảm giá" })).toBeVisible();
  const item = itemOf(page, info, f.name);
  await expect(item).toBeVisible();
  await expect(item).toContainText("400.000");
  await expect(item).toContainText(REASON);
  await noOverflow(page);
  await shot(page, info, "approvals-list");

  await item.getByTestId("approval-decide").click();
  const dialog = page.getByTestId("decision-dialog");
  await expect(dialog.getByTestId("decision-reason")).toHaveText(REASON);
  await expect(dialog.getByTestId("decision-amount")).toHaveValue("400000");
  // More than asked is refused; the owner may grant less.
  await dialog.getByTestId("decision-amount").fill("500000");
  await dialog.getByTestId("decision-approve").click();
  await expect(dialog.getByTestId("decision-amount-error")).toContainText("không được lớn hơn số tiền đã đề xuất");
  await dialog.getByTestId("decision-amount").fill("250000");
  await noOverflow(page);
  await shot(page, info, "approvals-decision-dialog");
  await dialog.getByTestId("decision-approve").click();
  await expect(page.getByTestId("decision-dialog")).toHaveCount(0);
  await expect(itemOf(page, info, f.name)).toHaveCount(0);

  const [req] = await discountRequestsOf(A, f.enrolmentId);
  expect(req).toMatchObject({ status: "approved", requested: 400_000, decided: 250_000, revision: 2 });
  expect(await currentPriceOf(A, f.enrolmentId)).toEqual({ agreedVnd: f.fee - 250_000, revisions: 2 });
  const approved = (await auditEntriesOf(A, OWNER.id, "discount_request.approved", since)).filter((e) => e.entity_id === id);
  expect(approved[0].data).toEqual({ enrolmentId: f.enrolmentId, requestedAmountVnd: 400_000, decidedAmountVnd: 250_000, priceRevision: 2, previousAgreedPriceVnd: f.fee, agreedPriceVnd: f.fee - 250_000 });

  // The enrolment shows the new price, the manual line with its reason, and no more "Giá chờ duyệt".
  await page.goto(enrolmentUrl(baseURL, f));
  expect(digits(await page.getByTestId("agreed-price").innerText())).toBe(f.fee - 250_000);
  await expect(page.getByTestId("price-pending")).toHaveCount(0);
  await expect(page.getByTestId("enrolment-discount")).toContainText("Giảm giá ngoài chính sách");
  await expect(page.getByTestId("enrolment-discount")).toContainText("250.000");
  await expect(page.getByTestId("discount-history-status")).toHaveText("Đã duyệt");
  await noOverflow(page);
  await shot(page, info, "enrolment-after-approval");

  // The fixture's proposer is the owner who decided, so nobody is told (the next test checks the proposer's notice).
  expect((await discountNoticesOf(A, id)).map((n) => n.kind)).not.toContain("discount_request.approved");
});

test("AC2: declining needs a note; the price stays; the branch manager who proposed reads the decision in the notifications", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "D");
  // Proposed by the branch manager through the app, so the decision notifies them.
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(enrolmentUrl(baseURL, f));
  await page.getByTestId("discount-request-open").click();
  await page.getByTestId("discount-amount").fill("200000");
  await page.getByTestId("discount-reason").fill(REASON);
  await page.getByTestId("discount-submit").click();
  await expect(page.getByTestId("price-pending")).toBeVisible();

  await page.context().clearCookies();
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(approvalsUrl(baseURL));
  const item = itemOf(page, info, f.name);
  await item.getByTestId("approval-decide").click();
  const dialog = page.getByTestId("decision-dialog");
  await dialog.getByTestId("decision-decline").click();
  await expect(dialog.getByTestId("decision-note-error")).toContainText("nhập ghi chú khi từ chối");
  await dialog.getByTestId("decision-note").fill("Chưa có cơ sở để giảm (FAKE)");
  await dialog.getByTestId("decision-decline").click();
  await expect(page.getByTestId("decision-dialog")).toHaveCount(0);
  const [req] = await discountRequestsOf(A, f.enrolmentId);
  expect(req).toMatchObject({ status: "declined", decided: null, revision: null, note: "Chưa có cơ sở để giảm (FAKE)" });
  expect(await currentPriceOf(A, f.enrolmentId)).toEqual({ agreedVnd: f.fee, revisions: 1 });
  // The history list filter shows the decision.
  await page.goto(approvalsUrl(baseURL, "?status=declined"));
  await expect(itemOf(page, info, f.name).getByTestId(isDesktop(info) ? "discount-status" : "approval-card-status")).toHaveText("Đã từ chối");

  await page.context().clearCookies();
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/notifications"));
  const notice = page.getByTestId("notification").filter({ hasText: f.name }).first();
  await expect(notice).toContainText("đã bị từ chối");
  await expect(notice.getByTestId("notification-note")).toContainText("Chưa có cơ sở để giảm");
  expect((await discountNoticesOf(A, req.id)).map((n) => [n.kind, n.recipient])).toEqual(
    expect.arrayContaining([
      ["discount_request.declined", BM.id],
      ["discount_request.proposed", OWNER.id],
    ]),
  );
  await noOverflow(page);
  await shot(page, info, "notifications-declined");
});

test("AC4, AC6: roles without the decision see no button; sales see only requests on their own enrolments; the price pending badge shows to all tuition readers", async ({ page, baseURL }, info) => {
  const own = await fixture(info, "SO", SALES_BRANCH, SALES.id);
  const other = await fixture(info, "SX", SALES_BRANCH, null);
  await insertDiscountRequestFixture(A, { enrolmentId: own.enrolmentId, amountVnd: 100_000, reason: REASON });
  await insertDiscountRequestFixture(A, { enrolmentId: other.enrolmentId, amountVnd: 100_000, reason: REASON });

  // Sales: their own enrolment's request in the list, not the other one; no decide or propose button.
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(approvalsUrl(baseURL));
  await expect(itemOf(page, info, own.name)).toBeVisible();
  await expect(itemOf(page, info, other.name)).toHaveCount(0);
  await expect(page.getByTestId("approval-decide")).toHaveCount(0);
  await noOverflow(page);
  await shot(page, info, "approvals-sales-own-only");
  // Their own enrolment: the card with the waiting request, but no way to propose (not in request_roles) or withdraw.
  await page.goto(enrolmentUrl(baseURL, own));
  await expect(page.getByTestId("price-pending")).toBeVisible();
  await expect(page.getByTestId("discount-pending")).toBeVisible();
  await expect(page.getByTestId("discount-request-open")).toHaveCount(0);
  await expect(page.getByTestId("discount-withdraw")).toHaveCount(0);
  // Someone else's: the badge and the flag, no card, no amount or reason anywhere.
  await page.goto(enrolmentUrl(baseURL, other));
  await expect(page.getByTestId("price-pending")).toBeVisible();
  await expect(page.getByTestId("schedule-price-pending")).toBeVisible();
  await expect(page.getByTestId("discount-card")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(REASON);

  // Accountant: reads the branch's requests, cannot decide. Branch manager of the other branch: sees none of them.
  await page.context().clearCookies();
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(approvalsUrl(baseURL));
  const acc = seedUser(A, "accountant");
  if (acc.branchIds.includes(SALES_BRANCH)) {
    await expect(itemOf(page, info, own.name)).toBeVisible();
    await expect(page.getByTestId("approval-decide")).toHaveCount(0);
    await page.goto(enrolmentUrl(baseURL, own));
    await contentLoaded(page);
    await expect(page.getByTestId("discount-request-open")).toHaveCount(0);
  }
  await page.context().clearCookies();
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  if (!BM.branchIds.includes(SALES_BRANCH)) {
    await page.goto(approvalsUrl(baseURL));
    await contentLoaded(page);
    await expect(itemOf(page, info, own.name)).toHaveCount(0);
    await page.goto(enrolmentUrl(baseURL, own));
    await expect(page.getByText("Không tìm thấy trang")).toBeVisible();
  }
});

test("AC6: HR and teachers are refused on the approvals page (403, audited); the menu item is for the readers only", async ({ page, baseURL }, info) => {
  for (const role of ["hr", "teacher"] as const) {
    const since = new Date(Date.now() - 1000);
    await page.context().clearCookies();
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(approvalsUrl(baseURL));
    await expect(page.getByText(FORBIDDEN_TEXT)).toBeVisible();
    await expect(page.getByTestId("approval-row")).toHaveCount(0);
    const denied = await deniedEntriesOf(A, seedUser(A, role).id, since);
    expect(denied.some((d) => d.data?.permission === "discount_requests.read")).toBe(true);
  }
  await shot(page, info, "approvals-forbidden");
  // The owner has the menu entry.
  await page.context().clearCookies();
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff"));
  if (isDesktop(info)) await expect(page.getByRole("link", { name: "Duyệt giảm giá" }).first()).toBeVisible();
});

test("AC5: the enrol form tells a branch manager that the price changes through a discount request", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  const lead = A.records.students.find((s) => s.branchId === BM_BRANCH)!;
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${lead.id}/enrol`));
  await page.getByLabel("Khóa học").selectOption(courseAt(BM_BRANCH).id);
  await expect(page.getByTestId("enrol-agreed-price")).toContainText("Đề xuất giảm giá");
});
