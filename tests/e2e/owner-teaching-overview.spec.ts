import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, CENTER_B, centerUrl } from "./center-url";
import { auditEntriesTagged, auditMarker, deletePortalSignInFixture, deniedEntriesTagged, insertPortalSignInFixture, newEntries, SEED, seedUser, type SignInListFixture } from "./db";
import { signIn } from "./sign-in";
import { contentLoaded } from "./loaded";
import { todayIn } from "../../src/lib/format/date";

// Owner business performance, teaching and parents section (issue #158), on the seeded fake center A at 375 px and 1280 px.
// Report dashboard pattern (docs/design/report-dashboards.md): header, section tabs, filter bar, eight teaching tiles, the rate bars
// (value and counts printed), two monthly trends, the branch comparison, two parents tiles, the consent bar, the folded table.
// - Owner: tiles, bars, trends and the folded table agree; a tile and a bar open their list with the same month and branch.
// - The make-up credits list writes one student.list_viewed entry per load (list: makeup_credits), never names in the entry.
// - A branch manager sees only their branch: no other branch name in the page, no comparison.
// - HR, sales and teachers: 403 on the page and on the list, audited once per visit, no figures. No money in the page.
const A = SEED.A;
const [B1, B2] = A.branches;
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const FORBIDDEN = "Bạn không có quyền xem trang này";
const CURRENT = todayIn("Asia/Ho_Chi_Minh").slice(0, 7);
const TILES = ["fillRate", "roomUsage", "attendanceRate", "cancelled", "substituted", "sameDayReports", "makeupOutstanding", "makeupExpired", "portalSignIns", "consentRate"] as const;
const url = (baseURL: string | undefined, query = "") => centerUrl(baseURL, CENTER_A.label, `/staff/overview/teaching${query}`);
const listUrl = (baseURL: string | undefined, query: string) => centerUrl(baseURL, CENTER_A.label, `/staff/overview/teaching/list${query}`);

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}
// A tile's value from its full text for screen readers ("Buổi học bị hủy: 12", "Tỷ lệ lấp đầy: 79,2%"): null for a dash.
const tileValue = async (page: Page, key: string) => {
  const text = (await page.getByTestId(`teaching-kpi-${key}-value`).locator(".sr-only").textContent())!;
  const v = text.split(": ").pop()!.trim();
  return v === "–" ? null : Number(v.replace("%", "").replace(/\./g, "").replace(",", "."));
};
const cell = async (page: Page, id: string, key: string, month: string) => {
  const v = await page.getByTestId(`teaching-cell-${id}-${key}-${month}`).getAttribute("data-value");
  return v === "" || v === null ? null : Number(v);
};

test("owner: ten tiles with chips and notes, the rate bars with their counts, both trends, the comparison, no overflow", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  await expect(page.getByRole("heading", { level: 1, name: "Hiệu quả kinh doanh" })).toBeVisible();
  await expect(page.getByTestId("overview-tab-teaching")).toHaveAttribute("aria-current", "page");
  for (const k of TILES) await expect(page.getByTestId(`teaching-kpi-${k}`)).toBeVisible();
  for (const k of TILES) {
    const shown = (await page.getByTestId(`teaching-kpi-${k}-value`).locator("[aria-hidden]").first().innerText()).trim() !== "–";
    if (shown) await expect(page.getByTestId(`teaching-kpi-${k}-yoy`)).toContainText("Cùng kỳ");
  }
  for (const r of ["fillRate", "roomUsage", "attendanceRate", "sameDayReports", "consentRate"]) await expect(page.getByTestId(`teaching-rate-${r}`)).toBeVisible();
  await expect(page.getByTestId("teaching-chart-trend-sessions")).toBeVisible();
  await expect(page.getByTestId("teaching-chart-trend-makeup")).toBeVisible();
  await expect(page.getByTestId("teaching-chart-branches")).toBeVisible();
  await expect(page.getByTestId("teaching-kpi-fillRate")).toContainText("Tỷ lệ lấp đầy");
  await expect(page.getByTestId("teaching-kpi-fillRate")).toContainText("Tạm tính");
  await expect(page.getByTestId("teaching-help")).not.toHaveAttribute("open", "");
  // A rate with a value prints "part/whole · percent %" next to a bar; one row per branch plus the combined one.
  const fill = page.getByTestId("teaching-bar-fillRate-all-value");
  if ((await fill.innerText()) !== "–") await expect(fill).toHaveText(/^\d[\d.]*\/\d[\d.]* · \d+,\d %$/);
  for (const id of ["all", B1.id, B2.id]) await expect(page.getByTestId(`teaching-row-fillRate-${id}`)).toBeVisible();
  await noOverflow(page);
  await shot(page, info, "owner-teaching-overview");
});

// The seed has no portal sign-in this month, so the tile would be no link: center B with one fake sign-in in a past month that no
// other test uses (one month per project). A missing link then fails the test.
test.describe("the links of the parents section", () => {
  let fixture: SignInListFixture | undefined;
  test.afterEach(async () => {
    await deletePortalSignInFixture(SEED.B, fixture);
    fixture = undefined;
  });

  test("the parents section links portal sign-ins to the list of logins", async ({ page, baseURL }, info) => {
    const back = new Date(`${CURRENT}-01T00:00:00Z`);
    back.setUTCMonth(back.getUTCMonth() - (isDesktop(info) ? 7 : 8));
    const month = back.toISOString().slice(0, 7);
    fixture = await insertPortalSignInFixture(SEED.B, { studentId: SEED.B.records.studentGuardians[0].studentId, month, count: 1 });
    await signIn(page, baseURL, CENTER_B.label, "owner");
    await page.goto(centerUrl(baseURL, CENTER_B.label, `/staff/overview/teaching?month=${month}`));
    await expect(page.getByTestId("parents-section")).toBeVisible();
    const signIns = page.getByTestId("teaching-kpi-portalSignIns");
    await expect(signIns).toContainText("cổng thông tin");
    await expect(signIns).toHaveAttribute("href", new RegExp(`/staff/overview/teaching/list\\?kind=signins&month=${month}$`));
  });
});

test("the parents section links the consent rate to the students without a consent record", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  await expect(page.getByTestId("teaching-kpi-consentRate")).toHaveAttribute("href", new RegExp(`/staff/reports/students/list\\?kind=active&month=${CURRENT}&consent=missing`));
});

test("section tabs: the teaching section is linked and the current one is marked", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/overview/money"));
  // Wait until the strip has stopped moving itself (#643), or the click can press one place and release on another.
  await expect(page.getByTestId("overview-tabs")).toHaveAttribute("data-revealed", "true");
  await page.getByTestId("overview-tab-teaching").first().click();
  await expect(page).toHaveURL(/\/staff\/overview\/teaching/);
  await expect(page.locator('[data-testid="overview-tab-teaching"][aria-current="page"]')).toHaveCount(1);
});

test("owner: the folded table equals the tiles, and the branch rows add up to the combined one", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  await page.getByTestId("teaching-data").locator("summary").click();
  await shot(page, info, "owner-teaching-overview-table");
  for (const k of ["cancelled", "substituted", "makeupOutstanding", "makeupExpired"]) expect(await cell(page, "all", k, CURRENT), k).toBe(await tileValue(page, k));
  for (const [k, tile] of [["fillRate", "fillRate"], ["attendanceRate", "attendanceRate"], ["roomUsage", "roomUsage"], ["sameDayReports", "sameDayReports"], ["consentRate", "consentRate"]] as const) {
    const t = await tileValue(page, tile);
    const c = await cell(page, "all", k, CURRENT);
    expect(c === null ? null : Math.round(c * 10) / 10, k).toBe(t);
  }
  // Counts add up over the branches; a rate is worked out from the summed counts, not averaged.
  for (const k of ["sessions", "places", "capacity", "cancelled", "substituted", "marks", "attended"]) {
    expect((await cell(page, B1.id, k, CURRENT))! + (await cell(page, B2.id, k, CURRENT))!, k).toBe(await cell(page, "all", k, CURRENT));
  }
  const places = await cell(page, "all", "places", CURRENT);
  const capacity = await cell(page, "all", "capacity", CURRENT);
  if (capacity) expect(await cell(page, "all", "fillRate", CURRENT)).toBe(Math.round(((places! * 100) / capacity) * 10) / 10);
  await expect(page.getByTestId(`teaching-row-all-${CURRENT}`)).toContainText("Tạm tính");
  // Portal accounts and active students count once in the combined figure: the branches add up to at least that.
  expect((await cell(page, B1.id, "active", CURRENT))! + (await cell(page, B2.id, "active", CURRENT))!).toBeGreaterThanOrEqual((await cell(page, "all", "active", CURRENT))!);
});

test("a tile and a bar open the list behind them with the same month and branch", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL, `?branch=${B1.id}`));
  await page.getByTestId("teaching-data").locator("summary").click();
  const sessions = (await cell(page, "all", "sessions", CURRENT))!;
  expect(sessions).toBeGreaterThan(0);
  // The tile.
  const tile = page.getByTestId("teaching-kpi-fillRate");
  await expect(tile).toHaveAttribute("href", new RegExp(`/staff/overview/teaching/list\\?kind=sessions&month=${CURRENT}&branch=${B1.id}`));
  await tile.click();
  await expect(page).toHaveURL(new RegExp(`kind=sessions&month=${CURRENT}&branch=${B1.id}`));
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Buổi học trong tháng");
  if (sessions <= 200) await expect(page.getByTestId("teaching-list-scope")).toContainText(`${sessions} buổi học`);
  await expect(page.getByTestId("teaching-list-back")).toBeVisible();
  // The bar of the same rate, on the combined page.
  await page.goto(url(baseURL));
  const bar = page.getByTestId(`teaching-row-attendanceRate-${B2.id}`);
  if ((await bar.evaluate((el) => el.tagName)) === "A") {
    await expect(bar).toHaveAttribute("href", new RegExp(`kind=sessions&month=${CURRENT}&branch=${B2.id}`));
    await bar.click();
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Buổi học trong tháng");
  }
  // Room usage opens one row per room.
  await page.goto(url(baseURL));
  const room = page.getByTestId("teaching-kpi-roomUsage");
  if ((await room.evaluate((el) => el.tagName)) === "A") {
    await room.click();
    await expect(page).toHaveURL(new RegExp(`kind=rooms&month=${CURRENT}`));
    await expect(page.getByRole("heading", { level: 1 })).toContainText("Sử dụng phòng học");
    await expect(page.getByTestId("teaching-list-rooms-table").or(page.getByTestId("teaching-list-rooms-cards")).first()).toBeAttached();
  }
});

test("the make-up credits list writes one student.list_viewed entry per load, with no name in it", async ({ browser, baseURL }) => {
  const ua = auditMarker();
  const context = await browser.newContext({ userAgent: ua });
  const page = await context.newPage();
  await signIn(page, baseURL, CENTER_A.label, "owner");
  const since = new Date(Date.now() - 60_000);
  await page.goto(listUrl(baseURL, `?kind=makeup&status=outstanding&month=${CURRENT}`));
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Lượt học bù chưa dùng");
  const first = (await auditEntriesTagged(A, "student.list_viewed", ua, since)).filter((e) => e.data?.list === "makeup_credits");
  expect(first).toHaveLength(1);
  expect(first[0].data).toMatchObject({ searched: false, list: "makeup_credits" });
  expect(JSON.stringify(first[0].data)).not.toMatch(/Mẫu/);
  await page.goto(listUrl(baseURL, `?kind=makeup&status=expired&month=${CURRENT}&branch=${B1.id}`));
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Lượt học bù hết hạn");
  expect((await auditEntriesTagged(A, "student.list_viewed", ua, since)).filter((e) => e.data?.list === "makeup_credits")).toHaveLength(2);
  // The session lists name no student and write no such entry.
  await page.goto(listUrl(baseURL, `?kind=cancelled&month=${CURRENT}`));
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Buổi học bị hủy");
  expect((await auditEntriesTagged(A, "student.list_viewed", ua, since)).filter((e) => e.data?.list === "makeup_credits")).toHaveLength(2);
  await context.close();
});

test("the consent figure opens the students report list of active students without a consent record", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/reports/students/list?kind=active&month=${CURRENT}&consent=missing&from=${CURRENT}&to=${CURRENT}`));
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Học viên đang học");
  await expect(page.getByTestId("student-report-list-scope")).toContainText("Chưa có xác nhận đồng ý");
  await expect(page.getByTestId("student-report-list-problem")).toHaveCount(0);
});

test("the current month is provisional (word and pattern); an earlier month is not", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  await expect(page.getByTestId("teaching-kpi-fillRate")).toContainText("Tạm tính");
  await expect(page.getByTestId("teaching-chart-trend-sessions")).toContainText("Tháng này chưa kết thúc");
  const last = new Date(`${CURRENT}-01T00:00:00Z`);
  last.setUTCMonth(last.getUTCMonth() - 1);
  await page.goto(url(baseURL, `?month=${last.toISOString().slice(0, 7)}`));
  await contentLoaded(page);
  await expect(page.getByTestId("teaching-kpi-fillRate")).not.toContainText("Tạm tính");
  await expect(page.getByTestId("teaching-provisional")).toHaveCount(0);
});

test("filters: a branch narrows the page; a bad branch or month is repaired", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL, `?branch=${B1.id}`));
  await contentLoaded(page);
  await expect(page.getByTestId("teaching-chart-branches")).toHaveCount(0);
  await expect(page.getByTestId(`teaching-table-${B2.id}`)).toHaveCount(0);
  await expect(page.getByTestId(`teaching-row-fillRate-${B1.id}`)).toBeVisible();
  await expect(page.getByTestId(`teaching-row-fillRate-${B2.id}`)).toHaveCount(0);
  await page.goto(url(baseURL, "?branch=nope&month=1999-01"));
  await expect(page.getByTestId("teaching-branch-problem")).toBeVisible();
  await expect(page.getByTestId("teaching-kpi-fillRate")).toContainText("Tạm tính");
  await page.goto(listUrl(baseURL, "?kind=nope"));
  await expect(page.getByTestId("teaching-list-problem")).toBeVisible();
});

test("branch manager: only their branch, no other branch name, no comparison, a note about the branch", async ({ page, baseURL }) => {
  const bm = seedUser(A, "branch_manager");
  const mine = A.branches.find((b) => bm.branchIds.includes(b.id))!;
  const other = A.branches.find((b) => !bm.branchIds.includes(b.id))!;
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(url(baseURL));
  await expect(page.getByTestId("teaching-kpi-fillRate")).toBeVisible();
  const html = await page.content();
  expect(html).not.toContain(other.name);
  expect(html).not.toContain(other.id);
  await expect(page.getByTestId("teaching-chart-branches")).toHaveCount(0);
  await expect(page.getByTestId("teaching-filters").getByLabel("Chi nhánh")).toHaveCount(0);
  await expect(page.getByTestId("teaching-scope")).toContainText(mine.name);
  await page.goto(url(baseURL, `?branch=${other.id}`));
  await expect(page.getByText(FORBIDDEN)).toBeVisible();
  await expect(page.getByTestId("teaching-cards")).toHaveCount(0);
  await page.goto(listUrl(baseURL, `?kind=sessions&month=${CURRENT}&branch=${other.id}`));
  await expect(page.getByText(FORBIDDEN)).toBeVisible();
});

test("no tuition, pay or commission amount appears on the page or the lists", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  for (const u of [url(baseURL), listUrl(baseURL, `?kind=sessions&month=${CURRENT}`), listUrl(baseURL, `?kind=rooms&month=${CURRENT}`)]) {
    await page.goto(u);
    // The content streams in behind a Suspense skeleton: wait for something that exists only in the loaded content,
    // otherwise the text read below is the skeleton or empty and the check passes without checking anything.
    await expect(page.getByTestId(u === url(baseURL) ? "teaching-cards" : "teaching-list-scope")).toBeVisible();
    // The section tabs are navigation, not figures: the money tab's label is "Tiền và doanh thu" (issue #156), so
    // the check reads the page without them.
    const text = (
      await page.locator("main").evaluate((el) => {
        const copy = el.cloneNode(true) as HTMLElement;
        copy.querySelectorAll('[data-testid="overview-tabs"]').forEach((n) => n.remove());
        return copy.textContent ?? "";
      })
    ).toLowerCase();
    for (const word of ["hoa hồng", "lương", "học phí", "₫", "doanh thu"]) expect(text.includes(word), `${word} on ${u}`).toBe(false);
  }
});

for (const role of ["hr", "sales", "teacher"] as const) {
  test(`${role}: 403 on the teaching page and its list, audited once per visit, no figures`, async ({ baseURL, browser }) => {
    const ua = auditMarker();
    const context = await browser.newContext({ userAgent: ua });
    try {
      const p = await context.newPage();
      const user = seedUser(A, role);
      await signIn(p, baseURL, CENTER_A.label, role);
      for (const [u, test_id] of [[url(baseURL), "teaching-cards"], [listUrl(baseURL, `?kind=sessions&month=${CURRENT}`), "teaching-list-sessions-table"], [listUrl(baseURL, `?kind=signins&month=${CURRENT}`), "teaching-list-signins-table"]] as const) {
        const before = await deniedEntriesTagged(A, user.id, ua);
        await p.goto(u);
        await expect(p.getByText(FORBIDDEN)).toBeVisible();
        await expect(p.getByTestId(test_id)).toHaveCount(0);
        await expect(p.getByTestId("teaching-kpi-fillRate")).toHaveCount(0);
        const fresh = newEntries(before, await deniedEntriesTagged(A, user.id, ua));
        expect(fresh.filter((e) => e.data?.permission === "finance_reports.read")).toHaveLength(1);
      }
    } finally {
      await context.close();
    }
  });
}

test("accountant reads the section (both branches) and its lists", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(url(baseURL));
  for (const k of TILES) await expect(page.getByTestId(`teaching-kpi-${k}`)).toBeVisible();
  await noOverflow(page);
  await shot(page, info, "accountant-teaching-overview");
  await page.goto(listUrl(baseURL, `?kind=sessions&month=${CURRENT}`));
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Buổi học trong tháng");
});

// Issue #514: families linked to Zalo (FEATURE_ZALO_LINKING is on for the tests) and the list behind the portal sign-ins.
test("families linked to Zalo: one tile and one bar block as of today, the same in every month, and a comparison column", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  const tile = page.getByTestId("teaching-kpi-zaloLinked");
  await expect(tile).toContainText("Gia đình đã liên kết Zalo");
  await expect(tile).toContainText("Tính đến hôm nay");
  await expect(tile).toContainText("học viên đang học");
  await expect(page.getByTestId("teaching-kpi-zaloLinked-delta")).toHaveCount(0);
  expect(await tile.evaluate((el) => el.tagName)).not.toBe("A");
  await expect(page.getByTestId("teaching-rate-zaloLinked")).toBeVisible();
  for (const id of ["all", B1.id, B2.id]) await expect(page.getByTestId(`teaching-bar-zaloLinked-${id}-value`)).toHaveText(/^(\d[\d.]*\/\d[\d.]* · \d+,\d %|–)$/);
  await noOverflow(page);
  await shot(page, info, "owner-teaching-overview-zalo");
  const last = new Date(`${CURRENT}-01T00:00:00Z`);
  last.setUTCMonth(last.getUTCMonth() - 1);
  // Other specs add, merge and link students of center A at the same time, which may change the counts between the two loads:
  // both months are loaded again together. A figure that really follows the chosen month differs in every attempt.
  await expect(async () => {
    await page.goto(url(baseURL));
    const sub = await page.getByTestId("teaching-kpi-zaloLinked-sub").innerText();
    await page.goto(url(baseURL, `?month=${last.toISOString().slice(0, 7)}`));
    await expect(page.getByTestId("teaching-kpi-zaloLinked-sub")).toHaveText(sub, { timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/overview/compare?month=${CURRENT}&figure=zaloLinked`));
  await expect(page.getByTestId("compare-ranking")).toContainText("Gia đình đã liên kết Zalo (đến hôm nay)");
  await expect(page.locator('#compare-filters-extra option[value="zaloLinked"]')).toHaveCount(1);
});

// A past month of center B that no other test signs anyone in to; one month per project, which run at the same time.
test.describe("the list behind the portal sign-ins", () => {
  let fixture: SignInListFixture | undefined;
  test.afterEach(async () => {
    await deletePortalSignInFixture(SEED.B, fixture);
    fixture = undefined;
  });

  test("tile to list with the same month and branch, one row per login, page 2, one audit entry per load, no phone", async ({ browser, baseURL }, info) => {
    const back = new Date(`${CURRENT}-01T00:00:00Z`);
    back.setUTCMonth(back.getUTCMonth() - (isDesktop(info) ? 9 : 10));
    const month = back.toISOString().slice(0, 7);
    const studentId = SEED.B.records.studentGuardians[0].studentId;
    const branchId = SEED.B.records.students.find((x) => x.id === studentId)!.branchId;
    fixture = await insertPortalSignInFixture(SEED.B, { studentId, month, count: 51 });
    const ua = auditMarker();
    const context = await browser.newContext({ userAgent: ua, viewport: info.project.use.viewport });
    try {
      const page = await context.newPage();
      await signIn(page, baseURL, CENTER_B.label, "owner");
      const since = new Date(Date.now() - 60_000);
      const views = async () => (await auditEntriesTagged(SEED.B, "student.list_viewed", ua, since)).filter((e) => e.data?.list === "portal_sign_ins");
      await page.goto(centerUrl(baseURL, CENTER_B.label, `/staff/overview/teaching?month=${month}&branch=${branchId}`));
      const tile = page.getByTestId("teaching-kpi-portalSignIns");
      await expect(tile.locator(".sr-only").first()).toContainText(": 51");
      expect(await views()).toHaveLength(0);
      await tile.click();
      await expect(page).toHaveURL(new RegExp(`/staff/overview/teaching/list\\?kind=signins&month=${month}&branch=${branchId}`));
      await expect(page.getByRole("heading", { level: 1 })).toContainText("Tài khoản đã đăng nhập cổng thông tin");
      await expect(page.getByTestId("teaching-list-scope")).toContainText("51 tài khoản");
      const rows = isDesktop(info) ? page.getByTestId("teaching-list-signins-row") : page.getByTestId("teaching-list-signins-cards").locator(":scope > li");
      await expect(rows).toHaveCount(50);
      await expect.poll(async () => (await views()).length).toBe(1);
      await noOverflow(page);
      await shot(page, info, "owner-portal-sign-ins-list");
      await page.getByTestId("teaching-list-next").click();
      await expect(page.getByTestId("teaching-list-page")).toHaveText("Trang 2 / 2");
      await expect(rows).toHaveCount(1);
      await expect.poll(async () => (await views()).length).toBe(2);
      expect((await views()).map((e) => e.data?.rows).sort()).toEqual([1, 50]);
      const html = await page.content();
      for (const phone of fixture.phones) expect(html).not.toContain(phone);
      expect(html).not.toMatch(/zalo_user|external_user_id|fake-zalo/i);
      expect(JSON.stringify((await views()).map((e) => e.data))).not.toContain("Phụ huynh");
    } finally {
      await context.close();
    }
  });
});
