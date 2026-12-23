import { expect, test, type Page } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { auditEntriesTagged, auditMarker, deleteAuditFixture, deleteAuditViewedSince, insertAuditFixture, SEED, seedUser } from "./db";
import { localDaysAgo } from "./local-date";
import { signIn, signInTagged } from "./sign-in";
import { contentLoaded } from "./loaded";

// Audit log viewer (issue #180) on the seeded fake center A, at 375 px and 1280 px. Each project (phone, desktop)
// inserts its own fake entries (tagged by a fixed fake entity id), cleans them and the audit_log.viewed entries it
// caused. Screenshots (not committed) go to SHOTS_DIR when set.
// Every request of this spec carries its own user agent, so the audit_log.viewed entries it causes can be
// removed without touching those of specs running in parallel.
const AGENT = auditMarker();
const OTHER_AGENT = auditMarker();
test.use({ deviceScaleFactor: 2, userAgent: AGENT });
const A = SEED.A;
const OWNER = seedUser(A, "owner");
const BM = seedUser(A, "branch_manager");
const FORBIDDEN = "Bạn không có quyền xem trang này";
const SHOTS = process.env.SHOTS_DIR;
const url = (baseURL: string | undefined, query = "") => centerUrl(baseURL, CENTER_A.label, `/staff/settings/audit-log${query}`);
const visibleRows = (page: Page) => page.locator('[data-testid="audit-row"]:visible, [data-testid="audit-card"]:visible');
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/audit-${name}-${page.viewportSize()!.width}.png`, fullPage: true });
}

let entity = "";
let started = new Date();
test.beforeAll(async ({}, info) => {
  started = new Date();
  entity = info.project.name === "phone" ? "a1801801-0000-4000-8000-000000000001" : "a1801802-0000-4000-8000-000000000002";
  await deleteAuditFixture(A, entity);
  await insertAuditFixture(A, entity, CENTER_A.branch1);
});
test.afterAll(async () => {
  await deleteAuditFixture(A, entity);
  await deleteAuditViewedSince(A, started, [AGENT, OTHER_AGENT]);
});

const mine = (page: Page) => visibleRows(page).filter({ hasText: entity.slice(0, 8) });

test("owner sees entries newest first with time, user, action, record and branch", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL, "?action=room.updated"));
  await expect(page.getByRole("heading", { name: "Nhật ký thao tác" })).toBeVisible();
  const platform = mine(page);
  await expect(platform).toHaveCount(1);
  await expect(platform).toContainText("Sửa phòng học");
  await expect(platform).toContainText("Bộ phận hỗ trợ");
  await expect(platform).toContainText("Phòng học");
  await expect(platform).toContainText(A.branches[0].name);
  await expect(platform).toContainText(/\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}/);
  await shot(page, "list");
  await page.goto(url(baseURL, "?action=renewal.created"));
  await expect(mine(page)).toContainText("Hệ thống");
  // Newest first across the default range.
  await page.goto(url(baseURL));
  await expect(visibleRows(page).first()).toBeVisible();
  const times = await visibleRows(page).evaluateAll((els) => els.map((e) => (e.textContent ?? "").match(/\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}/)?.[0] ?? ""));
  const key = (s: string) => s.replace(/(\d{2})\/(\d{2})\/(\d{4}) (\d{2}):(\d{2})/, "$3$2$1$4$5");
  expect(times.length).toBeGreaterThan(0);
  expect([...times].sort((a, b) => key(b).localeCompare(key(a)))).toEqual(times);
  expect(await noOverflow(page)).toBe(true);
});

test("owner filters by action, user and dates, and sees old and new values", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  await page.getByLabel("Thao tác", { exact: true }).selectOption("course.fee_changed");
  await page.getByRole("button", { name: "Lọc" }).click();
  await expect(page).toHaveURL(/action=course\.fee_changed/);
  const fee = mine(page);
  await expect(fee).toHaveCount(1);
  await expect(fee).toContainText("Đổi học phí niêm yết của khóa học");
  await expect(fee.locator('[data-testid="audit-old"]')).toContainText("1.000.000");
  await expect(fee.locator('[data-testid="audit-new"]')).toContainText("1.200.000");
  await shot(page, "old-new");

  // Times of a moved session are shown in the tenant's zone (Asia/Ho_Chi_Minh, UTC+7), 24-hour, without ids.
  await page.goto(url(baseURL, "?action=class_session.moved&from=2020-01-01"));
  const moved = mine(page);
  await expect(moved).toHaveCount(1);
  // Start first, then end: start 03:00 UTC -> 10:00 local, end 04:30 UTC -> 11:30; new start 05:30 -> 12:30, new end 07:00 -> 14:00.
  await expect(moved.locator('[data-testid="audit-old"]')).toContainText(["08/12/2026 10:00", "08/12/2026 11:30"]);
  await expect(moved.locator('[data-testid="audit-new"]')).toContainText(["09/12/2026 12:30", "09/12/2026 14:00"]);
  await expect(moved).not.toContainText("T03:00");
  await expect(moved).not.toContainText("a1801803-0000-4000-8000-0000000000aa");
  await shot(page, "old-new-times");

  // The user filter: the branch manager's entry is 10 days old, so it needs a wider range than the default
  // day, and the owner's entry drops out.
  await page.goto(url(baseURL, `?user=${BM.id}&action=setting.changed`));
  const setting = mine(page);
  await expect(setting).toHaveCount(1);
  await expect(setting).toContainText(BM.fullName);
  await expect(setting.locator('[data-testid="audit-old"]')).toContainText("30");
  await expect(setting.locator('[data-testid="audit-new"]')).toContainText("45");
  await expect(visibleRows(page).filter({ hasNot: page.getByText(BM.fullName) })).toHaveCount(0);
  await shot(page, "filtered");

  // The date filter: a range that ends before that entry was written shows nothing of this fixture.
  const day = (offset: number) => localDaysAgo(offset);
  await page.goto(url(baseURL, `?user=${BM.id}&action=setting.changed&from=${day(3)}&to=${day(0)}`));
  await contentLoaded(page);
  await expect(mine(page)).toHaveCount(0);
  await page.goto(url(baseURL, `?user=${BM.id}&action=setting.changed&from=${day(12)}&to=${day(8)}`));
  await expect(mine(page)).toHaveCount(1);
  // The branch filter.
  await page.goto(url(baseURL, `?action=room.updated&branch=${CENTER_A.branch2}`));
  await contentLoaded(page);
  await expect(mine(page)).toHaveCount(0);
  await page.goto(url(baseURL, `?action=room.updated&branch=${CENTER_A.branch1}`));
  await expect(mine(page)).toHaveCount(1);
});

test("a branch manager gets the refusal and no entries", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(url(baseURL));
  await expect(page.getByText(FORBIDDEN)).toBeVisible();
  await expect(page.locator('[data-testid="audit-row"], [data-testid="audit-card"]')).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Nhật ký thao tác" })).toHaveCount(0);
  await shot(page, "forbidden");
});

test("opening the page writes one audit_log.viewed with the filters used", async ({ browser, baseURL }, info) => {
  const agent = OTHER_AGENT;
  const { page, context } = await signInTagged(browser, baseURL, CENTER_A.label, "owner", agent, info.project.use.viewport ?? null);
  const since = new Date(Date.now() - 5_000);
  const from = info.project.name === "phone" ? "2026-01-02" : "2026-01-03";
  await page.goto(url(baseURL, `?from=${from}&to=${from}&user=${OWNER.id}&action=course.fee_changed&branch=${CENTER_A.branch1}`));
  await expect(page.getByRole("heading", { name: "Nhật ký thao tác" })).toBeVisible();
  const viewed = await auditEntriesTagged(A, "audit_log.viewed", agent, since);
  expect(viewed).toHaveLength(1);
  expect(viewed[0]).toMatchObject({
    entity_type: "tenant",
    entity_id: A.id,
    branch_id: null,
    data: { from, to: from, userId: OWNER.id, action: "course.fee_changed", branchId: CENTER_A.branch1, paged: false },
  });
  await context.close();
});
