import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  deleteFollowUpTasksOf,
  deleteStaleOpenFollowUpTasksIn,
  deletePaymentFixture,
  followUpTasksOf,
  insertScheduleFixture,
  instalmentsOf,
  paymentsOf,
  recordPaymentFixture,
  runOverdueSync,
  SEED,
  seedUser,
  auditEntriesOf,
  type ScheduleFixture,
} from "./db";
import { signIn } from "./sign-in";
import { contentLoaded } from "./loaded";
import { expectHydrated } from "./hydrated";

// Overdue list and My tasks (issue #118) on the seeded fake center A, at 375 px and 1280 px.
// Fake enrolments with an instalment due in 2026-10 (long past): the age filter "Trên 30 ngày"
// holds them from now on. Each test removes its rows (tasks, audit entries, payments) afterwards.
// - AC1/AC2: the job opens one task for the branch manager (no salesperson); the student is on the
//   overdue list with amount, days overdue, salesperson and the last contact note.
// - AC3: filters branch and age. AC4: outcome with a date, mark done; overdue stays.
// - AC5: payment of the balance clears overdue and closes the open task.
// - AC6/AC7: HR and teachers: not in the menu, 403. Sales: only their own tasks.
const A = SEED.A;
const [B1] = A.branches;
const course = A.records.courses.find((c) => c.branchIds.includes(B1.id) && c.feeVnd > 0)!;
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const vnd = (n: number) => new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND", maximumFractionDigits: 0 }).format(n);
const overdueUrl = (baseURL: string | undefined, q = "") => centerUrl(baseURL, CENTER_A.label, `/staff/tuition/overdue${q}`);
const tasksUrl = (baseURL: string | undefined, q = "") => centerUrl(baseURL, CENTER_A.label, `/staff/tuition/tasks${q}`);

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}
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

const fixtures: ScheduleFixture[] = [];
test.afterEach(async () => {
  const done = fixtures.splice(0);
  await retried(() => deleteFollowUpTasksOf(A, done.map((f) => f.enrolmentId)));
  for (const f of done) await retried(() => deletePaymentFixture(A, f));
  // Open tasks other specs left in branch 1 would page the fixture's task off the first page of the branch list.
  await retried(() => deleteStaleOpenFollowUpTasksIn(A, B1.id, "E2E-OD-"));
});

async function overdueFixture(info: TestInfo) {
  const tag = `${isDesktop(info) ? "D" : "P"}${Date.now().toString(36)}`;
  const name = `Học Viên Quá Hạn ${tag} (mẫu)`;
  const f = await retried(() =>
    insertScheduleFixture(A, {
      code: `E2E-OD-${tag}`.slice(0, 40),
      fullName: name,
      branchId: B1.id,
      courseId: course.id,
      startDate: "2026-09-01",
      priceVnd: 3_000_000,
      instalments: [{ dueDate: "2026-10-01", amountVnd: 3_000_000 }],
    }),
  );
  fixtures.push(f);
  await retried(() => runOverdueSync(A));
  return { ...f, name };
}

const card = (page: Page, name: string) => page.getByTestId("task-card").filter({ hasText: name });
const overdueRow = (page: Page, name: string) => (page.viewportSize()?.width ?? 0) >= 1024 ? page.getByTestId("overdue-row").filter({ hasText: name }) : page.getByTestId("overdue-card").filter({ hasText: name });

test("AC1-AC5: job task, overdue list, outcome with date, done keeps overdue, payment clears both", async ({ page, baseURL }, info) => {
  test.setTimeout(120_000);
  const f = await overdueFixture(info);
  const bm = seedUser(A, "branch_manager");
  const tasks = await followUpTasksOf(A, f.enrolmentId);
  // AC2: one task, for the branch manager because the enrolment has no salesperson.
  expect(tasks).toHaveLength(1);
  expect(tasks[0]).toMatchObject({ status: "open", assigned_user_id: bm.id, kind: "overdue" });

  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  // AC3: the list shows the student, the amount, the days and the note column.
  await page.goto(overdueUrl(baseURL, "?age=30%2B"));
  await expect(page.getByRole("heading", { level: 1, name: "Danh sách quá hạn" })).toBeVisible();
  const row = overdueRow(page, f.name);
  await expect(row).toHaveCount(1);
  await expect(row).toContainText(vnd(3_000_000));
  await expect(row).toContainText("ngày");
  await expect(row).toContainText("Chưa liên hệ");
  await shot(page, info, "overdue-list");
  await noOverflow(page);
  // The age filter: 0-7 days does not hold it.
  await page.goto(overdueUrl(baseURL, "?age=0-7"));
  await contentLoaded(page);
  await expect(overdueRow(page, f.name)).toHaveCount(0);

  // AC4: record the outcome on My tasks, with its date.
  await page.goto(tasksUrl(baseURL));
  await expect(page.getByRole("heading", { level: 1, name: "Việc cần làm" })).toBeVisible();
  const c = card(page, f.name);
  await expect(c).toHaveCount(1);
  await expect(c.getByTestId("task-amount")).toHaveText(vnd(3_000_000));
  await shot(page, info, "my-tasks");
  await noOverflow(page);
  await c.getByLabel("Ghi kết quả liên hệ").fill("Phụ huynh hẹn đóng cuối tuần (mẫu)");
  await c.getByRole("button", { name: "Lưu kết quả" }).click();
  await expect(c.getByTestId("task-outcome")).toHaveText("Phụ huynh hẹn đóng cuối tuần (mẫu)");
  await expect(c).toContainText("Ghi ngày");
  // Marking done closes the follow-up, never the overdue amount.
  await c.getByRole("button", { name: "Đánh dấu hoàn thành" }).click();
  await expect(card(page, f.name)).toHaveCount(0);
  await page.goto(tasksUrl(baseURL, "?status=done"));
  await expect(card(page, f.name)).toHaveCount(1);
  await page.goto(overdueUrl(baseURL, "?age=30%2B"));
  const still = overdueRow(page, f.name);
  await expect(still).toHaveCount(1);
  await expect(still).toContainText("Phụ huynh hẹn đóng cuối tuần (mẫu)");
  const since = new Date(Date.now() - 120_000);
  expect((await auditEntriesOf(A, bm.id, "follow_up_task.updated", since)).length).toBeGreaterThanOrEqual(1);

  // The ledger shows status Quá hạn with the days.
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/tuition/ledger?from=01%2F10%2F2026&to=31%2F10%2F2026"));
  await expect(page.getByTestId("ledger-overdue").filter({ visible: true }).first()).toContainText("Quá hạn");
  await shot(page, info, "ledger-overdue");

  // AC5: the full balance is paid; overdue clears at once and the daily job closes the task.
  await retried(() => recordPaymentFixture(A, f.enrolmentId, { amountVnd: 3_000_000 }));
  await page.goto(overdueUrl(baseURL, "?age=30%2B"));
  await contentLoaded(page);
  await expect(overdueRow(page, f.name)).toHaveCount(0);
});

test("AC5: the open task closes by itself when payment clears the overdue amount", async ({ page: _page }, info) => {
  void _page;
  const f = await overdueFixture(info);
  expect((await followUpTasksOf(A, f.enrolmentId))[0].status).toBe("open");
  await retried(() => recordPaymentFixture(A, f.enrolmentId, { amountVnd: 3_000_000 }));
  // The phone and desktop runs share the center: the other run's job may close it first, same result.
  await retried(() => runOverdueSync(A));
  expect((await followUpTasksOf(A, f.enrolmentId)).map((t) => t.status)).toEqual(["closed"]);
});

test("AC4: a salesperson sees only their own tasks and cannot reassign", async ({ page, baseURL }, info) => {
  const f = await overdueFixture(info); // assigned to the branch manager, not to sales
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(tasksUrl(baseURL, "?scope=branch"));
  await expect(page.getByRole("heading", { level: 1, name: "Việc cần làm" })).toBeVisible();
  await expect(page.getByText(f.name)).toHaveCount(0);
  await expect(page.getByLabel("Hiển thị")).toHaveCount(0);
  await page.goto(overdueUrl(baseURL));
  await contentLoaded(page);
  await expect(page.getByText(f.name)).toHaveCount(0);
  await noOverflow(page);
});

test("a manager sees every task of the branch and reassigns within it", async ({ page, baseURL }, info) => {
  test.setTimeout(120_000);
  const f = await overdueFixture(info);
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(tasksUrl(baseURL, "?scope=branch"));
  const c = card(page, f.name);
  // The branch list is paged (50, oldest due first). The afterEach above removes the open tasks that earlier
  // tests left in branch 1, so the fixture's task is on the first page; clear leftovers from other specs first.
  await retried(() => deleteStaleOpenFollowUpTasksIn(A, B1.id, "E2E-OD-"));
  await page.reload();
  await expect(c).toHaveCount(1);
  const select = c.getByLabel("Giao cho");
  await expect(select).toBeVisible();
  // React removes DOM nodes it did not render when it hydrates the select (checked in #588): an option injected
  // into the server-rendered HTML of a slow, loaded run vanished, and selectOption then waited out the whole
  // 120 s test timeout for it. Inject only after hydration.
  await expectHydrated(select);
  await noOverflow(page);

  // An assignee the database refuses (an HR user has no tuition role): the i18n message, no change.
  const hr = seedUser(A, "hr");
  await select.evaluate((el, id) => {
    const o = document.createElement("option");
    o.value = id;
    o.textContent = "hr";
    el.appendChild(o);
  }, hr.id);
  await select.selectOption(hr.id);
  await c.getByRole("button", { name: "Giao việc" }).click();
  await expect(c.getByRole("alert")).toContainText("Chỉ giao việc được cho nhân viên của chi nhánh này có quyền xem học phí.");
  expect((await followUpTasksOf(A, f.enrolmentId))[0].assigned_user_id).toBe(seedUser(A, "branch_manager").id);

  // A valid assignee (the accountant works at the branch): the task is reassigned.
  const accountant = seedUser(A, "accountant");
  await select.selectOption(accountant.id);
  await c.getByRole("button", { name: "Giao việc" }).click();
  await expect.poll(async () => (await followUpTasksOf(A, f.enrolmentId))[0].assigned_user_id).toBe(accountant.id);
});

for (const role of ["hr", "teacher"] as const) {
  test(`AC7: ${role} has no overdue pages in the menu and both show a refusal`, async ({ page, baseURL }, info) => {
    const since = new Date(Date.now() - 1000);
    await signIn(page, baseURL, CENTER_A.label, role);
    if (!isDesktop(info)) await page.getByRole("button", { name: "Mở menu" }).click();
    await expect(page.getByRole("link", { name: "Danh sách quá hạn" })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Việc cần làm" })).toHaveCount(0);
    for (const url of [overdueUrl(baseURL), tasksUrl(baseURL)]) {
      await page.goto(url);
      await expect(page.getByText("Bạn không có quyền xem trang này")).toBeVisible();
      await expect(page.getByTestId("task-list")).toHaveCount(0);
      await expect(page.getByTestId("overdue-table")).toHaveCount(0);
    }
    expect((await auditEntriesOf(A, seedUser(A, role).id, "permission.denied", since)).length).toBeGreaterThanOrEqual(2);
  });
}

test("both pages are in the menu under Tuition for tuition roles", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  if (!isDesktop(info)) await page.getByRole("button", { name: "Mở menu" }).click();
  await page.getByRole("navigation").getByRole("link", { name: "Danh sách quá hạn" }).first().click();
  await expect(page).toHaveURL(overdueUrl(baseURL));
  await expect(page.getByRole("heading", { level: 1, name: "Danh sách quá hạn" })).toBeVisible();
  await noOverflow(page);
});

test("AC3: owner filters the list by branch and age through the form", async ({ page, baseURL }, info) => {
  test.setTimeout(120_000);
  const f = await overdueFixture(info);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(overdueUrl(baseURL));
  await expect(page.getByTestId("overdue-filters")).toBeVisible();
  const other = A.branches.find((b) => b.id !== B1.id)!;
  const pick = async (branchId: string, ageLabel: string) => {
    await page.locator("#overdue-branch").selectOption(branchId);
    await page.locator("#overdue-age").selectOption({ label: ageLabel });
    await page.getByRole("button", { name: "Lọc", exact: true }).click();
  };
  // Fixture: branch 1, long overdue (> 30 days). Right branch + bucket shows it; wrong ones do not.
  await pick(B1.id, "Trên 30 ngày");
  await expect(overdueRow(page, f.name)).toHaveCount(1);
  await noOverflow(page);
  await pick(other.id, "Trên 30 ngày");
  await expect(overdueRow(page, f.name)).toHaveCount(0);
  await page.goto(overdueUrl(baseURL, `?branch=${B1.id}&age=8-30`));
  await contentLoaded(page);
  await expect(overdueRow(page, f.name)).toHaveCount(0);
  // A made-up branch id shows nothing and no error page.
  await page.goto(overdueUrl(baseURL, `?branch=00000000-0000-4000-8000-000000000000&age=30%2B`));
  await contentLoaded(page);
  await expect(overdueRow(page, f.name)).toHaveCount(0);
  await noOverflow(page);
});

test("AC7: a branch manager cannot reach another center's data by switching subdomain with a valid session", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  const b = SEED.B ? centerUrl(baseURL, "mau-b", "/staff/tuition/overdue") : null;
  if (!b) test.skip();
  const res = await page.goto(b!);
  await contentLoaded(page);
  const body = (await page.locator("body").innerText()).toLowerCase();
  expect(page.url().includes("/staff/tuition/overdue") && res?.status() === 200 && /trung tâm mẫu b/i.test(body) && body.includes("danh sách quá hạn") && !/đăng nhập/.test(body)).toBe(false);
});

// ---- Overdue task follows the enrolment at once, without the daily job (issue #257) ----
const [, B2] = A.branches;
const course2 = A.records.courses.find((c) => c.branchIds.includes(B2.id) && c.feeVnd > 0)!;
const TZ = "Asia/Ho_Chi_Minh";
const todayLocal = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const shiftDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const dmy = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const enrolmentUrl = (baseURL: string | undefined, f: { studentId: string; enrolmentId: string }) => centerUrl(baseURL, CENTER_A.label, `/staff/students/${f.studentId}/enrolments/${f.enrolmentId}`);

/** A branch 2 enrolment (the seeded salesperson's branch) overdue since 40 days ago, with its task opened by the daily job. */
async function overdueFixtureB2(info: TestInfo, label: string) {
  const tag = `${label}${isDesktop(info) ? "D" : "P"}${Date.now().toString(36)}`;
  const due = shiftDays(todayLocal(), -40);
  const f = await retried(() =>
    insertScheduleFixture(A, {
      code: `E2E-OX-${tag}`.slice(0, 40),
      fullName: `Học Viên Quá Hạn Hai ${tag} (mẫu)`,
      branchId: B2.id,
      courseId: course2.id,
      startDate: shiftDays(due, -30),
      priceVnd: 3_000_000,
      instalments: [{ dueDate: due, amountVnd: 3_000_000 }],
    }),
  );
  fixtures.push(f);
  return f;
}

test("#257: a salesperson's payment clearing the overdue amount closes the task at once (assigned to someone else); a void reopens it", async ({ page, baseURL }, info) => {
  test.setTimeout(120_000);
  const sales = seedUser(A, "sales");
  const x = await overdueFixtureB2(info, "X");
  const y = await overdueFixtureB2(info, "Y");
  // The daily job opens both tasks, once (the only time it runs in this test).
  await retried(() => runOverdueSync(A));
  for (const f of [x, y]) {
    const t = await followUpTasksOf(A, f.enrolmentId);
    expect(t.map((r) => r.status)).toEqual(["open"]);
    expect(t[0].assigned_user_id).not.toBe(sales.id);
  }

  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(enrolmentUrl(baseURL, x));
  await page.getByTestId("enrolment-tuition").getByTestId("record-payment").click();
  const dialog = page.getByTestId("record-payment-dialog");
  await dialog.getByLabel("Số tiền (đồng)").fill("3000000");
  await dialog.getByLabel("Hình thức thanh toán").click();
  await page.getByRole("option", { name: "Tiền mặt" }).click();
  await dialog.getByRole("button", { name: "Ghi nhận", exact: true }).click();
  await expect(dialog.getByTestId("record-payment-done")).toBeVisible();
  await noOverflow(page);
  // No daily job: the task of this enrolment is already closed, the other enrolment's is untouched.
  expect((await followUpTasksOf(A, x.enrolmentId)).map((t) => t.status)).toEqual(["closed"]);
  expect((await followUpTasksOf(A, y.enrolmentId)).map((t) => [t.status, t.assigned_user_id !== sales.id])).toEqual([["open", true]]);
  await dialog.getByRole("button", { name: "Đóng", exact: true }).first().click();

  // The sales user's own payment of today is voided: the enrolment owes the overdue amount again.
  const stored = await paymentsOf(A, x.enrolmentId);
  expect(stored).toHaveLength(1);
  await page.getByTestId("payment-list").getByTestId("payment-item").first().getByTestId("void-payment").click();
  const voidDialog = page.getByTestId("void-payment-dialog");
  await voidDialog.getByLabel("Lý do hủy").fill("Nhập nhầm (mẫu)");
  await voidDialog.getByTestId("void-payment-confirm").click();
  await expect(voidDialog.getByTestId("void-payment-done")).toBeVisible();
  const reopened = await followUpTasksOf(A, x.enrolmentId);
  expect(reopened.filter((t) => t.status === "open")).toHaveLength(1);
  expect(reopened.every((t) => t.kind === "overdue")).toBe(true);
  expect((await followUpTasksOf(A, y.enrolmentId)).map((t) => t.status)).toEqual(["open"]);
});

test("#257: saving a payment schedule with a past due date opens the overdue task at once; moving it to the future closes it", async ({ page, baseURL }, info) => {
  test.setTimeout(120_000);
  const tag = `${isDesktop(info) ? "D" : "P"}${Date.now().toString(36)}`;
  const due = shiftDays(todayLocal(), -40);
  // Priced and enrolled, but no schedule yet: nothing is owed on a date, so no task.
  const f = await retried(() =>
    insertScheduleFixture(A, { code: `E2E-OS-${tag}`.slice(0, 40), fullName: `Học Viên Lịch Quá Hạn ${tag} (mẫu)`, branchId: B1.id, courseId: course.id, startDate: due, priceVnd: 3_000_000 }),
  );
  fixtures.push(f);
  expect(await followUpTasksOf(A, f.enrolmentId)).toEqual([]);

  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(enrolmentUrl(baseURL, f));
  // The proposal is one instalment of the whole price due on the start date (40 days ago).
  await expect(page.getByLabel("Hạn đóng")).toHaveValue(dmy(due));
  await page.getByRole("button", { name: "Lưu lịch đóng học phí" }).click();
  await expect(page.getByText("Đã lưu lịch đóng học phí.")).toBeVisible();
  await noOverflow(page);
  const opened = await followUpTasksOf(A, f.enrolmentId);
  expect(opened.map((t) => [t.status, t.kind])).toEqual([["open", "overdue"]]);

  // The schedule moves the due date to the future: the task closes at once. (Reload: the editor remounts after a save.)
  await page.reload();
  await expect(page.getByLabel("Hạn đóng")).toHaveValue(dmy(due));
  await page.getByLabel("Hạn đóng").fill(dmy(shiftDays(todayLocal(), 30)));
  await page.getByRole("button", { name: "Lưu lịch đóng học phí" }).click();
  // The first save's message may still be on screen: wait for the new date in the database.
  const future = shiftDays(todayLocal(), 30);
  await expect.poll(async () => (await instalmentsOf(A, f.enrolmentId)).map((i) => i.due_date)).toEqual([future]);
  expect((await followUpTasksOf(A, f.enrolmentId)).map((t) => t.status)).toEqual(["closed"]);
});
