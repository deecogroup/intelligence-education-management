import { mkdirSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { expect, test, type Browser, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  deletePaymentFixture,
  deleteStatementsOf,
  ensureDraftStatement,
  ensureStatementFixture,
  insertScheduleFixture,
  recordPaymentFixture,
  runCommissionAccrual,
  SEED,
  seedUser,
  type ScheduleFixture,
} from "./db";
import { signIn } from "./sign-in";
import { contentLoaded } from "./loaded";

// Commission statements (issue #153) on the seeded fake center A, at 375 px and 1280 px. The stateful flow runs
// once (desktop project; the salesperson's part switches the viewport to 375 px) because the phone and desktop
// projects share the database and a month's statements are built once:
// - AC1, AC2: the accountant builds last month's statements, the owner approves from "Duyệt bảng hoa hồng",
//   the salesperson then sees the statement (at 375 px) and downloads the PDF; Excel for the owner.
// - AC3: a branch manager sees the draft of their own branch, read-only; sales do not see a draft.
// - AC4: HR and teachers get the refusal page and no menu entry (both projects).
test.use({ deviceScaleFactor: 2 });

const A = SEED.A;
const [A1, A2] = A.branches;
const SALES = seedUser(A, "sales");
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const FORBIDDEN = "Bạn không có quyền xem trang này";
const url = (baseURL: string | undefined, path: string) => centerUrl(baseURL, CENTER_A.label, `/staff/commission${path}`);
const courseAt = (branchId: string) => A.records.courses.find((c) => c.branchIds.includes(branchId) && c.feeVnd > 0)!;

/** `YYYY-MM` of last month in the center's time zone. */
function previousMonth(zone = "Asia/Ho_Chi_Minh"): string {
  const [y, m] = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()).split("-").map(Number);
  const idx = y * 12 + (m - 1) - 1;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`;
}
const PREV = previousMonth();

async function accCtxPage(browser: Browser, baseURL: string | undefined) {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  return { page, close: () => ctx.close() };
}
const PREV_TEXT = `${PREV.slice(5)}/${PREV.slice(0, 4)}`;

async function shot(page: Page, info: TestInfo, name: string, width: number) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${width}.png`, fullPage: true });
}
/** The page streams, so a hidden statement shows the not-found state under a 200 status (as in branch-switcher.spec.ts). */
async function expectNotFound(page: Page) {
  await expect(page.getByText("Không tìm thấy trang")).toBeVisible();
  await expect(page.getByTestId("statement-header")).toHaveCount(0);
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

let fixture: ScheduleFixture | undefined;
test.afterAll(async () => {
  await deletePaymentFixture(A, fixture);
  await deleteStatementsOf(A, A2.id, PREV);
  await deleteStatementsOf(A, A1.id, PREV);
});

test("AC1-AC3: the accountant builds, the owner approves, the salesperson sees it at 375 px and downloads the PDF", async ({ page, baseURL, browser }, info) => {
  test.skip(!isDesktop(info), "stateful flow: runs once (desktop project)");
  test.setTimeout(120_000);
  const name = `Học Viên Bảng Hoa Hồng ${Date.now().toString(36)} (mẫu)`;
  fixture = await insertScheduleFixture(A, {
    code: `E2E-ST-${Date.now().toString(36)}`.slice(0, 40),
    fullName: name,
    branchId: A2.id,
    courseId: courseAt(A2.id).id,
    startDate: "2027-01-04",
    priceVnd: 6_000_000,
    salespersonUserId: SALES.id,
  });
  await recordPaymentFixture(A, fixture.enrolmentId, { amountVnd: 3_000_000, paidAt: `${PREV}-15T05:00:00Z` });
  await runCommissionAccrual(A);

  // The accountant builds last month's statements for branch 2 (confirm dialog, then a toast).
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(url(baseURL, `/statements?month=${PREV}&branch=${A2.id}`));
  await expect(page.getByRole("heading", { level: 1, name: "Bảng hoa hồng" })).toBeVisible();
  await page.getByTestId("build-statements").click();
  await page.getByTestId("build-confirm").click();
  await expect(page.getByText(/Đã tạo \d+ bảng mới/)).toBeVisible();
  const row = page.getByTestId("statement-row").filter({ hasText: SALES.fullName });
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Bản nháp");
  await shot(page, info, "statements-list-accountant", 1280);
  await noOverflow(page);

  // The commission overview (#325) shows the new draft apart from approved: its own series, marked as provisional.
  await page.goto(url(baseURL, `?month=${PREV}&branch=${A2.id}`));
  const draftMonth = page.getByTestId(`cm-month-${PREV}`);
  expect(await draftMonth.getAttribute("aria-label")).toMatch(/Bản nháp \(tạm tính\): [1-9][\d.]*\s₫/);
  expect(await draftMonth.getAttribute("aria-label")).toMatch(/Đã duyệt: 0\s₫/);
  await expect(draftMonth).toHaveAttribute("href", new RegExp(`/statements\\?month=${PREV}`));
  await expect(page.getByTestId(`cm-chart-trend-point-draft-${PREV}`)).toBeAttached();
  await expect(page.getByTestId("cm-kpi-draft")).toContainText("Tạm tính");
  await expect(page.getByTestId("cm-kpi-approved")).not.toContainText("Tạm tính");
  await page.goto(url(baseURL, `/statements?month=${PREV}&branch=${A2.id}`));
  await expect(page.getByTestId("st-kpi-draft")).toContainText("Bản nháp");
  await expect(page.getByTestId("st-kpi-draft")).toContainText("Tạm tính");
  await expect(page.getByTestId("st-data")).toBeVisible();
  await expect(page.getByTestId("statement-count")).toBeVisible();
  await shot(page, info, "statements", 1280);

  // The detail page: the line, the draft banner texts, Rebuild and Discard for the accountant, no Approve.
  await row.getByTestId("statement-link").click();
  await expect(page.getByTestId("statement-line").filter({ hasText: name })).toHaveCount(1);
  await expect(page.getByTestId("statement-note")).toContainText("bản nháp");
  await expect(page.getByTestId("rebuild-statement")).toBeVisible();
  await expect(page.getByTestId("discard-statement")).toBeVisible();
  await expect(page.getByTestId("approve-statement")).toHaveCount(0);
  const statementUrl = page.url();
  await shot(page, info, "statement-detail-draft", 1280);

  // A branch manager of branch 1 does not hold branch 2: the statement is a 404 for them.
  const bmCtx = await browser.newContext();
  const bm = await bmCtx.newPage();
  await signIn(bm, baseURL, CENTER_A.label, "branch_manager");
  await bm.goto(statementUrl);
  await contentLoaded(bm);
  await expectNotFound(bm);
  await expect(bm.getByText(name)).toHaveCount(0);
  await bmCtx.close();

  // Sales do not see a draft: the statement page is a 404, the list is empty.
  const salesCtx = await browser.newContext({ viewport: { width: 375, height: 812 } });
  const sales = await salesCtx.newPage();
  await signIn(sales, baseURL, CENTER_A.label, "sales");
  await sales.goto(statementUrl);
  await contentLoaded(sales);
  await expectNotFound(sales);
  await expect(sales.getByText(name)).toHaveCount(0);
  await sales.goto(url(baseURL, `/statements?month=${PREV}`));
  await contentLoaded(sales);
  await expect(sales.getByTestId("statement-card")).toHaveCount(0);
  // The overview (#325) shows a salesperson no draft statement either: no approved bar for last month yet.
  await sales.goto(url(baseURL, `?month=${PREV}`));
  await expect(sales.getByRole("heading", { level: 1, name: "Hoa hồng của tôi" })).toBeVisible();
  await expect(sales.locator(`a[data-testid="cm-month-${PREV}"]`)).toHaveCount(0);
  expect(await sales.locator("main").innerText()).not.toContain("Bản nháp");

  // The owner approves from the approvals list, after seeing the lines.
  const ownerCtx = await browser.newContext();
  const owner = await ownerCtx.newPage();
  await signIn(owner, baseURL, CENTER_A.label, "owner");
  await owner.goto(url(baseURL, "/approvals"));
  await expect(owner.getByRole("heading", { level: 1, name: "Duyệt bảng hoa hồng" })).toBeVisible();
  const pending = owner.getByTestId("approvals-row").filter({ hasText: SALES.fullName });
  await expect(pending.first()).toBeVisible();
  await shot(owner, info, "approvals-owner", 1280);
  await pending.first().getByTestId("approvals-link").click();
  await expect(owner.getByTestId("approve-statement")).toBeEnabled();
  await owner.getByTestId("approve-statement").click();
  await owner.getByTestId("statement-confirm").click();
  await expect(owner.getByTestId("statement-note")).toContainText("đã duyệt");
  await expect(owner.getByTestId("approve-statement")).toHaveCount(0);

  // Locked: the approved statement offers no rebuild, discard or approve to the owner, and building the month
  // again as the accountant leaves its total as it was.
  await expect(owner.getByTestId("rebuild-statement")).toHaveCount(0);
  await expect(owner.getByTestId("discard-statement")).toHaveCount(0);
  const lockedTotal = (await owner.getByTestId("statement-totals").textContent())!.replace(/\s+/g, " ");
  const acc = await accCtxPage(browser, baseURL);
  await acc.page.goto(url(baseURL, `/statements?month=${PREV}&branch=${A2.id}`));
  await acc.page.getByTestId("build-statements").click();
  await acc.page.getByTestId("build-confirm").click();
  await expect(acc.page.getByTestId("build-dialog")).toBeHidden();
  await acc.page.goto(statementUrl);
  await contentLoaded(acc.page);
  await expect(acc.page.getByTestId("rebuild-statement")).toHaveCount(0);
  await expect(acc.page.getByTestId("discard-statement")).toHaveCount(0);
  await expect(acc.page.getByTestId("approve-statement")).toHaveCount(0);
  expect((await acc.page.getByTestId("statement-totals").textContent())!.replace(/\s+/g, " ")).toBe(lockedTotal);
  await acc.close();

  // The salesperson now sees it, at 375 px, and downloads the PDF.
  await sales.goto(url(baseURL, `/statements?month=${PREV}`));
  await expect(sales.getByRole("heading", { level: 1, name: "Bảng hoa hồng của tôi" })).toBeVisible();
  const card = sales.getByTestId("statement-card");
  await expect(card).toHaveCount(1);
  await expect(card).toContainText("Đã duyệt");
  await noOverflow(sales);
  await shot(sales, info, "statements-sales", 375);
  // Once approved, the salesperson's overview has the approved bar for that month (a link to their statements).
  const approvedTotal = (await card.getByTestId("statement-total").textContent())!.replace(/\D/g, "");
  await sales.goto(url(baseURL, `?month=${PREV}`));
  const approvedMonth = sales.getByTestId(`cm-month-${PREV}`);
  await expect(approvedMonth).toHaveAttribute("href", new RegExp(`/statements\\?month=${PREV}`));
  expect(((await approvedMonth.getAttribute("aria-label")) ?? "").replace(/\D/g, "").endsWith(approvedTotal)).toBe(true);
  await sales.goto(url(baseURL, `/statements?month=${PREV}`));
  await card.getByTestId("statement-link").click();
  await expect(sales.getByTestId("statement-line-card").filter({ hasText: name })).toHaveCount(1);
  // #283 item 4: the phone card carries the receipt number and enrolment kind (and the rate rows when a rule gave one).
  const lineCard = sales.getByTestId("statement-line-card").filter({ hasText: name }).first();
  await expect(lineCard.getByTestId("statement-card-receipt")).toBeVisible();
  await expect(lineCard).toContainText("Phiếu thu");
  await noOverflow(sales);
  await shot(sales, info, "statement-detail-sales", 375);
  const download = sales.waitForEvent("download");
  await sales.getByTestId("statement-export-pdf").click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/^hoa-hong-\d{4}-\d{2}-[0-9a-f]{8}\.pdf$/);

  // The owner's Excel export and the month export.
  const xlsx = owner.waitForEvent("download");
  await owner.getByTestId("statement-export-xlsx").click();
  expect((await xlsx).suggestedFilename()).toMatch(/\.xlsx$/);
  // #283 item 4: at 375 px the owner's line cards carry the receipt number, kind and, when a rule gave one, the rate and fixed amount.
  const phoneOwnerCtx = await browser.newContext({ viewport: { width: 375, height: 812 } });
  const phoneOwner = await phoneOwnerCtx.newPage();
  await signIn(phoneOwner, baseURL, CENTER_A.label, "owner");
  await phoneOwner.goto(statementUrl);
  const ownerCard = phoneOwner.getByTestId("statement-line-card").filter({ hasText: name }).first();
  await expect(ownerCard.getByTestId("statement-card-receipt")).toBeVisible();
  await expect(ownerCard).toContainText("Mới/Gia hạn");
  await expect(ownerCard.getByTestId("statement-card-rate")).toBeVisible();
  await noOverflow(phoneOwner);
  await shot(phoneOwner, info, "statement-detail-owner-phone", 375);
  await phoneOwnerCtx.close();
  await salesCtx.close();
  await ownerCtx.close();
  expect(PREV_TEXT).toMatch(/^\d{2}\/\d{4}$/);
});

for (const role of ["hr", "teacher"] as const) {
  test(`AC4: ${role} gets the refusal page and no menu entry`, async ({ page, baseURL }) => {
    await signIn(page, baseURL, CENTER_A.label, role);
    for (const path of ["/statements", "/approvals"]) {
      await page.goto(url(baseURL, path));
      await expect(page.getByText(FORBIDDEN)).toBeVisible();
    }
    await expect(page.getByRole("link", { name: "Bảng hoa hồng", exact: true })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "Duyệt bảng hoa hồng" })).toHaveCount(0);
  });
}

test("the accountant has no approvals entry and is refused the approvals page", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(url(baseURL, "/approvals"));
  await expect(page.getByText(FORBIDDEN)).toBeVisible();
  await expect(page.getByRole("link", { name: "Duyệt bảng hoa hồng" })).toHaveCount(0);
});

const FAR = "2020-01";
const ACTIONS = ["rebuild-statement", "discard-statement", "approve-statement"] as const;
const exportPath = (id: string, format: "xlsx" | "pdf") => `/api/commission/statements/${id}/export?format=${format}`;
const sharedStrings = (body: Buffer) => strFromU8(unzipSync(new Uint8Array(body))["xl/sharedStrings.xml"]);

// Read access by role on fixed statements (no builds): an approved statement of each branch in a far-past month, and
// an empty draft of last month at branch 1. Stateful rows are created and removed here, so this runs once.
test("AC3-AC4: sales see only their own approved statement, branch managers read their branches only, exports mark drafts", async ({ browser, baseURL }, info) => {
  test.skip(!isDesktop(info), "stateful fixtures: runs once (desktop project)");
  test.setTimeout(120_000);
  const approvedA1 = await ensureStatementFixture(A, A1.id); // credited to the owner
  const approvedA2 = await ensureStatementFixture(A, A2.id); // credited to the seed salesperson
  const draftA1 = await ensureDraftStatement(A, A1.id, PREV);
  const page = (id: string) => url(baseURL, `/statements/${id}`);
  const open = async (role: string, width = 1280) => {
    const ctx = await browser.newContext({ viewport: { width, height: 812 } });
    const p = await ctx.newPage();
    await signIn(p, baseURL, CENTER_A.label, role);
    // Node cannot resolve *.localhost: send the center's Host header to baseURL instead (as isolation-routes.spec.ts).
    const host = new URL(centerUrl(baseURL, CENTER_A.label, "/")).host;
    const get = async (path: string) => {
      const cookie = (await ctx.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
      return ctx.request.fetch(`${new URL(baseURL!).origin}${path}`, { method: "GET", headers: { host, cookie }, maxRedirects: 0 });
    };
    return { p, get, close: () => ctx.close() };
  };

  // Sales: own approved only; someone else's approved and any draft answer 404, as a missing id does.
  const sales = await open("sales", 375);
  expect((await sales.p.goto(page(approvedA2)))!.status()).toBe(200);
  await expect(sales.p.getByTestId("statement-note")).toContainText("đã duyệt");
  for (const id of [approvedA1, draftA1, "00000000-0000-4000-8000-000000000000"]) {
    await sales.p.goto(page(id));
    await expectNotFound(sales.p);
  }
  await sales.p.goto(url(baseURL, `/statements?month=${FAR}`));
  await expect(sales.p.getByTestId("statement-card")).toHaveCount(1);
  await sales.p.goto(url(baseURL, `/statements?month=${PREV}`));
  // (the main flow's approved statement of branch 2 may be there; branch 1's draft never is)
  await expect(sales.p.getByRole("heading", { level: 1, name: "Bảng hoa hồng của tôi" })).toBeVisible();
  await expect(sales.p.getByTestId("statement-card").filter({ hasText: A1.name })).toHaveCount(0);
  const own = await sales.get(exportPath(approvedA2, "xlsx"));
  expect(own.status()).toBe(200);
  expect((await sales.get(exportPath(approvedA2, "pdf"))).headers()["content-type"]).toContain("application/pdf");
  for (const id of [approvedA1, draftA1]) {
    const res = await sales.get(exportPath(id, "xlsx"));
    expect(res.status()).toBe(404);
    expect(await res.json()).toEqual({ error: { code: "not_found" } });
  }
  await sales.close();

  // Branch manager (branch 1): sees branch 1's draft and approved statements, read-only; branch 2's is a 404.
  const bm = await open("branch_manager");
  await bm.p.goto(url(baseURL, `/statements?month=${PREV}&branch=${A1.id}`));
  const row = bm.p.getByTestId("statement-row");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Bản nháp");
  await expect(bm.p.getByTestId("build-statements")).toHaveCount(0);
  await row.getByTestId("statement-link").click();
  await expect(bm.p.getByTestId("statement-note")).toContainText("bản nháp");
  for (const a of ACTIONS) await expect(bm.p.getByTestId(a)).toHaveCount(0);
  await expect(bm.p.getByTestId("statement-export-xlsx")).toBeVisible();
  await bm.p.goto(page(approvedA1));
  await contentLoaded(bm.p);
  for (const a of ACTIONS) await expect(bm.p.getByTestId(a)).toHaveCount(0);
  await bm.p.goto(page(approvedA2));
  await expectNotFound(bm.p);
  // Exports: a draft's Excel and PDF are marked "Bản nháp"; the other branch's statement is a 404, its month a 403.
  const draftXlsx = await bm.get(exportPath(draftA1, "xlsx"));
  expect(draftXlsx.status()).toBe(200);
  expect(sharedStrings(await draftXlsx.body())).toContain("Bản nháp");
  const draftPdf = await bm.get(exportPath(draftA1, "pdf"));
  expect(draftPdf.status()).toBe(200);
  expect((await draftPdf.body()).subarray(0, 5).toString()).toBe("%PDF-");
  const approvedXlsx = await bm.get(exportPath(approvedA1, "xlsx"));
  expect(sharedStrings(await approvedXlsx.body())).not.toContain("Bản nháp");
  expect((await bm.get(exportPath(approvedA2, "xlsx"))).status()).toBe(404);
  const month = (branch: string) => `/api/commission/statements/export?month=${FAR}&branchId=${branch}`;
  expect((await bm.get(month(A1.id))).status()).toBe(200);
  expect((await bm.get(month(A2.id))).status()).toBe(403);
  await bm.close();

  // HR and teachers: 403 on every export.
  for (const role of ["hr", "teacher"]) {
    const u = await open(role);
    for (const id of [approvedA1, approvedA2, draftA1]) expect((await u.get(exportPath(id, "xlsx"))).status()).toBe(403);
    await u.close();
  }

  // Owner: an approved statement is locked (no actions); the draft offers Approve, enabled only once the month has ended.
  const owner = await open("owner");
  await owner.p.goto(page(approvedA1));
  await contentLoaded(owner.p);
  for (const a of ACTIONS) await expect(owner.p.getByTestId(a)).toHaveCount(0);
  await owner.p.goto(page(draftA1));
  await expect(owner.p.getByTestId("approve-statement")).toBeEnabled();
  await owner.close();
});
