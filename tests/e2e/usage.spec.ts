import { expect, test, type Page } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { auditMarker, deniedEntriesTagged, SEED, seedUser } from "./db";
import { signIn, signInTagged } from "./sign-in";

// Settings → Usage (issue #182) on the seeded fake center A, at 375 px and 1280 px: the owner sees this
// month's total with its change, a 12-month chart with one series per branch (the current month marked
// provisional) and the folded table; the accountant is refused (403 page, permission.denied audited) and has no
// menu entry. Read-only: nothing is written except the audit entry of the refusal, tagged by user agent.
test.use({ deviceScaleFactor: 2 });
const A = SEED.A;
const FORBIDDEN = "Bạn không có quyền xem trang này";
const SHOTS = process.env.SHOTS_DIR;
const url = (baseURL: string | undefined) => centerUrl(baseURL, CENTER_A.label, "/staff/settings/usage");
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
const currentMonth = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit" }).format(new Date()).slice(0, 7);

test("owner sees the total, the 12-month chart per branch with the current month provisional, and the folded table", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  await expect(page.getByRole("heading", { level: 1, name: "Học viên hoạt động theo tháng" })).toBeVisible();

  const total = page.getByTestId("usage-kpi-value");
  await expect(total).toBeVisible();
  expect(Number(await total.getAttribute("data-value"))).toBeGreaterThanOrEqual(0);
  await expect(page.getByTestId("usage-kpi-change")).toBeVisible();
  await expect(page.getByTestId("usage-current-month-note")).toHaveText("Số của tháng này là tạm tính, có thể tăng thêm khi có ghi danh mới trước khi hết tháng.");

  // One series per branch: legend entries named by code, bars for each of the 12 months.
  for (const b of A.branches) {
    await expect(page.getByTestId(`usage-legend-${b.code}`)).toBeVisible();
    await expect(page.locator(`[data-testid^="usage-bar-${b.code}-"]`)).toHaveCount(12);
  }
  // The current month is provisional (dashed outline + the word), earlier months are not.
  const open = page.getByTestId(`usage-bar-${A.branches[0].code}-${currentMonth}`);
  await expect(open).toHaveAttribute("data-provisional", "true");
  await expect(page.locator('[data-testid^="usage-bar-"][data-provisional="true"]')).toHaveCount(A.branches.length);
  // Full figures sit in the accessible name, compact labels on the chart.
  await expect(open).toHaveAttribute("aria-label", /học viên\. Tháng hiện tại chưa kết thúc$/);

  // The table is folded away until asked for; its total row matches the card.
  const table = page.getByTestId("usage-data");
  await expect(table.locator("table")).toBeHidden();
  await table.locator("summary").click();
  await expect(table.getByTestId(`usage-row-${currentMonth}`)).toBeVisible();
  const cells = await table.getByTestId(`usage-row-${currentMonth}`).locator("td").allInnerTexts();
  expect(Number(cells.at(-1)!.replace(/\D/g, ""))).toBe(Number(await total.getAttribute("data-value")));

  expect(await noOverflow(page)).toBe(true);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/usage-owner-${page.viewportSize()!.width}.png`, fullPage: true });
});

test("the settings menu lists Usage for the owner", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  // On a phone the navigation sits behind the menu button.
  if (info.project.name === "phone") {
    await page.getByRole("button", { name: "Mở menu" }).click();
    const link = page.getByRole("dialog").getByRole("link", { name: "Học viên hoạt động" });
    await expect(link).toHaveAttribute("href", /\/staff\/settings\/usage$/);
  } else {
    await expect(page.getByTestId("staff-sidebar").getByRole("link", { name: "Học viên hoạt động" })).toHaveAttribute("href", /\/staff\/settings\/usage$/);
  }
});

test("an accountant is refused, sees no figures and no menu entry, and the refusal is audited", async ({ browser, baseURL }, info) => {
  const agent = auditMarker();
  const { page, context } = await signInTagged(browser, baseURL, CENTER_A.label, "accountant", agent, info.project.use.viewport ?? null);
  await page.goto(url(baseURL));
  await expect(page.getByText(FORBIDDEN)).toBeVisible();
  await expect(page.getByTestId("usage-kpi")).toHaveCount(0);
  await expect(page.getByTestId("usage-chart")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Học viên hoạt động" })).toHaveCount(0);
  const denied = await deniedEntriesTagged(A, seedUser(A, "accountant").id, agent);
  expect(denied).toHaveLength(1);
  expect(denied[0]).toMatchObject({ data: { permission: "usage.read", role: "accountant" } });
  expect(await noOverflow(page)).toBe(true);
  await context.close();
});
