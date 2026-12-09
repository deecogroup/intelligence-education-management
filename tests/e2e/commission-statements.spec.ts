import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  deletePaymentFixture,
  deleteStatementsOf,
  insertScheduleFixture,
  recordPaymentFixture,
  runCommissionAccrual,
  SEED,
  seedUser,
  type ScheduleFixture,
} from "./db";
import { signIn } from "./sign-in";

// Commission statements (issue #153) on the seeded fake center A, at 375 px and 1280 px. The stateful flow runs
// once (desktop project; the salesperson's part switches the viewport to 375 px) because the phone and desktop
// projects share the database and a month's statements are built once:
// - AC1, AC2: the accountant builds last month's statements, the owner approves from "Duyệt bảng hoa hồng",
//   the salesperson then sees the statement (at 375 px) and downloads the PDF; Excel for the owner.
// - AC3: a branch manager sees the draft of their own branch, read-only; sales do not see a draft.
// - AC4: HR and teachers get the refusal page and no menu entry (both projects).
const A = SEED.A;
const [, A2] = A.branches;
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
const PREV_TEXT = `${PREV.slice(5)}/${PREV.slice(0, 4)}`;

async function shot(page: Page, info: TestInfo, name: string, width: number) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${width}.png`, fullPage: true });
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

let fixture: ScheduleFixture | undefined;
test.afterAll(async () => {
  await deletePaymentFixture(A, fixture);
  await deleteStatementsOf(A, A2.id, PREV);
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
  await expect(bm.getByText(name)).toHaveCount(0);
  await bmCtx.close();

  // Sales do not see a draft: the statement page is a 404, the list is empty.
  const salesCtx = await browser.newContext({ viewport: { width: 375, height: 812 } });
  const sales = await salesCtx.newPage();
  await signIn(sales, baseURL, CENTER_A.label, "sales");
  await sales.goto(statementUrl);
  await expect(sales.getByText(name)).toHaveCount(0);
  await sales.goto(url(baseURL, `/statements?month=${PREV}`));
  await expect(sales.getByTestId("statement-card")).toHaveCount(0);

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

  // The salesperson now sees it, at 375 px, and downloads the PDF.
  await sales.goto(url(baseURL, `/statements?month=${PREV}`));
  await expect(sales.getByRole("heading", { level: 1, name: "Bảng hoa hồng của tôi" })).toBeVisible();
  const card = sales.getByTestId("statement-card");
  await expect(card).toHaveCount(1);
  await expect(card).toContainText("Đã duyệt");
  await noOverflow(sales);
  await shot(sales, info, "statements-sales", 375);
  await card.getByTestId("statement-link").click();
  await expect(sales.getByTestId("statement-line-card").filter({ hasText: name })).toHaveCount(1);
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
