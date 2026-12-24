import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { todayIn } from "../../src/lib/format/date";
import { CENTER_A, centerUrl } from "./center-url";
import { auditEntriesOf, deletePayRatesOf, deleteTeacherLoginFixture, insertPayRateFixture, insertTeacherLoginFixture, payRatesOf, SEED, seedUser, type TeacherLoginFixture } from "./db";
import { fillSignIn, randomTestIp, SEED_PASSWORD, signIn } from "./sign-in";
import { isoToDmy } from "./date-fields";

// Teacher pay rates (issue #141) on the seeded fake center A, at 375 and 1280 px. Every test makes its own
// fixture teacher (a login with a profile at branches 1 and 2, named per project) so the phone and desktop
// projects, which run these files in parallel, never touch each other's rates; each fixture is removed
// afterwards with its rates. Fixture days are tenant-local (Asia/Ho_Chi_Minh).
//  - Owner: adds a general rate at both branches and a per-hour course rate at one (AC1), the preview shows
//    the most specific rate (AC2) and a draft (AC2), the backdated warning (AC3), corrects and deletes (AC5: audit).
//  - HR and accountant write; branch manager reads only own branch; the teacher reads own, read-only; sales are refused (AC4).
const VN = "Asia/Ho_Chi_Minh";
const [B1, B2] = SEED.A.branches;
const [starters] = SEED.A.records.courses; // offered at both branches, level Starters
const [, T2] = SEED.A.records.schedule.teachers;
const TODAY = todayIn(VN);
const FORBIDDEN_TEXT = "Bạn không có quyền xem trang này";
const isDesktop = (info: TestInfo) => info.project.name === "desktop";

// Screenshots for the PR (SHOTS_DIR=/tmp/shots/141) are taken at twice the pixel density.
if (process.env.SHOTS_DIR) test.use({ deviceScaleFactor: 2 });

const fixtures: TeacherLoginFixture[] = [];
test.afterAll(async () => {
  for (const f of fixtures.splice(0)) {
    await deletePayRatesOf(SEED.A, f.teacherId);
    await deleteTeacherLoginFixture(SEED.A, f);
  }
});

let counter = 0;
/** An active teacher login at branches 1 and 2 with no rates, unique per call and project. */
async function teacherFixture(info: TestInfo, label: string) {
  const key = `${info.project.name}-${label}-${Date.now().toString(36)}-${counter++}`;
  const f = await insertTeacherLoginFixture(SEED.A, {
    email: `gv.don.gia.${key}@mau-a.example`,
    fullName: `Giáo Viên Đơn Giá ${key} (Mẫu)`,
    branchId: B1.id,
    extraBranchIds: [B2.id],
    password: SEED_PASSWORD,
    isActive: true,
  });
  fixtures.push(f);
  return { ...f, fullName: `Giáo Viên Đơn Giá ${key} (Mẫu)` };
}

async function shot(page: Page, info: TestInfo, name: string, fullPage = true) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  // Let the "saved" toast go first so it does not cover the screen.
  await page.getByText("Đã thêm đơn giá dạy.").waitFor({ state: "hidden", timeout: 15_000 }).catch(() => {});
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage });
}

const ratesUrl = (baseURL: string | undefined, teacherId: string) => centerUrl(baseURL, CENTER_A.label, `/staff/teachers/${teacherId}/pay-rates`);
const branchCard = (page: Page, name: string) => page.getByTestId("pay-rates-branch").filter({ has: page.getByRole("heading", { level: 2, name, exact: true }) });
const rowsIn = (page: Page, name: string) => branchCard(page, name).getByTestId("pay-rate-row");
const dialog = (page: Page) => page.getByTestId("pay-rate-dialog");

async function choose(page: Page, trigger: ReturnType<Page["getByTestId"]>, option: string) {
  await trigger.click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

async function previewOf(page: Page, branch: string, course: string, day = TODAY) {
  const panel = page.getByTestId("pay-rate-preview");
  await choose(page, panel.getByTestId("pay-rate-preview-branch"), branch);
  await choose(page, panel.getByTestId("pay-rate-preview-course"), course);
  await panel.getByTestId("pay-rate-preview-day").fill(isoToDmy(day));
  await panel.getByTestId("pay-rate-preview-run").click();
  return panel;
}

async function signInAsFixture(page: Page, baseURL: string | undefined, email: string) {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/login"));
  await fillSignIn(page, email, SEED_PASSWORD);
  await expect(page).not.toHaveURL(/\/login/);
}

test("the owner adds, previews, corrects and deletes rates", async ({ page, baseURL }, info) => {
  const f = await teacherFixture(info, "own");
  const owner = seedUser(SEED.A, "owner");
  const since = new Date(Date.now() - 1000);

  await signIn(page, baseURL, CENTER_A.label, "owner");
  // From the teacher list (button "Đơn giá dạy" of the teacher).
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/teachers"));
  await page.getByRole("link", { name: `Đơn giá dạy của ${f.fullName}` }).click();
  await expect(page).toHaveURL(ratesUrl(baseURL, f.teacherId));
  await expect(page.getByRole("heading", { level: 1, name: "Đơn giá dạy" })).toBeVisible();
  await expect(page.getByTestId("pay-rates-teacher")).toHaveText(`Giáo viên: ${f.fullName}`);
  await expect(page.getByText("Chưa có đơn giá dạy", { exact: true })).toBeVisible();
  // Preview panel is offered even with no rate: it says nothing applies.
  await page.getByTestId("pay-rate-preview-run").click();
  await expect(page.getByTestId("pay-rate-preview-none")).toBeVisible();

  // AC1: a general per-session rate at all branches, from today.
  await page.getByTestId("pay-rate-add-open").click();
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page).getByTestId("pay-rate-all-branches")).toBeChecked();
  // Empty amount is refused before saving.
  await dialog(page).getByTestId("pay-rate-save").click();
  await expect(dialog(page)).toBeVisible();
  await expect(dialog(page).locator("p.text-destructive")).toBeVisible();
  await dialog(page).getByTestId("pay-rate-amount-input").fill("250000");
  await expect(dialog(page).getByTestId("pay-rate-from")).toHaveValue(isoToDmy(TODAY));
  await dialog(page).getByTestId("pay-rate-save").click();
  await expect(dialog(page)).toBeHidden();
  for (const b of [B1.name, B2.name]) {
    await expect(rowsIn(page, b)).toHaveCount(1);
    await expect(rowsIn(page, b).first()).toContainText("Chung (mọi khóa học)");
    await expect(rowsIn(page, b).first()).toContainText(/250\.000.*\/ buổi/);
    await expect(rowsIn(page, b).first()).toContainText("Đang áp dụng");
  }

  // AC1: a per-hour rate for one course at branch 1 only.
  await page.getByTestId("pay-rate-add-open").click();
  await dialog(page).getByTestId("pay-rate-all-branches").uncheck();
  await dialog(page).getByRole("checkbox", { name: B1.name }).check();
  await choose(page, dialog(page).getByTestId("pay-rate-scope"), "Một khóa học");
  await choose(page, dialog(page).getByTestId("pay-rate-course"), starters.name);
  await choose(page, dialog(page).getByTestId("pay-rate-unit"), "Theo giờ");
  await dialog(page).getByTestId("pay-rate-amount-input").fill("400000");
  await shot(page, info, "add-dialog", false);
  await dialog(page).getByTestId("pay-rate-save").click();
  await expect(dialog(page)).toBeHidden();
  await expect(rowsIn(page, B1.name)).toHaveCount(2);
  await expect(rowsIn(page, B2.name)).toHaveCount(1);
  const courseRow = rowsIn(page, B1.name).filter({ hasText: `Khóa học ${starters.name}` });
  await expect(courseRow).toContainText(/400\.000.*\/ giờ/);
  await shot(page, info, "rates");

  // AC2: most specific wins. Course sample at branch 1 -> the course rate; another course, or branch 2 -> general.
  let panel = await previewOf(page, B1.name, starters.name);
  await expect(panel.getByTestId("pay-rate-preview-result")).toHaveAttribute("data-scope", "course");
  await expect(panel.getByTestId("pay-rate-preview-result")).toContainText(/400\.000.*\/ giờ/);
  panel = await previewOf(page, B1.name, "Khóa học khác (không có đơn giá riêng)");
  await expect(panel.getByTestId("pay-rate-preview-result")).toHaveAttribute("data-scope", "general");
  await expect(panel.getByTestId("pay-rate-preview-result")).toContainText(/250\.000.*\/ buổi/);
  panel = await previewOf(page, B2.name, starters.name);
  await expect(panel.getByTestId("pay-rate-preview-result")).toHaveAttribute("data-scope", "general");
  // A day before every rate: nothing applies.
  panel = await previewOf(page, B2.name, starters.name, "2019-01-01");
  await expect(panel.getByTestId("pay-rate-preview-none")).toBeVisible();

  // AC2 with an unsaved rate: a level rate beats the general one for a course of that level (the dialog uses
  // the sample of the panel: branch 2, the Starters course, today).
  await previewOf(page, B2.name, starters.name);
  await page.getByTestId("pay-rate-add-open").click();
  await choose(page, dialog(page).getByTestId("pay-rate-scope"), "Một trình độ");
  await choose(page, dialog(page).getByTestId("pay-rate-level"), "Starters");
  await dialog(page).getByTestId("pay-rate-amount-input").fill("300000");
  await dialog(page).getByTestId("pay-rate-preview-draft").click();
  await expect(dialog(page).getByTestId("pay-rate-preview-result")).toHaveAttribute("data-scope", "level");
  await expect(dialog(page).getByTestId("pay-rate-preview-result")).toContainText("Đơn giá đang nhập (chưa lưu)");
  await expect(dialog(page).getByTestId("pay-rate-preview-result")).toContainText(/300\.000.*\/ buổi/);
  await shot(page, info, "add-dialog-preview", false);
  // AC3: a start day inside an approved period warns that approved statements stay as they are.
  await dialog(page).getByTestId("pay-rate-from").fill(isoToDmy("2020-01-15"));
  await expect(dialog(page).getByTestId("pay-rate-backdated")).toContainText("Phiếu lương đã duyệt không thay đổi");
  // The warning ends the day after the last approved period. Other specs approve periods far in the future
  // (approved periods cannot be deleted), so the boundary is read from the warning text the page itself shows
  // for this very render, not from a separate database read that could race with another spec.
  const warning = await dialog(page).getByTestId("pay-rate-backdated").innerText();
  const [, dd, mm, yyyy] = /đến hết (\d{2})\/(\d{2})\/(\d{4})/.exec(warning)!;
  const lastApproved = `${yyyy}-${mm}-${dd}`;
  expect(lastApproved >= "2020-01-15").toBe(true);
  await dialog(page).getByTestId("pay-rate-from").fill(isoToDmy(lastApproved));
  await expect(dialog(page).getByTestId("pay-rate-backdated")).toBeVisible();
  const dayAfter = new Date(Date.parse(`${lastApproved}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
  await dialog(page).getByTestId("pay-rate-from").fill(isoToDmy(dayAfter));
  await expect(dialog(page).getByTestId("pay-rate-backdated")).toBeHidden();
  // The draft was not saved.
  await dialog(page).getByRole("button", { name: "Hủy" }).click();
  await expect(dialog(page)).toBeHidden();
  expect((await payRatesOf(SEED.A, f.teacherId)).filter((r) => r.level)).toHaveLength(0);

  // Correct the branch 2 rate to 260.000.
  const b2Row = rowsIn(page, B2.name).first();
  await b2Row.getByTestId("pay-rate-edit").click();
  const edit = page.getByTestId("pay-rate-edit-dialog");
  await edit.getByTestId("pay-rate-amount-input").fill("260000");
  await edit.getByTestId("pay-rate-save").click();
  await expect(edit).toBeHidden();
  await expect(rowsIn(page, B2.name).first()).toContainText(/260\.000.*\/ buổi/);
  const stored = await payRatesOf(SEED.A, f.teacherId);
  expect(stored.find((r) => r.branch_id === B2.id)?.amount_vnd).toBe("260000");
  expect(stored.find((r) => r.branch_id === B1.id && r.course_id === starters.id)).toMatchObject({ unit: "per_hour", amount_vnd: "400000" });

  // Delete the course rate; the general rate then applies to the course again.
  await courseRow.getByTestId("pay-rate-delete").click();
  const del = page.getByTestId("pay-rate-delete-dialog");
  await expect(del).toContainText(/Khóa học .*400\.000.*\/ giờ/);
  await del.getByTestId("pay-rate-delete-confirm").click();
  await expect(del).toBeHidden();
  await expect(rowsIn(page, B1.name)).toHaveCount(1);
  panel = await previewOf(page, B1.name, starters.name);
  await expect(panel.getByTestId("pay-rate-preview-result")).toHaveAttribute("data-scope", "general");

  // AC5: one audit entry per change, with the rate as entity.
  const ids = new Set(stored.map((r) => r.id));
  const mine = async (action: string) => (await auditEntriesOf(SEED.A, owner.id, action, since)).filter((e) => e.entity_id && ids.has(e.entity_id));
  expect(await mine("pay_rate.created")).toHaveLength(3);
  expect(await mine("pay_rate.changed")).toHaveLength(1);
  expect(await mine("pay_rate.deleted")).toHaveLength(1);
});

for (const role of ["hr", "accountant"] as const) {
  test(`${role} adds a per-hour rate at one branch`, async ({ page, baseURL }, info) => {
    const f = await teacherFixture(info, role);
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(ratesUrl(baseURL, f.teacherId));
    await expect(page.getByRole("heading", { level: 1, name: "Đơn giá dạy" })).toBeVisible();
    await page.getByTestId("pay-rate-add-open").click();
    await dialog(page).getByTestId("pay-rate-all-branches").uncheck();
    await dialog(page).getByRole("checkbox", { name: B2.name }).check();
    await choose(page, dialog(page).getByTestId("pay-rate-unit"), "Theo giờ");
    await dialog(page).getByTestId("pay-rate-amount-input").fill("180000");
    await dialog(page).getByTestId("pay-rate-save").click();
    await expect(dialog(page)).toBeHidden();
    await expect(rowsIn(page, B2.name)).toHaveCount(1);
    await expect(rowsIn(page, B2.name).first()).toContainText(/180\.000.*\/ giờ/);
    expect(await payRatesOf(SEED.A, f.teacherId)).toMatchObject([{ branch_id: B2.id, unit: "per_hour", amount_vnd: "180000", course_id: null }]);
  });
}

test("a branch manager reads the rates of their own branch only, read-only", async ({ page, baseURL }, info) => {
  const f = await teacherFixture(info, "bm");
  for (const b of [B1, B2]) await insertPayRateFixture(SEED.A, { teacherId: f.teacherId, branchId: b.id, unit: "per_session", amountVnd: b === B1 ? 210000 : 330000, effectiveFrom: "2024-01-01" });

  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(ratesUrl(baseURL, f.teacherId));
  await expect(page.getByTestId("pay-rates-teacher")).toHaveText(`Giáo viên: ${f.fullName}`);
  await expect(rowsIn(page, B1.name)).toHaveCount(1);
  await expect(rowsIn(page, B1.name).first()).toContainText(/210\.000.*\/ buổi/);
  // Branch 2's rate is not shown anywhere on the page.
  await expect(page.getByTestId("pay-rates-branch")).toHaveCount(1);
  await expect(page.getByText(B2.name)).toHaveCount(0);
  await expect(page.getByText(/330\.000/)).toHaveCount(0);
  await expect(page.getByText("Chỉ chủ trung tâm, kế toán và nhân sự được thay đổi.")).toBeVisible();
  await expect(page.getByTestId("pay-rate-add-open")).toHaveCount(0);
  await expect(page.getByTestId("pay-rate-edit")).toHaveCount(0);
  await expect(page.getByTestId("pay-rate-delete")).toHaveCount(0);
  await shot(page, info, "branch-manager");
});

test("a teacher reads their own rates, read-only, and no one else's", async ({ page, baseURL }, info) => {
  const f = await teacherFixture(info, "gv");
  for (const b of [B1, B2]) await insertPayRateFixture(SEED.A, { teacherId: f.teacherId, branchId: b.id, unit: b === B1 ? "per_session" : "per_hour", amountVnd: b === B1 ? 210000 : 330000, effectiveFrom: "2024-01-01" });

  await signInAsFixture(page, baseURL, f.email);
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/teacher"));
  await page.getByRole("link", { name: "Đơn giá dạy của tôi" }).click();
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/teacher/pay-rates"));
  await expect(page.getByRole("heading", { level: 1, name: "Đơn giá dạy của tôi" })).toBeVisible();
  await expect(page.getByText("Bạn chỉ xem được, không sửa được.")).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: B1.name })).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: B2.name })).toBeVisible();
  await expect(page.getByTestId("pay-rate-row")).toHaveCount(2);
  await expect(page.getByText(/210\.000.*\/ buổi/)).toBeVisible();
  await expect(page.getByText(/330\.000.*\/ giờ/)).toBeVisible();
  await expect(page.getByRole("button", { name: /Thêm đơn giá|Sửa|Xóa/ })).toHaveCount(0);
  await shot(page, info, "teacher-own");

  // The staff page of their own profile is read-only; another teacher's is refused.
  await page.goto(ratesUrl(baseURL, f.teacherId));
  await expect(page.getByTestId("pay-rate-row")).toHaveCount(2);
  await expect(page.getByTestId("pay-rate-add-open")).toHaveCount(0);
  await expect(page.getByTestId("pay-rate-edit")).toHaveCount(0);
  await page.goto(ratesUrl(baseURL, T2.id));
  await expect(page.getByText(FORBIDDEN_TEXT)).toBeVisible();
  await expect(page.getByTestId("pay-rate-row")).toHaveCount(0);
});

test("sales see no pay rates", async ({ page, baseURL }, info) => {
  const f = await teacherFixture(info, "sales");
  await insertPayRateFixture(SEED.A, { teacherId: f.teacherId, branchId: B2.id, unit: "per_session", amountVnd: 345000, effectiveFrom: "2024-01-01" });
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(ratesUrl(baseURL, f.teacherId));
  await expect(page.getByText(FORBIDDEN_TEXT)).toBeVisible();
  await expect(page.getByText(/345\.000/)).toHaveCount(0);
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/teacher/pay-rates"));
  await expect(page.getByText(FORBIDDEN_TEXT)).toBeVisible();
  await expect(page.getByText(/345\.000/)).toHaveCount(0);
});

test("a teacher of another center is not found", async ({ page, baseURL }) => {
  // Teacher ids of center B do not open in center A (404), even for the owner.
  const [tb] = SEED.B.records.schedule.teachers;
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(ratesUrl(baseURL, tb.id));
  // The page streams, so the status is already 200; the body is the not-found page.
  await expect(page.getByText("Không tìm thấy trang")).toBeVisible();
  await expect(page.getByTestId("pay-rate-row")).toHaveCount(0);
});

test("office roles without a teacher profile are pointed from My pay rates to Đơn giá dạy, sales are refused (#317)", async ({ page, baseURL }, info) => {
  // Not the teacher list: accountants may not open it (403), they may open /staff/payroll/rates.
  for (const role of ["owner", "branch_manager", "accountant", "hr"] as const) {
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/teacher/pay-rates"));
    await expect(page.getByRole("heading", { level: 1, name: "Đơn giá dạy của tôi" }), role).toBeVisible();
    await expect(page.getByText("Trang này dành cho giáo viên"), role).toBeVisible();
    await expect(page.getByText("Để xem đơn giá dạy của giáo viên tại chi nhánh của bạn, mở màn hình Đơn giá dạy.")).toBeVisible();
    await expect(page.getByText(FORBIDDEN_TEXT)).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Mở danh sách giáo viên" })).toHaveCount(0);
    await expect(page.getByTestId("pay-rate-row")).toHaveCount(0);
    if (role === "accountant") {
      await shot(page, info, "my-pay-rates-not-teacher", true);
    }
    await page.getByRole("link", { name: "Mở đơn giá dạy" }).click();
    await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/staff/payroll/rates"));
    await expect(page.getByRole("heading", { level: 1, name: "Đơn giá dạy của giáo viên" })).toBeVisible();
    await expect(page.getByText(FORBIDDEN_TEXT)).toHaveCount(0);
    await page.context().clearCookies();
  }
});
