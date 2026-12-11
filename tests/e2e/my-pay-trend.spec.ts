import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  buildPayStatements,
  deletePayrollFixtures,
  deleteTeacherLoginFixture,
  insertFreePayrollPeriod,
  insertPayRateFixture,
  insertPaySessionsFixture,
  insertTeacherLoginFixture,
  SEED,
  type PaySessionFixture,
  type TeacherLoginFixture,
} from "./db";
import { fillSignIn, randomTestIp, SEED_PASSWORD, signIn } from "./sign-in";

// The teacher's pay trend on "Lương của tôi" (issue #327) on the seeded fake center A, at 375 and 1280 px.
// Approved statements and periods can never be deleted, so every period is a short span at a random free place in
// far-future years (phone 2046-2047, desktop 2048-2049: payroll.spec uses 2035-2036, payroll-approve 2037-2040,
// payroll-charts 2042 and 2044) and every teacher is new per run; the page only ever shows the signed-in teacher's own
// months, so a rerun on the same database never collides. Order of the months is by date, whatever place was drawn.
const [B1, B2] = SEED.A.branches;
const [starters] = SEED.A.records.courses;
const FORBIDDEN_TEXT = "Bạn không có quyền xem trang này";
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const vnd = (n: number) => new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND", maximumFractionDigits: 0 }).format(n);
const main = (page: Page) => page.getByRole("main");

if (process.env.SHOTS_DIR) test.use({ deviceScaleFactor: 2 });

const periodStarts: string[] = [];
const fixtures: (PaySessionFixture & { roomId: string })[] = [];
const teachers: TeacherLoginFixture[] = [];
test.afterAll(async () => {
  await deletePayrollFixtures(SEED.A, { periodStarts: periodStarts.splice(0), fixtures: fixtures.splice(0), teacherIds: teachers.map((t) => t.teacherId) });
  for (const f of teachers.splice(0)) await deleteTeacherLoginFixture(SEED.A, f);
});

async function freePeriod(info: TestInfo, keep = false) {
  const [from, to] = isDesktop(info) ? ["2048-01-01", "2050-01-01"] : ["2046-01-01", "2048-01-01"];
  const p = await insertFreePayrollPeriod(SEED.A, from, to, 7);
  if (!keep) periodStarts.push(p.startsOn);
  const base = Date.parse(p.startsOn);
  return { ...p, day: (d: number) => new Date(base + (d - 1) * 86_400_000).toISOString().slice(0, 10) };
}
const at = (day: string, time: string) => new Date(`${day}T${time}:00+07:00`);
let counter = 0;
const runKey = Date.now().toString(36);
async function teacherFixture(info: TestInfo, label: string, keep = false) {
  const key = `${info.project.name}-${label}-${runKey}-${counter++}`;
  const f = await insertTeacherLoginFixture(SEED.A, { email: `gv.xuhuong.${key}@mau-a.example`, fullName: `Giáo Viên Xu Hướng ${key} (Mẫu)`, branchId: B1.id, extraBranchIds: [B2.id], password: SEED_PASSWORD, isActive: true });
  if (!keep) teachers.push(f);
  return f;
}
async function taught(info: TestInfo, branchId: string, teacherId: string, p: Awaited<ReturnType<typeof freePeriod>>, days: number[], keep = false) {
  const code = `XH${isDesktop(info) ? "D" : "P"}${runKey.slice(-5)}${counter++}`.toUpperCase();
  const f = await insertPaySessionsFixture(SEED.A, {
    code,
    branchId,
    courseId: starters.id,
    teacherId,
    startDate: p.day(1),
    sessions: days.map((d) => ({ startsAt: at(p.day(d), "09:00"), endsAt: at(p.day(d), "10:30"), status: "taught" as const })),
  });
  if (!keep) fixtures.push(f);
}
async function approve(page: Page, baseURL: string | undefined, periodId: string, teacherId: string) {
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/payroll/${periodId}/teachers/${teacherId}`));
  await page.getByTestId("statement-approve").click();
  await page.getByTestId("statement-approve-confirm").click();
  await expect(page.getByTestId("statement-approve-dialog")).toBeHidden();
  await expect(page.locator('[data-testid="payroll-statement-part"][data-status="draft"]')).toHaveCount(0);
}
async function asTeacher(page: Page, baseURL: string | undefined, email: string) {
  await page.context().clearCookies();
  await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/login"));
  await fillSignIn(page, email, SEED_PASSWORD);
  await expect(page).not.toHaveURL(/\/login/);
}
async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}
const payUrl = (baseURL: string | undefined) => centerUrl(baseURL, CENTER_A.label, "/teacher/pay");

test("AC1-AC4, AC6, AC8: several approved months show a vertical trend above the list, equal to the list", async ({ page, baseURL }, info) => {
  // U: three approved months and one draft month. Amounts: a 200.000 (B1), b 400.000 (B1), c 450.000 (B1 200.000 + B2 250.000).
  const periods = [await freePeriod(info, true), await freePeriod(info, true), await freePeriod(info, true)].sort((x, y) => x.startsOn.localeCompare(y.startsOn));
  const [a, b, c] = periods;
  const draft = await freePeriod(info);
  const u = await teacherFixture(info, "u", true);
  await insertPayRateFixture(SEED.A, { teacherId: u.teacherId, branchId: B1.id, unit: "per_session", amountVnd: 200000, effectiveFrom: "2024-01-01" });
  await insertPayRateFixture(SEED.A, { teacherId: u.teacherId, branchId: B2.id, unit: "per_session", amountVnd: 250000, effectiveFrom: "2024-01-01" });
  await taught(info, B1.id, u.teacherId, a, [2], true);
  await taught(info, B1.id, u.teacherId, b, [2, 3], true);
  await taught(info, B1.id, u.teacherId, c, [2], true);
  await taught(info, B2.id, u.teacherId, c, [3], true);
  await taught(info, B1.id, u.teacherId, draft, [2, 3, 4, 5, 6]);
  for (const p of [a, b, c, draft]) await buildPayStatements(SEED.A, p.id);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  for (const p of [a, b, c]) await approve(page, baseURL, p.id, u.teacherId);

  await asTeacher(page, baseURL, u.email);
  await page.goto(payUrl(baseURL));
  const chart = page.getByTestId("my-pay-chart");
  await expect(chart).toBeVisible();
  // AC1: three bars oldest first, compact label printed, full amount in the accessible name, change as text.
  const bars = chart.locator('[data-testid^="my-pay-bar-"]');
  await expect(bars).toHaveCount(3);
  const expected = [
    { id: a.id, total: 200000, compact: "200 nghìn" },
    { id: b.id, total: 400000, compact: "400 nghìn" },
    { id: c.id, total: 450000, compact: "450 nghìn" },
  ];
  for (const [i, e] of expected.entries()) {
    const bar = bars.nth(i);
    await expect(bar).toHaveAttribute("data-testid", `my-pay-bar-${e.id}`);
    await expect(bar).toHaveAttribute("aria-label", new RegExp(`${vnd(e.total).replace(/[.₫]/g, "\\$&")}$`));
    await expect(bar).toContainText(e.compact);
  }
  // Dashboard tiles (#391): latest approved month (450.000 against 400.000), sessions of the latest month (2 against 2),
  // both from approved lines only: the draft month has 5 sessions and must not show anywhere.
  const latestTile = page.getByTestId("my-pay-kpi-latest");
  await expect(latestTile).toContainText(vnd(450000));
  await expect(page.getByTestId("my-pay-kpi-latest-delta")).toContainText("+13%");
  await expect(page.getByTestId("my-pay-kpi-latest-delta")).toContainText(`Tăng ${vnd(50000)}`);
  await expect(latestTile).toHaveAttribute("href", `/teacher/pay/${c.id}`);
  await expect(page.getByTestId("my-pay-kpi-sessions-value")).toHaveText("22"); // visible "2" plus the screen-reader copy "2"
  await expect(page.getByTestId("my-pay-kpi-sessions-delta")).toHaveAttribute("data-direction", "flat");
  await expect(main(page)).not.toContainText("5 buổi");
  // Theo chi nhánh: this teacher was paid at two branches, so the panel is there, from the same approved parts.
  await expect(page.getByTestId("my-pay-branches")).toBeVisible();
  await expect(page.getByTestId(`my-pay-branch-${B1.id}`)).toHaveAttribute("aria-label", new RegExp(vnd(200000 + 400000 + 200000).replace(/[.₫]/g, "\\$&")));
  await expect(page.getByTestId(`my-pay-branch-${B2.id}`)).toHaveAttribute("aria-label", new RegExp(vnd(250000).replace(/[.₫]/g, "\\$&")));
  // The chart sits above the list.
  const chartBox = (await chart.boundingBox())!;
  const listBox = (await page.getByTestId("my-pay-period").first().boundingBox())!;
  expect(chartBox.y + chartBox.height).toBeLessThanOrEqual(listBox.y);
  // AC2: the branch detail is in the list only.
  await expect(chart).not.toContainText(B2.name);
  await expect(chart.getByTestId(`my-pay-bar-${c.id}`)).toContainText("450 nghìn");
  await expect(page.locator(`[data-testid="my-pay-period"][data-period-id="${c.id}"]`)).toContainText(B2.name);
  // AC8: the list equals the bars to the dong (list is newest first).
  const rows = page.getByTestId("my-pay-period");
  await expect(rows).toHaveCount(3);
  for (const [i, e] of [...expected].reverse().entries()) {
    await expect(rows.nth(i)).toHaveAttribute("data-period-id", e.id);
    await expect(rows.nth(i).getByTestId("my-pay-period-total")).toHaveText(vnd(e.total));
  }
  // AC4: the draft month has no bar, no marker, no zero.
  await expect(page.locator(`[data-period-id="${draft.id}"], [data-testid="my-pay-bar-${draft.id}"]`)).toHaveCount(0);
  await expect(main(page)).not.toContainText("Tạm tính");
  await expect(main(page)).not.toContainText("Bản nháp");
  // AC6: no sideways scroll, every bar at least 2.75rem (44 px) in both directions on the phone.
  if (!isDesktop(info)) {
    expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false);
    for (const bar of await bars.all()) {
      const box = (await bar.boundingBox())!;
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(375);
    }
  }
  await shot(page, info, "my-pay-several");
  // AC3: a bar opens the month's statement, as the list row does.
  await bars.nth(1).click();
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, `/teacher/pay/${b.id}`));
  await expect(page.getByTestId("my-pay-total")).toContainText(/^400\.000/);
  // Keyboard: Tab to a bar and Enter.
  await page.goto(payUrl(baseURL));
  await page.waitForLoadState("networkidle");
  await page.getByTestId(`my-pay-bar-${a.id}`).focus();
  await expect(page.getByTestId(`my-pay-bar-${a.id}`)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, `/teacher/pay/${a.id}`));
});

test("AC5: one approved month shows its bar and list entry without a change; none shows the empty state and no chart", async ({ page, baseURL }, info) => {
  const m = await freePeriod(info, true);
  const w = await teacherFixture(info, "w", true);
  const z = await teacherFixture(info, "z");
  await insertPayRateFixture(SEED.A, { teacherId: w.teacherId, branchId: B1.id, unit: "per_session", amountVnd: 300000, effectiveFrom: "2024-01-01" });
  await taught(info, B1.id, w.teacherId, m, [2], true);
  await buildPayStatements(SEED.A, m.id);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await approve(page, baseURL, m.id, w.teacherId);

  await asTeacher(page, baseURL, w.email);
  await page.goto(payUrl(baseURL));
  await expect(page.getByTestId("my-pay-chart")).toBeVisible();
  await expect(page.locator('[data-testid^="my-pay-bar-"]')).toHaveCount(1);
  await expect(page.getByTestId(`my-pay-bar-${m.id}`)).toHaveAttribute("aria-label", new RegExp(`${vnd(300000).replace(/[.₫]/g, "\\$&")}$`));
  await expect(page.getByTestId("my-pay-kpi-latest-delta")).toHaveCount(0);
  await expect(page.getByTestId("my-pay-branches")).toHaveCount(0);
  await expect(page.getByTestId("my-pay-period")).toHaveCount(1);
  await expect(page.getByTestId("my-pay-period-total")).toHaveText(vnd(300000));
  if (!isDesktop(info)) expect(await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth)).toBe(false);
  await shot(page, info, "my-pay-one");

  await asTeacher(page, baseURL, z.email);
  await page.goto(payUrl(baseURL));
  await expect(main(page).getByText("Chưa có phiếu lương đã duyệt")).toBeVisible();
  await expect(page.getByTestId("my-pay-chart")).toHaveCount(0);
  await expect(page.getByTestId("my-pay-trend")).toHaveCount(0);
  await expect(page.getByTestId("my-pay-period")).toHaveCount(0);
  await shot(page, info, "my-pay-none");
});

test("AC9: owner, branch manager, accountant and HR are pointed to the teacher list, sales is refused; no chart for any of them", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(payUrl(baseURL));
  await expect(main(page).getByText("Màn hình dành cho giáo viên")).toBeVisible();
  await expect(main(page).getByRole("link", { name: "Mở danh sách giáo viên" })).toBeVisible();
  await expect(page.getByTestId("my-pay-chart")).toHaveCount(0);
  // Same as before this story: roles with pay access but no teacher profile get the pointer, not a refusal.
  for (const role of ["branch_manager", "accountant", "hr"]) {
    await page.context().clearCookies();
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(payUrl(baseURL));
    await expect(main(page).getByText("Màn hình dành cho giáo viên")).toBeVisible();
    await expect(page.getByTestId("my-pay-chart")).toHaveCount(0);
  }
  for (const role of ["sales"]) {
    await page.context().clearCookies();
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(payUrl(baseURL));
    await expect(main(page).getByText(FORBIDDEN_TEXT), role).toBeVisible();
    await expect(page.getByTestId("my-pay-chart"), role).toHaveCount(0);
    await expect(page.getByTestId("my-pay-period"), role).toHaveCount(0);
  }
});
