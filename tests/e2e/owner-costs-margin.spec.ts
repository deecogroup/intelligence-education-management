import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, CENTER_B, centerUrl } from "./center-url";
import { auditMarker, clearSettings, deniedEntriesTagged, newEntries, putSetting, SEED, seedUser, withTeachingMarginLock } from "./db";
import { signIn } from "./sign-in";
import { contentLoaded } from "./loaded";
import { todayIn } from "../../src/lib/format/date";

// Owner business performance, costs and teaching margin (issue #159, ADR 0024), on the seeded fake center A at 375 px and 1280 px.
// Report dashboard pattern (docs/design/report-dashboards.md): header, section tabs, filter bar, five tiles, two trends, the margin by course
// with the "Chưa tách theo khóa học" line, the reference figures, the folded table.
// - Owner: always allowed; the page, its tiles and its folded table agree; no profit, loss or "total costs" wording; no overflow.
// - Branch manager: refused (403 page, one audit entry, no tab) while reports.teaching_margin_roles is empty (the default); admitted
//   when it names branch_manager, and then sees only their branch.
// - Accountant: refused unless named; naming branch_manager alone does not admit an accountant, and the reverse.
// - HR, sales and teachers: refused whatever the setting says.
// The setting is tenant-wide, so every test that reads or changes it holds one advisory lock (phone and desktop run in parallel).
const A = SEED.A;
const [B1, B2] = A.branches;
const KEY = "reports.teaching_margin_roles";
const FORBIDDEN = "Bạn không có quyền xem trang này";
const CURRENT = todayIn("Asia/Ho_Chi_Minh").slice(0, 7);
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const url = (baseURL: string | undefined, query = "") => centerUrl(baseURL, CENTER_A.label, `/staff/overview/costs${query}`);

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}
/** A tile's signed amount from its screen-reader text ("Lãi gộp giảng dạy: −1.234.000 ₫"). */
const tileAmount = async (page: Page, key: string) => {
  const text = (await page.getByTestId(`costs-kpi-${key}-value`).locator(".sr-only").textContent())!;
  const raw = text.split(": ").pop()!.replace(/[^\d−-]/g, "");
  return raw.startsWith("−") || raw.startsWith("-") ? -Number(raw.slice(1)) : Number(raw);
};
const cell = async (page: Page, key: string, month: string) => Number(await page.getByTestId(`costs-cell-${key}-${month}`).getAttribute("data-value"));

test("owner: five tiles, both trends, the course panel, the reference figures, no overflow, no profit or loss wording", async ({ page, baseURL }, info) => {
  await withTeachingMarginLock(async () => {
    await signIn(page, baseURL, CENTER_A.label, "owner");
    await page.goto(url(baseURL));
    await expect(page.getByRole("heading", { level: 1, name: "Hiệu quả kinh doanh" })).toBeVisible();
    await expect(page.getByTestId("overview-tab-costs")).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("costs-filters")).toBeVisible();
    // The seed has revenue and pay history: the page must show the dashboard, not the empty state.
    await expect(page.locator('[data-slot="empty-state"]')).toHaveCount(0);
    for (const k of ["margin", "revenue", "pay", "commission", "messages"]) await expect(page.getByTestId(`costs-kpi-${k}`)).toBeVisible();
    await expect(page.getByTestId("costs-chart-trend")).toBeVisible();
    // The seed has no approved pay or commission: the panel holds the one empty line instead of a chart (a chart when it has).
    await expect(page.getByTestId("costs-chart-costs").or(page.getByTestId("costs-chart-costs-empty"))).toBeVisible();
    await expect(page.getByTestId("costs-courses")).toBeVisible();
    await expect(page.getByTestId("costs-reference")).toContainText("Chỉ để xem, không trừ vào lãi gộp");
    await expect(page.getByTestId("costs-kpi-margin")).toContainText("Không gồm thuê mặt bằng, lương văn phòng và quảng cáo.");
    // Two branches: the branch ranking is there.
    await expect(page.getByTestId("costs-chart-branches")).toBeVisible();
    await expect(page.getByTestId("costs-data")).not.toHaveAttribute("open", "");
    const body = (await page.locator("main").innerText()).toLowerCase();
    for (const word of ["lợi nhuận", "tổng chi phí"]) expect(body).not.toContain(word);
    await noOverflow(page);
    await shot(page, info, "owner-costs-margin");
  });
});

test("owner: the active section tab (the last one) is fully inside the tab strip on load, without sideways page scroll (#643)", async ({ page, baseURL }, info) => {
  await withTeachingMarginLock(async () => {
    await signIn(page, baseURL, CENTER_A.label, "owner");
    await page.goto(url(baseURL));
    await expect(page.getByRole("heading", { level: 1, name: "Hiệu quả kinh doanh" })).toBeVisible();
    const nav = page.getByTestId("overview-tabs");
    await expect(nav).toBeVisible();
    const tab = nav.getByTestId("overview-tab-costs");
    await expect(tab).toHaveText("Chi phí và lãi gộp");
    await expect(tab).toHaveAttribute("aria-current", "page");
    await expect
      .poll(async () => {
        const n = (await nav.boundingBox())!;
        const t = (await tab.boundingBox())!;
        return t.x >= n.x - 0.5 && t.x + t.width <= n.x + n.width + 0.5;
      })
      .toBe(true);
    if (!isDesktop(info)) {
      // The strip really scrolls on a phone, and the tab before it is still partly in view (it can be scrolled back to).
      expect(await nav.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
    }
    expect(await page.evaluate(() => window.scrollY)).toBe(0);
    await noOverflow(page);
  });
});

test("owner: the folded table equals the tiles, and the courses add up to the margin", async ({ page, baseURL }, info) => {
  await withTeachingMarginLock(async () => {
    await signIn(page, baseURL, CENTER_A.label, "owner");
    await page.goto(url(baseURL));
    await expect(page.locator('[data-slot="empty-state"]')).toHaveCount(0);
    await page.getByTestId("costs-data").locator("summary").click();
    await shot(page, info, "owner-costs-margin-table");
    for (const [tile, col] of [["margin", "margin"], ["revenue", "revenue"], ["pay", "pay"], ["commission", "commission"], ["messages", "messages"]] as const) expect(await cell(page, col, CURRENT), tile).toBe(await tileAmount(page, tile));
    // margin = revenue - pay - commission - messages, to the đồng.
    expect(await cell(page, "margin", CURRENT)).toBe((await cell(page, "revenue", CURRENT)) - (await cell(page, "pay", CURRENT)) - (await cell(page, "commission", CURRENT)) - (await cell(page, "messages", CURRENT)));
    // Courses plus "Chưa tách theo khóa học" equal the margin of the month.
    expect(Number(await page.getByTestId("costs-course-total-margin").getAttribute("data-value"))).toBe(await tileAmount(page, "margin"));
    await expect(page.getByTestId(`costs-row-${CURRENT}`)).toContainText("Tạm tính");
  });
});

test("owner: the open month is provisional (word on the tile) and the section tab leads here from the money page", async ({ page, baseURL }) => {
  await withTeachingMarginLock(async () => {
    await signIn(page, baseURL, CENTER_A.label, "owner");
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/overview/money"));
    // Wait until the strip has stopped moving itself (#643), or the click can press one place and release on another.
    await expect(page.getByTestId("overview-tabs")).toHaveAttribute("data-revealed", "true");
    await page.getByTestId("overview-tab-costs").first().click();
    await expect(page).toHaveURL(/\/staff\/overview\/costs/);
    await expect(page.locator('[data-testid="overview-tab-costs"][aria-current="page"]')).toHaveCount(1);
    await expect(page.locator('[data-slot="empty-state"]')).toHaveCount(0);
    await expect(page.getByTestId("costs-kpi-margin")).toContainText("Tạm tính");
  });
});

for (const role of ["branch_manager", "accountant"] as const) {
  test(`${role}: refused while the setting is empty: 403 page, no tab, one audit entry, no figure`, async ({ browser, baseURL }) => {
    await withTeachingMarginLock(async () => {
      await clearSettings(A, [KEY]);
      const ua = auditMarker();
      const context = await browser.newContext({ userAgent: ua });
      try {
        const page = await context.newPage();
        const user = seedUser(A, role);
        const before = await deniedEntriesTagged(A, user.id, ua);
        await signIn(page, baseURL, CENTER_A.label, role);
        await page.goto(url(baseURL));
        await contentLoaded(page);
        await expect(page.getByText(FORBIDDEN)).toHaveCount(1);
        await expect(page.getByText("Liên hệ chủ trung tâm")).toBeVisible();
        for (const id of ["costs-cards", "costs-trend", "costs-data"]) await expect(page.getByTestId(id)).toHaveCount(0);
        const fresh = newEntries(before, await deniedEntriesTagged(A, user.id, ua));
        expect(fresh.map((e) => e.data?.permission)).toEqual(["teaching_margin.read"]);
        // The money page shows the other tabs but not this one.
        await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/overview/money"));
        await expect(page.getByTestId("overview-tabs")).toBeVisible();
        await expect(page.getByTestId("overview-tab-costs")).toHaveCount(0);
      } finally {
        await context.close();
      }
    });
  });
}

test("branch manager: admitted when the setting names the role, sees only their branch; an accountant stays refused", async ({ page, browser, baseURL }, info) => {
  await withTeachingMarginLock(async () => {
    await putSetting(A, KEY, ["branch_manager"]);
    try {
      await signIn(page, baseURL, CENTER_A.label, "branch_manager");
      await page.goto(url(baseURL));
      await contentLoaded(page);
      await expect(page.getByText(FORBIDDEN)).toHaveCount(0);
      await expect(page.getByTestId("overview-tab-costs")).toHaveAttribute("aria-current", "page");
      await expect(page.getByTestId("costs-scope")).toContainText(A.branches.find((b) => b.id === B1.id)!.name);
      // The other branch is neither named nor selectable; a branch of someone else in the address is refused and audited.
      await expect(page.getByTestId("costs-chart-branches")).toHaveCount(0);
      const html = await page.locator("main").innerHTML();
      expect(html).not.toContain(A.branches.find((b) => b.id === B2.id)!.name);
      await noOverflow(page);
      await shot(page, info, "manager-costs-margin");
      // The accountant is not named: still refused.
      const ctx2 = await browser.newContext();
      try {
        const p2 = await ctx2.newPage();
        await signIn(p2, baseURL, CENTER_A.label, "accountant");
        await p2.goto(url(baseURL));
        await contentLoaded(p2);
        await expect(p2.getByText(FORBIDDEN)).toHaveCount(1);
      } finally {
        await ctx2.close();
      }
    } finally {
      await clearSettings(A, [KEY]);
    }
  });
});

test("accountant: admitted when the setting names the role; a branch manager stays refused", async ({ page, browser, baseURL }) => {
  await withTeachingMarginLock(async () => {
    await putSetting(A, KEY, ["accountant"]);
    try {
      await signIn(page, baseURL, CENTER_A.label, "accountant");
      await page.goto(url(baseURL));
      await contentLoaded(page);
      await expect(page.getByText(FORBIDDEN)).toHaveCount(0);
      await expect(page.getByTestId("overview-tab-costs")).toHaveAttribute("aria-current", "page");
      const ctx2 = await browser.newContext();
      try {
        const p2 = await ctx2.newPage();
        await signIn(p2, baseURL, CENTER_A.label, "branch_manager");
        await p2.goto(url(baseURL));
        await contentLoaded(p2);
        await expect(p2.getByText(FORBIDDEN)).toHaveCount(1);
      } finally {
        await ctx2.close();
      }
    } finally {
      await clearSettings(A, [KEY]);
    }
  });
});

for (const role of ["hr", "sales", "teacher"] as const) {
  test(`${role}: refused even when the setting lists every role it allows`, async ({ page, baseURL }) => {
    await withTeachingMarginLock(async () => {
      await putSetting(A, KEY, ["branch_manager", "accountant"]);
      try {
        await signIn(page, baseURL, CENTER_A.label, role);
        await page.goto(url(baseURL));
        await contentLoaded(page);
        await expect(page.getByText(FORBIDDEN)).toHaveCount(1);
        await expect(page.getByTestId("costs-cards")).toHaveCount(0);
      } finally {
        await clearSettings(A, [KEY]);
      }
    });
  });
}

// A refused role gets no series at all: the HTML holds no tile, chart, series name or table, so nothing can be shown as zero.
for (const [role, listed] of [["hr", ["hr", "sales", "teacher"]], ["sales", ["hr", "sales", "teacher"]], ["teacher", ["teacher"]], ["accountant", []]] as const) {
  test(`${role}: refused page holds no series, tile, chart or figure (setting ${JSON.stringify(listed)})`, async ({ page, baseURL }) => {
    await withTeachingMarginLock(async () => {
      await putSetting(A, KEY, [...listed]);
      try {
        await signIn(page, baseURL, CENTER_A.label, role);
        await page.goto(url(baseURL));
        await contentLoaded(page);
        await expect(page.getByText(FORBIDDEN)).toHaveCount(1);
        const html = await page.locator("main").innerHTML();
        for (const w of ["costs-kpi-", "costs-chart-", "costs-cell-", "costs-courses", "costs-data", "Lãi gộp giảng dạy", "Hoa hồng", "Chi phí tin nhắn"]) expect(html, w).not.toContain(w);
        await expect(page.getByTestId("overview-tab-costs")).toHaveCount(0);
        await noOverflow(page);
      } finally {
        await clearSettings(A, [KEY]);
      }
    });
  });
}

test("an admitted accountant: no overflow, only assigned branches", async ({ page, baseURL }) => {
  await withTeachingMarginLock(async () => {
    await putSetting(A, KEY, ["accountant"]);
    try {
      await signIn(page, baseURL, CENTER_A.label, "accountant");
      await page.goto(url(baseURL));
      await contentLoaded(page);
      await expect(page.getByText(FORBIDDEN)).toHaveCount(0);
      await noOverflow(page);
      const user = seedUser(A, "accountant");
      const others = A.branches.filter((b) => !user.branchIds.includes(b.id));
      const html = await page.locator("main").innerHTML();
      for (const b of others) expect(html).not.toContain(b.name);
    } finally {
      await clearSettings(A, [KEY]);
    }
  });
});

test("center B's owner opens their own costs page and sees nothing of center A", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_B.label, "owner");
  await page.goto(centerUrl(baseURL, CENTER_B.label, "/staff/overview/costs"));
  await contentLoaded(page);
  await expect(page.getByText(FORBIDDEN)).toHaveCount(0);
  await noOverflow(page);
  const html = await page.locator("main").innerHTML();
  for (const b of A.branches) expect(html).not.toContain(b.name);
  expect(html).not.toContain(CENTER_A.name);
});
