import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { deleteDiscountFixture, deniedEntriesOf, discountRequestsOf, insertDiscountRequestFixture, insertScheduleFixture, SEED, seedUser, type ScheduleFixture } from "./db";
import { signIn } from "./sign-in";

// Issue #163: "Cần duyệt", the owner's approvals inbox, at 375 px and 1280 px (both projects run every test). The
// owner opens the list, opens an item, approves it, approves it for less, or declines it with a note; the result
// screen points to the next item. Everyone else is refused (403, audited). Each test makes its own fake student,
// enrolment and discount request (removed afterwards). FEATURE_OWNER_APPROVALS and FEATURE_MANUAL_DISCOUNTS are on in
// playwright.config.ts. The decisions themselves are covered at service level in tests/db/owner-approvals-service.test.ts.
const A = SEED.A;
const BRANCH = A.branches[0].id;
const COURSE = A.records.courses.find((c) => c.branchIds.includes(BRANCH) && c.feeVnd > 0)!;
const FORBIDDEN_TEXT = "Bạn không có quyền xem trang này";
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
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

type Fx = ScheduleFixture & { name: string; requestId: string };
async function waitingRequest(info: TestInfo, label: string, amountVnd = 300_000): Promise<Fx> {
  const tag = `${label}${isDesktop(info) ? "D" : "P"}${Date.now().toString(36)}`;
  const name = `Học Viên Cần Duyệt ${tag} (Mẫu)`;
  const f = await insertScheduleFixture(A, { code: `E2E-OA-${tag}`.slice(0, 40), fullName: name, branchId: BRANCH, courseId: COURSE.id, startDate: "2027-03-01", priceVnd: COURSE.feeVnd });
  fixtures.push(f);
  const requestId = await insertDiscountRequestFixture(A, { enrolmentId: f.enrolmentId, amountVnd, reason: REASON });
  return { ...f, name, requestId };
}
const inboxUrl = (baseURL: string | undefined, query = "") => centerUrl(baseURL, CENTER_A.label, `/staff/approvals/m${query}`);
const rowOf = (page: Page, f: Fx) => page.getByTestId("approvals-m-item").filter({ hasText: f.name });

test("the owner opens the list, opens a waiting discount and approves it; the result offers the next item", async ({ page, baseURL }, info) => {
  const f = await waitingRequest(info, "A");
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(inboxUrl(baseURL));
  await expect(page.getByRole("heading", { level: 1, name: "Cần duyệt" })).toBeVisible();
  const row = rowOf(page, f);
  await expect(row).toBeVisible();
  await expect(row).toContainText("Giảm giá");
  await expect(row).toContainText("300.000");
  await noOverflow(page);
  await shot(page, info, "owner-approvals-list");

  // The type filter keeps only discounts.
  await page.getByTestId("approvals-m-filter-refund").click();
  await expect(rowOf(page, f)).toHaveCount(0);
  await page.getByTestId("approvals-m-filter-discount").click();
  await expect(rowOf(page, f)).toBeVisible();

  await rowOf(page, f).click();
  await expect(page.getByTestId("approval-detail")).toHaveAttribute("data-type", "discount");
  await expect(page.getByRole("heading", { level: 1 })).toContainText(f.name.replace(" (Mẫu)", ""));
  await expect(page.getByTestId("approval-amount")).toContainText("300.000");
  await expect(page.getByTestId("approval-reason")).toHaveText(REASON);
  // On a phone the action bar is fixed at the bottom of the screen with 44 px buttons.
  const approve = page.getByTestId("approval-approve");
  await expect(approve).toContainText("Duyệt");
  const box = (await approve.boundingBox())!;
  expect(box.height).toBeGreaterThanOrEqual(44);
  if (!isDesktop(info)) expect(box.y + box.height).toBeGreaterThan(700);
  await noOverflow(page);
  await shot(page, info, "owner-approvals-detail");

  await approve.click();
  const done = page.getByTestId("approval-done");
  await expect(done).toHaveAttribute("data-outcome", "approved");
  await expect(done).toContainText("Đã duyệt");
  await expect(done).toContainText("300.000");
  await expect(page.getByTestId("approval-remaining")).toBeVisible();
  await noOverflow(page);
  await shot(page, info, "owner-approvals-done");
  const [req] = await discountRequestsOf(A, f.enrolmentId);
  expect(req).toMatchObject({ status: "approved", requested: 300_000, decided: 300_000 });

  // Back to the list: the decided item is gone; opening its old address says it is no longer waiting.
  await page.getByTestId("approval-to-list").click();
  await expect(page.getByRole("heading", { level: 1, name: "Cần duyệt" })).toBeVisible();
  await expect(rowOf(page, f)).toHaveCount(0);
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/approvals/m/discount/${f.requestId}`));
  await expect(page.getByTestId("approval-gone")).toBeVisible();
});

test("the owner declines a waiting discount with a note: an empty note is refused, the note is stored", async ({ page, baseURL }, info) => {
  const f = await waitingRequest(info, "B");
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/approvals/m/discount/${f.requestId}`));
  await page.getByTestId("approval-decline").click();
  const sheet = page.getByTestId("approval-sheet-decline");
  await expect(sheet).toBeVisible();
  await sheet.getByTestId("approval-decline-submit").click();
  await expect(sheet.getByTestId("approval-field-error")).toHaveText("Vui lòng nhập ghi chú khi từ chối.");
  await noOverflow(page);
  await shot(page, info, "owner-approvals-decline-error");
  await sheet.getByTestId("approval-note").fill("Chưa đủ điều kiện giảm giá (FAKE)");
  await sheet.getByTestId("approval-decline-submit").click();
  const done = page.getByTestId("approval-done");
  await expect(done).toHaveAttribute("data-outcome", "declined");
  await expect(done).toContainText("Đã từ chối");
  const [req] = await discountRequestsOf(A, f.enrolmentId);
  expect(req).toMatchObject({ status: "declined", decided: null, note: "Chưa đủ điều kiện giảm giá (FAKE)" });
});

test("the owner approves a discount for less: more than asked is refused, less is granted", async ({ page, baseURL }, info) => {
  const f = await waitingRequest(info, "C", 400_000);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/approvals/m/discount/${f.requestId}`));
  await page.getByTestId("approval-change").click();
  const sheet = page.getByTestId("approval-sheet-change");
  await sheet.getByTestId("approval-amount-input").fill("500.000");
  await sheet.getByTestId("approval-change-submit").click();
  await expect(sheet.getByTestId("approval-field-error")).toContainText("không lớn hơn");
  await sheet.getByTestId("approval-amount-input").fill("250.000");
  await sheet.getByTestId("approval-change-submit").click();
  const done = page.getByTestId("approval-done");
  await expect(done).toHaveAttribute("data-outcome", "changed");
  await expect(done).toContainText("250.000");
  const [req] = await discountRequestsOf(A, f.enrolmentId);
  expect(req).toMatchObject({ status: "approved", requested: 400_000, decided: 250_000 });
});

test("every other role is refused, and it is audited", async ({ page, baseURL }, info) => {
  const f = await waitingRequest(info, "D");
  for (const role of ["branch_manager", "accountant", "sales", "hr", "teacher"] as const) {
    const since = new Date(Date.now() - 1000);
    await page.context().clearCookies();
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(inboxUrl(baseURL));
    await expect(page.getByText(FORBIDDEN_TEXT)).toBeVisible();
    await expect(page.getByText(f.name)).toHaveCount(0);
    await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/approvals/m/discount/${f.requestId}`));
    await expect(page.getByText(FORBIDDEN_TEXT)).toBeVisible();
    await expect(page.getByTestId("approval-approve")).toHaveCount(0);
    const denied = await deniedEntriesOf(A, seedUser(A, role).id, since);
    expect(denied.filter((d) => d.data?.permission === "owner_approvals.read").length, role).toBeGreaterThanOrEqual(2);
    if (role === "branch_manager") await shot(page, info, "owner-approvals-forbidden");
  }
  // Nothing was decided.
  const [req] = await discountRequestsOf(A, f.enrolmentId);
  expect(req.status).toBe("pending");
});
