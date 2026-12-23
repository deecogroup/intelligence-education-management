import { readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { deletePaymentFixture, insertScheduleFixture, SEED, type ScheduleFixture } from "./db";
import { localDaysAgo } from "./local-date";
import { signIn } from "./sign-in";
import { contentLoaded } from "./loaded";

// QA gap tests for the "Earned and outstanding" report (issue #168) on the seeded fake center A,
// at 375 px and 1280 px:
// - each overdue bucket on the report shows the same enrolment count and amount as the overdue
//   list it opens (live data, compared in one polled step so other specs' fixtures cannot skew it);
// - the Excel export holds the totals shown on the screen;
// - a branch manager's page names only their own branch and its drill-down stays in that branch.
// No exact copy is asserted except what the specs of the story already pin.
const A = SEED.A;
const B1 = A.branches[0];
const B2 = A.branches[1];
const course = A.records.courses.find((c) => c.branchIds.includes(B1.id) && c.feeVnd > 0)!;
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const reportUrl = (baseURL: string | undefined, query = "") => centerUrl(baseURL, CENTER_A.label, `/staff/reports/earned-outstanding${query}`);
const digits = (s: string) => Number(s.replace(/\D/g, ""));
/** A bucket row's accessible name: "<bucket>: <amount>, <n> học viên, <m> ghi danh[. Xem danh sách quá hạn]". */
function bucketFigures(label: string | null) {
  const m = (label ?? "").match(/: ([\d.\s\u00a0]+)₫, (\d+) học viên, (\d+) ghi danh/);
  if (!m) throw new Error(`unexpected bucket label: ${label}`);
  return { amount: digits(m[1]), students: Number(m[2]), enrolments: Number(m[3]) };
}
const isoDaysAgo = localDaysAgo;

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
  for (const f of fixtures.splice(0)) await retried(() => deletePaymentFixture(A, f));
});

async function overdueSince(info: TestInfo, daysAgo: number, tag: string) {
  const id = `${isDesktop(info) ? "D" : "P"}${Date.now().toString(36)}${tag}`;
  fixtures.push(
    await retried(() =>
      insertScheduleFixture(A, {
        code: `E2E-EQ-${id}`.slice(0, 40),
        fullName: `Học Viên Đối Soát ${id} (mẫu)`,
        branchId: B1.id,
        courseId: course.id,
        startDate: isoDaysAgo(daysAgo + 30),
        priceVnd: 3_000_000,
        instalments: [{ dueDate: isoDaysAgo(daysAgo), amountVnd: 3_000_000 }],
      }),
    ),
  );
}

/** Rows (table at desktop, cards on phones) of the overdue list and the sum of their amounts. */
async function listFigures(page: Page) {
  const desktop = (page.viewportSize()?.width ?? 0) >= 1024;
  const rows = page.getByTestId(desktop ? "overdue-row" : "overdue-card");
  const amounts = desktop ? page.getByTestId("overdue-amount") : page.getByTestId("overdue-card").locator("[data-testid='overdue-amount']");
  const count = await rows.count();
  let sum = 0;
  if (desktop) for (const t of await amounts.allTextContents()) sum += digits(t.match(/[\d.,\s]+(?=\s*₫)/)?.[0] ?? "");
  return { count, sum, hasNext: (await page.getByTestId("overdue-next").count()) > 0 };
}

for (const role of ["owner", "branch_manager"] as const) {
  test(`${role}: each overdue bucket equals the overdue list it opens (count and amount)`, async ({ page, baseURL }, info) => {
    test.setTimeout(90_000);
    await overdueSince(info, 15, "a");
    await overdueSince(info, 60, "b");
    await signIn(page, baseURL, CENTER_A.label, role);
    for (const bucket of ["0-7", "8-30", "30+"]) {
      await expect
        .poll(
          async () => {
            await page.goto(reportUrl(baseURL));
            const { amount, enrolments } = bucketFigures(await page.getByTestId(`earned-overdue-${bucket}`).getAttribute("aria-label"));
            // The link is the drill-down; open it as a full page load so the list is rendered when counted.
            const href = await page.getByTestId(`earned-overdue-${bucket}`).getAttribute("href");
            // A bucket with no amount is not a link (nothing to open); its figures must then be zero.
            if (!href) return amount === 0 && enrolments === 0 ? "same" : `report ${enrolments}/${amount} but no link`;
            expect(href).toContain("/staff/tuition/overdue");
            await page.goto(new URL(href!, page.url()).toString());
            const list = await listFigures(page);
            if (list.hasNext) return "paged";
            // Phones show cards without a separate amount cell per row: compare counts there, amounts at desktop.
            const sameAmount = !isDesktop(info) || list.sum === amount;
            return list.count === enrolments && sameAmount ? "same" : `report ${enrolments}/${amount} list ${list.count}/${list.sum}`;
          },
          { timeout: 30_000, intervals: [500, 1000, 2000] },
        )
        .toMatch(/^(same|paged)$/);
    }
  });
}

test("the buckets include the fixtures: 8-30 and 30+ each show at least one student", async ({ page, baseURL }, info) => {
  await overdueSince(info, 15, "c");
  await overdueSince(info, 60, "d");
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(reportUrl(baseURL));
  for (const b of ["8-30", "30+"]) {
    const f = bucketFigures(await page.getByTestId(`earned-overdue-${b}`).getAttribute("aria-label"));
    expect(f.students).toBeGreaterThanOrEqual(1);
    expect(f.amount).toBeGreaterThanOrEqual(3_000_000);
  }
});

test("the Excel export holds the totals shown on the screen", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(reportUrl(baseURL, "?month=2026-01"));
  // The tiles show three of the five figures; the folded table's total row (in the page, closed) has all five.
  const cells = page.getByTestId("earned-total-row").locator("td");
  const shown = [];
  for (const i of [1, 2, 3, 4, 5]) shown.push(digits((await cells.nth(i).textContent()) ?? ""));
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("earned-export").click()]);
  const zip = unzipSync(new Uint8Array(readFileSync(await download.path())));
  const sheet1 = strFromU8(zip["xl/worksheets/sheet1.xml"]);
  const rows = [...sheet1.matchAll(/<row r="\d+">(.*?)<\/row>/g)].map((m) => [...m[1].matchAll(/<c r="[A-Z]+\d+"(?: s="\d+")?><v>(-?\d+)<\/v><\/c>/g)].map((c) => Number(c[1]))).filter((r) => r.length > 0);
  const total = rows.at(-1) ?? [];
  expect(total.slice(0, 5)).toEqual(shown);
});

test("branch manager: the page and the drill-down stay in the manager's own branch", async ({ page, baseURL }, info) => {
  await overdueSince(info, 60, "e");
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(reportUrl(baseURL));
  await expect(page.getByTestId("earned-totals")).toBeVisible();
  await expect(page.locator("body")).not.toContainText(B2.name);
  // Naming the other branch in the URL is a refusal, not an empty report or the other branch's figures.
  await page.goto(reportUrl(baseURL, `?branch=${B2.id}`));
  await contentLoaded(page);
  await expect(page.getByTestId("earned-totals")).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(B2.name);
  await page.goto(reportUrl(baseURL));
  await page.getByTestId("earned-overdue-30+").click();
  await expect(page.locator("body")).not.toContainText(B2.name);
});
