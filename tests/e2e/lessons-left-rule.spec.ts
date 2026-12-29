import postgres from "postgres";
import { expect, test, type Page } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { auditEntriesOf, clearSettings, putSetting, SEED, seedUser, settingRowsOf } from "./db";
import { contentLoaded } from "./loaded";
import { signIn } from "./sign-in";

// Center rules, group "Tư vấn và bán hàng": the lessons-left field for early renewal (issue #638,
// criterion 10), at 375 px and 1280 px on the seeded fake center A. The phone and desktop projects
// share the one setting, so each test holds a database advisory lock while it runs.
const A = SEED.A;
const KEY = "promotions.early_renewal_sessions_left";
const LABEL = "Ưu đãi gia hạn sớm cho khóa học theo buổi: khi còn từ số buổi này trở xuống";
const ERROR = "Giá trị phải là số nguyên từ 1 đến 50, hoặc để trống.";
const url = (baseURL: string | undefined) => centerUrl(baseURL, CENTER_A.label, "/staff/settings/rules");
const row = (page: Page) => page.locator(`[data-rule="${KEY}"]`);
const form = (page: Page) => row(page).locator("xpath=ancestor::form");
const noOverflow = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

let lock: ReturnType<typeof postgres> | undefined;
test.beforeEach(async () => {
  lock = postgres(process.env.DATABASE_URL!, { max: 1 });
  await lock`select pg_advisory_lock(638638)`;
  await clearSettings(A, [KEY]);
});
test.afterEach(async () => {
  await clearSettings(A, [KEY]);
  if (lock) await lock`select pg_advisory_unlock(638638)`;
  await lock?.end();
});

test("owner sees the field empty in Tư vấn và bán hàng, saves 3, sees it audited, then empties it", async ({ page, baseURL }) => {
  const since = new Date(Date.now() - 1000);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  await contentLoaded(page);
  await expect(page.locator('[data-group="sales"]').locator(`[data-rule="${KEY}"]`)).toBeVisible();
  const input = row(page).getByLabel(LABEL, { exact: true });
  await expect(input).toHaveValue("");
  await expect(input).toHaveAttribute("placeholder", "Chưa đặt");
  await expect(row(page).getByText("buổi", { exact: true })).toBeVisible();
  await expect(row(page).getByText("Số nguyên từ 1 đến 50")).toBeVisible();
  await expect(row(page).getByText("Chưa có tác dụng")).toHaveCount(0);
  await expect(row(page).getByText("Thay đổi chỉ ảnh hưởng đến giá tính sau đó.", { exact: false })).toBeVisible();
  await expect(row(page).getByRole("checkbox")).toHaveCount(0);
  await noOverflow(page);

  await input.fill("3");
  await form(page).getByRole("button", { name: "Lưu" }).click();
  await expect(form(page).getByRole("status")).toHaveText("Đã lưu quy định.");
  await expect(row(page).getByText("Đã thay đổi")).toBeVisible();
  await expect(input).toHaveValue("3");
  expect(await settingRowsOf(A, [KEY])).toEqual([{ key: KEY, value: 3, version: 1 }]);
  let audit = (await auditEntriesOf(A, seedUser(A, "owner").id, "setting.changed", since)).filter((e) => e.entity_id === KEY);
  expect(audit).toHaveLength(1);
  expect(audit[0].data).toMatchObject({ setting: KEY, oldValue: null, newValue: 3 });

  // Emptying the field goes back to "not set": the stored row is removed and the change is audited.
  await input.fill("");
  await form(page).getByRole("button", { name: "Lưu" }).click();
  await expect(row(page).getByText("Đã thay đổi")).toHaveCount(0);
  await expect(input).toHaveValue("");
  expect(await settingRowsOf(A, [KEY])).toEqual([]);
  audit = (await auditEntriesOf(A, seedUser(A, "owner").id, "setting.changed", since)).filter((e) => e.entity_id === KEY);
  expect(audit).toHaveLength(2);
  expect(audit[0].data).toMatchObject({ oldValue: 3, newValue: null });
  await noOverflow(page);
});

for (const bad of ["60", "0", "2.5"]) {
  test(`the value ${bad} is refused next to the field with the demo's message and nothing is stored`, async ({ page, baseURL }) => {
    await signIn(page, baseURL, CENTER_A.label, "owner");
    await page.goto(url(baseURL));
    await contentLoaded(page);
    const input = row(page).getByLabel(LABEL, { exact: true });
    await input.fill(bad);
    await form(page).getByRole("button", { name: "Lưu" }).click();
    await expect(page.getByText("Chưa lưu được. Vui lòng kiểm tra các ô báo lỗi.")).toBeVisible();
    await expect(row(page).getByRole("alert")).toHaveText(ERROR);
    await expect(input).toBeFocused();
    await expect(input).toHaveAttribute("aria-invalid", "true");
    expect(await settingRowsOf(A, [KEY])).toEqual([]);
    await noOverflow(page);
  });
}

test("unreadable text such as 3-5 is refused and the stored 3 stays", async ({ page, baseURL }) => {
  await putSetting(A, KEY, 3);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  await contentLoaded(page);
  const input = row(page).getByLabel(LABEL, { exact: true });
  await expect(input).toHaveValue("3");
  for (const bad of ["3-5", "3-"]) {
    await input.fill(bad);
    await expect(input).toHaveValue(bad);
    await form(page).getByRole("button", { name: "Lưu" }).click();
    await expect(page.getByText("Chưa lưu được. Vui lòng kiểm tra các ô báo lỗi.")).toBeVisible();
    await expect(row(page).getByRole("alert")).toHaveText(ERROR);
    await expect(input).toHaveAttribute("aria-invalid", "true");
    await expect(input).toHaveValue(bad);
    expect(await settingRowsOf(A, [KEY])).toEqual([{ key: KEY, value: 3, version: 1 }]);
  }
  await noOverflow(page);
});

test("a branch manager sees the stored value read-only and cannot change it", async ({ page, baseURL }) => {
  // Not set: shows "Chưa đặt".
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(url(baseURL));
  await contentLoaded(page);
  await expect(row(page).getByTestId("rule-value")).toHaveText("Chưa đặt");
  await expect(row(page).getByText(LABEL, { exact: true })).toBeVisible();
  await expect(row(page).locator("input, select, textarea, [role=combobox]")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Lưu" })).toHaveCount(0);
  await noOverflow(page);
  // Set by the owner: shows the number.
  await putSetting(A, KEY, 3);
  await page.reload();
  await contentLoaded(page);
  await expect(row(page).getByTestId("rule-value")).toHaveText("3 buổi");
  await expect(row(page).locator("input")).toHaveCount(0);
  await noOverflow(page);
});
