import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  clearSettings,
  deleteDiscountFixture,
  deleteScheduleFixture,
  deletePaymentFixture,
  deleteTransfersFrom,
  discountNoticesOf,
  discountRequestsOf,
  insertDiscountRequestFixture,
  insertScheduleFixture,
  putSetting,
  recordRefundFixture,
  SEED,
  seedUser,
  transferCourseFixture,
  withDiscountSettingLock,
  type ScheduleFixture,
} from "./db";
import { signIn } from "./sign-in";
import { contentLoaded } from "./loaded";
import { localDaysFromNow } from "./local-date";

// Issues #487, #488, #489 (manual discount follow-ups), at 375 px and 1280 px (both projects run every test):
// - #487: the accountant is not offered as a proposer in Center rules.
// - #488: a branch manager does not decide their own request unless `discounts.allow_self_approval` is on; the owner
//   always can.
// - #489: a waiting request is closed ("Hết hiệu lực") when its enrolment ends by a refund or a transfer, the proposer gets
//   the notice. Each test makes its own fake student and enrolment and removes it afterwards.
const A = SEED.A;
const OWNER = seedUser(A, "owner");
const BM = seedUser(A, "branch_manager");
const BM_BRANCH = BM.branchIds[0];
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const REASON = "Gia đình mẫu có hai con học cùng lúc (FAKE)";
const MAX_KEY = "discounts.manager_approve_max_vnd";
const SELF_KEY = "discounts.allow_self_approval";
const coursesAt = (branchId: string) => A.records.courses.filter((c) => c.branchIds.includes(branchId) && c.feeVnd > 0);
const approvalsUrl = (baseURL: string | undefined, query = "") => centerUrl(baseURL, CENTER_A.label, `/staff/approvals${query}`);
const enrolmentUrl = (baseURL: string | undefined, f: ScheduleFixture) => centerUrl(baseURL, CENTER_A.label, `/staff/students/${f.studentId}/enrolments/${f.enrolmentId}`);
const itemOf = (page: Page, info: TestInfo, name: string) => page.getByTestId(isDesktop(info) ? "approval-row" : "approval-card").filter({ hasText: name });
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

type Fx = ScheduleFixture & { name: string };
type Made = { f: Fx; remove: (t: typeof A, f: ScheduleFixture) => Promise<void> };
const made: Made[] = [];
test.afterAll(async () => {
  for (const m of made.splice(0)) await deleteDiscountFixture(A, m.f, m.remove);
  await clearSettings(A, [MAX_KEY, SELF_KEY]);
});

async function fixture(info: TestInfo, label: string, before?: (t: typeof A, f: ScheduleFixture) => Promise<void>): Promise<Fx> {
  const tag = `${label}${isDesktop(info) ? "D" : "P"}${Date.now().toString(36)}`;
  const course = coursesAt(BM_BRANCH)[0];
  const name = `Học Viên Giảm Giá ${tag} (Mẫu)`;
  const f = await insertScheduleFixture(A, { code: `E2E-MF-${tag}`.slice(0, 40), fullName: name, branchId: BM_BRANCH, courseId: course.id, startDate: "2027-03-01", priceVnd: course.feeVnd, salespersonUserId: null });
  const fx = { ...f, name };
  made.push({ f: fx, remove: async (t, x) => (before ? await before(t, x) : undefined, await deleteScheduleFixture(t, x)) });
  return fx;
}

test("#488: a branch manager has no approve or decline on their own request by default; the owner and the switch change that", async ({ page, baseURL }, info) => {
  const own = await fixture(info, "SA");
  const others = await fixture(info, "SB");
  await insertDiscountRequestFixture(A, { enrolmentId: own.enrolmentId, amountVnd: 100_000, reason: REASON, proposedByRole: "branch_manager" });
  await insertDiscountRequestFixture(A, { enrolmentId: others.enrolmentId, amountVnd: 100_000, reason: REASON, proposedByRole: "owner" });
  await withDiscountSettingLock(async () => {
    try {
      await putSetting(A, MAX_KEY, 1_000_000);
      await signIn(page, baseURL, CENTER_A.label, "branch_manager");
      await page.goto(approvalsUrl(baseURL));
      // Someone else's request can be decided by the manager (within the amount); their own cannot.
      await expect(itemOf(page, info, others.name).getByTestId("approval-decide")).toBeVisible();
      await expect(itemOf(page, info, own.name)).toBeVisible();
      await expect(itemOf(page, info, own.name).getByTestId("approval-decide")).toHaveCount(0);
      await noOverflow(page);
      // They can still withdraw it from the enrolment.
      await page.goto(enrolmentUrl(baseURL, own));
      await expect(page.getByTestId("discount-withdraw")).toBeVisible();

      // The owner decides.
      await page.context().clearCookies();
      await signIn(page, baseURL, CENTER_A.label, "owner");
      await page.goto(approvalsUrl(baseURL));
      await expect(itemOf(page, info, own.name).getByTestId("approval-decide")).toBeVisible();

      // With the switch on the manager decides their own request too.
      await putSetting(A, SELF_KEY, true);
      await page.context().clearCookies();
      await signIn(page, baseURL, CENTER_A.label, "branch_manager");
      await page.goto(approvalsUrl(baseURL));
      await expect(itemOf(page, info, own.name).getByTestId("approval-decide")).toBeVisible();
    } finally {
      await clearSettings(A, [MAX_KEY, SELF_KEY]);
    }
  });
});

test("#489: a refund that ends the enrolment closes the waiting request ('Hết hiệu lực'); the proposer is told; it cannot be decided", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "CR", deletePaymentFixture);
  // Proposed by the owner; the refund is approved by the branch manager (a second person), so the owner is told.
  const id = await insertDiscountRequestFixture(A, { enrolmentId: f.enrolmentId, amountVnd: 100_000, reason: REASON, proposedByRole: "owner" });
  const today = localDaysFromNow(0);
  await recordRefundFixture(A, f.enrolmentId, { amountVnd: 0, priceReleasedVnd: f.priceVnd, sessionsReturned: null, endsEnrolment: true, effectiveOn: today, reason: "Nghỉ học (FAKE)" });
  expect((await discountRequestsOf(A, f.enrolmentId))[0]).toMatchObject({ id, status: "closed", decided: null });
  expect((await discountNoticesOf(A, id)).map((n) => [n.kind, n.recipient])).toContainEqual(["discount_request.closed", OWNER.id]);

  // The owner's list: filter "Hết hiệu lực", no decide button.
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(approvalsUrl(baseURL, "?status=closed"));
  await expect(itemOf(page, info, f.name).getByTestId(isDesktop(info) ? "discount-status" : "approval-card-status")).toHaveText("Hết hiệu lực");
  await expect(itemOf(page, info, f.name).getByTestId("approval-decide")).toHaveCount(0);
  await page.goto(approvalsUrl(baseURL));
  await contentLoaded(page);
  await expect(itemOf(page, info, f.name)).toHaveCount(0);
  // The enrolment's history shows it as closed.
  await page.goto(enrolmentUrl(baseURL, f));
  await expect(page.getByTestId("discount-history-status")).toHaveText("Hết hiệu lực");
  await expect(page.getByTestId("discount-history-item")).toContainText("vì ghi danh kết thúc");
  await noOverflow(page);

  // The proposer reads the notice, worded so that "đóng" cannot be read as paying tuition.
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/notifications"));
  const notice = page.getByTestId("notification").filter({ hasText: f.name }).first();
  await expect(notice).toContainText("đã hết hiệu lực vì ghi danh kết thúc");
  await noOverflow(page);
});

test("#489: a transfer to another course closes the waiting request on the old enrolment", async ({ page, baseURL }, info) => {
  const courses = coursesAt(BM_BRANCH);
  test.skip(courses.length < 2, "needs a second course at the branch");
  const f = await fixture(info, "CT", deleteTransfersFrom);
  const id = await insertDiscountRequestFixture(A, { enrolmentId: f.enrolmentId, amountVnd: 100_000, reason: REASON, proposedByRole: "branch_manager" });
  await transferCourseFixture(A, f.enrolmentId, courses[1].id, new Date().toISOString().slice(0, 10));
  expect((await discountRequestsOf(A, f.enrolmentId))[0]).toMatchObject({ id, status: "closed" });
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(enrolmentUrl(baseURL, f));
  await expect(page.getByTestId("discount-history-status")).toHaveText("Hết hiệu lực");
  await expect(page.getByTestId("discount-request-open")).toHaveCount(0);
});

test("#487: Center rules does not offer the accountant as a proposer, and shows the self-approval switch", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/settings/rules"));
  const roles = page.locator('[data-rule="discounts.request_roles"]');
  await expect(roles).toBeVisible();
  await expect(roles.getByText("Quản lý chi nhánh")).toBeVisible();
  await expect(roles.getByText("Kế toán")).toHaveCount(0);
  await expect(page.locator('[data-rule="discounts.allow_self_approval"]')).toBeVisible();
  await noOverflow(page);
});
