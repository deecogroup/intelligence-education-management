import { mkdirSync, readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  auditEntriesOf,
  auditEntriesTagged,
  auditMarker,
  changeAgreedPrice,
  deleteFollowUpTasksOf,
  deletePaymentFixture,
  insertScheduleFixture,
  recordPaymentFixture,
  SEED,
  seedUser,
  type ScheduleFixture,
} from "./db";
import { signIn, signInTagged } from "./sign-in";

// Tuition ledger (issue #89) on the seeded fake center A, at 375 px and 1280 px (both projects run
// the visible tests). Fake enrolments are due in March (desktop) or April (phone) 2031, so the due-date filter isolates them
// from the seed; each test removes them afterwards.
// - AC1, AC2: columns, filters (URL), totals of the filtered set, credit shown as "Đóng dư".
// - AC3: a row opens the enrolment (payments and schedule).
// - AC4: export downloads an .xlsx and writes ledger.exported once per exported branch.
// - AC5: "all branches" = only the user's branches. AC6: HR and teachers: not in the menu, 403.
const A = SEED.A;
const [B1, B2] = A.branches;
const courseAt = (branchId: string, skip?: string) => A.records.courses.find((c) => c.branchIds.includes(branchId) && c.feeVnd > 0 && c.id !== skip)!;
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const vnd = (n: number) => new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND", maximumFractionDigits: 0 }).format(n);
// The phone and desktop projects run side by side: each uses its own month so their fake rows never mix.
const month = (info: TestInfo) => (isDesktop(info) ? "03" : "04");
const rangeOf = (info: TestInfo) => `from=01%2F${month(info)}%2F2031&to=28%2F${month(info)}%2F2031`;
const ledgerUrl = (baseURL: string | undefined, query = "") => centerUrl(baseURL, CENTER_A.label, `/staff/tuition/ledger${query}`);

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}

async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

/** GET an API path as the signed-in user; Node cannot resolve *.localhost, so the center's Host header goes to baseURL. */
async function apiGet(page: Page, baseURL: string | undefined, path: string) {
  const cookie = (await page.context().cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
  return page.request.fetch(path, { method: "GET", headers: { host: new URL(centerUrl(baseURL, CENTER_A.label)).host, cookie }, maxRedirects: 0 });
}

/** The phone and desktop runs write receipts and counters at the same time: retry a deadlock. */
async function retried<T>(fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (e) {
      if (attempt >= 6 || !/deadlock/i.test(String(e))) throw e;
      await new Promise((r) => setTimeout(r, 200 * attempt));
    }
  }
}

const fixtures: ScheduleFixture[] = [];
test.afterEach(async () => {
  const done = fixtures.splice(0);
  // The daily overdue job of another worker may have opened a task for an overdue fixture (#257 tests).
  // Another worker's job can open a task between the two deletes: take the tasks again and retry.
  for (const f of done) {
    for (let attempt = 1; ; attempt++) {
      try {
        await retried(() => deleteFollowUpTasksOf(A, [f.enrolmentId]));
        await retried(() => deletePaymentFixture(A, f));
        break;
      } catch (e) {
        if (attempt >= 4 || !/follow_up_task_enrolment_fk/.test(String((e as { cause?: unknown }).cause ?? e))) throw e;
      }
    }
  }
});

type Fx = ScheduleFixture & { name: string };
async function fixture(info: TestInfo, label: string, o: { branchId: string; courseId: string; priceVnd: number; due: string }): Promise<Fx> {
  const tag = `${label}${isDesktop(info) ? "D" : "P"}${Date.now().toString(36)}`;
  const name = `Học Viên Sổ Học Phí ${tag} (mẫu)`;
  const f = await insertScheduleFixture(A, {
    code: `E2E-SL-${tag}`.slice(0, 40),
    fullName: name,
    branchId: o.branchId,
    courseId: o.courseId,
    startDate: "2031-01-06",
    priceVnd: o.priceVnd,
    instalments: [{ dueDate: o.due, amountVnd: o.priceVnd }],
  });
  fixtures.push(f);
  return { ...f, name };
}

/** Three fake enrolments: owed in branch 1, unpaid in branch 1 (other course), in credit in branch 1, and one in branch 2. */
async function makeFixtures(info: TestInfo) {
  const c1 = courseAt(B1.id);
  const c2 = courseAt(B1.id, c1.id);
  const partly = await fixture(info, "P", { branchId: B1.id, courseId: c1.id, priceVnd: 6_000_000, due: `2031-${month(info)}-10` });
  await retried(() => recordPaymentFixture(A, partly.enrolmentId, { amountVnd: 1_000_000 }));
  const unpaid = await fixture(info, "U", { branchId: B1.id, courseId: c2.id, priceVnd: 4_000_000, due: `2031-${month(info)}-20` });
  const credit = await fixture(info, "C", { branchId: B1.id, courseId: c1.id, priceVnd: 4_000_000, due: `2031-${month(info)}-25` });
  await retried(() => recordPaymentFixture(A, credit.enrolmentId, { amountVnd: 2_000_000 }));
  await changeAgreedPrice(A, credit.enrolmentId, 1_500_000);
  const branch2 = await fixture(info, "B", { branchId: B2.id, courseId: courseAt(B2.id).id, priceVnd: 3_000_000, due: `2031-${month(info)}-15` });
  return { partly, unpaid, credit, branch2, c1, c2 };
}

const rows = (page: Page) => page.locator(isDesktopLayout(page) ? '[data-testid="ledger-row"]' : '[data-testid="ledger-card"]');
// The table shows from 1024 px; below that the cards do.
const isDesktopLayout = (page: Page) => (page.viewportSize()?.width ?? 0) >= 1024;
const total = (page: Page, key: string) => page.getByTestId(`ledger-total-${key}`);

test("AC1, AC2: columns, filters in the URL, totals of the filtered set, credit as Đóng dư", async ({ page, baseURL }, info) => {
  const f = await makeFixtures(info);
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(ledgerUrl(baseURL, `?${rangeOf(info)}`));
  await expect(page.getByRole("heading", { level: 1, name: "Sổ học phí" })).toBeVisible();
  // Branch 1 and 2 enrolments due in March 2031: the accountant has both branches.
  await expect(rows(page)).toHaveCount(4);
  await expect(total(page, "rows")).toHaveText("4");
  await expect(total(page, "agreed")).toHaveText(vnd(6_000_000 + 4_000_000 + 1_500_000 + 3_000_000));
  await expect(total(page, "paid")).toHaveText(vnd(3_000_000));
  await expect(total(page, "outstanding")).toHaveText(vnd(5_000_000 + 4_000_000 + 3_000_000));
  await expect(total(page, "credit")).toHaveText(vnd(500_000));
  await expect(total(page, "balance")).toHaveText(vnd(12_000_000 - 500_000));

  const partly = rows(page).filter({ hasText: f.partly.name });
  await expect(partly).toContainText(vnd(6_000_000));
  await expect(partly).toContainText(vnd(1_000_000));
  await expect(partly).toContainText(vnd(5_000_000));
  await expect(partly).toContainText("Đóng một phần");
  await expect(partly).toContainText(`10/${month(info)}/2031`);
  await expect(partly).toContainText(`còn ${vnd(5_000_000)}`);
  await expect(rows(page).filter({ hasText: f.credit.name })).toContainText(new RegExp(`Đóng dư:?\\s*${vnd(500_000)}`));
  await expect(rows(page).filter({ hasText: f.unpaid.name })).toContainText("Chưa đóng");
  await noOverflow(page);
  await shot(page, info, "tuition-ledger");

  // Filters through the form: tuition status, then branch; totals follow the filtered set.
  await page.getByLabel("Trạng thái học phí").selectOption("unpaid");
  await page.getByRole("button", { name: "Lọc", exact: true }).click();
  await expect(page).toHaveURL(/status=unpaid/);
  await expect(rows(page).filter({ hasText: f.unpaid.name })).toHaveCount(1);
  await expect(rows(page).filter({ hasText: f.partly.name })).toHaveCount(0);
  await expect(total(page, "paid")).toHaveText(vnd(0));
  await expect(total(page, "outstanding")).toHaveText(vnd(4_000_000 + 3_000_000));

  await page.goto(ledgerUrl(baseURL, `?${rangeOf(info)}&branch=${B2.id}`));
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText(f.branch2.name);
  await expect(total(page, "agreed")).toHaveText(vnd(3_000_000));

  // Course and salesperson (the fake enrolments have no salesperson).
  await page.goto(ledgerUrl(baseURL, `?${rangeOf(info)}&course=${f.c2.id}`));
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText(f.unpaid.name);
  await page.goto(ledgerUrl(baseURL, `?${rangeOf(info)}&salesperson=${seedUser(A, "sales").id}`));
  await expect(page.getByText("Không có ghi danh phù hợp")).toBeVisible();
  await expect(total(page, "rows")).toHaveText("0");

  // A bad date is explained and ignored; the list still shows.
  await page.goto(ledgerUrl(baseURL, "?from=31%2F02%2F2031"));
  await expect(page.getByTestId("ledger-date-problem")).toBeVisible();
  await noOverflow(page);
});

test("AC3: a row opens the enrolment with its payments and schedule", async ({ page, baseURL }, info) => {
  const f = await makeFixtures(info);
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(ledgerUrl(baseURL, `?${rangeOf(info)}&course=${f.c2.id}`));
  const row = rows(page).filter({ hasText: f.unpaid.name });
  await expect(row).toHaveCount(1);
  // Desktop: click the row itself (not the link); phone: the card is the link.
  if (isDesktop(info)) await row.getByText(vnd(4_000_000)).first().click();
  else await row.click();
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, `/staff/students/${f.unpaid.studentId}/enrolments/${f.unpaid.enrolmentId}`));
  await expect(page.getByTestId("enrolment-tuition")).toBeVisible();
});

test("AC4: the export downloads an Excel file with the filtered rows and writes ledger.exported once per branch", async ({ page, baseURL }, info) => {
  const f = await makeFixtures(info);
  const owner = seedUser(A, "accountant");
  const since = new Date(Date.now() - 1000);
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(ledgerUrl(baseURL, `?${rangeOf(info)}&branch=${B1.id}`));
  await expect(rows(page)).toHaveCount(3);
  const link = page.getByTestId("ledger-export");
  await expect(link).toHaveAttribute("href", /\/api\/tuition\/ledger\/export\?/);
  const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
  expect(download.suggestedFilename()).toMatch(/^so-hoc-phi-\d{8}\.xlsx$/);
  const file = unzipSync(new Uint8Array(readFileSync(await download.path())));
  const strings = strFromU8(file["xl/sharedStrings.xml"]);
  for (const h of ["Học viên", "Mã học viên", "Khóa học", "Chi nhánh", "Học phí áp dụng", "Đã đóng", "Còn phải đóng", "Đóng dư", "Trạng thái học phí", "Hạn đóng tiếp theo", "Tổng cộng"]) {
    expect(strings, h).toContain(h);
  }
  expect(strings).toContain(f.partly.name);
  expect(strings).toContain(f.credit.name);
  expect(strings).not.toContain(f.branch2.name);
  const sheet = strFromU8(file["xl/worksheets/sheet1.xml"]);
  expect(sheet).toContain('s="2"><v>6000000</v>');
  // Totals row: agreed 6M + 4M + 1.5M, paid 3M.
  expect(sheet).toContain('s="2"><v>11500000</v>');
  expect(sheet).toContain('s="2"><v>3000000</v>');
  // The other project's run exports as the same user at the same time: tell ours by its month.
  const entries = (await auditEntriesOf(A, owner.id, "ledger.exported", since)).filter((e) => e.data?.dueFrom === `2031-${month(info)}-01` && e.data?.branchCount === 1);
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({ entity_type: "branch", entity_id: B1.id, branch_id: B1.id });
  expect(entries[0].data).toMatchObject({ rows: 3, truncated: false, branchCount: 1, dueFrom: `2031-${month(info)}-01`, dueTo: `2031-${month(info)}-28` });
  // The audit entry holds no names or amounts.
  expect(JSON.stringify(entries[0].data)).not.toContain(f.partly.name);

  const res = await apiGet(page, baseURL, `/api/tuition/ledger/export?${rangeOf(info)}`);
  expect(res.status()).toBe(200);
  expect(res.headers()["cache-control"]).toBe("private, no-store");
  expect(res.headers()["content-disposition"]).toMatch(/attachment; filename="so-hoc-phi-\d{8}\.xlsx"/);
  // An all-branches export: one entry per branch (never one without a branch), rows per branch.
  const perBranch = (await auditEntriesOf(A, owner.id, "ledger.exported", since)).filter((e) => e.data?.dueFrom === `2031-${month(info)}-01` && e.data?.branchCount === 2);
  expect(perBranch.map((e) => e.branch_id).sort()).toEqual([B1.id, B2.id].sort());
  for (const e of perBranch) expect(e).toMatchObject({ entity_type: "branch", entity_id: e.branch_id });
  expect(Object.fromEntries(perBranch.map((e) => [e.branch_id, e.data?.rows]))).toEqual({ [B1.id]: 3, [B2.id]: 1 });

  // A malformed branch in the URL is ignored with a notice on the screen (the export answers 422 validation.invalid).
  await page.goto(ledgerUrl(baseURL, `?${rangeOf(info)}&branch=not-a-uuid`));
  await expect(page.getByTestId("ledger-branch-problem")).toBeVisible();
  expect((await apiGet(page, baseURL, `/api/tuition/ledger/export?${rangeOf(info)}&branch=not-a-uuid`)).status()).toBe(422);
});

test("AC5: all branches means only the user's: sales of branch 2 see branch 2 only, and branch 1 by URL is refused", async ({ page, baseURL }, info) => {
  const f = await makeFixtures(info);
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(ledgerUrl(baseURL, `?${rangeOf(info)}`));
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText(f.branch2.name);
  await expect(page.getByText(f.partly.name)).toHaveCount(0);
  await expect(total(page, "agreed")).toHaveText(vnd(3_000_000));
  await noOverflow(page);

  await page.goto(ledgerUrl(baseURL, `?${rangeOf(info)}&branch=${B1.id}`));
  await expect(page.getByText("Bạn không có quyền xem trang này")).toBeVisible();
  await expect(page.getByText(f.partly.name)).toHaveCount(0);

  // The export applies the same rule: all branches = branch 2 only; branch 1 is 403.
  const own = await apiGet(page, baseURL, `/api/tuition/ledger/export?${rangeOf(info)}`);
  expect(own.status()).toBe(200);
  const strings = strFromU8(unzipSync(new Uint8Array(await own.body()))["xl/sharedStrings.xml"]);
  expect(strings).toContain(f.branch2.name);
  expect(strings).not.toContain(f.partly.name);
  const other = await apiGet(page, baseURL, `/api/tuition/ledger/export?branch=${B1.id}`);
  expect(other.status()).toBe(403);
});

for (const role of ["hr", "teacher"] as const) {
  test(`AC6: ${role} has no ledger in the menu; the page shows a refusal and the export answers 403`, async ({ page, baseURL }, info) => {
    const since = new Date(Date.now() - 1000);
    await signIn(page, baseURL, CENTER_A.label, role);
    // The teacher lands on the staff home too; open the menu on phones.
    if (!isDesktop(info)) await page.getByRole("button", { name: "Mở menu" }).click();
    await expect(page.getByRole("navigation").getByRole("link", { name: "Học phí", exact: true }).first()).toBeVisible();
    await expect(page.getByRole("link", { name: "Sổ học phí" })).toHaveCount(0);
    await page.goto(ledgerUrl(baseURL));
    await expect(page.getByText("Bạn không có quyền xem trang này")).toBeVisible();
    await expect(page.getByTestId("ledger-totals")).toHaveCount(0);
    const res = await apiGet(page, baseURL, "/api/tuition/ledger/export");
    expect(res.status()).toBe(403);
    expect(await res.json()).toEqual({ error: { code: "auth.forbidden" } });
    // Both refusals (page and API) are audited as permission.denied for this user.
    expect((await auditEntriesOf(A, seedUser(A, role).id, "permission.denied", since)).length).toBeGreaterThanOrEqual(2);
  });
}

test("keyset paging: 51 enrolments give 50 and then 1 on Xem thêm; totals cover the whole filtered set on both pages", async ({ page, baseURL }, info) => {
  test.setTimeout(180_000);
  const course = courseAt(B2.id);
  const tag = `${isDesktop(info) ? "D" : "P"}${Date.now().toString(36)}`;
  // Due in 2032 (the other tests use 2031), so only these rows match the range.
  const due = `2032-${month(info)}-12`;
  const range = `from=01%2F${month(info)}%2F2032&to=28%2F${month(info)}%2F2032&branch=${B2.id}`;
  for (let i = 0; i < 51; i++) {
    const name = `Học Viên Phân Trang ${tag} ${String(i).padStart(2, "0")} (mẫu)`;
    const f = await retried(() =>
      insertScheduleFixture(A, { code: `E2E-SP-${tag}-${i}`.slice(0, 40), fullName: name, branchId: B2.id, courseId: course.id, startDate: "2032-01-06", priceVnd: 1_000_000, instalments: [{ dueDate: due, amountVnd: 1_000_000 }] }),
    );
    fixtures.push(f);
  }
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(ledgerUrl(baseURL, `?${range}`));
  await expect(rows(page)).toHaveCount(50);
  await expect(total(page, "rows")).toHaveText("51");
  await expect(total(page, "agreed")).toHaveText(vnd(51_000_000));
  await expect(page.getByRole("link", { name: "Về đầu danh sách" })).toHaveCount(0);
  const first = await rows(page).allTextContents();
  await page.getByTestId("ledger-next").click();
  await expect(page).toHaveURL(/after=/);
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText(`${tag} 50`);
  expect(first.join()).not.toContain(`${tag} 50`);
  await expect(total(page, "rows")).toHaveText("51");
  await expect(total(page, "agreed")).toHaveText(vnd(51_000_000));
  await expect(page.getByTestId("ledger-next")).toHaveCount(0);
  await noOverflow(page);
  await page.getByRole("link", { name: "Về đầu danh sách" }).click();
  await expect(page).not.toHaveURL(/after=/);
  await expect(rows(page)).toHaveCount(50);
});

test("the ledger is in the menu under Tuition for tuition roles and opens from it", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  if (!isDesktop(info)) await page.getByRole("button", { name: "Mở menu" }).click();
  await page.getByRole("navigation").getByRole("link", { name: "Sổ học phí" }).first().click();
  await expect(page).toHaveURL(ledgerUrl(baseURL));
  await expect(page.getByRole("heading", { level: 1, name: "Sổ học phí" })).toBeVisible();
  // The default shows active enrolments only.
  await expect(page.getByLabel("Trạng thái ghi danh")).toHaveValue("");
  await noOverflow(page);
});

// ---- Overdue filter and export columns (issue #257) ----
// Fixtures are dated from today in the tenant's time zone (not fixed dates), so "overdue" stays true
// whenever the suite runs: phone and desktop use different days (-40 and -41) so their rows never mix.
const TZ = "Asia/Ho_Chi_Minh";
const todayLocal = () => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const shiftDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const dmy = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
const span = (from: string, to: string) => `from=${encodeURIComponent(dmy(from))}&to=${encodeURIComponent(dmy(to))}`;
const overdueDue = (info: TestInfo) => shiftDays(todayLocal(), isDesktop(info) ? -41 : -40);
const futureDue = (info: TestInfo) => shiftDays(todayLocal(), isDesktop(info) ? 31 : 30);

/**
 * Three branch 1 fake enrolments: overdue (3M due long ago, 1M paid), not overdue (1M due long ago and paid,
 * 2M due in a month), and not yet due (3M due in a month). The due-date range of the ledger looks at the next
 * unpaid instalment, so a range from the old date to the future one holds all three.
 */
async function overdueFixtures(info: TestInfo) {
  const course = courseAt(B1.id);
  const mk = (label: string, due: string, startDate: string, instalments?: { dueDate: string; amountVnd: number }[]) => {
    const tag = `${label}${isDesktop(info) ? "D" : "P"}${Date.now().toString(36)}`;
    const name = `Học Viên Quá Hạn Sổ ${tag} (mẫu)`;
    return retried(() => insertScheduleFixture(A, { code: `E2E-SO-${tag}`.slice(0, 40), fullName: name, branchId: B1.id, courseId: course.id, startDate, priceVnd: 3_000_000, instalments: instalments ?? [{ dueDate: due, amountVnd: 3_000_000 }] })).then((f) => {
      fixtures.push(f);
      return { ...f, name, due };
    });
  };
  const od = overdueDue(info);
  const overdue = await mk("O", od, shiftDays(od, -30));
  await retried(() => recordPaymentFixture(A, overdue.enrolmentId, { amountVnd: 1_000_000 }));
  const settled = await mk("S", od, shiftDays(od, -30), [{ dueDate: od, amountVnd: 1_000_000 }, { dueDate: futureDue(info), amountVnd: 2_000_000 }]);
  await retried(() => recordPaymentFixture(A, settled.enrolmentId, { amountVnd: 1_000_000 }));
  const notDue = await mk("N", futureDue(info), shiftDays(od, -30));
  return { overdue, settled, notDue };
}

test("#257: the Quá hạn status filter lists only overdue enrolments, with the overdue badge and days", async ({ page, baseURL }, info) => {
  const f = await overdueFixtures(info);
  const days = isDesktop(info) ? 41 : 40;
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  // Through the form: the option exists and is applied to the URL.
  await page.goto(ledgerUrl(baseURL, `?${span(f.overdue.due, f.notDue.due)}&branch=${B1.id}`));
  // Without the status filter all three fixtures show.
  for (const x of [f.overdue, f.settled, f.notDue]) await expect(rows(page).filter({ hasText: x.name })).toHaveCount(1);
  await page.getByLabel("Trạng thái học phí").selectOption({ label: "Quá hạn" });
  await page.getByRole("button", { name: "Lọc", exact: true }).click();
  await expect(page).toHaveURL(/status=overdue/);
  const row = rows(page).filter({ hasText: f.overdue.name });
  await expect(row).toHaveCount(1);
  await expect(row.getByTestId("ledger-overdue")).toContainText(`Quá hạn · ${days} ngày`);
  // Same part-paid status and an old instalment already paid, and one not yet due: not overdue, not listed.
  await expect(rows(page).filter({ hasText: f.settled.name })).toHaveCount(0);
  await expect(rows(page).filter({ hasText: f.notDue.name })).toHaveCount(0);
  // Every row shown (other fake rows may be overdue too) carries the overdue badge.
  expect(await rows(page).count()).toBeGreaterThan(0);
  await expect(page.locator(isDesktopLayout(page) ? '[data-testid="ledger-row"]:not(:has([data-testid="ledger-overdue"]))' : '[data-testid="ledger-card"]:not(:has([data-testid="ledger-overdue"]))')).toHaveCount(0);
  await noOverflow(page);
  await shot(page, info, "ledger-overdue-filter");

  // The money statuses still work: the not-yet-due enrolment is unpaid, never overdue; the part-paid ones include the overdue one.
  await page.goto(ledgerUrl(baseURL, `?${span(f.overdue.due, f.notDue.due)}&branch=${B1.id}&status=unpaid`));
  await expect(rows(page).filter({ hasText: f.notDue.name })).toHaveCount(1);
  await expect(rows(page).filter({ hasText: f.notDue.name }).getByTestId("ledger-overdue")).toHaveCount(0);
  await expect(rows(page).filter({ hasText: f.overdue.name })).toHaveCount(0);
  await page.goto(ledgerUrl(baseURL, `?${span(f.overdue.due, f.notDue.due)}&branch=${B1.id}&status=partly_paid`));
  await expect(rows(page).filter({ hasText: f.overdue.name })).toHaveCount(1);
  await expect(rows(page).filter({ hasText: f.settled.name })).toHaveCount(1);
});

for (const role of ["hr", "teacher"] as const) {
  test(`#257: ${role} is refused the ledger with the Quá hạn filter, page and export`, async ({ page, baseURL }) => {
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(ledgerUrl(baseURL, "?status=overdue"));
    await expect(page.getByText("Bạn không có quyền xem trang này")).toBeVisible();
    await expect(page.getByTestId("ledger-totals")).toHaveCount(0);
    const res = await apiGet(page, baseURL, "/api/tuition/ledger/export?status=overdue");
    expect(res.status()).toBe(403);
    expect(await res.json()).toEqual({ error: { code: "auth.forbidden" } });
  });
}

const serial = (iso: string) => Math.round((Date.parse(`${iso}T00:00:00Z`) - Date.parse("1899-12-30T00:00:00Z")) / 86_400_000);

/** Cell text of the sheet rows by student name: { column letter: value } (shared strings resolved). */
function sheetRows(file: Record<string, Uint8Array>) {
  const shared = [...strFromU8(file["xl/sharedStrings.xml"]).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => [...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join(""));
  const out: Record<string, string>[] = [];
  for (const r of strFromU8(file["xl/worksheets/sheet1.xml"]).matchAll(/<row [^>]*>([\s\S]*?)<\/row>/g)) {
    const cells: Record<string, string> = {};
    for (const c of r[1].matchAll(/<c r="([A-Z]+)\d+"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const v = /<v>([\s\S]*?)<\/v>/.exec(c[3] ?? "")?.[1];
      if (v !== undefined) cells[c[1]] = /t="s"/.test(c[2]) ? shared[Number(v)] : v;
    }
    out.push(cells);
  }
  return out;
}

test("#257: the export has Số tiền quá hạn and Quá hạn từ ngày: values for an overdue row, empty for the others", async ({ page, baseURL }, info) => {
  const f = await overdueFixtures(info);
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  const range = `from=${encodeURIComponent(dmy(f.overdue.due))}&to=${encodeURIComponent(dmy(f.notDue.due))}&branch=${B1.id}`;
  const res = await apiGet(page, baseURL, `/api/tuition/ledger/export?${range}`);
  expect(res.status()).toBe(200);
  const table = sheetRows(unzipSync(new Uint8Array(await res.body())));
  const header = table[0];
  expect(header.N).toBe("Số tiền quá hạn");
  expect(header.O).toBe("Quá hạn từ ngày");
  const find = (name: string) => table.find((r) => r.A === name);
  const od = find(f.overdue.name)!;
  expect(od, "overdue row").toBeTruthy();
  // The money status column keeps the money status; the overdue columns carry the overdue state.
  expect(od.K).toBe("Đóng một phần");
  // 3M instalment with 1M paid: 2M overdue since the due date.
  expect(od.N).toBe("2000000");
  expect(Number(od.O)).toBe(serial(f.overdue.due));
  for (const other of [f.settled, f.notDue]) {
    const r = find(other.name)!;
    expect(r, other.name).toBeTruthy();
    expect(r.N).toBeUndefined();
    expect(r.O).toBeUndefined();
  }
  // The same file with the Quá hạn filter holds the overdue row and not the others.
  const only = sheetRows(unzipSync(new Uint8Array(await (await apiGet(page, baseURL, `/api/tuition/ledger/export?${range}&status=overdue`)).body())));
  expect(only.find((r) => r.A === f.overdue.name)).toBeTruthy();
  expect(only.find((r) => r.A === f.settled.name)).toBeUndefined();
  expect(only.find((r) => r.A === f.notDue.name)).toBeUndefined();
  // The visible export link carries the filter too.
  await page.goto(ledgerUrl(baseURL, `?${range}&status=overdue`));
  await expect(page.getByTestId("ledger-export")).toHaveAttribute("href", /status=overdue/);
});

test("opening an enrolment writes exactly one student.viewed entry per load (issue #314)", async ({ browser, baseURL }, info) => {
  const f = await makeFixtures(info);
  const ua = auditMarker();
  const since = new Date(Date.now() - 2000);
  const { page, context } = await signInTagged(browser, baseURL, CENTER_A.label, "branch_manager", ua, info.project.use.viewport ?? null);
  const count = async () => (await auditEntriesTagged(A, "student.viewed", ua, since)).filter((e) => e.entity_id === f.unpaid.studentId).length;
  try {
    await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${f.unpaid.studentId}/enrolments/${f.unpaid.enrolmentId}`));
    await expect(page.getByTestId("enrolment-tuition")).toBeVisible();
    await page.waitForTimeout(700);
    expect(await count()).toBe(1);
    await page.reload();
    await expect(page.getByTestId("enrolment-tuition")).toBeVisible();
    await page.waitForTimeout(700);
    expect(await count()).toBe(2);
  } finally {
    await context.close();
  }
});
