import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { todayIn } from "../../src/lib/format/date";
import { CENTER_A, centerUrl } from "./center-url";
import {
  attendFixture,
  auditEntriesOfEntity,
  deletePaymentFixture,
  deleteTransfersFrom,
  insertScheduleFixture,
  recordPaymentFixture,
  SEED,
  transferOf,
  type ScheduleFixture,
  type SeedCenter,
} from "./db";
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
});

async function fixture(info: TestInfo, label: string, o: { branchId: string; courseId: string; priceVnd?: number; paidVnd?: number; attended?: number }) {
  const tag = `${label}${isDesktop(info) ? "D" : "P"}${Date.now().toString(36)}`;
  const priceVnd = o.priceVnd ?? 6_000_000;
  const paidVnd = o.paidVnd ?? 3_000_000;
  const name = `Học Viên Chuyển Khóa ${tag} (mẫu)`;
  const f = await insertScheduleFixture(A, { code: `E2E-TR-${tag}`.slice(0, 40), fullName: name, branchId: o.branchId, courseId: o.courseId, startDate: "2027-01-04", priceVnd });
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
