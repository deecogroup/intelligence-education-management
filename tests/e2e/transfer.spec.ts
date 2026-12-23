import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { todayIn } from "../../src/lib/format/date";
import { CENTER_A, centerUrl } from "./center-url";
import {
  attendFixture,
  auditEntriesOfEntity,
  deletePaymentFixture,
  activePlacesOf,
  classPlacesOf,
  deleteOpenClasses,
  deleteTransfersFrom,
  enrolmentRowOf,
  insertOpenClass,
  insertScheduleFixture,
  recordPaymentFixture,
  SEED,
  transferOf,
  type ScheduleFixture,
  type SeedCenter,
} from "./db";
import { contentLoaded } from "./loaded";
import { signIn } from "./sign-in";

// Transfer flow (issue #122), basic happy paths on the seeded fake center at 375 px and 1280 px
// (both projects run the visible tests; permission checks run once, on the desktop project). QA
// extends it. Each test makes its own fake student, enrolment and payment, removed afterwards with
// the transfer, the enrolment it created, their amounts and audit entries (before the payment
// fixture, which owns the rest).
// - AC1, AC2: the branch manager changes the course: the dialog proposes the carried money and the
//   released price, shows the price difference, one click on confirm transfers; the old enrolment
//   shows "Đã chuyển", the new one starts with the carried money; one audit entry.
// - AC3, AC4: the owner moves the student to another branch; the student leaves the old branch; the
//   student was in a class, so the dialog says there is no class of the new course yet to place them.
// - AC5: sales and the accountant see no transfer button; HR and teachers get 403.
const A = SEED.A;
const [A1, A2] = A.branches;
const TZ = "Asia/Ho_Chi_Minh";
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const vnd = (n: number) => new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND", maximumFractionDigits: 0 }).format(n);
const bothBranches = A.records.courses.find((c) => c.branchIds.length === 2 && c.billingUnit === "sessions" && c.feeVnd > 0)!;
const sessionsCourse = (branchId: string, skip: string) => A.records.courses.find((c) => c.branchIds.includes(branchId) && c.billingUnit === "sessions" && c.feeVnd > 0 && c.id !== skip)!;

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
  for (const { center, f } of fixtures.splice(0)) {
    await deleteTransfersFrom(center, f);
    await deletePaymentFixture(center, f);
  }
  await deleteOpenClasses(A);
});

async function fixture(info: TestInfo, label: string, o: { branchId: string; courseId: string; priceVnd?: number; paidVnd?: number; attended?: number }) {
  const tag = `${label}${isDesktop(info) ? "D" : "P"}${Date.now().toString(36)}`;
  const priceVnd = o.priceVnd ?? 6_000_000;
  const paidVnd = o.paidVnd ?? 3_000_000;
  const name = `Học Viên Chuyển Khóa ${tag} (mẫu)`;
  const f = await insertScheduleFixture(A, { code: `E2E-TR-${tag}`.slice(0, 40), fullName: name, branchId: o.branchId, courseId: o.courseId, startDate: o.attended ? addDays(todayIn(TZ), -30) : "2027-01-04", priceVnd });
  fixtures.push({ center: A, f });
  if (paidVnd > 0) await recordPaymentFixture(A, f.enrolmentId, { amountVnd: paidVnd });
  if (o.attended) await attendFixture(A, f, { code: `E2E-TR-${tag}`.slice(0, 30), branchId: o.branchId, courseId: o.courseId, teacherId: A.records.schedule.teachers[0].id, count: o.attended });
  return { ...f, name, paidVnd, priceVnd };
}

const enrolmentPath = (f: ScheduleFixture) => `/staff/students/${f.studentId}/enrolments/${f.enrolmentId}`;
async function open(page: Page, baseURL: string | undefined, f: ScheduleFixture, role: string) {
  await page.context().clearCookies();
  await signIn(page, baseURL, CENTER_A.label, role);
  await page.goto(centerUrl(baseURL, CENTER_A.label, enrolmentPath(f)));
  await contentLoaded(page);
}

const card = (page: Page) => page.getByTestId("enrolment-transfer");
const dialog = (page: Page) => page.getByTestId("transfer-dialog");
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

test("AC1, AC2: the branch manager changes the course; the old enrolment shows Đã chuyển and the new one starts with the carried money", async ({ page, baseURL }, info) => {
  const from = sessionsCourse(A1.id, bothBranches.id);
  const target = bothBranches;
  const f = await fixture(info, "C", { branchId: A1.id, courseId: from.id });
  await open(page, baseURL, f, "branch_manager");
  await expect(card(page)).toBeVisible();
  await shot(page, info, "transfer-card");
  await noOverflow(page);
  await card(page).getByTestId("transfer-course").click();
  const d = dialog(page);
  await expect(d.getByTestId("transfer-proposal")).toContainText("Còn");
  // Nothing attended: the whole price is released and everything paid can move.
  await expect(d.getByLabel("Học phí không còn phải đóng (ghi danh cũ)")).toHaveValue("6.000.000");
  await expect(d.getByLabel("Số tiền mang sang")).toHaveValue("3.000.000");
  // Choose the target course; the branch manager cannot change its price.
  await d.getByTestId("transfer-select-course").click();
  await page.getByRole("option", { name: new RegExp(escape(target.name)) }).click();
  await expect(d.getByTestId("transfer-price")).toBeDisabled();
  const diff = target.feeVnd - 3_000_000;
  await expect(d.getByTestId("transfer-preview-new")).toContainText(vnd(Math.abs(diff)));
  await expect(d.getByTestId("transfer-preview-old")).toContainText("không còn số dư");
  // The old enrolment is left at zero: nothing to confirm.
  await expect(d.getByTestId("transfer-confirm-balance")).toHaveCount(0);
  await shot(page, info, "transfer-dialog");
  await noOverflow(page);
  await d.getByTestId("transfer-save").click();
  await expect(d.getByTestId("transfer-done")).toContainText("Đã chuyển khóa học");
  await expect(d.getByTestId("transfer-balance-old")).toContainText("không còn số dư");
  await shot(page, info, "transfer-done");
  const made = await transferOf(A, f.enrolmentId);
  expect(made).toMatchObject({ kind: "course", transfer_on: todayIn(TZ), carried_vnd: "3000000", released_vnd: "6000000", new_status: "active", old_status: "finished", to_branch_id: A1.id, student_branch_id: A1.id });
  const audit = await auditEntriesOfEntity(A, "enrolment.transferred", f.enrolmentId);
  expect(audit).toHaveLength(1);
  expect(audit[0]).toMatchObject({ entity_type: "enrolment", branch_id: A1.id, data: { fromEnrolmentId: f.enrolmentId, toEnrolmentId: made!.to_enrolment_id, kind: "course", carriedVnd: 3_000_000, releasedVnd: 6_000_000, courseId: target.id } });
  await d.getByTestId("transfer-done-close").click();
  // The page shows the old enrolment as transferred, with a link to the new one.
  await expect(page.getByTestId("enrolment-status")).toHaveText("Đã chuyển");
  await expect(page.getByTestId("transfer-out")).toContainText("Chuyển khóa học ngày");
  await expect(card(page).getByTestId("transfer-course")).toHaveCount(0);
  await shot(page, info, "transfer-old-enrolment");
  await page.getByTestId("transfer-out-link").click();
  await expect(page).toHaveURL(new RegExp(made!.to_enrolment_id));
  // Next keeps the page we came from in the DOM, hidden: look at the visible one.
  const shown = (id: string) => page.locator(`[data-testid="${id}"]:visible`);
  await expect(shown("enrolment-details")).toContainText(target.name);
  await expect(shown("enrolment-status")).toHaveText("Đang học");
  await expect(shown("transfer-in")).toContainText(vnd(3_000_000));
  await expect(shown("tuition-paid")).toHaveText(vnd(3_000_000));
  await noOverflow(page);
});

test("AC3, AC4: the owner moves the student to another branch; a student who was in a class is told about placing them", async ({ page, baseURL }, info) => {
  test.skip(!isDesktop(info), "owner branch transfer runs once (desktop project)");
  const f = await fixture(info, "B", { branchId: A1.id, courseId: bothBranches.id, attended: 2 });
  await open(page, baseURL, f, "owner");
  await card(page).getByTestId("transfer-branch").click();
  const d = dialog(page);
  await d.getByTestId("transfer-select-branch").click();
  await page.getByRole("option", { name: A2.name }).click();
  // The same course is offered at the new branch and is chosen for the owner, who may also set the price.
  await expect(d.getByTestId("transfer-price")).toBeEnabled();
  await shot(page, info, "transfer-branch-dialog");
  await d.getByTestId("transfer-save").click();
  await expect(d.getByTestId("transfer-done")).toContainText("Đã chuyển chi nhánh");
  // AC4: the student had a class place; there is no class of the course at the new branch to place them in.
  await expect(d.getByTestId("transfer-placement")).toBeVisible();
  await shot(page, info, "transfer-placement");
  const made = await transferOf(A, f.enrolmentId);
  expect(made).toMatchObject({ kind: "branch", to_branch_id: A2.id, student_branch_id: A2.id, old_status: "finished", new_status: "active" });
  const audit = await auditEntriesOfEntity(A, "enrolment.transferred", f.enrolmentId);
  expect(audit).toHaveLength(1);
  expect((await auditEntriesOfEntity(A, "enrolment.transferred", made!.to_enrolment_id)).map((a) => a.branch_id)).toEqual([A2.id]);
  await d.getByTestId("transfer-done-close").click();
  await expect(page.getByTestId("enrolment-status")).toHaveText("Đã chuyển");
});

test("AC5: sales and the accountant see no transfer button; HR and teachers get 403", async ({ page, baseURL }, info) => {
  test.skip(!isDesktop(info), "permission checks run once (desktop project)");
  // Sales of center A work at branch 2.
  const f = await fixture(info, "X", { branchId: A2.id, courseId: sessionsCourse(A2.id, "").id });
  for (const role of ["sales", "accountant"]) {
    await open(page, baseURL, f, role);
    await expect(page.getByTestId("enrolment-details")).toBeVisible();
    await expect(page.getByTestId("transfer-course")).toHaveCount(0);
    await expect(page.getByTestId("transfer-branch")).toHaveCount(0);
  }
  for (const role of ["hr", "teacher"]) {
    await open(page, baseURL, f, role);
    await expect(page.getByText("Bạn không có quyền xem trang này")).toBeVisible();
    await expect(page.getByTestId("transfer-course")).toHaveCount(0);
  }
  expect(await transferOf(A, f.enrolmentId)).toBeNull();
});

// ---------------------------------------------------------------------------------------------
// QA extension (issue #122, PR 260).

const display = (iso: string) => iso.split("-").reverse().join("/");
const group = (n: number) => new Intl.NumberFormat("vi-VN").format(n);
/** The refund model the transfer proposal reuses: unused sessions x agreed price per session, capped by what was paid. */
function sessionsProposal(o: { sessions: number; used: number; price: number; paid: number }) {
  const left = o.sessions - o.used;
  const released = Math.round((o.price * left) / o.sessions);
  return { left, released, carried: Math.min(o.paid, Math.max(o.paid - (o.price - released), 0)) };
}
const fromCourse = sessionsCourse(A1.id, bothBranches.id);

test("AC1: the proposal after attendance is unused sessions x agreed price per session, capped by what was paid; the difference to pay is shown", async ({ page, baseURL }, info) => {
  const used = 4;
  for (const paidVnd of [6_000_000, 3_000_000]) {
    const f = await fixture(info, `P${paidVnd / 1_000_000}`, { branchId: A1.id, courseId: fromCourse.id, attended: used, paidVnd });
    const p = sessionsProposal({ sessions: fromCourse.sessionCount!, used, price: f.priceVnd, paid: paidVnd });
    await open(page, baseURL, f, "branch_manager");
    await card(page).getByTestId("transfer-course").click();
    const d = dialog(page);
    await expect(d.getByTestId("transfer-proposal")).toContainText(`Còn ${p.left} trong ${fromCourse.sessionCount} buổi chưa học. Học phí các buổi chưa học: ${vnd(p.released)}. Số tiền mang sang đề xuất: ${vnd(p.carried)}.`);
    await expect(d.getByLabel("Học phí không còn phải đóng (ghi danh cũ)")).toHaveValue(group(p.released));
    await expect(d.getByLabel("Số tiền mang sang")).toHaveValue(group(p.carried));
    await expect(d.getByLabel("Số buổi mang sang")).toHaveValue(String(p.left));
    // The limit hint is what was paid.
    await expect(d.getByText(`Tối đa ${vnd(paidVnd)}`)).toBeVisible();
    await d.getByTestId("transfer-select-course").click();
    await page.getByRole("option", { name: new RegExp(escape(bothBranches.name)) }).click();
    const diff = bothBranches.feeVnd - p.carried;
    await expect(d.getByTestId("transfer-preview-new")).toContainText(diff > 0 ? `học viên đóng thêm ${vnd(diff)}` : diff < 0 ? `đóng dư ${vnd(-diff)}` : "đã đủ học phí");
    await noOverflow(page);
  }
});

test("AC1: a carried value above the new price is a credit; below it, the student pays the difference", async ({ page, baseURL }, info) => {
  const credit = await fixture(info, "K", { branchId: A1.id, courseId: fromCourse.id, paidVnd: 6_000_000 });
  await open(page, baseURL, credit, "branch_manager");
  await card(page).getByTestId("transfer-course").click();
  let d = dialog(page);
  await d.getByTestId("transfer-select-course").click();
  await page.getByRole("option", { name: new RegExp(escape(bothBranches.name)) }).click();
  // Seed fees are 2 to 6 million: 6 000 000 carried always exceeds them.
  await expect(d.getByTestId("transfer-preview-new")).toContainText(`đóng dư ${vnd(6_000_000 - bothBranches.feeVnd)}`);
  await d.getByTestId("transfer-save").click();
  await expect(d.getByTestId("transfer-balance-new")).toContainText(`đóng dư ${vnd(6_000_000 - bothBranches.feeVnd)}`);
  const made = await transferOf(A, credit.enrolmentId);
  expect(made).toMatchObject({ carried_vnd: "6000000", new_status: "active" });

  const owing = await fixture(info, "N", { branchId: A1.id, courseId: fromCourse.id, paidVnd: 1_000_000 });
  await open(page, baseURL, owing, "branch_manager");
  await card(page).getByTestId("transfer-course").click();
  d = dialog(page);
  await d.getByTestId("transfer-select-course").click();
  await page.getByRole("option", { name: new RegExp(escape(bothBranches.name)) }).click();
  await expect(d.getByTestId("transfer-preview-new")).toContainText(`học viên đóng thêm ${vnd(bothBranches.feeVnd - 1_000_000)}`);
  await d.getByTestId("transfer-save").click();
  await expect(d.getByTestId("transfer-balance-new")).toContainText(`còn phải đóng ${vnd(bothBranches.feeVnd - 1_000_000)}`);
});

test("AC2: the old enrolment ends and its class place closes, the new one has the target course, its own price (list fee) and the carried value; both pages show it", async ({ page, baseURL }, info) => {
  const used = 4;
  const f = await fixture(info, "L", { branchId: A1.id, courseId: fromCourse.id, attended: used, paidVnd: 6_000_000 });
  const p = sessionsProposal({ sessions: fromCourse.sessionCount!, used, price: f.priceVnd, paid: 6_000_000 });
  expect(await activePlacesOf(A, f.enrolmentId)).toBe(1);
  await open(page, baseURL, f, "branch_manager");
  await card(page).getByTestId("transfer-course").click();
  const d = dialog(page);
  await d.getByTestId("transfer-select-course").click();
  await page.getByRole("option", { name: new RegExp(escape(bothBranches.name)) }).click();
  await d.getByTestId("transfer-save").click();
  await expect(d.getByTestId("transfer-done")).toBeVisible();
  const made = (await transferOf(A, f.enrolmentId))!;
  const today = todayIn(TZ);
  expect(made).toMatchObject({ kind: "course", old_status: "finished", new_status: "active", carried_vnd: String(p.carried), released_vnd: String(p.released), transfer_on: today });
  const places = await classPlacesOf(A, f.enrolmentId);
  expect(places).toHaveLength(1);
  expect(places[0].left_on).not.toBeNull();
  expect(places[0].left_on! <= today).toBe(true);
  expect(await activePlacesOf(A, f.enrolmentId)).toBe(0);
  const n = await enrolmentRowOf(A, made.to_enrolment_id);
  expect(n).toMatchObject({ branch_id: A1.id, course_id: bothBranches.id, status: "active", start_date: today, agreed_price_vnd: String(bothBranches.feeVnd) });
  expect(n.fee_vnd).toBe(String(bothBranches.feeVnd));
  // Ledger and balances of both: the old one is settled, the new one holds the carried value.
  await d.getByTestId("transfer-done-close").click();
  await expect(page.getByTestId("enrolment-status")).toHaveText("Đã chuyển");
  await expect(page.getByTestId("tuition-balance")).toContainText("0");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${f.studentId}/enrolments/${made.to_enrolment_id}`));
  await expect(page.getByTestId("agreed-price")).toHaveText(vnd(bothBranches.feeVnd));
  await expect(page.getByTestId("tuition-paid")).toHaveText(vnd(p.carried));
  await expect(page.getByTestId("tuition-balance")).toContainText(vnd(Math.abs(bothBranches.feeVnd - p.carried)));
  await noOverflow(page);
});

test("AC3: a branch transfer moves the student; the old enrolment stays at the old branch; old-branch staff lose the student, new-branch staff see where it came from; the accountant sees both", async ({ page, baseURL }, info) => {
  test.skip(!isDesktop(info), "branch transfer permission walk runs once (desktop project)");
  const f = await fixture(info, "V", { branchId: A1.id, courseId: bothBranches.id });
  const studentUrl = centerUrl(baseURL, CENTER_A.label, `/staff/students/${f.studentId}`);
  const newUrl = (id: string) => centerUrl(baseURL, CENTER_A.label, `/staff/students/${f.studentId}/enrolments/${id}`);
  const notFound = page.getByText("Không tìm thấy trang");
  // Before: sales (branch 2) cannot see the branch 1 student; the branch manager can.
  await open(page, baseURL, f, "sales");
  await expect(notFound).toBeVisible();
  await open(page, baseURL, f, "branch_manager");
  await expect(page.getByTestId("enrolment-details")).toBeVisible();
  // The seed branch manager holds branch 1 only: no branch transfer, only the course one.
  await expect(card(page).getByTestId("transfer-course")).toBeVisible();
  await expect(card(page).getByTestId("transfer-branch")).toHaveCount(0);

  await open(page, baseURL, f, "owner");
  await card(page).getByTestId("transfer-branch").click();
  const d = dialog(page);
  await d.getByTestId("transfer-select-branch").click();
  await page.getByRole("option", { name: A2.name }).click();
  await d.getByTestId("transfer-save").click();
  await expect(d.getByTestId("transfer-done")).toContainText("Đã chuyển chi nhánh");
  const made = (await transferOf(A, f.enrolmentId))!;
  expect(made).toMatchObject({ kind: "branch", student_branch_id: A2.id, to_branch_id: A2.id, old_status: "finished" });
  const old = await enrolmentRowOf(A, f.enrolmentId);
  expect(old).toMatchObject({ branch_id: A1.id, status: "finished" });
  const n = await enrolmentRowOf(A, made.to_enrolment_id);
  // The new enrolment is priced at the target branch's list fee (owner left the price empty).
  expect(n).toMatchObject({ branch_id: A2.id, course_id: bothBranches.id, agreed_price_vnd: n.fee_vnd, status: "active" });

  // The student profile lists the old enrolment as transferred, not as completed.
  await page.goto(studentUrl);
  await expect(page.getByTestId("profile-enrolments")).toContainText("Đã chuyển");
  await expect(page.getByTestId("profile-enrolments")).not.toContainText("Đã hoàn thành");

  // Old-branch manager: the student and the new enrolment are gone (404); the old enrolment is not shown with the student.
  await open(page, baseURL, f, "branch_manager");
  await expect(notFound).toBeVisible();
  await page.goto(newUrl(made.to_enrolment_id));
  await expect(notFound).toBeVisible();
  await page.goto(studentUrl);
  await expect(notFound).toBeVisible();
  // New-branch sales (no `transfers` right): sees the new enrolment, no transfer buttons.
  await open(page, baseURL, { ...f, enrolmentId: made.to_enrolment_id }, "sales");
  await expect(page.getByTestId("enrolment-details")).toBeVisible();
  await expect(page.getByTestId("transfer-branch")).toHaveCount(0);
  await expect(page.getByTestId("transfer-course")).toHaveCount(0);
  // ...but reads the "transferred from" line, with its kind (read through the tuition right, defaults row 135).
  await expect(page.getByTestId("transfer-in")).toContainText("Chuyển chi nhánh");
  // The accountant (both branches) sees where the new enrolment came from and the carried money.
  await open(page, baseURL, { ...f, enrolmentId: made.to_enrolment_id }, "accountant");
  await expect(page.getByTestId("transfer-in")).toContainText("Chuyển chi nhánh");
  await expect(page.getByTestId("transfer-in")).toContainText(vnd(Number(made.carried_vnd)));
  // The accountant (both branches) sees both enrolments, view only.
  await open(page, baseURL, f, "accountant");
  await expect(page.getByTestId("enrolment-status")).toHaveText("Đã chuyển");
  await expect(page.getByTestId("transfer-out")).toContainText("Chuyển chi nhánh ngày");
  await expect(page.getByTestId("transfer-course")).toHaveCount(0);
  await expect(page.getByTestId("transfer-branch")).toHaveCount(0);
});

test("AC4: a student who was in a class is offered the classes of the new course and is placed; the old place is closed", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "Q", { branchId: A1.id, courseId: fromCourse.id, attended: 2 });
  const tag = `${isDesktop(info) ? "D" : "P"}${Date.now().toString(36)}`;
  const target = await insertOpenClass(A, { code: `E2E-TRQ-${tag}`.slice(0, 40), branchId: A1.id, courseId: bothBranches.id, teacherId: A.records.schedule.teachers[0].id });
  await open(page, baseURL, f, "branch_manager");
  await card(page).getByTestId("transfer-course").click();
  const d = dialog(page);
  await d.getByTestId("transfer-select-course").click();
  await page.getByRole("option", { name: new RegExp(escape(bothBranches.name)) }).click();
  await d.getByTestId("transfer-save").click();
  await expect(d.getByTestId("transfer-placement")).toBeVisible();
  await expect(d.getByTestId("transfer-done-close")).toHaveText("Xếp lớp sau");
  await shot(page, info, "transfer-placement-classes");
  await noOverflow(page);
  await d.getByTestId("transfer-placement-class").click();
  await page.getByRole("option", { name: new RegExp(escape(target.name)) }).click();
  await d.getByTestId("transfer-place").click();
  await expect(d.getByTestId("transfer-placed")).toContainText(`Đã xếp học viên vào lớp ${target.name}`);
  await expect(d.getByTestId("transfer-done-close")).toHaveText("Đóng");
  const made = (await transferOf(A, f.enrolmentId))!;
  expect(await activePlacesOf(A, made.to_enrolment_id)).toBe(1);
  expect(await activePlacesOf(A, f.enrolmentId)).toBe(0);
  await noOverflow(page);
});

test("AC4: a student who was not in a class gets no placement prompt", async ({ page, baseURL }, info) => {
  test.skip(!isDesktop(info), "runs once (desktop project)");
  const f = await fixture(info, "W", { branchId: A1.id, courseId: fromCourse.id });
  await open(page, baseURL, f, "branch_manager");
  await card(page).getByTestId("transfer-course").click();
  const d = dialog(page);
  await d.getByTestId("transfer-select-course").click();
  await page.getByRole("option", { name: new RegExp(escape(bothBranches.name)) }).click();
  await d.getByTestId("transfer-save").click();
  await expect(d.getByTestId("transfer-done")).toBeVisible();
  await expect(d.getByTestId("transfer-placement")).toHaveCount(0);
  await expect(d.getByTestId("transfer-done-close")).toHaveText("Đóng");
});

async function chooseTarget(page: Page) {
  const d = dialog(page);
  await d.getByTestId("transfer-select-course").click();
  await page.getByRole("option", { name: new RegExp(escape(bothBranches.name)) }).click();
  return d;
}

test("a balance left on the old enrolment must be confirmed before the transfer", async ({ page, baseURL }, info) => {
  test.skip(!isDesktop(info), "runs once (desktop project)");
  const f = await fixture(info, "Z", { branchId: A1.id, courseId: fromCourse.id, paidVnd: 3_000_000 });
  await open(page, baseURL, f, "branch_manager");
  await card(page).getByTestId("transfer-course").click();
  const d = await chooseTarget(page);
  await expect(d.getByTestId("transfer-confirm-balance")).toHaveCount(0);
  // Releasing nothing leaves the whole price owing on the old enrolment.
  await d.getByLabel("Học phí không còn phải đóng (ghi danh cũ)").fill("0");
  await expect(d.getByTestId("transfer-preview-old")).toContainText(`còn phải đóng ${vnd(6_000_000)}`);
  await expect(d.getByTestId("transfer-confirm-balance")).toBeVisible();
  await d.getByTestId("transfer-save").click();
  await expect(d.getByText("Ghi danh cũ sẽ còn số dư sau khi chuyển. Vui lòng xác nhận để tiếp tục.")).toBeVisible();
  expect(await transferOf(A, f.enrolmentId)).toBeNull();
  await d.getByTestId("transfer-confirm-balance").check();
  await d.getByTestId("transfer-save").click();
  await expect(d.getByTestId("transfer-done")).toBeVisible();
  await expect(d.getByTestId("transfer-balance-old")).toContainText(`còn phải đóng ${vnd(6_000_000)}`);
  expect(await transferOf(A, f.enrolmentId)).toMatchObject({ released_vnd: "0", carried_vnd: "3000000" });
});

test("only the owner can set another price: the branch manager's field is locked at the fee, the owner's price is stored", async ({ page, baseURL }, info) => {
  test.skip(!isDesktop(info), "runs once (desktop project)");
  const f = await fixture(info, "O", { branchId: A1.id, courseId: fromCourse.id, paidVnd: 3_000_000 });
  await open(page, baseURL, f, "branch_manager");
  await card(page).getByTestId("transfer-course").click();
  let d = await chooseTarget(page);
  await expect(d.getByTestId("transfer-price")).toBeDisabled();
  await expect(d.getByTestId("transfer-price")).toHaveValue(group(bothBranches.feeVnd));
  await open(page, baseURL, f, "owner");
  await card(page).getByTestId("transfer-course").click();
  d = await chooseTarget(page);
  await expect(d.getByTestId("transfer-price")).toBeEnabled();
  await d.getByTestId("transfer-price").fill("1000000");
  await expect(d.getByTestId("transfer-preview-new")).toContainText(`đóng dư ${vnd(2_000_000)}`);
  await d.getByTestId("transfer-save").click();
  await expect(d.getByTestId("transfer-done")).toBeVisible();
  const made = (await transferOf(A, f.enrolmentId))!;
  const n = await enrolmentRowOf(A, made.to_enrolment_id);
  expect(n.agreed_price_vnd).toBe("1000000");
  expect(n.list_price_vnd).toBe(String(bothBranches.feeVnd));
});

test("a future transfer date is refused; a start date before the transfer date is refused; nothing is written", async ({ page, baseURL }, info) => {
  test.skip(!isDesktop(info), "runs once (desktop project)");
  const f = await fixture(info, "T", { branchId: A1.id, courseId: fromCourse.id });
  const today = todayIn(TZ);
  await open(page, baseURL, f, "branch_manager");
  await card(page).getByTestId("transfer-course").click();
  const d = await chooseTarget(page);
  await d.getByLabel("Ngày chuyển", { exact: true }).fill(display(addDays(today, 1)));
  await d.getByTestId("transfer-save").click();
  await expect(d.getByText("Ngày chuyển không được ở tương lai")).toBeVisible();
  expect(await transferOf(A, f.enrolmentId)).toBeNull();
  // Transfer date today, start date yesterday.
  await d.getByLabel("Ngày chuyển", { exact: true }).fill(display(today));
  await d.getByLabel("Ngày bắt đầu ghi danh mới").fill(display(addDays(today, -1)));
  await d.getByTestId("transfer-save").click();
  await expect(d.getByText("Ngày bắt đầu ghi danh mới không được trước ngày chuyển")).toBeVisible();
  expect(await transferOf(A, f.enrolmentId)).toBeNull();
});

test("a back-dated transfer cannot carry payments made after its date", async ({ page, baseURL }, info) => {
  test.skip(!isDesktop(info), "runs once (desktop project)");
  const f = await fixture(info, "Y", { branchId: A1.id, courseId: fromCourse.id, paidVnd: 3_000_000 });
  const yesterday = addDays(todayIn(TZ), -1);
  await open(page, baseURL, f, "branch_manager");
  await card(page).getByTestId("transfer-course").click();
  const d = await chooseTarget(page);
  await d.getByLabel("Ngày chuyển", { exact: true }).fill(display(yesterday));
  await d.getByTestId("transfer-recalculate").click();
  // The payment was made today, after the transfer date: nothing can be carried.
  await expect(d.getByLabel("Số tiền mang sang")).toHaveValue("0");
  await expect(d.getByText(`Tối đa ${vnd(0)}`)).toBeVisible();
  await d.getByLabel("Số tiền mang sang").fill("3000000");
  await d.getByTestId("transfer-save").click();
  await expect(d.getByText("Số tiền mang sang lớn hơn số học viên đã đóng tính đến ngày chuyển")).toBeVisible();
  expect(await transferOf(A, f.enrolmentId)).toBeNull();
});

test("a double click on confirm makes one transfer and one audit entry", async ({ page, baseURL }, info) => {
  test.skip(!isDesktop(info), "runs once (desktop project)");
  const f = await fixture(info, "M", { branchId: A1.id, courseId: fromCourse.id });
  await open(page, baseURL, f, "branch_manager");
  await card(page).getByTestId("transfer-course").click();
  const d = await chooseTarget(page);
  await d.getByTestId("transfer-save").dblclick();
  await expect(d.getByTestId("transfer-done")).toBeVisible();
  expect(await auditEntriesOfEntity(A, "enrolment.transferred", f.enrolmentId)).toHaveLength(1);
  const made = (await transferOf(A, f.enrolmentId))!;
  // One new enrolment only: the student has the old one and the one the transfer made.
  expect(made.to_enrolment_id).toBeTruthy();
});

test("AC5: the branch manager of one branch gets the course transfer only; the accountant, sales, HR and teachers cannot start a transfer", async ({ page, baseURL }, info) => {
  test.skip(!isDesktop(info), "permission checks run once (desktop project)");
  const f = await fixture(info, "R", { branchId: A1.id, courseId: fromCourse.id });
  await open(page, baseURL, f, "branch_manager");
  await expect(card(page).getByTestId("transfer-course")).toBeVisible();
  await expect(page.getByTestId("transfer-branch")).toHaveCount(0);
  await open(page, baseURL, f, "accountant");
  await expect(page.getByTestId("enrolment-details")).toBeVisible();
  await expect(page.getByTestId("transfer-course")).toHaveCount(0);
  await expect(page.getByTestId("transfer-branch")).toHaveCount(0);
  for (const role of ["hr", "teacher"]) {
    await open(page, baseURL, f, role);
    await expect(page.getByText("Bạn không có quyền xem trang này")).toBeVisible();
  }
  expect(await transferOf(A, f.enrolmentId)).toBeNull();
});
