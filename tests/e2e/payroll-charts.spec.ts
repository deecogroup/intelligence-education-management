import { mkdirSync } from "node:fs";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  buildPayStatements,
  deletePayrollFixtures,
  deleteTeacherLoginFixture,
  insertFreePayrollPeriod,
  insertPayRateFixture,
  insertPaySessionsFixture,
  insertPayrollPeriod,
  insertTeacherLoginFixture,
  SEED,
  type PaySessionFixture,
  type TeacherLoginFixture,
} from "./db";
import { SEED_PASSWORD, signIn } from "./sign-in";

// Payroll periods and period overview as charts (issue #326, docs/specs/reports.md) on the seeded fake center A, at
// 375 and 1280 px. Two kinds of fixtures, all fake:
//  - Never approved (removed afterwards): P0 (previous) and P1 (current) in a fixed far-future month per project, with
//    drafts only: T1 earns at both branches, T2 at branch 1, T3 has a session without a rate at branch 2. They give
//    exact figures for the cards, the change against the previous period, the ranking, the branch comparison and the
//    branch manager's scope (branch 1 only).
//  - P2 holds one approved and one draft statement, so approved and draft show side by side. Approved statements can
//    never be deleted, so P2 sits at a random free place (like payroll-approve.spec) and stays.
// On the list page the latest period is whatever the database holds (earlier runs leave approved periods), so those
// checks compare the page with itself (cards against the period's own page, charts against the folded table).
const [B1, B2] = SEED.A.branches;
const [starters] = SEED.A.records.courses;
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const FORBIDDEN_TEXT = "Bạn không có quyền xem trang này";
const vnd = (n: number) => new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND", maximumFractionDigits: 0 }).format(n);

if (process.env.SHOTS_DIR) test.use({ deviceScaleFactor: 2 });

type Fixtures = { p0: string; p1: string; p2: string; t: Record<"t1" | "t2" | "t3" | "t4" | "t5", TeacherLoginFixture & { fullName: string }> };
const state = new Map<string, Fixtures>();
const periodStarts = new Map<string, string[]>();
const classes: (PaySessionFixture & { roomId: string })[] = [];
const teachers: TeacherLoginFixture[] = [];
const at = (day: string, time: string) => new Date(`${day}T${time}:00+07:00`);
const addDays = (iso: string, n: number) => new Date(Date.parse(iso) + n * 86_400_000).toISOString().slice(0, 10);
const runKey = Date.now().toString(36);
let counter = 0;

async function teacher(label: string, project: string) {
  const key = `${project}-${label}-${runKey}-${counter++}`;
  const fullName = `Giáo Viên Biểu Đồ ${key} (Mẫu)`;
  const f = await insertTeacherLoginFixture(SEED.A, { email: `gv.bd.${key}@mau-a.example`, fullName, branchId: B1.id, extraBranchIds: [B2.id], password: SEED_PASSWORD, isActive: true });
  return { ...f, fullName };
}
let classCounter = 0;
async function taughtClass(project: string, branchId: string, teacherId: string, startsOn: string, days: number[], keep = false) {
  const code = `BD${project === "desktop" ? "D" : "P"}${runKey.slice(-5)}${classCounter++}`.toUpperCase();
  const f = await insertPaySessionsFixture(SEED.A, {
    code,
    branchId,
    courseId: starters.id,
    teacherId,
    startDate: startsOn,
    sessions: days.map((d) => ({ startsAt: at(addDays(startsOn, d - 1), "09:00"), endsAt: at(addDays(startsOn, d - 1), "10:30"), status: "taught" as const })),
  });
  if (!keep) classes.push(f);
  return f;
}

test.beforeAll(async ({ browser }, info) => {
  const project = info.project.name;
  // P0 and P1 sit in a fixed month far beyond the years other specs use (they reach about 2050). The kept P2 periods
  // (approved, never deleted) are placed in 2070-2089, before every P0/P1 of both projects, so P1 stays among the six
  // latest periods of the trend however many runs the database has seen.
  const year = isDesktop(info) ? 2194 : 2192;
  const baseURL = info.project.use.baseURL;
  const starts: string[] = [];
  periodStarts.set(project, starts);
  const t1 = await teacher("t1", project);
  const t2 = await teacher("t2", project);
  const t3 = await teacher("t3", project);
  const t4 = await teacher("t4", project);
  const t5 = await teacher("t5", project);
  teachers.push(t1, t2, t3);
  // Rates: T1 200.000 per session at branch 1 and 250.000 at branch 2; T2 100.000 at branch 1; T3 none; T4 150.000 and T5 90.000 at branch 1.
  await insertPayRateFixture(SEED.A, { teacherId: t1.teacherId, branchId: B1.id, unit: "per_session", amountVnd: 200000, effectiveFrom: "2024-01-01" });
  await insertPayRateFixture(SEED.A, { teacherId: t1.teacherId, branchId: B2.id, unit: "per_session", amountVnd: 250000, effectiveFrom: "2024-01-01" });
  await insertPayRateFixture(SEED.A, { teacherId: t2.teacherId, branchId: B1.id, unit: "per_session", amountVnd: 100000, effectiveFrom: "2024-01-01" });
  await insertPayRateFixture(SEED.A, { teacherId: t4.teacherId, branchId: B1.id, unit: "per_session", amountVnd: 150000, effectiveFrom: "2024-01-01" });
  await insertPayRateFixture(SEED.A, { teacherId: t5.teacherId, branchId: B1.id, unit: "per_session", amountVnd: 90000, effectiveFrom: "2024-01-01" });

  // P0 (previous): 200.000. P1 (current): T1 400.000 + 250.000, T2 100.000, T3 one unpriced session.
  const s0 = `${year}-03-01`;
  const s1 = `${year}-04-01`;
  starts.push(s0, s1);
  const p0 = await insertPayrollPeriod(SEED.A, s0, addDays(s0, 6));
  const p1 = await insertPayrollPeriod(SEED.A, s1, addDays(s1, 6));
  await taughtClass(project, B1.id, t1.teacherId, s0, [2]);
  await taughtClass(project, B1.id, t1.teacherId, s1, [2, 4]);
  await taughtClass(project, B2.id, t1.teacherId, s1, [3]);
  await taughtClass(project, B1.id, t2.teacherId, s1, [5]);
  await taughtClass(project, B2.id, t3.teacherId, s1, [6]);
  await buildPayStatements(SEED.A, p0);
  await buildPayStatements(SEED.A, p1);

  // P2 (kept): T4 approved 150.000, T5 draft 90.000, both at branch 1.
  const place = await insertFreePayrollPeriod(SEED.A, "2070-01-01", "2090-01-01", 7);
  await taughtClass(project, B1.id, t4.teacherId, place.startsOn, [2], true);
  await taughtClass(project, B1.id, t5.teacherId, place.startsOn, [3], true);
  await buildPayStatements(SEED.A, place.id);
  const context = await browser.newContext({ baseURL });
  const page = await context.newPage();
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/payroll/${place.id}/teachers/${t4.teacherId}`));
  await page.getByTestId("statement-approve").click();
  await page.getByTestId("statement-approve-confirm").click();
  await expect(page.getByTestId("statement-approve-dialog")).toBeHidden();
  await expect(page.locator('[data-testid="payroll-statement-part"][data-status="draft"]')).toHaveCount(0);
  await context.close();
  state.set(project, { p0, p1, p2: place.id, t: { t1, t2, t3, t4, t5 } });
});

test.afterAll(async ({}, info) => {
  const f = state.get(info.project.name);
  await deletePayrollFixtures(SEED.A, { periodStarts: periodStarts.get(info.project.name) ?? [], fixtures: classes.splice(0), teacherIds: f ? [f.t.t1.teacherId, f.t.t2.teacherId, f.t.t3.teacherId] : [] });
  for (const t of teachers.splice(0)) await deleteTeacherLoginFixture(SEED.A, t);
});

const fx = (info: TestInfo) => state.get(info.project.name)!;
const periodUrl = (baseURL: string | undefined, id: string, query = "") => centerUrl(baseURL, CENTER_A.label, `/staff/payroll/${id}${query}`);
const listUrl = (baseURL: string | undefined, query = "") => centerUrl(baseURL, CENTER_A.label, `/staff/payroll${query}`);
const statementUrl = (baseURL: string | undefined, periodId: string, teacherId: string) => centerUrl(baseURL, CENTER_A.label, `/staff/payroll/${periodId}/teachers/${teacherId}`);
const main = (page: Page) => page.getByRole("main");

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}

/** The card's full amount (the screen-reader text) as a number, e.g. "650.000 ₫" -> 650000. */
async function cardAmount(page: Page, key: string) {
  return Number(await page.getByTestId(`payroll-kpi-value-${key}`).getAttribute("data-value"));
}
const digits = (s: string | null) => Number((s ?? "").replace(/[^\d-]/g, ""));

/** At 375 px nothing sticks out sideways and every link of the charts is a touch target of at least 44 px. */
async function expectPhoneFit(page: Page, info: TestInfo, links: Locator[]) {
  if (isDesktop(info)) return;
  const r = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const out = [...document.querySelectorAll<HTMLElement>('[data-testid="payroll-charts"] *')].filter((e) => {
      const b = e.getBoundingClientRect();
      return b.width > 0 && (b.right > vw + 0.5 || b.left < -0.5);
    });
    return { pageOverflow: document.documentElement.scrollWidth > vw, out: out.length };
  });
  expect(r).toEqual({ pageOverflow: false, out: 0 });
  for (const l of links) {
    const n = await l.count();
    expect(n).toBeGreaterThan(0);
    for (const el of await l.all()) expect((await el.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
  }
}

async function openFold(page: Page) {
  const fold = page.getByTestId("payroll-data");
  if ((await fold.getAttribute("open")) === null) await fold.getByText("Xem bảng số liệu", { exact: true }).click();
  await expect(fold).toHaveAttribute("open", "");
}

test("AC1, AC3, AC4, AC9: the owner reads P1 as cards, a ranking and a branch comparison that equal the table", async ({ page, baseURL }, info) => {
  const { p1, t } = fx(info);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(periodUrl(baseURL, p1));
  const charts = page.getByTestId("payroll-charts");
  await expect(charts).toBeVisible();

  // Cards: total 750.000 (650.000 + 100.000, the unpriced session counts 0), three teachers, four taught sessions + 1 unpriced = 5, all draft.
  await expect(page.getByTestId("payroll-kpi-value-total")).toHaveAttribute("data-value", "750000");
  await expect(page.getByTestId("payroll-kpi-value-draft")).toHaveAttribute("data-value", "750000");
  await expect(page.getByTestId("payroll-kpi-value-approved")).toHaveAttribute("data-value", "0");
  await expect(page.getByTestId("payroll-kpi-value-teachers")).toHaveAttribute("data-value", "3");
  await expect(page.getByTestId("payroll-kpi-value-sessions")).toHaveAttribute("data-value", "5");
  await expect(page.getByTestId("payroll-kpi-value-total")).toContainText("750.000 ₫");
  await expect(page.getByTestId("payroll-kpi-value-total")).toContainText("750 nghìn");
  await expect(page.getByTestId("payroll-kpi-provisional")).toContainText("Tạm tính");
  await expect(page.getByTestId("payroll-kpi-unpriced")).toContainText("1 buổi chưa có đơn giá");
  await expect(page.getByTestId("payroll-kpi-draft")).toContainText("Tạm tính (bản nháp)");
  // Change against the previous period (P0: 200.000): +550.000 (+275%), printed as text with a sign and the full amount for readers.
  await expect(page.getByTestId("payroll-kpi-change-total")).toContainText("+550 nghìn (+275%) so với kỳ trước");
  await expect(page.getByTestId("payroll-kpi-change-total")).toContainText("+550.000 ₫ (+275%) so với kỳ trước");
  await expect(page.getByTestId("payroll-kpi-change-approved")).toHaveText("Kỳ trước: 0");
  await expect(page.getByTestId("payroll-previous-period")).toContainText("So với kỳ lương");

  // Ranking: T1 650.000, T2 100.000, T3 0, each row a link to the statement; draft rows say so (pattern and word).
  const rank = page.getByTestId("payroll-chart-rank");
  const items = rank.locator("ol > li");
  await expect(items).toHaveCount(3);
  await expect(items.nth(0)).toContainText(t.t1.fullName);
  await expect(items.nth(0)).toContainText("Bản nháp");
  await expect(items.nth(0)).toContainText("650 nghìn");
  await expect(items.nth(1)).toContainText(t.t2.fullName);
  await expect(items.nth(2)).toContainText(t.t3.fullName);
  const first = page.getByTestId(`payroll-rank-${t.t1.teacherId}`);
  await expect(first).toHaveAttribute("href", `/staff/payroll/${p1}/teachers/${t.t1.teacherId}`);
  await expect(first).toHaveAttribute("aria-label", `${t.t1.fullName}: ${vnd(650000)}, Bản nháp`);
  // On a phone the name and value columns must leave room for the bar: every ranking bar with a total has a width.
  for (const r of [t.t1, t.t2]) {
    const bar = page.getByTestId(`payroll-rank-${r.teacherId}`).locator('[aria-hidden="true"]').last();
    const box = await bar.boundingBox();
    expect(box?.width ?? 0, `rank bar ${r.teacherId}`).toBeGreaterThan(0);
  }
  // A zero total is a row without a link (the folded table is the route to it).
  await expect(page.getByTestId(`payroll-rank-${t.t3.teacherId}`)).not.toHaveAttribute("href", /.+/);
  await expect(page.getByTestId(`payroll-rank-${t.t3.teacherId}`)).toContainText("0");

  // Branch comparison: two series side by side per branch; the draft series says "Tạm tính (bản nháp)".
  const branches = page.getByTestId("payroll-chart-branches");
  await expect(branches).toBeVisible();
  await expect(page.getByTestId(`payroll-bar-branch-draft-${B1.id}`)).toHaveAttribute("aria-label", `Tạm tính (bản nháp), ${B1.name}: ${vnd(500000)}`);
  await expect(page.getByTestId(`payroll-bar-branch-draft-${B2.id}`)).toHaveAttribute("aria-label", `Tạm tính (bản nháp), ${B2.name}: ${vnd(250000)}`);
  await expect(page.getByTestId(`payroll-bar-branch-approved-${B1.id}`)).toHaveAttribute("aria-label", `Đã duyệt, ${B1.name}: ${vnd(0)}`);
  await expect(page.getByTestId("payroll-legend-draft")).toContainText("Tạm tính (bản nháp)");
  await expect(page.getByTestId("payroll-legend-approved")).toContainText("Đã duyệt");

  // The table is folded under "Xem bảng số liệu" and equals the charts to the đồng.
  await expect(page.getByTestId("payroll-teacher-row").first()).toBeHidden();
  await openFold(page);
  await expect(page.getByTestId(`payroll-rank-${t.t3.teacherId}`)).toContainText("0");
  for (const r of [t.t1, t.t2]) {
    const row = page.locator(`[data-testid="payroll-teacher-row"][data-teacher-id="${r.teacherId}"]`);
    const total = digits(await row.getByTestId("payroll-teacher-total").textContent());
    const label = (await page.getByTestId(`payroll-rank-${r.teacherId}`).getAttribute("aria-label")) ?? "";
    expect(digits(label.split(": ")[1].split(",")[0])).toBe(total);
  }
  for (const [b, total] of [[B1, 500000], [B2, 250000]] as const) {
    const row = page.locator(`[data-testid="payroll-branch-row"][data-branch-id="${b.id}"]`);
    expect(digits(await row.getByTestId("payroll-branch-total").textContent())).toBe(total);
    expect(digits(await row.getByTestId("payroll-branch-draft").textContent())).toBe(total);
  }
  expect(digits(await page.getByTestId("payroll-grand-total").textContent())).toBe(750000);
  // The row actions are unchanged (calculate for one teacher is still there once the fold is open).
  await expect(page.getByTestId("payroll-calculate-teacher").first()).toBeVisible();
  await expect(page.getByTestId("period-export")).toHaveAttribute("href", `/api/payroll/periods/${p1}/export`);

  await expectPhoneFit(page, info, [first, page.getByTestId("payroll-legend-draft")]);
  await shot(page, info, "owner-period");
});

test("AC2: an approved and a draft statement of one period are two series side by side, apart by pattern and word", async ({ page, baseURL }, info) => {
  const { p2, t } = fx(info);
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(periodUrl(baseURL, p2));
  await expect(page.getByTestId("payroll-kpi-value-approved")).toHaveAttribute("data-value", "150000");
  await expect(page.getByTestId("payroll-kpi-value-draft")).toHaveAttribute("data-value", "90000");
  await expect(page.getByTestId("payroll-kpi-value-total")).toHaveAttribute("data-value", "240000");
  await expect(page.getByTestId("payroll-kpi-provisional")).toBeVisible();
  await expect(page.getByTestId("payroll-kpi-unpriced")).toHaveCount(0);
  await expect(page.getByTestId(`payroll-rank-${t.t4.teacherId}`)).toContainText("Đã duyệt");
  await expect(page.getByTestId(`payroll-rank-${t.t5.teacherId}`)).toContainText("Bản nháp");
  // The draft bar has a pattern (a stripe gradient), the approved one is solid.
  const bg = (id: string) => page.getByTestId(id).locator('[aria-hidden="true"]').last().evaluate((e) => getComputedStyle(e).backgroundImage);
  expect(await bg(`payroll-rank-${t.t5.teacherId}`)).toContain("repeating-linear-gradient");
  expect(await bg(`payroll-rank-${t.t4.teacherId}`)).toBe("none");
  const draftBar = page.getByTestId(`payroll-bar-branch-draft-${B1.id}`);
  const approvedBar = page.getByTestId(`payroll-bar-branch-approved-${B1.id}`);
  await expect(draftBar).toHaveAttribute("aria-label", `Tạm tính (bản nháp), ${B1.name}: ${vnd(90000)}`);
  await expect(approvedBar).toHaveAttribute("aria-label", `Đã duyệt, ${B1.name}: ${vnd(150000)}`);
  await expect(draftBar).toContainText("Tạm tính");
  expect(await draftBar.locator('[aria-hidden="true"]').last().evaluate((e) => getComputedStyle(e).backgroundImage)).toContain("repeating-linear-gradient");
  // Hiding a series is a view choice: only that series leaves the chart and the legend link says how to bring it back.
  await page.getByTestId("payroll-legend-draft").click();
  await expect(page).toHaveURL(/hide=draft/);
  await expect(page.getByTestId(`payroll-bar-branch-draft-${B1.id}`)).toHaveCount(0);
  await expect(page.getByTestId(`payroll-bar-branch-approved-${B1.id}`)).toBeVisible();
  await expect(page.getByTestId("payroll-kpi-value-total")).toHaveAttribute("data-value", "240000");
  await expect(page.getByTestId("payroll-legend-approved")).toHaveAttribute("data-state", "shown");
  // The last visible series cannot be hidden: its legend item is no link.
  await expect(page.getByTestId("payroll-legend-approved")).not.toHaveAttribute("href", /.+/);
  await shot(page, info, "accountant-period");
});

test("AC1, AC2, AC6, AC9: the list leads with the latest calculated period and a trend; bars open the period; the table equals them", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(listUrl(baseURL));
  const charts = page.getByTestId("payroll-charts");
  await expect(charts).toBeVisible();
  // Order: the figure cards, then the trend, then the period list below.
  const boxes = await Promise.all([page.getByTestId("payroll-overview").boundingBox(), page.getByTestId("payroll-chart-trend").boundingBox(), page.getByTestId("period-row").first().boundingBox()]);
  expect(boxes[0]!.y).toBeLessThan(boxes[1]!.y);
  expect(boxes[1]!.y).toBeLessThan(boxes[2]!.y);
  await expect(page.getByTestId("period-row").first()).toBeVisible();
  for (const key of ["total", "teachers", "sessions", "draft", "approved"]) await expect(page.getByTestId(`payroll-kpi-${key}`)).toBeVisible();
  await expect(page.getByTestId("payroll-kpi-change-total")).toContainText(/so với kỳ trước|Kỳ trước: 0|Chưa có kỳ lương trước/);

  // The cards equal the period's own page (same user, same rows).
  const href = await page.getByTestId("payroll-kpi-value-total").getByRole("link").getAttribute("href");
  const latestId = href!.split("/").pop()!;
  const cards = { total: await cardAmount(page, "total"), draft: await cardAmount(page, "draft"), approved: await cardAmount(page, "approved") };
  expect(cards.total).toBe(cards.draft + cards.approved);

  // The trend: at most six periods, each bar a link to its period; the folded table has the same figures.
  const rows = page.getByTestId("payroll-trend-row");
  const n = await rows.count();
  expect(n).toBeGreaterThan(0);
  expect(n).toBeLessThanOrEqual(6);
  await openFold(page);
  for (const row of await rows.all()) {
    const id = (await row.getAttribute("data-period-id"))!;
    for (const [series, cell] of [["approved", "payroll-trend-approved"], ["draft", "payroll-trend-draft"]] as const) {
      const bar = page.getByTestId(`payroll-bar-${series}-${id}`);
      const label = (await bar.getAttribute("aria-label")) ?? "";
      expect(digits(label.split(": ").pop()!), `${series} ${id}`).toBe(digits(await row.getByTestId(cell).textContent()));
      if (digits(label.split(": ").pop()!) > 0) await expect(bar).toHaveAttribute("href", `/staff/payroll/${id}`);
      else await expect(bar).not.toHaveAttribute("href", /.+/);
    }
  }
  expect(await rows.first().getAttribute("data-period-id")).toBe(latestId);
  // The provisional legend item shows when a period of the trend has lines without a pay rate: P1 (T3's unpriced session)
  // is later than every kept P2 (they are placed before 2090) and than any other spec's periods, so it is among the six
  // latest periods whatever else the database holds.
  await expect(page.locator(`[data-testid="payroll-trend-row"][data-period-id="${fx(info).p1}"]`)).toHaveCount(1);
  await expect(page.getByTestId("payroll-legend-provisional")).toBeVisible();
  // The period list stays below with its actions.
  await expect(page.getByTestId("period-open")).toBeVisible();

  await expectPhoneFit(page, info, [page.getByTestId("payroll-legend-draft")]);
  await shot(page, info, "owner-list");

  // Keyboard: a bar is reachable with Tab and opens the period with Enter.
  const target = page.locator(`[data-testid^="payroll-bar-"][href="/staff/payroll/${latestId}"]`).first();
  await expect(target).toBeVisible();
  await target.focus();
  await expect(target).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(periodUrl(baseURL, latestId));
  const periodTotal = digits(await page.getByTestId("payroll-grand-total").textContent());
  expect(periodTotal).toBe(cards.total);
});

test("AC6: a ranking row opens the teacher's statement by keyboard and by tap", async ({ page, baseURL }, info) => {
  const { p1, t } = fx(info);
  await signIn(page, baseURL, CENTER_A.label, "hr");
  await page.goto(periodUrl(baseURL, p1));
  const row = page.getByTestId(`payroll-rank-${t.t2.teacherId}`);
  await expect(row).toBeVisible();
  await expect(async () => {
    await row.focus();
    await expect(row).toBeFocused({ timeout: 500 });
  }).toPass();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(statementUrl(baseURL, p1, t.t2.teacherId));
  await page.goBack();
  await page.getByTestId(`payroll-rank-${t.t1.teacherId}`).click();
  await expect(page).toHaveURL(statementUrl(baseURL, p1, t.t1.teacherId));
});

test("AC5, AC10: the branch manager sees only branch 1 in every card, bar and total; nothing of branch 2 is in the page", async ({ page, baseURL }, info) => {
  const { p1, t } = fx(info);
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(periodUrl(baseURL, p1));
  await expect(page.getByTestId("payroll-limited-note")).toBeVisible();
  // 500.000 (T1 400.000 + T2 100.000); T3 has no part at branch 1, the unpriced session is at branch 2.
  await expect(page.getByTestId("payroll-kpi-value-total")).toHaveAttribute("data-value", "500000");
  await expect(page.getByTestId("payroll-kpi-value-teachers")).toHaveAttribute("data-value", "2");
  await expect(page.getByTestId("payroll-kpi-value-sessions")).toHaveAttribute("data-value", "3");
  await expect(page.getByTestId("payroll-kpi-unpriced")).toHaveCount(0);
  await expect(page.getByTestId("payroll-kpi-change-total")).toContainText("+300 nghìn (+150%) so với kỳ trước");
  await expect(page.getByTestId("payroll-chart-rank").locator("ol > li")).toHaveCount(2);
  await expect(page.getByTestId(`payroll-rank-${t.t1.teacherId}`)).toContainText("400 nghìn");
  // One branch: no comparison chart, no branch table.
  await expect(page.getByTestId("payroll-chart-branches")).toHaveCount(0);
  await expect(page.getByTestId("payroll-branch-table")).toHaveCount(0);
  // Query the page as that role: no trace of branch 2, of its amounts, nor of T3, whose only statement is there.
  const html = await main(page).innerHTML(); // the page itself; the message catalogue in the script tags is not data
  for (const needle of [B2.name, B2.id, t.t3.fullName, t.t3.teacherId, "250.000", "750.000", "650.000", "250 nghìn", "750 nghìn", "650 nghìn"]) {
    expect(html.includes(needle), `${needle}: ${html.slice(Math.max(0, html.indexOf(needle) - 200), html.indexOf(needle) + 100)}`).toBe(false);
  }
  await shot(page, info, "branch-manager-period");
  await page.goto(listUrl(baseURL));
  // The list: the cards are the latest period's, counted from branch 1 only; the same figure as its own page.
  const href = await page.getByTestId("payroll-kpi-value-total").getByRole("link").getAttribute("href");
  const total = await cardAmount(page, "total");
  await page.goto(centerUrl(baseURL, CENTER_A.label, href!));
  expect(digits(await page.getByTestId("payroll-grand-total").textContent())).toBe(total);
  // The list page as that role: no trace of branch 2, of T3 or of branch 2's amounts either.
  await page.goto(listUrl(baseURL));
  // The unpriced session is at branch 2: for this role no period of the trend has a line without a rate, so the
  // provisional legend item is absent (the trend itself still shows).
  await expect(page.getByTestId("payroll-chart-trend")).toBeVisible();
  await expect(page.getByTestId("payroll-legend-provisional")).toHaveCount(0);
  const listHtml = await main(page).innerHTML();
  for (const needle of [B2.name, B2.id, t.t3.fullName, t.t3.teacherId, "250.000", "750.000", "650.000", "250 nghìn", "750 nghìn", "650 nghìn"]) {
    expect(listHtml.includes(needle), needle).toBe(false);
  }
  await shot(page, info, "branch-manager-list");
});

test("AC10: HR, accountant and the owner see the same figures; sales and teachers are refused as before", async ({ page, baseURL, browser }, info) => {
  const { p1 } = fx(info);
  for (const role of ["owner", "accountant", "hr"]) {
    const ctx = await browser.newContext({ baseURL, viewport: info.project.use.viewport });
    const p = await ctx.newPage();
    await signIn(p, baseURL, CENTER_A.label, role);
    await p.goto(periodUrl(baseURL, p1));
    await expect(p.getByTestId("payroll-kpi-value-total"), role).toHaveAttribute("data-value", "750000");
    await expect(p.getByTestId("payroll-chart-branches"), role).toBeVisible();
    await p.goto(listUrl(baseURL));
    await expect(p.getByTestId("payroll-chart-trend"), role).toBeVisible();
    if (role === "hr") {
      await shot(p, info, "hr-list");
      await p.goto(periodUrl(baseURL, p1));
      await shot(p, info, "hr-period");
    }
    if (role === "accountant") await shot(p, info, "accountant-list");
    await ctx.close();
  }
  // Sales: refusal before anything is looked up, no chart, no amount.
  await signIn(page, baseURL, CENTER_A.label, "sales");
  for (const u of [listUrl(baseURL), periodUrl(baseURL, p1)]) {
    await page.goto(u);
    await expect(main(page).getByText(FORBIDDEN_TEXT)).toBeVisible();
    await expect(page.getByTestId("payroll-charts")).toHaveCount(0);
    expect(await page.content()).not.toContain("650.000");
  }
});

test("AC7: a period that is not calculated yet shows the empty state and no charts", async ({ page, baseURL }, info) => {
  const project = info.project.name;
  const year = isDesktop(info) ? 2198 : 2196;
  const start = `${year}-02-01`;
  periodStarts.get(project)!.push(start);
  const id = await insertPayrollPeriod(SEED.A, start, addDays(start, 6));
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(periodUrl(baseURL, id));
  await expect(page.getByText("Chưa có phiếu lương nào trong kỳ này.").first()).toBeVisible();
  await expect(page.getByTestId("payroll-charts")).toHaveCount(0);
  await expect(page.getByTestId("payroll-data")).toHaveCount(0);
  // The list keeps the period (not in the trend, which has calculated periods only).
  await page.goto(listUrl(baseURL));
  await expect(page.locator(`[data-testid="period-row"][data-period-id="${id}"]`)).toBeVisible();
  await expect(page.locator(`[data-testid^="payroll-bar-"][href="/staff/payroll/${id}"]`)).toHaveCount(0);
});

test("AC8: the Excel export is unchanged by the charts (route, link and content type)", async ({ page, baseURL }, info) => {
  const { p1 } = fx(info);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(periodUrl(baseURL, p1));
  const href = await page.getByTestId("period-export").getAttribute("href");
  expect(href).toBe(`/api/payroll/periods/${p1}/export`);
  const res = await page.evaluate(async (u) => {
    const r = await fetch(u);
    return { status: r.status, type: r.headers.get("content-type") ?? "" };
  }, href!);
  expect(res.status).toBe(200);
  expect(res.type).toContain("spreadsheetml");
});
