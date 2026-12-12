import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { addDays, toLocal } from "../../src/features/classes/plan";
import { todayIn } from "../../src/lib/format/date";
import { CENTER_A, centerUrl } from "./center-url";
import {
  attendFixture,
  classPlacesOf,
  deletePausesOf,
  deletePaymentFixture,
  deleteRosterFixture,
  enrolmentAndStudentOf,
  insertScheduleFixture,
  insertTimetableFixture,
  pausesOf,
  recordPaymentFixture,
  refundCommissionJobsOf,
  refundsOf,
  runCommissionAccrual,
  SEED,
  seedUser,
  type RosterFixture,
  type ScheduleFixture,
} from "./db";
import { signIn } from "./sign-in";

// Issue #155 AC2 (refund, pause; transfer is tests/e2e/transfer.spec.ts): journeys that follow the money and the
// roster across screens, at 375 px and 1280 px.
//  1. A salesperson's enrolment is paid; the accrual job gives them a "Thu tiền" line. The accountant asks for a
//     partial refund, the owner approves; the balance on the enrolment page follows, the class place stays, and after
//     the accrual job the salesperson's commission page holds a NEGATIVE refund line next to the payment line.
//  2. The branch manager pauses an enrolment from today; the teacher's attendance sheet of a session inside the pause
//     no longer lists the student (the other student stays), and cancelling the pause brings the student back.
// Fixtures are tagged per run and removed afterwards.
const A = SEED.A;
const [A1, A2] = A.branches;
const TZ = "Asia/Ho_Chi_Minh";
const SALES = seedUser(A, "sales");
const [T1] = A.records.schedule.teachers;
const course = (branchId: string) => A.records.courses.find((c) => c.branchIds.includes(branchId) && c.billingUnit === "sessions" && c.feeVnd > 0)!;
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const vnd = (n: number) => new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND", maximumFractionDigits: 0 }).format(n);
const digits = (s: string | null) => Number((s ?? "").replace(/[^\d-]/g, ""));
const display = (iso: string) => iso.split("-").reverse().join("/");

async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

const money: ScheduleFixture[] = [];
const rosters: { f: RosterFixture; enrolmentIds: string[] }[] = [];
test.afterEach(async () => {
  for (const f of money.splice(0)) await deletePaymentFixture(A, f);
  for (const r of rosters.splice(0)) {
    for (const id of r.enrolmentIds) await deletePausesOf(A, id);
    await deleteRosterFixture(A, r.f);
  }
});

test("a refund lowers the balance and, after the accrual job, shows as a negative line on the salesperson's commission page", async ({ page, baseURL }, info) => {
  test.setTimeout(150_000);
  const tag = `${isDesktop(info) ? "D" : "P"}${Date.now().toString(36)}`;
  const name = `Học Viên Hoàn Tuần 4 ${tag} (mẫu)`;
  const c = course(A2.id);
  const f = await insertScheduleFixture(A, {
    code: `E2E-W4R-${tag}`.slice(0, 40),
    fullName: name,
    branchId: A2.id,
    courseId: c.id,
    startDate: addDays(todayIn(TZ), -30),
    priceVnd: 6_000_000,
    salespersonUserId: SALES.id,
  });
  money.push(f);
  const receipt = await recordPaymentFixture(A, f.enrolmentId, { amountVnd: 4_000_000 });
  await attendFixture(A, f, { code: `E2E-W4R-${tag}`.slice(0, 30), branchId: A2.id, courseId: c.id, teacherId: T1.id, count: 4 });
  await runCommissionAccrual(A);
  const enrolmentUrl = centerUrl(baseURL, CENTER_A.label, `/staff/students/${f.studentId}/enrolments/${f.enrolmentId}`);
  const commissionUrl = centerUrl(baseURL, CENTER_A.label, "/staff/commission");
  const lineOf = (p: Page) => p.getByTestId(isDesktop(info) ? "commission-line" : "commission-line-card").filter({ hasText: name });

  // Before the refund the salesperson has exactly the payment line, positive.
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(commissionUrl);
  await expect(lineOf(page)).toHaveCount(1);
  await expect(lineOf(page)).toContainText("Thu tiền");
  await expect(lineOf(page)).toContainText(receipt.number);
  await page.context().clearCookies();

  // The accountant asks for a partial refund: 4 sessions returned, 1.000.000 released and paid back.
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(enrolmentUrl);
  const card = page.getByTestId("enrolment-refund");
  await card.getByTestId("request-refund").click();
  const d = page.getByTestId("request-refund-dialog");
  await d.getByTestId("refund-kind").click();
  await page.getByRole("option", { name: "Hoàn một phần, học viên vẫn học tiếp" }).click();
  await d.getByLabel("Số buổi trả lại").fill("4");
  await d.getByLabel("Học phí không còn phải đóng").fill("1000000");
  await d.getByLabel("Số tiền hoàn").fill("1000000");
  await d.getByTestId("refund-reason").fill("Gia đình xin giảm số buổi (mẫu)");
  await d.getByTestId("request-refund-save").click();
  await expect(d.getByTestId("request-refund-done")).toBeVisible();
  await d.getByTestId("request-refund-done").getByRole("button", { name: "Đóng" }).click();
  await page.context().clearCookies();

  // The owner approves with a method.
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(enrolmentUrl);
  await page.getByTestId("approve-refund").click();
  const ad = page.getByTestId("approve-refund-dialog");
  await ad.getByLabel("Hình thức hoàn học phí").click();
  await page.getByRole("option", { name: "Tiền mặt" }).click();
  await ad.getByTestId("decide-refund-confirm").click();
  await expect(ad.getByTestId("decide-refund-done")).toBeVisible();
  await ad.getByTestId("decide-refund-done").getByRole("button", { name: "Đóng" }).click();

  // Balance: 6.000.000 - 1.000.000 released - (4.000.000 paid - 1.000.000 refunded) = 2.000.000; still active, still in class.
  await expect(card.getByTestId("refund-status")).toHaveText("Đã duyệt");
  await expect(page.getByTestId("enrolment-status")).toHaveText("Đang học");
  await expect(page.getByTestId("enrolment-tuition").getByTestId("tuition-balance")).toContainText(vnd(2_000_000));
  expect(await refundsOf(A, f.enrolmentId)).toMatchObject([{ status: "approved", amount_vnd: "1000000", sessions_returned: 4, ends_enrolment: false }]);
  expect((await enrolmentAndStudentOf(A, f)).enrolment_status).toBe("active");
  expect((await classPlacesOf(A, f.enrolmentId)).map((p) => p.left_on)).toEqual([null]);
  expect(await refundCommissionJobsOf(A, f.enrolmentId)).toBe(1);
  await noOverflow(page);
  await page.context().clearCookies();

  // The job reverses commission: the salesperson now has the payment line and a negative refund line.
  await runCommissionAccrual(A);
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(commissionUrl);
  const lines = lineOf(page);
  await expect(lines).toHaveCount(2);
  const paid = lines.filter({ hasText: "Thu tiền" });
  const back = lines.filter({ hasText: "Hoàn học phí" });
  await expect(paid).toHaveCount(1);
  await expect(back).toHaveCount(1);
  const amountOf = (l: ReturnType<typeof lineOf>) => (isDesktop(info) ? l.getByTestId("commission-line-amount") : l.locator("dd").last());
  const earned = digits(await amountOf(paid).textContent());
  const taken = digits(await amountOf(back).textContent());
  expect(earned).toBeGreaterThan(0);
  expect(taken).toBeLessThan(0);
  // Only part of the payment was refunded, so less than the whole commission is taken back.
  expect(Math.abs(taken)).toBeLessThan(earned);
  await noOverflow(page);
});

test("a pause takes the student off the teacher's attendance sheet for sessions inside it, and cancelling the pause brings the student back", async ({ page, baseURL }, info) => {
  test.setTimeout(150_000);
  const tag = `${isDesktop(info) ? "D" : "P"}${Date.now().toString(36)}`;
  const now = new Date();
  const startsAt = new Date(now.getTime() - 20 * 60_000);
  const names = [`Học Viên Bảo Lưu Tuần 4 An ${tag} (Mẫu)`, `Học Viên Bảo Lưu Tuần 4 Bình ${tag} (Mẫu)`];
  const f = await insertTimetableFixture(A, {
    code: `E2E-W4P-${tag}`.slice(0, 30),
    branchId: A1.id,
    courseId: course(A1.id).id,
    teacherId: T1.id,
    startDate: addDays(todayIn(TZ, now), -7),
    names,
    sessions: [{ startsAt, endsAt: new Date(startsAt.getTime() + 90 * 60_000) }],
  });
  rosters.push({ f, enrolmentIds: f.students.map((s) => s.enrolmentId) });
  const [an, binh] = f.students;
  const sheet = centerUrl(baseURL, CENTER_A.label, `/teacher/sessions/${f.sessionIds[0]}/attendance`);
  const rows = (p: Page) => p.locator("[data-student-id]");
  const day = toLocal(startsAt, TZ).date;

  await signIn(page, baseURL, CENTER_A.label, "teacher");
  await page.goto(sheet);
  await expect(rows(page)).toHaveCount(2);
  await page.context().clearCookies();

  // The branch manager pauses An from the session's day for a week.
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${an.id}/enrolments/${an.enrolmentId}`));
  const card = page.getByTestId("enrolment-pauses");
  await card.getByTestId("pause-open").click();
  const dlg = page.getByTestId("pause-dialog");
  await dlg.getByTestId("pause-from").fill(display(day));
  await dlg.getByTestId("pause-to").fill(display(addDays(day, 7)));
  await dlg.getByTestId("pause-reason").fill("Gia đình đi xa (mẫu)");
  await dlg.getByTestId("pause-save").click();
  await expect(dlg.getByTestId("pause-done")).toBeVisible();
  await dlg.getByTestId("pause-done-close").click();
  const [p] = await pausesOf(A, an.enrolmentId);
  expect(p).toMatchObject({ starts_on: day, ends_on: addDays(day, 7), status: "active" });
  await noOverflow(page);
  await page.context().clearCookies();

  // The teacher's sheet lists only the other student.
  await signIn(page, baseURL, CENTER_A.label, "teacher");
  await page.goto(sheet);
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText(binh.fullName);
  await expect(page.getByText(an.fullName)).toHaveCount(0);
  await page.context().clearCookies();

  // Cancelling the pause puts the student back on the sheet.
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${an.id}/enrolments/${an.enrolmentId}`));
  await page.getByTestId("enrolment-pauses").getByTestId("pause-cancel").click();
  await page.getByTestId("pause-cancel-confirm").click();
  await expect(page.getByTestId("enrolment-pauses").locator('[data-phase="cancelled"]')).toHaveCount(1);
  await page.context().clearCookies();
  await signIn(page, baseURL, CENTER_A.label, "teacher");
  await page.goto(sheet);
  await expect(rows(page)).toHaveCount(2);
  await expect(page.getByText(an.fullName)).toBeVisible();
});
