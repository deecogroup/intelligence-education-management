import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { todayIn } from "../../src/lib/format/date";
import { CENTER_A, CENTER_B, centerUrl } from "./center-url";
import { auditEntriesOf, bumpPromotionVersion, deletePromotionsNamed, deniedEntriesOf, insertPromotionFixture, promotionNamed, SEED, seedUser } from "./db";
import { signIn } from "./sign-in";
import { isoToDmy } from "./date-fields";

// Promotions (issue #110, defaults rows 36, 56, 126, 191-193) on the seeded fake center A, at 375 px and 1280 px.
// - AC1, AC3, AC5, AC7: the owner creates a promotion for all courses and branches with a usage limit, saves it as
//   a draft, activates it; the list shows its state and times used; audit entries are written.
// - AC2: a percent above 100 and an amount above a course's list price are refused with a Vietnamese message.
// - AC4: a branch manager can only draft, for their own branch, and cannot activate.
// - AC6: sales see only the promotions active today; accountant reads without buttons; HR and teachers get 403.
// The two projects share the center, so every promotion made here carries the project's own name and is removed.
const A = SEED.A;
const TZ = "Asia/Ho_Chi_Minh";
const TODAY = todayIn(TZ);
const shiftDay = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const isPhone = (info: TestInfo) => info.project.name === "phone";
const tag = (info: TestInfo) => (isPhone(info) ? "T375" : "D1280");
const name = (info: TestInfo, what: string) => `${what} ${tag(info)} (mẫu)`;
const url = (baseURL: string | undefined) => centerUrl(baseURL, CENTER_A.label, "/staff/promotions");
const FORBIDDEN = "Bạn không có quyền xem trang này";
const [A1, A2] = A.branches;

const NAMES = (info: TestInfo) => [
  name(info, "Ưu đãi chủ"),
  name(info, "Ưu đãi quá phí"),
  name(info, "Nháp quản lý"),
  name(info, "Đang chạy"),
  name(info, "Sắp chạy"),
  name(info, "Đã hết hạn"),
  name(info, "Nháp ẩn"),
  name(info, "Chỉ của A"),
  name(info, "Chỉ của B"),
  name(info, "Kế toán xem"),
  name(info, "Phiên bản cũ"),
];

test.afterEach(async ({}, info) => {
  await deletePromotionsNamed(A, NAMES(info));
  await deletePromotionsNamed(SEED.B, NAMES(info));
});

async function shot(page: Page, info: TestInfo, label: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${label}-${isPhone(info) ? 375 : 1280}.png`, fullPage: true });
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}
const rowOf = (page: Page, n: string) => page.getByTestId("promotion-row").filter({ hasText: n });

test("AC1, AC3, AC5, AC7: the owner creates a promotion for all courses and branches, saves a draft, then activates it", async ({ page, baseURL }, info) => {
  const n = name(info, "Ưu đãi chủ");
  const since = new Date(Date.now() - 1000);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  await expect(page.getByRole("heading", { level: 1, name: "Ưu đãi" })).toBeVisible();
  await shot(page, info, "promotions-list");
  await noOverflow(page);

  await page.getByTestId("promotion-add").click();
  const dialog = page.getByTestId("promotion-dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByTestId("promotion-name-input").fill(n);
  await dialog.getByTestId("promotion-percent").fill("12,5");
  await dialog.getByTestId("promotion-all-branches").check();
  await dialog.getByTestId("promotion-valid-to").fill(isoToDmy(shiftDay(TODAY, 30)));
  await dialog.getByTestId("promotion-usage-limit").fill("5");
  await dialog.getByTestId("promotion-combinable").check();
  await shot(page, info, "promotion-form");
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth), "no sideways scroll inside the dialog").toBeLessThanOrEqual(0);
  await dialog.getByTestId("promotion-save-draft").click();
  await expect(dialog).toBeHidden();

  const row = rowOf(page, n);
  await expect(row).toHaveCount(1);
  await expect(row.getByTestId("promotion-state")).toHaveText("Bản nháp");
  await expect(row).toContainText("Giảm 12,5%");
  await expect(row).toContainText("Tất cả khóa học");
  await expect(row).toContainText("Tất cả chi nhánh");
  await expect(row.getByTestId("promotion-used")).toHaveText("0 / 5");
  const stored = await promotionNamed(A, n);
  expect(stored).toMatchObject({ status: "draft", percent_bp: 1250, usage_limit: 5 });
  expect(stored?.branch_ids).toHaveLength(A.branches.length);

  await row.getByTestId("promotion-activate").click();
  await page.getByTestId("promotion-act-confirm").click();
  await expect(rowOf(page, n).getByTestId("promotion-state")).toHaveText("Đang áp dụng");
  expect((await promotionNamed(A, n))?.status).toBe("active");
  await shot(page, info, "promotions-active");

  const owner = seedUser(A, "owner").id;
  const created = await auditEntriesOf(A, owner, "promotion.created", since);
  const activated = await auditEntriesOf(A, owner, "promotion.activated", since);
  expect(created.some((e) => e.entity_id === stored?.id)).toBe(true);
  expect(activated.some((e) => e.entity_id === stored?.id && (e.data as { previousStatus?: string } | null)?.previousStatus === "draft")).toBe(true);
  // The audit entry holds the terms, never the name.
  expect(JSON.stringify(created.map((e) => e.data))).not.toContain("Ưu đãi chủ");
});

test("AC2: a percent above 100 and an amount above a course's list price are refused", async ({ page, baseURL }, info) => {
  const n = name(info, "Ưu đãi quá phí");
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  await page.getByTestId("promotion-add").click();
  const dialog = page.getByTestId("promotion-dialog");
  await dialog.getByTestId("promotion-name-input").fill(n);
  await dialog.getByTestId("promotion-all-branches").check();
  await dialog.getByTestId("promotion-percent").fill("150");
  await dialog.getByTestId("promotion-save-draft").click();
  await expect(dialog.getByTestId("error-percentBp")).toContainText("từ 0,01 đến 100");

  await dialog.getByTestId("promotion-type").selectOption("amount");
  await dialog.getByTestId("promotion-amount").fill("99.000.000");
  await dialog.getByTestId("promotion-save-draft").click();
  await expect(dialog.getByTestId("error-amountVnd")).toContainText("lớn hơn học phí niêm yết");
  await expect(dialog).toBeVisible();
  expect(await promotionNamed(A, n)).toBeNull();
});

test("AC4: a branch manager drafts for their own branch only and cannot activate", async ({ page, baseURL }, info) => {
  const n = name(info, "Nháp quản lý");
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(url(baseURL));
  await page.getByTestId("promotion-add").click();
  const dialog = page.getByTestId("promotion-dialog");
  await expect(dialog.getByTestId("promotion-save-active")).toHaveCount(0);
  await dialog.getByTestId("promotion-name-input").fill(n);
  await dialog.getByTestId("promotion-percent").fill("10");
  // One branch only (theirs): "all branches" is their branch.
  await dialog.getByTestId("promotion-all-branches").uncheck();
  await expect(dialog.getByTestId("promotion-branch")).toHaveCount(1);
  await dialog.getByTestId("promotion-branch").check();
  await shot(page, info, "promotion-form-manager");
  await dialog.getByTestId("promotion-save-draft").click();
  await expect(dialog).toBeHidden();

  const row = rowOf(page, n);
  await expect(row.getByTestId("promotion-state")).toHaveText("Bản nháp");
  await expect(row.getByTestId("promotion-activate")).toHaveCount(0);
  await expect(row.getByTestId("promotion-edit")).toHaveCount(1);
  const stored = await promotionNamed(A, n);
  expect(stored?.status).toBe("draft");
  expect(stored?.branch_ids).toEqual([A1.id]);
  // A promotion of another branch is not theirs to change (no edit button on the owner's active promotion of both branches).
  await expect(page.getByTestId("promotion-row").filter({ hasText: "Ưu đãi khai giảng" }).getByTestId("promotion-edit")).toHaveCount(0);
});

test("AC6: sales see only the promotions active today, read only; accountant reads; HR and teachers get 403", async ({ browser, baseURL }, info) => {
  const running = name(info, "Đang chạy");
  const later = name(info, "Sắp chạy");
  const over = name(info, "Đã hết hạn");
  const hidden = name(info, "Nháp ẩn");
  await insertPromotionFixture(A, { name: running, status: "active", branchIds: [A2.id], validFrom: shiftDay(TODAY, -3), validTo: shiftDay(TODAY, 3) });
  await insertPromotionFixture(A, { name: later, status: "active", branchIds: [A2.id], validFrom: shiftDay(TODAY, 5) });
  // Ended yesterday: gone from every list that could apply it, nobody switched it off.
  await insertPromotionFixture(A, { name: over, status: "active", branchIds: [A2.id], validFrom: shiftDay(TODAY, -30), validTo: shiftDay(TODAY, -1) });
  await insertPromotionFixture(A, { name: hidden, status: "draft", branchIds: [A2.id], validFrom: TODAY });
  const open = async (role: string) => {
    const context = await browser.newContext({ viewport: isPhone(info) ? { width: 375, height: 800 } : { width: 1280, height: 800 } });
    const page = await context.newPage();
    await signIn(page, baseURL, CENTER_A.label, role);
    return { page, context };
  };

  const sales = await open("sales");
  await sales.page.goto(url(baseURL));
  await expect(sales.page.getByRole("heading", { level: 1, name: "Ưu đãi" })).toBeVisible();
  await expect(rowOf(sales.page, running)).toHaveCount(1);
  await expect(rowOf(sales.page, later)).toHaveCount(0);
  await expect(rowOf(sales.page, over)).toHaveCount(0);
  await expect(rowOf(sales.page, hidden)).toHaveCount(0);
  await expect(sales.page.getByTestId("promotion-add")).toHaveCount(0);
  await expect(sales.page.getByTestId("promotion-edit")).toHaveCount(0);
  await expect(sales.page.getByTestId("promotion-activate")).toHaveCount(0);
  await shot(sales.page, info, "promotions-sales");
  await noOverflow(sales.page);
  await sales.context.close();

  // The accountant reads every state at their branches, without buttons.
  const accountant = await open("accountant");
  await accountant.page.goto(url(baseURL));
  await expect(rowOf(accountant.page, running).getByTestId("promotion-state")).toHaveText("Đang áp dụng");
  await expect(rowOf(accountant.page, later).getByTestId("promotion-state")).toHaveText("Sắp áp dụng");
  await expect(rowOf(accountant.page, over).getByTestId("promotion-state")).toHaveText("Hết hạn");
  await expect(accountant.page.getByTestId("promotion-add")).toHaveCount(0);
  await expect(accountant.page.getByTestId("promotion-edit")).toHaveCount(0);
  await accountant.context.close();

  for (const role of ["hr", "teacher"]) {
    const since = new Date(Date.now() - 1000);
    const { page, context } = await open(role);
    await page.goto(url(baseURL));
    await expect(page.getByText(FORBIDDEN), role).toBeVisible();
    await expect(page.getByTestId("promotion-row")).toHaveCount(0);
    const denied = await deniedEntriesOf(A, seedUser(A, role).id, since);
    expect(denied.some((e) => e.data?.permission === "promotions.read"), role).toBe(true);
    await context.close();
  }
});

test("isolation: center B's owner sees none of A's promotions and A's owner none of B's", async ({ browser, baseURL }, info) => {
  const mineA = name(info, "Chỉ của A");
  const mineB = name(info, "Chỉ của B");
  await insertPromotionFixture(A, { name: mineA, status: "active", branchIds: [A1.id], validFrom: shiftDay(TODAY, -1) });
  await insertPromotionFixture(SEED.B, { name: mineB, status: "active", branchIds: [SEED.B.branches[0].id], validFrom: shiftDay(TODAY, -1) });
  const viewport = isPhone(info) ? { width: 375, height: 800 } : { width: 1280, height: 800 };
  const a = await browser.newContext({ viewport });
  const pa = await a.newPage();
  await signIn(pa, baseURL, CENTER_A.label, "owner");
  await pa.goto(url(baseURL));
  await expect(rowOf(pa, mineA)).toHaveCount(1);
  await expect(rowOf(pa, mineB)).toHaveCount(0);
  await a.close();
  const b = await browser.newContext({ viewport });
  const pb = await b.newPage();
  await signIn(pb, baseURL, CENTER_B.label, "owner");
  await pb.goto(centerUrl(baseURL, CENTER_B.label, "/staff/promotions"));
  await expect(rowOf(pb, mineB)).toHaveCount(1);
  await expect(rowOf(pb, mineA)).toHaveCount(0);
  await expect(pb.getByText(mineA)).toHaveCount(0);
  await b.close();
});

test("AC6: the accountant sees drafts and active promotions without activate, withdraw, delete, edit or add", async ({ browser, baseURL }, info) => {
  const n = name(info, "Kế toán xem");
  await insertPromotionFixture(A, { name: n, status: "draft", branchIds: [A1.id], validFrom: TODAY });
  const context = await browser.newContext({ viewport: isPhone(info) ? { width: 375, height: 800 } : { width: 1280, height: 800 } });
  const page = await context.newPage();
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(url(baseURL));
  await expect(rowOf(page, n)).toHaveCount(1);
  for (const id of ["promotion-add", "promotion-edit", "promotion-activate", "promotion-withdraw", "promotion-delete"]) await expect(page.getByTestId(id), id).toHaveCount(0);
  await context.close();
});

test("AC5: a used promotion has no delete button but can be withdrawn; an unused draft can be deleted", async ({ page, baseURL }, info) => {
  const n = name(info, "Chỉ của A");
  await insertPromotionFixture(A, { name: n, status: "draft", branchIds: [A1.id], validFrom: TODAY });
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  await expect(rowOf(page, n).getByTestId("promotion-delete")).toHaveCount(1);
  const used = page.getByTestId("promotion-row").filter({ hasText: "Ưu đãi khai giảng" });
  await expect(used.first().getByTestId("promotion-used")).not.toHaveText(/^0(\s|$)/);
  await expect(used.first().getByTestId("promotion-delete")).toHaveCount(0);
  await expect(used.first().getByTestId("promotion-withdraw")).toHaveCount(1);
});

test("a stale edit (another session saved first) is refused with the reload message and nothing is overwritten", async ({ page, baseURL }, info) => {
  const n = name(info, "Phiên bản cũ");
  const id = await insertPromotionFixture(A, { name: n, status: "draft", branchIds: [A1.id], validFrom: TODAY, percentBp: 500 });
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  await rowOf(page, n).getByTestId("promotion-edit").click();
  const dialog = page.getByTestId("promotion-dialog");
  await expect(dialog).toBeVisible();
  await bumpPromotionVersion(A, id);
  await dialog.getByTestId("promotion-percent").fill("20");
  await dialog.getByTestId("promotion-save").click();
  await expect(dialog.getByTestId("promotion-error")).toContainText("vừa được người khác thay đổi");
  await expect(dialog).toBeVisible();
  expect((await promotionNamed(A, n))?.percent_bp).toBe(500);
});
