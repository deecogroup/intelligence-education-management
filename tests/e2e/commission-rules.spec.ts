import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { addMonths, monthOf } from "../../src/features/commission-rules/form";
import { todayIn } from "../../src/lib/format/date";
import { CENTER_A, centerUrl } from "./center-url";
import { auditEntriesOf, clearSettings, commissionRulesWithPercent, deleteCommissionRulesWithPercent, insertCommissionRuleFixture, putSetting, SEED, seedUser } from "./db";
import { signIn } from "./sign-in";

// Settings → Commission rules (issue #151, defaults rows 9, 36, 143) on the seeded fake center A, at 375 px and
// 1280 px. The phone and desktop projects share the center, so each uses its own rule scope and percent and
// removes what it made. The seeded rules (5 % at both branches, a fixed amount at branch 2) are never changed.
// - AC1, AC2, AC3: the owner adds a percent rule for new (or renewal) enrolments from next month, sees the
//   preview of the unsaved rule, saves it, then sees what every rule pays on a sample payment.
// - End and delete: a rule that has not started can be ended and deleted; the screen says commission already
//   worked out keeps its rules.
// - AC4: sales are refused until the center allows it (nav entry hidden too), then read; HR and teachers 403;
//   accountant and branch manager read their branches without edit buttons.
const A = SEED.A;
const TZ = "Asia/Ho_Chi_Minh";
const THIS = monthOf(todayIn(TZ));
const NEXT = addMonths(THIS, 1);
const monthText = (m: string) => `Tháng ${Number(m.slice(5, 7))}/${m.slice(0, 4)}`;
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
/** Each project's own rule: scope (new enrolments on phone, renewals on desktop) and percent, so the two never collide. */
const mine = (info: TestInfo) =>
  isDesktop(info)
    ? { kind: "Gia hạn", kindValue: "renewal", typed: "9,75", bp: 975, commission: "195.000" }
    : { kind: "Ghi danh mới", kindValue: "new", typed: "8,25", bp: 825, commission: "165.000" };
const url = (baseURL: string | undefined) => centerUrl(baseURL, CENTER_A.label, "/staff/settings/commission-rules");
const FORBIDDEN = "Bạn không có quyền xem trang này";

test.afterEach(async ({}, info) => {
  // Only this project's own percents: the phone and desktop projects run in parallel on the same center, and
  // deleting the other's rule mid-test made the AC1 test flaky.
  await deleteCommissionRulesWithPercent(A, isDesktop(info) ? [975, 905] : [825, 915]);
  await clearSettings(A, ["commission.sales_see_rules"]);
});

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}
async function dialogShot(dialog: ReturnType<Page["locator"]>, info: TestInfo, name: string) {
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth), "no sideways scroll inside the dialog").toBeLessThanOrEqual(0);
  const dir = process.env.SHOTS_DIR;
  if (dir) await dialog.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png` });
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}
async function pick(page: Page, scope: ReturnType<Page["locator"]>, testId: string, option: string) {
  await scope.getByTestId(testId).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}
const [A1, A2] = A.branches;

test("AC1, AC2, AC3: the owner adds a percent rule from next month, previews it before saving, and sees what each rule pays", async ({ page, baseURL }, info) => {
  const m = mine(info);
  const since = new Date(Date.now() - 1000);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  await expect(page.getByRole("heading", { level: 1, name: "Cách tính hoa hồng" })).toBeVisible();
  await expect(page.getByTestId("branch-rules")).toHaveCount(A.branches.length);
  await expect(page.getByTestId("keeps-past-note")).toContainText("không thay đổi");
  await shot(page, info, "commission-rules-list");
  await noOverflow(page);

  // The sample payment (branch 1, next month, a new enrolment or a renewal) is used by both previews.
  const panel = page.getByTestId("preview-panel");
  await pick(page, panel, "preview-branch", A1.name);
  await panel.getByTestId("preview-amount").fill("2.000.000");
  await pick(page, panel, "preview-kind", m.kind);
  await pick(page, panel, "preview-month", monthText(NEXT));

  await page.getByTestId("add-rule-open").click();
  const dialog = page.getByTestId("rule-dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("rule-branch")).toHaveCount(A.branches.length);
  await dialog.getByLabel(A2.name).uncheck();
  await expect(dialog.getByTestId("rule-from-month")).toContainText(monthText(NEXT));
  await expect(dialog.getByTestId("rule-kind-pending")).toContainText("chưa được chốt");
  await pick(page, dialog, "rule-enrolment-kind", m.kind);
  // An empty percent is refused next to the field, then a value with three decimals.
  await dialog.getByTestId("rule-save").click();
  await expect(dialog.getByText("Vui lòng nhập thông tin này.")).toBeVisible();
  await dialog.getByTestId("rule-percent").fill("7,255");
  await dialog.getByTestId("rule-save").click();
  await expect(dialog.getByText("Thông tin chưa hợp lệ. Vui lòng kiểm tra lại.")).toBeVisible();
  await dialog.getByTestId("rule-percent").fill(m.typed);
  await dialogShot(dialog, info, "commission-rules-dialog");

  // AC2: preview of the unsaved rule; nothing is stored yet.
  await dialog.getByTestId("rule-preview-draft").click();
  const draftRow = dialog.getByTestId("rule-preview").locator('[data-outcome="applies"]', { hasText: "Chưa lưu" });
  await expect(draftRow).toContainText(m.commission);
  expect(await commissionRulesWithPercent(A, m.bp)).toEqual([]);
  await dialogShot(dialog, info, "commission-rules-dialog-preview");

  // AC1, AC3: save; the rule is listed as upcoming at branch 1 only and audited.
  await dialog.getByTestId("rule-save").click();
  await expect(dialog).toBeHidden();
  const card = page.locator(`[data-testid="branch-rules"][data-branch="${A1.id}"]`);
  const row = card.getByTestId("rule-row").filter({ hasText: `${m.typed}% khoản thu` });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Sắp áp dụng");
  await expect(row).toContainText(`Từ t${monthText(NEXT).slice(1)}`);
  await expect(row).toContainText(m.kind);
  const stored = await commissionRulesWithPercent(A, m.bp);
  expect(stored).toHaveLength(1);
  expect(stored[0]).toMatchObject({ branch_id: A1.id, course_id: null, enrolment_kind: m.kindValue, from_month: NEXT, to_month: null });
  const audit = await auditEntriesOf(A, seedUser(A, "owner").id, "commission_rule.created", since);
  expect(audit.some((e) => e.entity_id === stored[0].id && e.branch_id === A1.id)).toBe(true);

  // AC2: the preview panel with the saved rule.
  await panel.getByTestId("preview-run").click();
  const table = panel.getByTestId("preview-table");
  await expect(table.locator('[data-outcome="applies"]', { hasText: m.commission })).toHaveCount(1);
  await expect(table.locator('[data-outcome="overridden"]')).toHaveCount(1);
  await shot(page, info, "commission-rules-preview");
  await noOverflow(page);
});

/** Opens the add-rule dialog on the percent kind with a sample payment filled in, so the draft preview can run. */
async function openPercentDialog(page: Page, baseURL: string | undefined) {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  const panel = page.getByTestId("preview-panel");
  await pick(page, panel, "preview-branch", A1.name);
  await panel.getByTestId("preview-amount").fill("2.000.000");
  await pick(page, panel, "preview-month", monthText(NEXT)); // a new rule starts next month by default
  await page.getByTestId("add-rule-open").click();
  const dialog = page.getByTestId("rule-dialog");
  await expect(dialog).toBeVisible();
  return dialog;
}
const INVALID = "Thông tin chưa hợp lệ. Vui lòng kiểm tra lại.";

test("QA: the percent field takes a comma or a dot, two decimals, 0,01 to 100, and refuses 0, over 100 and three decimals", async ({ page, baseURL }, info) => {
  const dialog = await openPercentDialog(page, baseURL);
  const preview = dialog.getByTestId("rule-preview-draft");
  // Nothing is stored by a draft preview, so every value can be tried on one open dialog.
  for (const ok of ["8,25", "8.25", "0,01", "100", "100,00", "12,5 %"]) {
    await dialog.getByTestId("rule-percent").fill(ok);
    await preview.click();
    await expect(dialog.getByTestId("rule-preview").locator('[data-outcome="applies"]', { hasText: "Chưa lưu" }), ok).toBeVisible();
    await expect(dialog.getByText(INVALID), ok).toHaveCount(0);
  }
  for (const bad of ["0", "100,01", "101", "8,255", "8.255", "abc"]) {
    await dialog.getByTestId("rule-percent").fill(bad);
    await preview.click();
    await expect(dialog.getByText(INVALID), bad).toBeVisible();
    await expect(dialog.getByTestId("rule-percent"), bad).toHaveAttribute("aria-invalid", "true");
  }
  await dialogShot(dialog, info, "commission-rules-percent-invalid");
  await noOverflow(page);
  expect(await commissionRulesWithPercent(A, 825)).toEqual([]);
});

// Found in QA (UX-review note: "Thông tin chưa hợp lệ" shown under a valid 8,25): the field error is only
// recomputed on the next Save or Preview click, so after a refused value the message stays under the field while
// the owner types a valid one. Expected failure until the field clears its own error on change; when this starts
// passing, Playwright reports it as an unexpected pass: remove test.fail().
test("QA: the error under the percent field goes away as soon as the value is corrected", async ({ page, baseURL }) => {
  test.fail(true, "stale field error stays until the next Save or Preview click (found in QA, #151)");
  const dialog = await openPercentDialog(page, baseURL);
  await dialog.getByTestId("rule-percent").fill("7,255");
  await dialog.getByTestId("rule-save").click();
  await expect(dialog.getByText(INVALID)).toBeVisible();
  await dialog.getByTestId("rule-percent").fill("8,25");
  await expect(dialog.getByText(INVALID)).toHaveCount(0);
  await expect(dialog.getByTestId("rule-percent")).not.toHaveAttribute("aria-invalid", "true");
});

test("the owner ends a rule that has not started, then deletes it", async ({ page, baseURL }, info) => {
  const bp = isDesktop(info) ? 905 : 915;
  const from = addMonths(NEXT, isDesktop(info) ? 2 : 1);
  await insertCommissionRuleFixture(A, { branchId: A2.id, enrolmentKind: "any", percentBp: bp, fromMonth: from });
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  const typed = bp === 905 ? "9,05" : "9,15";
  const row = page.getByTestId("rule-row").filter({ hasText: `${typed}% khoản thu` });
  await expect(row).toHaveCount(1);
  await row.getByTestId("rule-end").click();
  const act = page.getByTestId("act-dialog");
  await expect(act).toContainText("Hoa hồng của các tháng trước tháng này không thay đổi");
  await shot(page, info, "commission-rules-end");
  await act.getByTestId("act-confirm").click();
  await expect(act).toBeHidden();
  await expect(row).toContainText(`đến hết tháng ${monthText(from).replace(/^Tháng /, "")}`);
  expect((await commissionRulesWithPercent(A, bp))[0].to_month).toBe(from);
  await row.getByTestId("rule-delete").click();
  await act.getByTestId("act-confirm").click();
  await expect(row).toHaveCount(0);
  expect(await commissionRulesWithPercent(A, bp)).toEqual([]);
});

test("AC4: sales are refused until the center allows it; HR and teachers get 403; accountant and branch manager read only", async ({ browser, baseURL }, info) => {
  test.skip(!isDesktop(info), "runs once (desktop project)");
  const open = async (role: string) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await signIn(page, baseURL, CENTER_A.label, role);
    return { page, context };
  };
  for (const role of ["hr", "teacher"]) {
    const { page, context } = await open(role);
    await page.goto(url(baseURL));
    await expect(page.getByText(FORBIDDEN), role).toBeVisible();
    await expect(page.getByTestId("branch-rules")).toHaveCount(0);
    await context.close();
  }

  // Sales: the setting is off, so no nav entry and a refusal that is audited.
  const since = new Date(Date.now() - 1000);
  const sales = await open("sales");
  await expect(sales.page.getByRole("navigation").getByRole("link", { name: "Cách tính hoa hồng" })).toHaveCount(0);
  await sales.page.goto(url(baseURL));
  await expect(sales.page.getByText(FORBIDDEN)).toBeVisible();
  await expect(sales.page.getByTestId("branch-rules")).toHaveCount(0);
  const denied = await auditEntriesOf(A, seedUser(A, "sales").id, "permission.denied", since);
  expect(denied.some((e) => (e.data as { permission?: string } | null)?.permission === "commission_rules.read")).toBe(true);
  await sales.context.close();

  // Sales once the center turns it on: their branch only, no buttons, and the entry is in the menu.
  await putSetting(A, "commission.sales_see_rules", true);
  const allowed = await open("sales");
  await expect(allowed.page.getByRole("navigation").getByRole("link", { name: "Cách tính hoa hồng" })).toBeVisible();
  await allowed.page.goto(url(baseURL));
  await expect(allowed.page.getByRole("heading", { level: 1, name: "Cách tính hoa hồng" })).toBeVisible();
  await expect(allowed.page.getByTestId("branch-rules")).toHaveCount(1);
  await expect(allowed.page.getByTestId("branch-rules")).toContainText(A2.name);
  await expect(allowed.page.getByTestId("add-rule-open")).toHaveCount(0);
  await expect(allowed.page.getByTestId("rule-end")).toHaveCount(0);
  await allowed.page.getByTestId("preview-amount").fill("1.000.000");
  await allowed.page.getByTestId("preview-run").click();
  await expect(allowed.page.getByTestId("preview-table")).toBeVisible();
  await allowed.context.close();
  await clearSettings(A, ["commission.sales_see_rules"]);

  const manager = await open("branch_manager");
  await manager.page.goto(url(baseURL));
  await expect(manager.page.getByTestId("branch-rules")).toHaveCount(1);
  await expect(manager.page.getByTestId("branch-rules")).toContainText(A1.name);
  await expect(manager.page.getByTestId("add-rule-open")).toHaveCount(0);
  await manager.context.close();

  const accountant = await open("accountant");
  await accountant.page.goto(url(baseURL));
  await expect(accountant.page.getByTestId("branch-rules")).toHaveCount(seedUser(A, "accountant").branchIds.length);
  await expect(accountant.page.getByTestId("add-rule-open")).toHaveCount(0);
  await expect(accountant.page.getByTestId("rule-delete")).toHaveCount(0);
  await accountant.context.close();
});
