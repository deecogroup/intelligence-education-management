import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { addDays } from "../../src/features/classes/plan";
import { todayIn } from "../../src/lib/format/date";
import { CENTER_A, CENTER_B, centerUrl } from "./center-url";
import {
  addActiveEnrolment,
  attendFixture,
  auditEntriesOfEnrolment,
  auditEntriesOfEntity,
  classPlacesOf,
  clearSettings,
  deletePaymentFixture,
  enrolmentAndStudentOf,
  insertScheduleFixture,
  putSetting,
  recordPaymentFixture,
  recordRefundFixture,
  refundCommissionJobsOf,
  refundsOf,
  requestRefundFixture,
  SEED,
  seedUser,
  type ScheduleFixture,
  type SeedCenter,
} from "./db";
import { signIn } from "./sign-in";
import { contentLoaded } from "./loaded";

// Refund flow (issue #121) on the seeded fake centers, at 375 px and 1280 px (both projects run
// the visible tests; permission, isolation and settings checks run once, on the desktop project).
// Each test makes its own fake student, enrolment, payment (and class with attendance), removed
// afterwards with the refunds, their commission requests and audit entries. Audit entries are
// found by the enrolment they are about, never by "newest of this user": the phone and desktop
// projects run side by side as the same seed users.
// - AC1: the proposal for a sessions course (unused sessions x price per session) and a months
//   course (unused days), the summary of sessions used and left; changing the amount asks for a
//   reason; "use the proposal" takes it back.
// - AC2, AC3, AC6: the accountant requests, a branch manager approves with a method and a date;
//   the balance and the tuition ledger change; a full refund ends the enrolment and closes its
//   class places, a partial one keeps it and its remaining sessions; one commission request;
//   audit entries; a double click writes one request.
// - Settings (center B, so center A's tests never see them): approval switched off records at
//   once; self-approval is refused unless allowed.
// - AC4: the leaving question only without another active enrolment; "left" sets Đã nghỉ.
// - AC5: sales only request; HR and teachers get 403; other branch and other center: 404.
// - Void warning after a refund (defaults row 132).
const A = SEED.A;
const B = SEED.B;
const [A1, A2] = A.branches;
const [BB1] = B.branches;
const TZ = "Asia/Ho_Chi_Minh";
const sessionsCourse = (t: SeedCenter, branchId: string, skip?: string) =>
  t.records.courses.find((c) => c.branchIds.includes(branchId) && c.billingUnit === "sessions" && c.feeVnd > 0 && c.id !== skip)!;
const monthsCourse = (t: SeedCenter, branchId: string) => t.records.courses.find((c) => c.branchIds.includes(branchId) && c.billingUnit === "months" && c.feeVnd > 0)!;
const teacherOf = (t: SeedCenter) => t.records.schedule.teachers[0];
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const vnd = (n: number) => new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND", maximumFractionDigits: 0 }).format(n);
const REASON_REQUIRED = "Vui lòng nhập lý do hoàn học phí.";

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

const fixtures: { center: SeedCenter; f: ScheduleFixture }[] = [];
test.afterEach(async () => {
  for (const { center, f } of fixtures.splice(0)) await deletePaymentFixture(center, f);
});

type FixtureOptions = { center?: SeedCenter; branchId?: string; courseId?: string; priceVnd?: number; paidVnd?: number; startDate?: string; attended?: number; due?: string };
type Fx = ScheduleFixture & { name: string; center: SeedCenter; branchId: string; courseId: string; paidVnd: number; label: CenterLabel };
type CenterLabel = typeof CENTER_A.label | typeof CENTER_B.label;

async function fixture(info: TestInfo, label: string, o: FixtureOptions = {}): Promise<Fx> {
  const center = o.center ?? A;
  const branchId = o.branchId ?? center.branches[0].id;
  const courseId = o.courseId ?? sessionsCourse(center, branchId).id;
  const tag = `${label}${isDesktop(info) ? "D" : "P"}${Date.now().toString(36)}`;
  const priceVnd = o.priceVnd ?? 6_000_000;
  const paidVnd = o.paidVnd ?? 3_000_000;
  const name = `Học Viên Hoàn Học Phí ${tag} (mẫu)`;
  const f = await insertScheduleFixture(center, {
    code: `E2E-RF-${tag}`.slice(0, 40),
    fullName: name,
    branchId,
    courseId,
    // Attended sessions are in the past, so the course started before them.
    startDate: o.startDate ?? (o.attended ? addDays(todayIn(TZ), -30) : "2027-01-04"),
    priceVnd,
    // Due in a far-future month of its own per project, so the ledger filter isolates the fixture.
    instalments: o.due ? [{ dueDate: o.due, amountVnd: priceVnd }] : undefined,
  });
  fixtures.push({ center, f });
  if (paidVnd > 0) await recordPaymentFixture(center, f.enrolmentId, { amountVnd: paidVnd });
  if (o.attended) await attendFixture(center, f, { code: `E2E-RF-${tag}`.slice(0, 30), branchId, courseId, teacherId: teacherOf(center).id, count: o.attended });
  return { ...f, name, center, branchId, courseId, paidVnd, label: center === B ? CENTER_B.label : CENTER_A.label };
}

const enrolmentPath = (f: ScheduleFixture) => `/staff/students/${f.studentId}/enrolments/${f.enrolmentId}`;
const enrolmentUrl = (baseURL: string | undefined, f: Fx) => centerUrl(baseURL, f.label, enrolmentPath(f));

/** A new session of `role` on the fixture's center, on the fixture's enrolment page. */
async function open(page: Page, baseURL: string | undefined, f: Fx, role: string) {
  await page.context().clearCookies();
  await signIn(page, baseURL, f.label, role);
  await page.goto(enrolmentUrl(baseURL, f));
  await contentLoaded(page);
}

const card = (page: Page) => page.getByTestId("enrolment-refund");
const requestDialog = (page: Page) => page.getByTestId("request-refund-dialog");

/** Fills the request dialog (the amount and released are only touched when given) and sends it. */
async function sendRequest(page: Page, o: { reason: string; amount?: string; released?: string; sessions?: string; partial?: boolean; method?: string; paidOn?: string }) {
  const d = requestDialog(page);
  if (o.partial) {
    await d.getByTestId("refund-kind").click();
    await page.getByRole("option", { name: "Hoàn một phần, học viên vẫn học tiếp" }).click();
  }
  if (o.sessions !== undefined) await d.getByLabel("Số buổi trả lại").fill(o.sessions);
  if (o.released !== undefined) await d.getByLabel("Học phí không còn phải đóng").fill(o.released);
  if (o.amount !== undefined) await d.getByLabel("Số tiền hoàn").fill(o.amount);
  if (o.method) {
    await d.getByLabel(/^Hình thức hoàn học phí/).click();
    await page.getByRole("option", { name: o.method }).click();
  }
  if (o.paidOn !== undefined) await d.getByLabel(/^Ngày hoàn học phí/).fill(o.paidOn);
  await d.getByTestId("refund-reason").fill(o.reason);
  await d.getByTestId("request-refund-save").click();
}

async function closeDone(page: Page) {
  const done = requestDialog(page).getByTestId("request-refund-done");
  await expect(done).toBeVisible();
  await done.getByRole("button", { name: "Đóng" }).click();
}

async function approve(page: Page, method = "Chuyển khoản") {
  await page.getByTestId("approve-refund").click();
  const dialog = page.getByTestId("approve-refund-dialog");
  await dialog.getByLabel("Hình thức hoàn học phí").click();
  await page.getByRole("option", { name: method }).click();
  await dialog.getByTestId("decide-refund-confirm").click();
  await expect(dialog.getByTestId("decide-refund-done")).toBeVisible();
  await dialog.getByTestId("decide-refund-done").getByRole("button", { name: "Đóng" }).click();
}

/** What the proposal should be for a sessions course (defaults rows 11, 33, 130): unused x price per session, rounded to the đồng. */
function sessionsProposal(o: { sessions: number; used: number; price: number; paid: number }) {
  const left = o.sessions - o.used;
  const released = Math.round((o.price * left) / o.sessions);
  return { left, released, amount: Math.min(o.paid, Math.max(o.paid - (o.price - released), 0)) };
}

test("AC1, AC2, AC4, AC6: the accountant requests, the branch manager approves, the enrolment ends, the balance and ledger change and the manager says the student left", async ({ page, baseURL }, info) => {
  const month = isDesktop(info) ? "05" : "06";
  const f = await fixture(info, "H", { due: `2031-${month}-10`, attended: 0 });
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  // Before the refund the ledger lists it: 3 000 000 paid of 6 000 000, due that month.
  const ledgerUrl = centerUrl(baseURL, CENTER_A.label, `/staff/tuition/ledger?from=01%2F${month}%2F2031&to=28%2F${month}%2F2031`);
  const ledgerRows = (pg: Page) => pg.locator((pg.viewportSize()?.width ?? 0) >= 1024 ? '[data-testid="ledger-row"]' : '[data-testid="ledger-card"]').filter({ hasText: f.name });
  await page.goto(ledgerUrl);
  await expect(ledgerRows(page)).toHaveCount(1);
  await expect(ledgerRows(page)).toContainText(vnd(3_000_000));
  await expect(ledgerRows(page)).toContainText("Đóng một phần");
  await page.goto(enrolmentUrl(baseURL, f));
  await expect(card(page).getByTestId("refund-paid")).toHaveText(vnd(3_000_000));
  await expect(card(page).getByTestId("refund-list-empty")).toBeVisible();
  await expect(page.getByTestId("enrolment-tuition").getByTestId("tuition-balance")).toContainText(vnd(3_000_000));
  await shot(page, info, "refund-card");
  await noOverflow(page);

  await card(page).getByTestId("request-refund").click();
  const dialog = requestDialog(page);
  await expect(dialog.getByTestId("refund-proposal")).toContainText("Còn");
  // Prefilled from the proposal: nothing has been attended, so the unused value is the whole price and
  // the money back is what was paid.
  await expect(dialog.getByLabel("Số tiền hoàn")).toHaveValue("3.000.000");
  await shot(page, info, "refund-request");
  await noOverflow(page);
  // The reason is required.
  await dialog.getByTestId("request-refund-save").click();
  await expect(dialog.getByText(REASON_REQUIRED)).toBeVisible();
  await dialog.getByTestId("refund-reason").fill("Gia đình chuyển nhà");
  await dialog.getByTestId("request-refund-save").click();
  await expect(dialog.getByTestId("request-refund-done")).toContainText("đang chờ duyệt");
  await closeDone(page);
  await expect(card(page).getByTestId("refund-status")).toHaveText("Chờ duyệt");
  // The accountant is not an approver while approval is required; a pending request changes no figure.
  await expect(card(page).getByTestId("approve-refund")).toHaveCount(0);
  await expect(card(page).getByTestId("refund-paid")).toHaveText(vnd(3_000_000));
  const requested = await auditEntriesOfEnrolment(A, "refund.requested", f.enrolmentId);
  expect(requested).toHaveLength(1);
  expect(requested[0]).toMatchObject({
    entity_type: "refund",
    branch_id: A1.id,
    actor_user_id: seedUser(A, "accountant").id,
    data: { enrolmentId: f.enrolmentId, endsEnrolment: true, approvedAtOnce: false },
  });
  expect((await refundsOf(A, f.enrolmentId)).map((r) => [r.status, r.amount_vnd, r.ends_enrolment])).toEqual([["requested", "3000000", true]]);
  expect(await refundCommissionJobsOf(A, f.enrolmentId)).toBe(0);

  // The branch manager approves (a new session).
  await open(page, baseURL, f, "branch_manager");
  await shot(page, info, "refund-pending");
  await approve(page);
  await shot(page, info, "refund-approve");
  await expect(card(page).getByTestId("refund-status")).toHaveText("Đã duyệt");
  // The balance changes: paid and still owed both go to 0 (the unused price is released).
  await expect(card(page).getByTestId("refund-paid")).toHaveText(vnd(0));
  await expect(page.getByTestId("enrolment-tuition").getByTestId("tuition-paid")).toHaveText(vnd(0));
  await expect(page.getByTestId("enrolment-status")).toHaveText("Đã hoàn học phí");
  // One commission reversal request, even after the page is read again (AC3).
  expect(await refundCommissionJobsOf(A, f.enrolmentId)).toBe(1);
  await page.reload();
  expect(await refundCommissionJobsOf(A, f.enrolmentId)).toBe(1);
  const refund = (await refundsOf(A, f.enrolmentId))[0];
  expect(refund).toMatchObject({ status: "approved", amount_vnd: "3000000", ends_enrolment: true });
  expect((await enrolmentAndStudentOf(A, f)).enrolment_status).toBe("finished");

  // AC4: no other active enrolment, so the manager is asked whether the student has left.
  const prompt = page.getByTestId("leave-prompt");
  await expect(prompt).toBeVisible();
  // The confirmation live region is in the page, empty, before saving (screen readers must see it before the text arrives; issue #545).
  const liveRegion = page.getByTestId("leave-status");
  await expect(liveRegion).toHaveAttribute("role", "status");
  await expect(liveRegion).toBeEmpty();
  // A reason is needed to say "left".
  await prompt.getByTestId("leave-yes").click();
  await expect(prompt).toBeVisible();
  expect((await enrolmentAndStudentOf(A, f)).student_status).not.toBe("left");
  await prompt.getByLabel("Lý do ngừng học").click();
  await page.getByRole("option", { name: "Chuyển nơi ở" }).click();
  await shot(page, info, "refund-leave");
  await prompt.getByTestId("leave-yes").click();
  await expect(page.getByTestId("leave-done")).toBeVisible();
  expect(await enrolmentAndStudentOf(A, f)).toMatchObject({ student_status: "left", leaving_reason: "moved" });
  const left = await auditEntriesOfEntity(A, "student.updated", f.studentId);
  expect(left).toHaveLength(1);
  expect(left[0]).toMatchObject({ entity_type: "student", branch_id: A1.id });
  const approved = await auditEntriesOfEnrolment(A, "refund.approved", f.enrolmentId);
  expect(approved).toHaveLength(1);
  expect(approved[0]).toMatchObject({ entity_type: "refund", entity_id: refund.id, actor_user_id: seedUser(A, "branch_manager").id, data: { enrolmentId: f.enrolmentId, method: "bank_transfer", endsEnrolment: true } });
  await noOverflow(page);

  // The ledger no longer lists it as owing anything due in the month: the 3 000 000 went back and the rest was released.
  await page.goto(ledgerUrl);
  await contentLoaded(page);
  await expect(ledgerRows(page)).toHaveCount(0);
});

test("AC1: sessions proposal after attendance (unused sessions x price per session); a changed amount needs a reason, the proposal can be restored; a double click sends one request", async ({ page, baseURL }, info) => {
  const course = sessionsCourse(A, A1.id);
  const sessions = course.sessionCount!;
  const used = 5;
  const f = await fixture(info, "S", { attended: used, courseId: course.id });
  const p = sessionsProposal({ sessions, used, price: f.priceVnd, paid: 3_000_000 });
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(enrolmentUrl(baseURL, f));
  await expect(card(page).getByTestId("refund-sessions-used")).toHaveText(`${used} / ${sessions}`);
  await expect(card(page).getByTestId("refund-sessions-left")).toHaveText(String(p.left));
  await card(page).getByTestId("request-refund").click();
  const d = requestDialog(page);
  await expect(d.getByTestId("refund-proposal")).toContainText(`Còn ${p.left} trong ${sessions} buổi chưa học. Học phí các buổi chưa học: ${vnd(p.released)}. Số tiền hoàn đề xuất: ${vnd(p.amount)}.`);
  await expect(d.getByLabel("Số buổi trả lại")).toHaveValue(String(p.left));
  await expect(d.getByLabel("Học phí không còn phải đóng")).toHaveValue(new Intl.NumberFormat("vi-VN").format(p.released));
  await expect(d.getByLabel("Số tiền hoàn")).toHaveValue(new Intl.NumberFormat("vi-VN").format(p.amount));
  // At the proposed figures there is no "changed" warning; changing the amount shows it, and the reason stays required.
  await expect(d.getByTestId("refund-amount-changed")).toHaveCount(0);
  await d.getByLabel("Số tiền hoàn").fill("1000000");
  await expect(d.getByTestId("refund-amount-changed")).toContainText("Số tiền khác với đề xuất");
  await shot(page, info, "refund-changed");
  await d.getByTestId("request-refund-save").click();
  await expect(d.getByText(REASON_REQUIRED)).toBeVisible();
  // Using the proposal takes the figures back.
  await d.getByTestId("refund-use-proposal").click();
  await expect(d.getByTestId("refund-amount-changed")).toHaveCount(0);
  await expect(d.getByLabel("Số tiền hoàn")).toHaveValue(new Intl.NumberFormat("vi-VN").format(p.amount));
  // Change again, give the reason, double click: one request with the changed amount.
  await d.getByLabel("Số tiền hoàn").fill("1000000");
  await d.getByTestId("refund-reason").fill("Giảm theo thỏa thuận với phụ huynh");
  await d.getByTestId("request-refund-save").dblclick();
  await closeDone(page);
  const rows = await refundsOf(A, f.enrolmentId);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ status: "requested", amount_vnd: "1000000", sessions_returned: p.left, ends_enrolment: true });
  const audit = await auditEntriesOfEnrolment(A, "refund.requested", f.enrolmentId);
  expect(audit).toHaveLength(1);
});

test("AC1: months proposal is the unused days of the course (earned-tuition model)", async ({ page, baseURL }, info) => {
  const course = monthsCourse(A, A2.id);
  const today = todayIn(TZ);
  const start = addDays(today, -30);
  const f = await fixture(info, "M", { branchId: A2.id, courseId: course.id, startDate: start });
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(enrolmentUrl(baseURL, f));
  await card(page).getByTestId("request-refund").click();
  const text = (await requestDialog(page).getByTestId("refund-proposal").innerText()).replace(/\s+/g, " ");
  const m = /Còn (\d+) trong (\d+) ngày chưa học\. Học phí các ngày chưa học: ([\d.]+)\s*₫\. Số tiền hoàn đề xuất: ([\d.]+)\s*₫\./.exec(text);
  expect(m, text).not.toBeNull();
  const [left, total] = [Number(m![1]), Number(m![2])];
  // Three months: 89 to 92 days. 30 days (start to the day before today, both included) are used.
  expect(total).toBeGreaterThanOrEqual(89);
  expect(total).toBeLessThanOrEqual(92);
  expect(total - left).toBe(30);
  const released = Math.round((f.priceVnd * left) / total);
  const money = (s: string) => Number(s.replace(/\D/g, ""));
  expect(Math.abs(money(m![3]) - released)).toBeLessThanOrEqual(1);
  expect(money(m![4])).toBe(Math.min(3_000_000, Math.max(3_000_000 - (f.priceVnd - money(m![3])), 0)));
  await expect(card(page).getByText("Số ngày đã học")).toBeVisible();
  await expect(requestDialog(page).getByLabel("Số tiền hoàn")).toHaveValue(new Intl.NumberFormat("vi-VN").format(money(m![4])));
  // No session count field for a months course.
  await expect(requestDialog(page).getByLabel("Số buổi trả lại")).toHaveCount(0);
  await noOverflow(page);
  await shot(page, info, "refund-months");
});

test("AC2, AC3: a partial refund keeps the enrolment active with the remaining sessions and class place; the balance and the commission request follow", async ({ page, baseURL }, info) => {
  const course = sessionsCourse(A, A1.id);
  const sessions = course.sessionCount!;
  const f = await fixture(info, "P", { attended: 4, courseId: course.id });
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(enrolmentUrl(baseURL, f));
  await card(page).getByTestId("request-refund").click();
  // Return 4 sessions worth 1 000 000, pay back 1 000 000.
  await sendRequest(page, { partial: true, sessions: "4", released: "1000000", amount: "1000000", reason: "Phụ huynh xin giảm số buổi" });
  await closeDone(page);
  await expect(card(page).getByTestId("refund-item")).toContainText("Học viên vẫn học tiếp");
  await open(page, baseURL, f, "branch_manager");
  await approve(page, "Tiền mặt");
  await expect(card(page).getByTestId("refund-status")).toHaveText("Đã duyệt");
  // Still active, still in class, the remaining sessions stay (24 - 4 attended; 4 returned are noted).
  await expect(page.getByTestId("enrolment-status")).toHaveText("Đang học");
  await expect(card(page).getByTestId("refund-paid")).toHaveText(vnd(2_000_000));
  await expect(page.getByTestId("enrolment-tuition").getByTestId("tuition-balance")).toContainText(vnd(3_000_000));
  await expect(card(page).getByText("Số buổi đã trả lại")).toBeVisible();
  await expect(card(page).getByTestId("refund-sessions-used")).toHaveText(`4 / ${sessions}`);
  expect(await enrolmentAndStudentOf(A, f)).toMatchObject({ enrolment_status: "active" });
  expect((await classPlacesOf(A, f.enrolmentId)).map((c) => c.left_on)).toEqual([null]);
  expect(await refundsOf(A, f.enrolmentId)).toMatchObject([{ status: "approved", amount_vnd: "1000000", sessions_returned: 4, ends_enrolment: false }]);
  expect(await refundCommissionJobsOf(A, f.enrolmentId)).toBe(1);
  // No leaving question: the enrolment is still active.
  await expect(page.getByTestId("leave-prompt")).toHaveCount(0);
  await expect(page.getByTestId("leave-ask-manager")).toHaveCount(0);
  const approved = await auditEntriesOfEnrolment(A, "refund.approved", f.enrolmentId);
  expect(approved).toHaveLength(1);
  expect(approved[0].data).toMatchObject({ endsEnrolment: false, method: "cash" });
  await shot(page, info, "refund-partial");
  await noOverflow(page);
});

test("AC2, AC4: a full refund ends the enrolment and closes its class places; no leaving question while another enrolment is active", async ({ page, baseURL }, info) => {
  const course = sessionsCourse(A, A1.id);
  const f = await fixture(info, "F", { attended: 3, courseId: course.id });
  await addActiveEnrolment(A, f, { branchId: A1.id, courseId: sessionsCourse(A, A1.id, course.id).id, startDate: "2027-02-01" });
  const today = todayIn(TZ);
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(enrolmentUrl(baseURL, f));
  await card(page).getByTestId("request-refund").click();
  await sendRequest(page, { reason: "Gia đình chuyển nhà" });
  await closeDone(page);
  await open(page, baseURL, f, "branch_manager");
  await approve(page);
  await expect(page.getByTestId("enrolment-status")).toHaveText("Đã hoàn học phí");
  expect((await enrolmentAndStudentOf(A, f)).enrolment_status).toBe("finished");
  // The place closes the day before the refund date (defaults row 119).
  expect((await classPlacesOf(A, f.enrolmentId)).map((c) => c.left_on)).toEqual([addDays(today, -1)]);
  // The student still has another active enrolment: not asked, status unchanged.
  await expect(page.getByTestId("leave-prompt")).toHaveCount(0);
  await expect(page.getByTestId("leave-ask-manager")).toHaveCount(0);
  expect((await enrolmentAndStudentOf(A, f)).student_status).not.toBe("left");
  expect(await auditEntriesOfEntity(A, "student.updated", f.studentId)).toHaveLength(0);
  // A finished enrolment cannot be refunded as "ending" again: the dialog only offers a money refund.
  await card(page).getByTestId("request-refund").click();
  await expect(requestDialog(page).getByText("Ghi danh này không còn đang học nên chỉ hoàn học phí, không kết thúc thêm.")).toBeVisible();
  await noOverflow(page);
});

test("AC5: sales only request (no approve or reject, sees no proposal); HR and teachers get 403", async ({ page, baseURL }, info) => {
  test.skip(!isDesktop(info), "permission checks run once (desktop project)");
  // Sales of center A work at branch 2.
  const f = await fixture(info, "X", { branchId: A2.id, courseId: sessionsCourse(A, A2.id).id });
  await open(page, baseURL, f, "sales");
  await expect(card(page).getByTestId("request-refund")).toHaveText("Đề nghị hoàn học phí");
  await expect(card(page).getByTestId("refund-sessions-used")).toHaveCount(0);
  await card(page).getByTestId("request-refund").click();
  const d = requestDialog(page);
  // Sales do not see the attendance figures, so there is no proposal: they type the figures themselves.
  await expect(d.getByTestId("refund-proposal")).toContainText("Vai trò của bạn không xem được số buổi đã học");
  await expect(d.getByLabel("Số tiền hoàn")).toHaveValue("");
  await sendRequest(page, { amount: "1000000", released: "1000000", sessions: "5", partial: true, reason: "Học viên nghỉ sớm" });
  await closeDone(page);
  await expect(card(page).getByTestId("refund-status")).toHaveText("Chờ duyệt");
  await expect(card(page).getByTestId("approve-refund")).toHaveCount(0);
  await expect(card(page).getByTestId("reject-refund")).toHaveCount(0);
  const requested = await auditEntriesOfEnrolment(A, "refund.requested", f.enrolmentId);
  expect(requested).toHaveLength(1);
  expect(requested[0]).toMatchObject({ actor_user_id: seedUser(A, "sales").id, data: { approvedAtOnce: false } });
  // Nothing counted: not recorded, no commission request.
  expect((await refundsOf(A, f.enrolmentId)).map((r) => r.status)).toEqual(["requested"]);
  expect(await refundCommissionJobsOf(A, f.enrolmentId)).toBe(0);
  // The accountant sees the pending request but cannot decide it.
  await open(page, baseURL, f, "accountant");
  await expect(card(page).getByTestId("refund-item")).toHaveCount(1);
  await expect(card(page).getByTestId("approve-refund")).toHaveCount(0);
  await expect(card(page).getByTestId("reject-refund")).toHaveCount(0);

  for (const role of ["hr", "teacher"]) {
    await open(page, baseURL, f, role);
    await expect(page.getByText("Bạn không có quyền xem trang này")).toBeVisible();
    await expect(card(page)).toHaveCount(0);
    await expect(page.getByTestId("request-refund")).toHaveCount(0);
    await expect(page.getByText(vnd(3_000_000))).toHaveCount(0);
  }
});

test("AC5: other branch and other center do not see the enrolment or its refunds", async ({ page, baseURL }, info) => {
  test.skip(!isDesktop(info), "isolation checks run once (desktop project)");
  const own = await fixture(info, "O");
  await recordRefundFixture(A, own.enrolmentId, { amountVnd: 500_000, priceReleasedVnd: 500_000, sessionsReturned: null, endsEnrolment: false, effectiveOn: todayIn(TZ), reason: "Hoàn một phần" });
  const other = await fixture(info, "T", { center: B, branchId: BB1.id });
  // Sales of center A (branch 2 only) do not find a branch-1 enrolment.
  await open(page, baseURL, own, "sales");
  await expect(page.getByText("Không tìm thấy trang")).toBeVisible();
  await expect(page.getByText(vnd(500_000))).toHaveCount(0);
  await expect(card(page)).toHaveCount(0);
  // A branch-1 manager of center A does not find a branch-2 enrolment.
  const branch2 = await fixture(info, "Q", { branchId: A2.id, courseId: sessionsCourse(A, A2.id).id });
  await open(page, baseURL, branch2, "branch_manager");
  await expect(page.getByText("Không tìm thấy trang")).toBeVisible();
  await expect(card(page)).toHaveCount(0);
  // The owner of center B, signed in at center B, asking for center A's enrolment (and the reverse): not found.
  await page.context().clearCookies();
  await signIn(page, baseURL, CENTER_B.label, "owner");
  await page.goto(centerUrl(baseURL, CENTER_B.label, enrolmentPath(own)));
  await expect(page.getByText("Không tìm thấy trang")).toBeVisible();
  await expect(card(page)).toHaveCount(0);
  await page.goto(centerUrl(baseURL, CENTER_B.label, enrolmentPath(other)));
  await expect(card(page)).toBeVisible();
  await page.context().clearCookies();
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(centerUrl(baseURL, CENTER_A.label, enrolmentPath(other)));
  await expect(page.getByText("Không tìm thấy trang")).toBeVisible();
  await expect(card(page)).toHaveCount(0);
  // The session of center A sent to center B's host is not accepted there: the sign-in page, no refund.
  const cookies = await page.context().cookies();
  expect(cookies.length).toBeGreaterThan(0);
  await page.goto(centerUrl(baseURL, CENTER_B.label, enrolmentPath(other)));
  await contentLoaded(page);
  await expect(card(page)).toHaveCount(0);
});

test("AC6 (defaults row 132): voiding a payment that a refund relies on shows the warning, and the void is not blocked", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "V");
  await recordRefundFixture(A, f.enrolmentId, { amountVnd: 2_000_000, priceReleasedVnd: 2_000_000, sessionsReturned: null, endsEnrolment: false, effectiveOn: todayIn(TZ), reason: "Hoàn một phần" });
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(enrolmentUrl(baseURL, f));
  await expect(card(page).getByTestId("refund-paid")).toHaveText(vnd(1_000_000));
  const item = page.getByTestId("payment-list").getByTestId("payment-item").first();
  await item.getByTestId("void-payment").click();
  const dialog = page.getByTestId("void-payment-dialog");
  await dialog.getByTestId("void-reason").fill("Nhập nhầm số tiền");
  // 3 000 000 paid, 2 000 000 refunded: voiding would leave paid at -2 000 000.
  await expect(dialog.getByTestId("void-payment-negative-warning")).toBeVisible();
  await expect(dialog.getByTestId("void-payment-negative-warning")).toContainText(vnd(2_000_000));
  await shot(page, info, "refund-void-warning");
  await noOverflow(page);
});

test.describe("settings (center B, desktop only)", () => {
  test.describe.configure({ mode: "serial" });
  const KEYS = ["refunds.approval_required", "refunds.allow_self_approval"];
  test.beforeEach(({}, info) => test.skip(!isDesktop(info), "tenant settings change once (desktop project), on center B so center A is never affected"));
  test.afterEach(async () => {
    await clearSettings(B, KEYS);
  });

  test("AC2: with approval switched off the accountant records at once (method and date needed); the balance changes and both audit entries are written", async ({ page, baseURL }, info) => {
    await putSetting(B, "refunds.approval_required", false);
    const f = await fixture(info, "N", { center: B, branchId: BB1.id });
    await open(page, baseURL, f, "accountant");
    await expect(card(page).getByTestId("request-refund")).toHaveText("Ghi nhận hoàn học phí");
    await card(page).getByTestId("request-refund").click();
    const d = requestDialog(page);
    // The method is required when recording at once.
    await d.getByTestId("refund-reason").fill("Gia đình chuyển nhà");
    await d.getByTestId("request-refund-save").click();
    await expect(d.getByText(/chọn hình thức|hình thức hoàn học phí/i).first()).toBeVisible();
    expect(await refundsOf(B, f.enrolmentId)).toHaveLength(0);
    await sendRequest(page, { reason: "Gia đình chuyển nhà", method: "Tiền mặt" });
    await expect(d.getByTestId("request-refund-done")).toContainText("Đã ghi nhận hoàn học phí");
    await expect(d.getByTestId("refund-balance-after")).toBeVisible();
    await closeDone(page);
    await expect(card(page).getByTestId("refund-status")).toHaveText("Đã duyệt");
    await expect(card(page).getByTestId("refund-paid")).toHaveText(vnd(0));
    await expect(page.getByTestId("enrolment-status")).toHaveText("Đã hoàn học phí");
    expect(await refundCommissionJobsOf(B, f.enrolmentId)).toBe(1);
    const requested = await auditEntriesOfEnrolment(B, "refund.requested", f.enrolmentId);
    expect(requested).toHaveLength(1);
    expect(requested[0].data).toMatchObject({ approvedAtOnce: true });
    expect(await auditEntriesOfEnrolment(B, "refund.approved", f.enrolmentId)).toHaveLength(1);
    // The accountant cannot edit the student: told to ask a manager (AC4).
    await expect(page.getByTestId("leave-ask-manager")).toBeVisible();
    await expect(page.getByTestId("leave-prompt")).toHaveCount(0);
    // Sales still only request, even with approval off.
    const g = await fixture(info, "NS", { center: B, branchId: B.branches[1].id, courseId: sessionsCourse(B, B.branches[1].id).id });
    await open(page, baseURL, g, "sales");
    await expect(card(page).getByTestId("request-refund")).toHaveText("Đề nghị hoàn học phí");
  });

  test("AC2: the requester cannot approve their own refund (they may withdraw it) unless the center allows it", async ({ page, baseURL }, info) => {
    const f = await fixture(info, "W", { center: B, branchId: BB1.id });
    await open(page, baseURL, f, "branch_manager");
    await card(page).getByTestId("request-refund").click();
    await sendRequest(page, { reason: "Gia đình chuyển nhà" });
    await closeDone(page);
    // The manager asked, so another approver must decide: no approve button, a note and the reject (withdraw) button.
    await expect(card(page).getByTestId("refund-self-approval")).toBeVisible();
    await expect(card(page).getByTestId("approve-refund")).toHaveCount(0);
    await expect(card(page).getByTestId("reject-refund")).toBeVisible();
    await shot(page, info, "refund-self-approval");
    expect((await refundsOf(B, f.enrolmentId)).map((r) => r.status)).toEqual(["requested"]);
    // The owner (a second approver) sees the approve button.
    await open(page, baseURL, f, "owner");
    await expect(card(page).getByTestId("approve-refund")).toBeVisible();
    // The center allows self-approval: the manager now can.
    await putSetting(B, "refunds.allow_self_approval", true);
    await open(page, baseURL, f, "branch_manager");
    await expect(card(page).getByTestId("refund-self-approval")).toHaveCount(0);
    await approve(page, "Tiền mặt");
    await expect(card(page).getByTestId("refund-status")).toHaveText("Đã duyệt");
    expect(await refundCommissionJobsOf(B, f.enrolmentId)).toBe(1);
  });

  test("AC2: rejecting needs a reason and changes nothing (no commission request, enrolment active)", async ({ page, baseURL }, info) => {
    const f = await fixture(info, "J", { center: B, branchId: BB1.id });
    await requestRefundFixture(f.center, f.enrolmentId, { amountVnd: 1_000_000, priceReleasedVnd: 1_000_000, sessionsReturned: null, endsEnrolment: false, effectiveOn: todayIn(TZ), reason: "Gia đình xin hoàn" });
    await open(page, baseURL, f, "owner");
    await page.getByTestId("reject-refund").click();
    const dialog = page.getByTestId("reject-refund-dialog");
    await dialog.getByTestId("decide-refund-confirm").click();
    await expect(dialog.getByText("Vui lòng nhập lý do từ chối.")).toBeVisible();
    await dialog.getByTestId("decide-refund-note").fill("Chưa đủ điều kiện hoàn");
    await dialog.getByTestId("decide-refund-confirm").click();
    await expect(dialog.getByTestId("decide-refund-done")).toBeVisible();
    await dialog.getByTestId("decide-refund-done").getByRole("button", { name: "Đóng" }).click();
    await expect(card(page).getByTestId("refund-status")).toHaveText("Đã từ chối");
    await expect(card(page).getByTestId("refund-paid")).toHaveText(vnd(3_000_000));
    await expect(page.getByTestId("enrolment-status")).toHaveText("Đang học");
    expect(await refundCommissionJobsOf(B, f.enrolmentId)).toBe(0);
    expect(await auditEntriesOfEnrolment(B, "refund.rejected", f.enrolmentId)).toHaveLength(1);
  });
});

test("AC5: HR is refused; the refund card is not shown", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "R");
  await signIn(page, baseURL, CENTER_A.label, "hr");
  await page.goto(enrolmentUrl(baseURL, f));
  await expect(page.getByText("Bạn không có quyền xem trang này")).toBeVisible();
  await expect(card(page)).toHaveCount(0);
});
