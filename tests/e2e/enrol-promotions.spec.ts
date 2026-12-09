import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { auditEntriesOf, expirePromotion, insertPromotionFixture, promotionUse, SEED, seedUser, setPromotionPercent } from "./db";
import { uniqueFakePhone } from "./fake-phone";
import { signIn } from "./sign-in";

// Issue #111: the price calculator on the enrol form, at 375 px and 1280 px. Sales makes a fresh
// fake student (no overdue tuition, so the overdue block of #120 does not apply), fake promotions
// are made as the owner with this project's own names, and are ended afterwards (a used promotion
// cannot be deleted: money rows).
const A = SEED.A;
const SALES = seedUser(A, "sales");
const BRANCH = SALES.branchIds[0];
const COURSE = A.records.courses.find((c) => c.branchIds.includes(BRANCH) && c.branchIds.length === 2)!;
const FEE = COURSE.feeVnd;
const digits = (s: string) => Number(s.replace(/\D/g, ""));
const percentOf = (bp: number) => Math.floor((FEE * bp) / 10000 + 0.5);
const isDesktop = (info: TestInfo) => info.project.name === "desktop";

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

const created: string[] = [];
test.afterEach(async () => {
  for (const id of created.splice(0)) await expirePromotion(A, id);
});

type Fixture = { tag: string; pct10: string; amt50: string; solo5: string; names: { pct10: string; amt50: string; solo5: string }; ids: { pct10: string; amt50: string; solo5: string } };
async function promotions(info: TestInfo): Promise<Fixture> {
  const tag = `${info.project.name}${Date.now().toString(36)}`;
  const names = { pct10: `Giảm 10% ${tag} (mẫu)`, amt50: `Giảm 50.000 ${tag} (mẫu)`, solo5: `Riêng 5% ${tag} (mẫu)` };
  const make = async (input: Parameters<typeof insertPromotionFixture>[1]) => {
    const id = await insertPromotionFixture(A, input);
    created.push(id);
    return id;
  };
  const base = { status: "active" as const, branchIds: [BRANCH], validFrom: "2026-01-01" };
  const ids = {
    pct10: await make({ ...base, name: names.pct10, percentBp: 1000, combinable: true }),
    amt50: await make({ ...base, name: names.amt50, amountVnd: 50_000, combinable: true }),
    solo5: await make({ ...base, name: names.solo5, percentBp: 500, combinable: false }),
  };
  return { tag, pct10: names.pct10, amt50: names.amt50, solo5: names.solo5, names, ids };
}

/** Sales adds a fresh student and opens the enrol form for the course. */
async function openEnrol(page: Page, baseURL: string | undefined) {
  await signIn(page, baseURL, CENTER_A.label, "sales");
  const name = `Học Viên Ưu Đãi ${Date.now() % 1000000} (Mẫu)`;
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/new"));
  await page.getByLabel("Họ tên học viên").fill(name);
  await page.getByLabel("Số điện thoại phụ huynh").fill(uniqueFakePhone());
  await page.getByLabel("Họ tên phụ huynh").fill("Phụ Huynh Ưu Đãi (Mẫu)");
  await page.getByRole("button", { name: "Lưu" }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  const studentId = page.url().split("/").pop()!;
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${studentId}/enrol`));
  await page.getByLabel("Khóa học").selectOption(COURSE.id);
  return { name, studentId };
}
const offer = (page: Page, name: string) => page.getByTestId("enrol-promotion").filter({ hasText: name });
const finalPrice = async (page: Page) => digits(await page.getByTestId("enrol-final-amount").innerText());

test("AC1-AC3, AC7: offers with amounts, non-combinable ones disabled with a reason, live final price", async ({ page, baseURL }, info) => {
  const f = await promotions(info);
  await openEnrol(page, baseURL);
  await expect(page.getByTestId("enrol-promotions")).toBeVisible();
  await expect(offer(page, f.names.pct10)).toBeVisible();
  // AC1: the course fee and every promotion with its amount.
  expect(digits(await page.getByTestId("enrol-list-price").innerText())).toBe(FEE);
  expect(digits(await offer(page, f.names.pct10).getByTestId("enrol-promotion-amount").innerText())).toBe(percentOf(1000));
  expect(digits(await offer(page, f.names.amt50).getByTestId("enrol-promotion-amount").innerText())).toBe(50_000);
  expect(digits(await offer(page, f.names.solo5).getByTestId("enrol-promotion-amount").innerText())).toBe(percentOf(500));
  expect(await finalPrice(page)).toBe(FEE);
  await noOverflow(page);
  await shot(page, info, "enrol-promotions-offers");

  // AC2 + AC3: two combinable ones add up on the list price; the live price follows each click.
  await offer(page, f.names.pct10).getByRole("checkbox").check();
  expect(await finalPrice(page)).toBe(FEE - percentOf(1000));
  await offer(page, f.names.amt50).getByRole("checkbox").check();
  expect(await finalPrice(page)).toBe(FEE - percentOf(1000) - 50_000);
  // The one that does not combine is disabled with its reason while another is ticked.
  await expect(offer(page, f.names.solo5).getByRole("checkbox")).toBeDisabled();
  await expect(offer(page, f.names.solo5).getByTestId("enrol-promotion-reason")).toHaveText("Không cộng dồn được với ưu đãi đã chọn.");
  await shot(page, info, "enrol-promotions-ticked");
  await noOverflow(page);

  // Untick all, tick the one that does not combine: the others are disabled instead.
  await offer(page, f.names.pct10).getByRole("checkbox").uncheck();
  await offer(page, f.names.amt50).getByRole("checkbox").uncheck();
  expect(await finalPrice(page)).toBe(FEE);
  await offer(page, f.names.solo5).getByRole("checkbox").check();
  expect(await finalPrice(page)).toBe(FEE - percentOf(500));
  await expect(offer(page, f.names.pct10).getByRole("checkbox")).toBeDisabled();
  await expect(offer(page, f.names.pct10).getByTestId("enrol-promotion-reason")).toContainText("Không cộng dồn được");
  await expect(offer(page, f.names.solo5).getByRole("checkbox")).toBeEnabled();
});

test("AC4: saving stores the discounted price, one line per promotion, and raises the usage count", async ({ page, baseURL }, info) => {
  const since = new Date(Date.now() - 1000);
  const f = await promotions(info);
  const { name } = await openEnrol(page, baseURL);
  await offer(page, f.names.pct10).getByRole("checkbox").check();
  await offer(page, f.names.amt50).getByRole("checkbox").check();
  const expected = FEE - percentOf(1000) - 50_000;
  expect(await finalPrice(page)).toBe(expected);
  await page.getByRole("button", { name: "Lưu ghi danh" }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  await expect(page.getByTestId("profile-enrolments")).toContainText(COURSE.name);

  const pct = await promotionUse(A, f.ids.pct10);
  const amt = await promotionUse(A, f.ids.amt50);
  expect(pct.timesUsed).toBe(1);
  expect(amt.timesUsed).toBe(1);
  expect(pct.lines).toHaveLength(1);
  expect(pct.lines[0]).toMatchObject({ amountVnd: percentOf(1000), listPriceVnd: FEE, agreedPriceVnd: expected });
  expect(amt.lines[0]).toMatchObject({ amountVnd: 50_000, enrolmentId: pct.lines[0].enrolmentId });
  const entry = (await auditEntriesOf(A, SALES.id, "enrolment.created", since)).find((e) => e.entity_id === pct.lines[0].enrolmentId);
  expect(entry?.data).toMatchObject({ listPriceVnd: FEE, agreedPriceVnd: expected, discountVnd: percentOf(1000) + 50_000, priceOverridden: false });
  expect((entry?.data?.promotionIds as string[]).sort()).toEqual([f.ids.pct10, f.ids.amt50].sort());
});

test("AC5: a promotion that expired between opening and saving fails with a message and the quote refreshes", async ({ page, baseURL }, info) => {
  const f = await promotions(info);
  const { name } = await openEnrol(page, baseURL);
  await offer(page, f.names.pct10).getByRole("checkbox").check();
  expect(await finalPrice(page)).toBe(FEE - percentOf(1000));
  await expirePromotion(A, f.ids.pct10);
  await page.getByRole("button", { name: "Lưu ghi danh" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "không còn áp dụng được" })).toBeVisible();
  await expect(offer(page, f.names.pct10)).toHaveCount(0);
  await expect(offer(page, f.names.amt50)).toBeVisible();
  await expect.poll(() => finalPrice(page)).toBe(FEE);
  await shot(page, info, "enrol-promotions-refreshed");
  expect((await promotionUse(A, f.ids.pct10)).timesUsed).toBe(0);
  // Saving again, now at the list price, works.
  await page.getByRole("button", { name: "Lưu ghi danh" }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
});

test("a promotion whose value changed between opening and saving: the user sees the new price before saving", async ({ page, baseURL }, info) => {
  const f = await promotions(info);
  const { name } = await openEnrol(page, baseURL);
  await offer(page, f.names.pct10).getByRole("checkbox").check();
  expect(await finalPrice(page)).toBe(FEE - percentOf(1000));
  await setPromotionPercent(A, f.ids.pct10, 2000);
  await page.getByRole("button", { name: "Lưu ghi danh" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "đã thay đổi so với lúc bạn xem" })).toBeVisible();
  await expect.poll(() => finalPrice(page)).toBe(FEE - percentOf(2000));
  expect((await promotionUse(A, f.ids.pct10)).timesUsed).toBe(0);
  await page.getByRole("button", { name: "Lưu ghi danh" }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  expect((await promotionUse(A, f.ids.pct10)).lines[0]).toMatchObject({ amountVnd: percentOf(2000) });
});

test("AC6: HR and teachers are refused on the enrol page", async ({ page, baseURL }) => {
  const student = A.records.students.find((s) => s.branchId === BRANCH)!;
  for (const role of ["hr", "teacher"] as const) {
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${student.id}/enrol`));
    await expect(page.getByText("Bạn không có quyền", { exact: false })).toBeVisible();
    await expect(page.getByTestId("enrol-promotions")).toHaveCount(0);
    await page.context().clearCookies();
  }
});

