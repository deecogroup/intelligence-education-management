import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  auditEntriesOf,
  deleteReferralFixtures,
  insertLeadEnrolmentFixture,
  insertLeadFixture,
  insertReferralFamilyFixture,
  insertReferralFixture,
  recordPaymentFixture,
  referralOfStudent,
  runReferralReward,
  SEED,
  seedUser,
} from "./db";
import { uniqueFakePhone } from "./fake-phone";
import { signIn } from "./sign-in";

// Issue #149: referrals, at 375 px and 1280 px. Sales records which guardian referred a lead (on the lead's page);
// the Promotions > Referrals list shows it; HR gets a 403; the referred student's first payment gives the referring
// family the center's reward (the reward job is run directly: the worker's schedule is not part of these tests) and
// the family's salesperson a task and a notification. Fake names carry this run's tag and are removed afterwards.
const A = SEED.A;
const SALES = seedUser(A, "sales");
const HR = seedUser(A, "hr");
const BRANCH = SALES.branchIds[0];
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const FORBIDDEN_TEXT = "Bạn không có quyền xem trang này";

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

const made = { studentNames: [] as string[], guardianNames: [] as string[] };
test.afterEach(async () => {
  const f = { studentNames: made.studentNames.splice(0), guardianNames: made.guardianNames.splice(0) };
  await deleteReferralFixtures(A, f);
});

/** A fake lead of the sales user's branch and a family with a child there, credited to the sales user. */
async function fixtures(info: TestInfo) {
  const tag = `${info.project.name}-${Date.now().toString(36)}`;
  const leadName = `Học Viên Giới Thiệu ${tag} (Mẫu)`;
  const familyName = `Gia Đình Giới Thiệu ${tag} (Mẫu)`;
  const siblingName = `Anh Chị Giới Thiệu ${tag} (Mẫu)`;
  made.studentNames.push(leadName, siblingName);
  made.guardianNames.push(familyName);
  const leadId = await insertLeadFixture(A, { name: leadName, branchId: BRANCH, assignee: SALES.id });
  const family = await insertReferralFamilyFixture(A, { guardianName: familyName, siblingName, phone: uniqueFakePhone(), branchId: BRANCH, salespersonId: SALES.id });
  return { leadName, leadId, familyName, family };
}

test("AC1, AC3: sales records the referrer on a lead; the list shows it", async ({ page, baseURL }, info) => {
  const since = new Date(Date.now() - 1000);
  const { leadName, leadId, familyName } = await fixtures(info);
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${leadId}`));
  const section = page.getByTestId("profile-lead-referral");
  await expect(section.getByRole("heading", { name: "Người giới thiệu" })).toBeVisible();
  await expect(section.getByTestId("lead-referral-none")).toBeVisible();
  await shot(page, info, "referral-card-empty");

  await section.getByTestId("lead-referral-record").click();
  await section.getByTestId("lead-referral-query").fill(familyName.slice(0, 24));
  await section.getByTestId("lead-referral-search-button").click();
  const option = section.getByTestId("lead-referral-option").filter({ hasText: familyName });
  await expect(option).toBeVisible();
  await noOverflow(page);
  await shot(page, info, "referral-card-search");
  await option.getByTestId("lead-referral-choose").click();

  await expect(section.getByTestId("lead-referral-referrer")).toHaveText(familyName);
  await expect(section.getByTestId("lead-referral-status")).toHaveText("Chờ đóng học phí");
  await shot(page, info, "referral-card-recorded");
  const row = await referralOfStudent(A, leadId);
  expect(row).toMatchObject({ status: "recorded", rewardKind: null });
  const entries = await auditEntriesOf(A, SALES.id, "referral.recorded", since);
  const mine = entries.filter((e) => e.data?.studentId === leadId);
  expect(mine).toHaveLength(1);
  expect(JSON.stringify(mine[0].data)).not.toContain(familyName);

  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/promotions/referrals"));
  await expect(page.getByRole("heading", { level: 1, name: "Giới thiệu" })).toBeVisible();
  const listed = page.getByTestId("referral-row").filter({ hasText: leadName });
  await expect(listed).toBeVisible();
  await expect(listed.getByTestId("referral-referrer")).toHaveText(familyName);
  await expect(listed.getByTestId("referral-status")).toHaveText("Chờ đóng học phí");
  await noOverflow(page);
  await shot(page, info, "referral-list");

  // The owner or a branch manager removes a mistaken one; sales cannot (no button).
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${leadId}`));
  await expect(section.getByTestId("lead-referral-change")).toBeVisible();
  await expect(section.getByTestId("lead-referral-remove")).toHaveCount(0);
});

test("AC4: HR gets a 403 on the list and sees no referral card", async ({ page, baseURL }, info) => {
  const since = new Date(Date.now() - 1000);
  await signIn(page, baseURL, CENTER_A.label, "hr");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/promotions/referrals"));
  await expect(page.getByText(FORBIDDEN_TEXT)).toBeVisible();
  await expect(page.getByTestId("referral-table")).toHaveCount(0);
  await shot(page, info, "referral-list-forbidden");
  const denied = await auditEntriesOf(A, HR.id, "permission.denied", since);
  expect(denied.some((e) => (e.data as { permission?: string } | null)?.permission === "referrals.read")).toBe(true);
});

test("AC2: the first payment of the referred student rewards the family: list, task and notification", async ({ page, baseURL }, info) => {
  const { leadName, leadId, familyName, family } = await fixtures(info);
  await insertReferralFixture(A, { studentId: leadId, branchId: BRANCH, guardianId: family.guardianId });
  // Nothing happens before the payment.
  await runReferralReward(A);
  expect(await referralOfStudent(A, leadId)).toMatchObject({ status: "recorded", taskId: null });

  const enrolmentId = await insertLeadEnrolmentFixture(A, leadId, BRANCH);
  await recordPaymentFixture(A, enrolmentId, { amountVnd: 1_000_000 });
  // The job is tenant-wide: the other project's worker may run it first, so the outcome is read from the referral, not from the counts.
  await runReferralReward(A);
  const rewarded = await referralOfStudent(A, leadId);
  expect(rewarded).toMatchObject({ status: "rewarded", rewardKind: "gift", taskAssignee: SALES.id });
  expect(rewarded?.taskId).toBeTruthy();
  // Once only: a second run rewards nothing more for this student.
  await runReferralReward(A);
  expect((await referralOfStudent(A, leadId))?.taskId).toBe(rewarded?.taskId);

  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/promotions/referrals?status=rewarded"));
  const listed = page.getByTestId("referral-row").filter({ hasText: leadName });
  await expect(listed).toBeVisible();
  await expect(listed.getByTestId("referral-status")).toHaveText("Đã có quà");
  await expect(listed.getByTestId("referral-reward")).toContainText("Quà tặng");
  await noOverflow(page);
  await shot(page, info, "referral-list-rewarded");

  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${leadId}`));
  await expect(page.getByTestId("lead-referral-status")).toHaveText("Đã có quà");
  await expect(page.getByTestId("lead-referral-change")).toHaveCount(0); // a rewarded referral is final
  await shot(page, info, "referral-card-rewarded");

  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/tuition/tasks"));
  const card = page.getByTestId("task-card").filter({ hasText: leadName });
  await expect(card).toBeVisible();
  await expect(card.getByTestId("task-referral")).toContainText("Trao quà giới thiệu");
  await expect(card.getByTestId("task-referral")).toContainText(familyName);
  await noOverflow(page);
  await shot(page, info, "referral-task");

  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/notifications"));
  const note = page.locator('[data-testid="notification"][data-kind="referral.rewarded"]').filter({ hasText: leadName });
  await expect(note.first()).toContainText(familyName);
  await noOverflow(page);
  await shot(page, info, "referral-notification");
});
