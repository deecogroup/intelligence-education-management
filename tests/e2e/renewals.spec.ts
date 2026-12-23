import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  auditEntriesTagged,
  auditMarker,
  deleteRenewalFixture,
  followUpTasksOf,
  insertRenewalFixture,
  renewalRuleOf,
  renewalStateOf,
  restoreSeedRenewalRule,
  SEED,
  seedUser,
  type RenewalFixture,
} from "./db";
import { signIn, signInTagged } from "./sign-in";
import { contentLoaded } from "./loaded";


// Renewal list and renewal rule (issue #127) on the seeded fake center A, at 375 px and 1280 px.
// Fake students with an enrolment whose sessions left reached the course's rule; the daily sync (as
// the system actor) makes the renewal and its task. Each test removes its rows afterwards.
// - AC2/AC3: the list shows student, course, sessions left, next course, status, salesperson, last contact.
// - Contact and mark lost (reason required; "Khác" needs a note) by sales of branch 2.
// - AC1: a branch manager and the owner set the rule on the course page (one rule per branch).
// - AC5: HR gets 403; the accountant sees the list without any action.
const A = SEED.A;
const [B1, B2] = A.branches;
const course = A.records.courses[0];
const FORBIDDEN_TEXT = "Bạn không có quyền xem trang này";
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const listUrl = (baseURL: string | undefined, q = "") => centerUrl(baseURL, CENTER_A.label, `/staff/renewals${q}`);

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}
// The only retry is for a Postgres deadlock: the app's request (a rule save runs a sync) and a
// fixture insert/cleanup can pick opposite orders on the renewal tables; the victim is retried.
async function retried<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (attempt >= 6 || !/deadlock/i.test(String(e))) throw e;
      await new Promise((r) => setTimeout(r, 200 * attempt));
    }
  }
}

const fixtures: RenewalFixture[] = [];
test.afterEach(async () => {
  for (const f of fixtures.splice(0)) await retried(() => deleteRenewalFixture(A, f));
});

// Fixtures are unique per project, worker and run (phone and desktop run the same tests at once on
// one database, and CI shards each have their own). The sync that makes the renewal is tenant-wide;
// db.ts serialises it with every cleanup (RENEWAL_SYNC_LOCK), which was the source of the old
// foreign-key failure.
async function fixture(info: TestInfo, branchId: string, salespersonUserId: string, nextCourseId?: string) {
  const tag = `${isDesktop(info) ? "D" : "P"}${info.parallelIndex}${randomUUID().slice(0, 8)}`;
  const name = `Học Viên Gia Hạn ${tag} (mẫu)`;
  const f = await retried(() => insertRenewalFixture(A, { code: `E2E-RN-${tag}`.slice(0, 40), fullName: name, branchId, courseId: course.id, salespersonUserId, nextCourseId }));
  fixtures.push(f);
  return { ...f, name };
}
// The table from 1024 px, cards below it: the visible one holds the row.
const row = (page: Page, name: string) =>
  (page.viewportSize()?.width ?? 0) >= 1024 ? page.getByTestId("renewal-row").filter({ hasText: name }) : page.getByTestId("renewal-card").filter({ hasText: name });

test("sales: the list shows the renewal; record a contact with the task done; marking lost needs a reason (and a note for Khác)", async ({ page, baseURL }, info) => {
  test.setTimeout(120_000);
  const sales = seedUser(A, "sales");
  const f = await fixture(info, B2.id, sales.id);
  const tasks = await followUpTasksOf(A, f.enrolmentId);
  expect(tasks.find((t) => t.kind === "renewal")).toMatchObject({ status: "open", assigned_user_id: sales.id });

  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(listUrl(baseURL));
  await expect(page.getByRole("heading", { level: 1, name: "Gia hạn" })).toBeVisible();
  const r = row(page, f.name);
  await expect(r).toHaveCount(1);
  await expect(r).toContainText("Còn 3/3 buổi");
  await expect(r).toContainText("Đến hạn gia hạn");
  await expect(r).toContainText(sales.fullName);
  await expect(r).toContainText("Chưa liên hệ");
  await shot(page, info, "renewals-list");
  await noOverflow(page);
  // Sales start on their own renewals: "Của tôi" is selected.
  await expect(page.getByLabel("Tư vấn viên")).toHaveValue("me");
  // Sales never reopen.
  await expect(r.getByTestId("renewal-reopen")).toHaveCount(0);

  // Record a contact and mark the task done.
  await r.getByTestId("renewal-contact").click();
  const contact = page.getByTestId("renewal-contact-dialog");
  await expect(contact).toBeVisible();
  await shot(page, info, "renewals-contact");
  await contact.getByTestId("renewal-contact-note").fill("Gọi điện, phụ huynh hẹn tuần sau (mẫu)");
  await contact.getByTestId("renewal-contact-task-done").check();
  // A past time, in the center's time zone (the field is local time).
  await contact.getByTestId("renewal-contact-at").fill("2025-03-04T09:30");
  await contact.getByTestId("renewal-submit").click();
  await expect(contact).toHaveCount(0);
  await expect(row(page, f.name)).toContainText("04/03/2025 09:30");
  await expect(row(page, f.name)).toContainText("Gọi điện, phụ huynh hẹn tuần sau (mẫu)");
  await expect(row(page, f.name)).not.toContainText("Chưa liên hệ");
  expect((await renewalStateOf(A, f.renewalId)).last_contact_note).toBe("Gọi điện, phụ huynh hẹn tuần sau (mẫu)");
  expect((await followUpTasksOf(A, f.enrolmentId)).find((t) => t.kind === "renewal")).toMatchObject({ status: "done", outcome: "Gọi điện, phụ huynh hẹn tuần sau (mẫu)" });

  // Mark lost: a reason is required, and a note for "Khác".
  await row(page, f.name).getByTestId("renewal-lost").click();
  const lost = page.getByTestId("renewal-lost-dialog");
  await expect(lost).toBeVisible();
  await shot(page, info, "renewals-lost");
  await lost.getByTestId("renewal-submit").click();
  await expect(lost.getByRole("alert")).toContainText("Vui lòng chọn lý do không gia hạn.");
  await lost.getByTestId("renewal-lost-reason").selectOption("other");
  await lost.getByTestId("renewal-submit").click();
  await expect(lost.getByRole("alert")).toContainText("Vui lòng ghi chú thêm khi chọn lý do");
  expect((await renewalStateOf(A, f.renewalId)).status).toBe("due");
  await lost.getByTestId("renewal-lost-note").fill("Gia đình chuyển sang trung tâm khác (mẫu)");
  await lost.getByTestId("renewal-submit").click();
  await expect(lost).toHaveCount(0);
  await expect(row(page, f.name)).toHaveCount(0);
  expect(await renewalStateOf(A, f.renewalId)).toMatchObject({ status: "lost", lost_reason: "other", lost_note: "Gia đình chuyển sang trung tâm khác (mẫu)" });

  // The lost renewal is under its own status filter, with the reason.
  await page.goto(listUrl(baseURL, "?status=lost&salesperson=me"));
  await expect(row(page, f.name)).toContainText("Không gia hạn");
  await expect(row(page, f.name)).toContainText("Lý do: Khác");
  await noOverflow(page);
});

test("branch manager reopens a lost renewal; the accountant sees it with no actions; HR gets 403", async ({ browser, baseURL }, info) => {
  test.setTimeout(120_000);
  const f = await fixture(info, B1.id, seedUser(A, "owner").id);
  const bmCtx = await browser.newContext();
  const bm = await bmCtx.newPage();
  try {
    await signIn(bm, baseURL, CENTER_A.label, "branch_manager");
    await bm.goto(listUrl(baseURL, "?salesperson=any"));
    await row(bm, f.name).getByTestId("renewal-lost").click();
    const lost = bm.getByTestId("renewal-lost-dialog");
    await lost.getByTestId("renewal-lost-reason").selectOption("price");
    await lost.getByTestId("renewal-submit").click();
    await expect(lost).toHaveCount(0);
    await bm.goto(listUrl(baseURL, "?status=lost&salesperson=any"));
    await row(bm, f.name).getByTestId("renewal-reopen").click();
    const reopen = bm.getByTestId("renewal-reopen-dialog");
    await expect(reopen).toBeVisible();
    await shot(bm, info, "renewals-reopen");
    await reopen.getByTestId("renewal-submit").click();
    await expect(reopen).toHaveCount(0);
    expect((await renewalStateOf(A, f.renewalId)).status).toBe("due");
  } finally {
    await bmCtx.close();
  }

  const accCtx = await browser.newContext();
  const acc = await accCtx.newPage();
  try {
    await signIn(acc, baseURL, CENTER_A.label, "accountant");
    await acc.goto(listUrl(baseURL, "?salesperson=any"));
    await expect(row(acc, f.name)).toHaveCount(1);
    await expect(acc.getByTestId("renewal-read-only")).toBeVisible();
    await expect(acc.getByTestId("renewal-actions")).toHaveCount(0);
    await expect(acc.getByTestId("renewal-contact")).toHaveCount(0);
    await expect(acc.getByTestId("renewal-lost")).toHaveCount(0);
    await expect(acc.getByTestId("renewal-reopen")).toHaveCount(0);
  } finally {
    await accCtx.close();
  }

  // Sales of branch 2 never see a branch 1 renewal, even with every filter open.
  const salesCtx = await browser.newContext();
  const sales = await salesCtx.newPage();
  try {
    await signIn(sales, baseURL, CENTER_A.label, "sales");
    await sales.goto(listUrl(baseURL, "?salesperson=any&status=all"));
    await expect(sales.getByRole("heading", { level: 1, name: "Gia hạn" })).toBeVisible();
    await expect(row(sales, f.name)).toHaveCount(0);
    await sales.goto(listUrl(baseURL, `?salesperson=any&status=all&branch=${B1.id}`));
    await contentLoaded(sales);
    await expect(row(sales, f.name)).toHaveCount(0);
  } finally {
    await salesCtx.close();
  }

  const hrCtx = await browser.newContext();
  const hr = await hrCtx.newPage();
  try {
    await signIn(hr, baseURL, CENTER_A.label, "hr");
    await contentLoaded(hr);
    await expect(hr.getByRole("navigation").getByRole("link", { name: "Gia hạn", exact: true })).toHaveCount(0);
    for (const path of ["/staff/renewals", `/staff/courses/${course.id}/renewal`]) {
      await hr.goto(centerUrl(baseURL, CENTER_A.label, path));
      await expect(hr.getByText(FORBIDDEN_TEXT)).toBeVisible();
    }
  } finally {
    await hrCtx.close();
  }
});

test("the rule: a branch manager edits their branch's rule on the course page; the owner sees every branch (AC1)", async ({ page, baseURL }, info) => {
  test.setTimeout(120_000);
  // Phone edits branch 1 as the branch manager, desktop edits branch 2 as the owner: separate rows,
  // so the two runs never meet on one version.
  const mine = isDesktop(info) ? B2 : B1;
  const role = isDesktop(info) ? "owner" : "branch_manager";
  try {
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/courses"));
    await page.getByRole("link", { name: `Quy tắc gia hạn của khóa ${course.name}` }).filter({ visible: true }).first().click();
    await expect(page.getByRole("heading", { level: 1, name: `Quy tắc gia hạn: ${course.name}` })).toBeVisible();
    const cards = page.getByTestId("renewal-rule-branch");
    await expect(cards).toHaveCount(role === "owner" ? 2 : 1);
    const card = page.locator(`[data-testid="renewal-rule-branch"][data-branch="${mine.id}"]`);
    await expect(card).toContainText("Đã có quy tắc");
    await shot(page, info, "renewal-rule");
    await noOverflow(page);
    await card.getByTestId("rule-left").fill("4");
    await card.getByTestId("rule-save").click();
    await expect(page.getByText("Đã lưu quy tắc gia hạn.")).toBeVisible();
    await expect.poll(async () => (await renewalRuleOf(A, course.id, mine.id))?.sessions_left_threshold).toBe(4);
    // An empty threshold for a course sold by sessions is refused with a clear message.
    await card.getByTestId("rule-left").fill("");
    await card.getByTestId("rule-save").click();
    await expect(card.getByTestId("rule-error")).toContainText("Vui lòng nhập điều kiện đến hạn gia hạn");
    expect((await renewalRuleOf(A, course.id, mine.id))?.sessions_left_threshold).toBe(4);
  } finally {
    await restoreSeedRenewalRule(A, course.id, [mine.id]);
  }
});

test("the list's filters (AC3): course, status and salesperson narrow the rows; the filter form works", async ({ page, baseURL }, info) => {
  test.setTimeout(120_000);
  const owner = seedUser(A, "owner");
  const sales = seedUser(A, "sales");
  const f = await fixture(info, B2.id, sales.id);
  const otherCourse = A.records.courses.find((c) => c.id !== course.id && c.branchIds.includes(B2.id))!;
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(listUrl(baseURL, `?branch=${B2.id}&salesperson=any`));
  await expect(row(page, f.name)).toHaveCount(1);
  // Through the form: another course hides it, its own course shows it again.
  const form = page.getByTestId("renewal-filters");
  await form.getByLabel("Khóa học").selectOption(otherCourse.id);
  await form.getByRole("button", { name: "Lọc" }).click();
  await expect(page.getByTestId("renewal-filters")).toBeVisible();
  await expect(row(page, f.name)).toHaveCount(0);
  await page.getByTestId("renewal-filters").getByLabel("Khóa học").selectOption(course.id);
  await page.getByTestId("renewal-filters").getByRole("button", { name: "Lọc" }).click();
  await expect(row(page, f.name)).toHaveCount(1);
  await noOverflow(page);
  // Salesperson: the credited one shows it, someone else's list does not.
  await page.goto(listUrl(baseURL, `?branch=${B2.id}&salesperson=${sales.id}`));
  await expect(row(page, f.name)).toHaveCount(1);
  await page.goto(listUrl(baseURL, `?branch=${B2.id}&salesperson=${owner.id}`));
  await contentLoaded(page);
  await expect(row(page, f.name)).toHaveCount(0);
  // Status: it is due (open), not renewed or lost.
  await page.goto(listUrl(baseURL, `?branch=${B2.id}&salesperson=any&status=renewed`));
  await contentLoaded(page);
  await expect(row(page, f.name)).toHaveCount(0);
  await page.goto(listUrl(baseURL, `?branch=${B2.id}&salesperson=any&status=due`));
  await expect(row(page, f.name)).toHaveCount(1);
  // Due range: a range in the past hides it.
  await page.goto(listUrl(baseURL, `?branch=${B2.id}&salesperson=any&status=all&dueTo=2000-01-01`));
  await contentLoaded(page);
  await expect(row(page, f.name)).toHaveCount(0);
});

test("AC4: enrolling the student in the next course through the normal form marks the renewal renewed and closes its task", async ({ page, baseURL }, info) => {
  test.setTimeout(120_000);
  const sales = seedUser(A, "sales");
  // Sales of branch 2: the next course must be offered there. The fixture student has no tuition
  // schedule, so the overdue-tuition block (payments.overdue_blocks_enrolment) does not apply.
  const next = A.records.courses.find((c) => c.id !== course.id && c.branchIds.includes(B2.id) && c.feeVnd > 0)!;
  const f = await fixture(info, B2.id, sales.id, next.id);
  expect((await renewalStateOf(A, f.renewalId)).status).toBe("due");
  expect((await followUpTasksOf(A, f.enrolmentId)).find((t) => t.kind === "renewal")).toMatchObject({ status: "open" });

  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(listUrl(baseURL));
  await expect(row(page, f.name)).toContainText(next.name);
  await shot(page, info, "renewals-before-renew");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${f.studentId}/enrol`));
  // A course other than the next one does not renew it.
  const wrong = A.records.courses.find((c) => c.id !== course.id && c.id !== next.id && c.branchIds.includes(B2.id) && c.feeVnd > 0);
  if (wrong) {
    await page.getByLabel("Khóa học").selectOption(wrong.id);
    await page.getByRole("button", { name: "Lưu ghi danh" }).click();
    await expect(page.getByRole("heading", { level: 1, name: f.name })).toBeVisible();
    expect((await renewalStateOf(A, f.renewalId)).status).toBe("due");
    await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${f.studentId}/enrol`));
  }
  await page.getByLabel("Khóa học").selectOption(next.id);
  await page.getByRole("button", { name: "Lưu ghi danh" }).click();
  await expect(page.getByRole("heading", { level: 1, name: f.name })).toBeVisible();
  await expect.poll(async () => (await renewalStateOf(A, f.renewalId)).status).toBe("renewed");
  expect((await followUpTasksOf(A, f.enrolmentId)).find((t) => t.kind === "renewal")).not.toMatchObject({ status: "open" });

  // The list: gone from the open view, under "Đã gia hạn".
  await page.goto(listUrl(baseURL, "?salesperson=me"));
  await expect(page.getByRole("heading", { level: 1, name: "Gia hạn" })).toBeVisible();
  await expect(row(page, f.name)).toHaveCount(0);
  await page.goto(listUrl(baseURL, "?status=renewed&salesperson=me"));
  await expect(row(page, f.name)).toContainText("Đã gia hạn");
  await expect(row(page, f.name).getByTestId("renewal-lost")).toHaveCount(0);
  await shot(page, info, "renewals-renewed");
  await noOverflow(page);
});

test("the rule page: sales and the accountant read it but cannot change it; the owner and branch manager can (AC1, accountant read-only)", async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const ruleUrl = centerUrl(baseURL, CENTER_A.label, `/staff/courses/${course.id}/renewal`);
  for (const role of ["sales", "accountant"] as const) {
    const ctx = await browser.newContext();
    const p = await ctx.newPage();
    try {
      await signIn(p, baseURL, CENTER_A.label, role);
      await p.goto(ruleUrl);
      await expect(p.getByRole("heading", { level: 1, name: `Quy tắc gia hạn: ${course.name}` })).toBeVisible();
      await expect(p.getByTestId("renewal-rule-read-only")).toBeVisible();
      await expect(p.getByTestId("rule-save")).toHaveCount(0);
      await expect(p.getByTestId("rule-delete")).toHaveCount(0);
      // Sales see their own branch's rule only.
      if (role === "sales") await expect(p.getByTestId("renewal-rule-branch")).toHaveCount(1);
    } finally {
      await ctx.close();
    }
  }
  const ctx = await browser.newContext();
  const p = await ctx.newPage();
  try {
    await signIn(p, baseURL, CENTER_A.label, "branch_manager");
    await p.goto(ruleUrl);
    await expect(p.getByTestId("rule-save")).toHaveCount(1);
    await expect(p.getByTestId("renewal-rule-read-only")).toHaveCount(0);
  } finally {
    await ctx.close();
  }
});

test("each load of the renewal list writes exactly one renewal.list_viewed entry (issue #314)", async ({ browser, baseURL }, info) => {
  test.setTimeout(120_000);
  const f = await fixture(info, B1.id, seedUser(A, "owner").id);
  const ua = auditMarker();
  const since = new Date(Date.now() - 2000);
  const { page, context } = await signInTagged(browser, baseURL, CENTER_A.label, "owner", ua, info.project.use.viewport ?? null);
  const count = async () => (await auditEntriesTagged(A, "renewal.list_viewed", ua, since)).length;
  try {
    await page.goto(listUrl(baseURL, "?salesperson=any"));
    await expect(row(page, f.name)).toHaveCount(1);
    await page.waitForTimeout(700);
    expect(await count()).toBe(1);
    await page.reload();
    await expect(row(page, f.name)).toHaveCount(1);
    await page.waitForTimeout(700);
    expect(await count()).toBe(2);
  } finally {
    await context.close();
  }
});

// Issue #314: the action revalidates the list; no client refresh, so no new renewal.list_viewed.
test("marking a renewal lost refreshes the list without a new renewal.list_viewed entry (issue #314)", async ({ browser, baseURL }, info) => {
  test.setTimeout(120_000);
  const f = await fixture(info, B1.id, seedUser(A, "owner").id);
  const ua = auditMarker();
  const since = new Date(Date.now() - 2000);
  const { page, context } = await signInTagged(browser, baseURL, CENTER_A.label, "owner", ua, info.project.use.viewport ?? null);
  try {
    await page.goto(listUrl(baseURL, "?salesperson=any"));
    await expect(row(page, f.name)).toHaveCount(1);
    await page.waitForTimeout(700);
    await row(page, f.name).getByTestId("renewal-lost").click();
    const lost = page.getByTestId("renewal-lost-dialog");
    await lost.getByTestId("renewal-lost-reason").selectOption("price");
    await lost.getByTestId("renewal-submit").click();
    await expect(lost).toHaveCount(0);
    await expect(row(page, f.name)).toHaveCount(0);
    await page.waitForTimeout(1000);
    expect(await auditEntriesTagged(A, "renewal.list_viewed", ua, since)).toHaveLength(1);
  } finally {
    await context.close();
  }
});
