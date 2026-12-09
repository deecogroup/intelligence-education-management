import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  auditEntriesOf,
  auditEntriesTagged,
  auditMarker,
  deleteStudentReportFixture,
  insertStudentReportFixture,
  SEED,
  seedUser,
  tenantToday,
  type StudentReportFixture,
} from "./db";
import { signIn, signInTagged } from "./sign-in";

// Reports > Students (issue #169) on the seeded fake center A, at 375 px and 1280 px.
// Fixtures (fake students, dated today in the center's calendar) at branch 1 and branch 2: one new
// enrolment, one returning student, one renewal and one leaver (reason Học phí) each. Parallel
// tests (phone, desktop, other specs) add to the same month, so figures are checked as "at least
// the fixture" and the lists by the fixture's own names. Each test removes its rows afterwards.
// Chart-first since #300 (ADR 0014): summary cards, monthly trend charts, leavers by reason and, for a
// multi-branch user, a branch comparison, every bar a real link; the tables sit in a folded
// "Xem bảng số liệu" section.
// - AC1: owner sees the summary, with the fixture's counts, per kind and reason.
// - AC2: a count opens the student list behind it (the right students, nobody of the wrong kind).
// - AC3: the Excel export (file name, sheets Tổng hợp / Ghi danh / Nghỉ học, no amounts, audited).
// - AC4: sales and the branch manager see their own branch only; HR and teachers get 403.
const A = SEED.A;
const [B1, B2] = A.branches;
const courses = A.records.courses;
const FORBIDDEN_TEXT = "Bạn không có quyền xem trang này";
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const url = (baseURL: string | undefined, path: string, query = "") =>
  centerUrl(baseURL, CENTER_A.label, `${path}${query}`);
const addMonth = (m: string, n: number) => {
  const idx = Number(m.slice(0, 4)) * 12 + Number(m.slice(5)) - 1 + n;
  return `${Math.floor(idx / 12)}-${String((idx % 12) + 1).padStart(2, "0")}`;
};
const digits = (s: string | null) => Number((s ?? "").replace(/[^\d-]/g, ""));

async function noOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
  ).toBeLessThanOrEqual(0);
}
// The table from 1024 px and the cards below it are both in the page; only the visible one counts.
// The last visible link of a kind is the range total's.
// Node cannot resolve *.localhost: send the center's Host header to baseURL (as isolation-routes.spec.ts).
async function api(page: Page, baseURL: string | undefined, path: string) {
  const cookie = (await page.context().cookies())
    .map((c) => `${c.name}=${c.value}`)
    .join("; ");
  const host = new URL(centerUrl(baseURL, CENTER_A.label, "/")).host;
  return page.request.fetch(`${new URL(baseURL!).origin}${path}`, {
    method: "GET",
    headers: { host, cookie },
    maxRedirects: 0,
  });
}
const seen = (page: Page, name: string) =>
  page.locator("main").getByText(name).locator("visible=true");
// The tables are folded away; open them before reading a table link.
async function openData(page: Page) {
  const details = page.getByTestId("student-report-data");
  if ((await details.getAttribute("open")) === null)
    await details.locator("summary").click();
}
const totalLink = (page: Page, set: "enrolments" | "leavers", key: string) =>
  page
    .locator(`[data-testid="student-report-link-${set}-${key}"]:visible`)
    .last();

// One course offered at both branches (the first), and one other course per branch for later enrolments.
const course = courses[0];
const otherCourse = (branchId: string) =>
  courses.find((c) => c.id !== course.id && c.branchIds.includes(branchId)) ??
  course;

const fixtures: StudentReportFixture[] = [];
test.afterEach(async () => {
  for (const f of fixtures.splice(0)) await deleteStudentReportFixture(A, f);
});

async function makeFixtures(info: TestInfo) {
  const tag = `${isDesktop(info) ? "D" : "P"}${info.parallelIndex}${randomUUID().slice(0, 6)}`;
  const owner = seedUser(A, "owner");
  const one = async (branchId: string, suffix: string) => {
    const f = await insertStudentReportFixture(A, {
      tag: `${tag}${suffix}`,
      branchId,
      courseId: course.id,
      otherCourseId: otherCourse(branchId).id,
      salespersonUserId: owner.id,
    });
    fixtures.push(f);
    return f;
  };
  const b1 = await one(B1.id, "a");
  const b2 = await one(B2.id, "b");
  const { month } = await tenantToday(A);
  return { b1, b2, month };
}

test("AC1, AC2: the owner sees the summary with the fixture's counts and opens the lists behind them", async ({
  page,
  baseURL,
}, info) => {
  test.setTimeout(120_000);
  const { b1, b2, month } = await makeFixtures(info);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(
    url(baseURL, "/staff/reports/students", `?from=${month}&to=${month}`),
  );
  await expect(
    page.getByRole("heading", { level: 1, name: "Học viên theo tháng" }),
  ).toBeVisible();
  await expect(page.getByTestId("student-report-period")).toContainText(
    "Từ tháng",
  );
  // The summary: two branches' fixtures, so at least 2 new + 2 returning... (the renewal student's first enrolment is "new").
  const totals = page.getByTestId("student-report-totals");
  await expect(
    page.getByRole("heading", { level: 2, name: "Tổng quan", exact: true }),
  ).toBeVisible();
  await expect(totals).toContainText("Ghi danh mới");
  await expect(totals).toContainText("Gia hạn");
  await expect(totals).toContainText("Quay lại học");
  await expect(totals).toContainText("Nghỉ học");
  expect(
    digits(await page.getByTestId("student-report-total-new").textContent()),
  ).toBeGreaterThanOrEqual(4);
  expect(
    digits(
      await page.getByTestId("student-report-total-renewal").textContent(),
    ),
  ).toBeGreaterThanOrEqual(2);
  expect(
    digits(
      await page.getByTestId("student-report-total-returning").textContent(),
    ),
  ).toBeGreaterThanOrEqual(2);
  expect(
    digits(await page.getByTestId("student-report-total-left").textContent()),
  ).toBeGreaterThanOrEqual(2);
  // The change against the previous period (the month before) and what it is compared with.
  const prevMonth = addMonth(month, -1);
  await expect(
    page.getByTestId("student-report-previous-period"),
  ).toContainText(
    `So với: tháng ${prevMonth.slice(5)}/${prevMonth.slice(0, 4)} đến tháng ${prevMonth.slice(5)}/${prevMonth.slice(0, 4)}`,
  );
  await expect(
    page.getByTestId("student-report-current-month-note"),
  ).toHaveText("Tháng hiện tại chưa kết thúc");
  await expect(page.getByTestId("student-report-change-new")).toContainText(
    /▲ \+\d+ \(\+\d+%\) so với kỳ trước|▼ −\d+ \(−\d+%\) so với kỳ trước|= Không đổi so với kỳ trước|Kỳ trước: 0/,
  );
  // The charts: one combined trend chart with a bar per measure for this month, a legend with all four
  // measures shown, leavers by reason, both branches compared in one chart.
  const trend = page.getByTestId("student-report-chart-trend");
  await expect(trend).toBeVisible();
  for (const kind of ["new", "renewal", "returning", "left"])
    await expect(
      trend.getByTestId(`student-report-bar-${kind}-${month}`),
    ).toHaveCount(1);
  const legend = page.getByTestId("student-report-legend");
  await expect(legend.locator("[data-state]")).toHaveCount(4);
  await expect(legend.locator('[data-state="shown"]')).toHaveCount(4);
  const bar = page.getByTestId(`student-report-bar-new-${month}`);
  expect(digits(await bar.textContent())).toBeGreaterThanOrEqual(4);
  await expect(page.getByTestId("student-report-chart-reasons")).toBeVisible();
  const priceBar = page.getByTestId("student-report-bar-reason-price");
  await expect(priceBar).toContainText("Học phí");
  await expect(priceBar).toContainText(/\d+ \(\d+%\)/);
  await expect(
    page.getByRole("heading", { level: 2, name: "So sánh chi nhánh" }),
  ).toBeVisible();
  const branches = page.getByTestId("student-report-chart-branches");
  await expect(branches).toBeVisible();
  for (const kind of ["new", "renewal", "returning", "left"])
    for (const br of [B1, B2])
      await expect(
        branches.getByTestId(`student-report-bar-branch-${kind}-${br.id}`),
      ).toHaveCount(1);
  // The data tables are folded away, and the text alternative once opened.
  const data = page.getByTestId("student-report-data");
  await expect(data).not.toHaveAttribute("open", "");
  await expect(
    page.getByTestId("student-report-section-enrolments").locator("table"),
  ).toBeHidden();
  await openData(page);
  for (const set of ["enrolments", "leavers"]) {
    if (isDesktop(info))
      await expect(
        page.getByTestId(`student-report-section-${set}`).locator("table"),
      ).toBeVisible();
    else
      await expect(
        page.getByTestId(`student-report-cards-${set}`),
      ).toBeVisible();
  }
  // The leavers table has the reason column "Học phí" with its figure linked.
  expect(
    digits(await totalLink(page, "leavers", "reason-price").textContent()),
  ).toBeGreaterThanOrEqual(2);
  await noOverflow(page);

  // Drill-down from the summary: new enrolments of the month list the new students (not the returning or the leaver).
  await page.getByTestId("student-report-summary-link-new").click();
  await expect(page).toHaveURL(/\/staff\/reports\/students\/list\?/);
  await expect(
    page.getByRole("heading", { level: 1, name: "Danh sách: Ghi danh mới" }),
  ).toBeVisible();
  const listed = page.getByTestId("student-report-list-scope");
  await expect(listed).toContainText("học viên");
  for (const f of [b1, b2]) {
    await expect(seen(page, f.names.new)).toHaveCount(1);
    await expect(seen(page, f.names.renewal)).toHaveCount(1); // its first enrolment is a new one
    await expect(seen(page, f.names.returning)).toHaveCount(0);
    await expect(seen(page, f.names.left)).toHaveCount(0);
  }
  await noOverflow(page);
  // Back to the report keeps the range.
  await page.getByTestId("student-report-back").click();
  await expect(page.getByTestId("student-report-period")).toContainText(
    `${month.slice(5)}/${month.slice(0, 4)}`,
  );

  // Renewals: the renewal students only (this month's bar of the trend chart).
  await page.getByTestId(`student-report-bar-renewal-${month}`).click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Danh sách: Gia hạn" }),
  ).toBeVisible();
  for (const f of [b1, b2]) {
    await expect(seen(page, f.names.renewal)).toHaveCount(1);
    await expect(seen(page, f.names.new)).toHaveCount(0);
  }

  // Returning.
  await page.goBack();
  await page.getByTestId("student-report-summary-link-returning").click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Danh sách: Quay lại học" }),
  ).toBeVisible();
  for (const f of [b1, b2]) {
    await expect(seen(page, f.names.returning)).toHaveCount(1);
    await expect(seen(page, f.names.new)).toHaveCount(0);
  }

  // Leavers by reason: Học phí lists the fixture leavers, with the reason and "Chưa quay lại".
  await page.goBack();
  await page.getByTestId("student-report-bar-reason-price").click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Danh sách: Nghỉ học" }),
  ).toBeVisible();
  await expect(page.getByTestId("student-report-list-scope")).toContainText(
    "Lý do: Học phí",
  );
  for (const f of [b1, b2]) {
    const rowOrCard = page
      .locator(
        'main [data-testid="student-report-list-row"]:visible, main [data-testid="student-report-list-card"]:visible',
      )
      .filter({ hasText: f.names.left });
    await expect(rowOrCard).toHaveCount(1);
    await expect(rowOrCard).toContainText("Học phí");
    await expect(rowOrCard).toContainText("Chưa quay lại");
    await expect(seen(page, f.names.new)).toHaveCount(0);
  }
  await noOverflow(page);

  // The tables' own links still work (the data table is the text alternative).
  await page.goBack();
  await openData(page);
  await totalLink(page, "enrolments", "new").click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Danh sách: Ghi danh mới" }),
  ).toBeVisible();
});

test("a chart bar is a link that opens with the keyboard", async ({
  page,
  baseURL,
}, info) => {
  test.setTimeout(120_000);
  const { b1, month } = await makeFixtures(info);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(
    url(
      baseURL,
      "/staff/reports/students",
      `?branch=${B1.id}&from=${month}&to=${month}`,
    ),
  );
  const bar = page.getByTestId(`student-report-bar-new-${month}`);
  await expect(bar).toHaveAttribute(
    "href",
    /\/staff\/reports\/students\/list\?kind=new/,
  );
  await expect(bar).toHaveAttribute("aria-label", /Xem danh sách Ghi danh mới/);
  await expect(bar).toHaveAttribute("title", /Xem danh sách Ghi danh mới/);
  await page.waitForLoadState("networkidle");
  await bar.focus();
  await expect(bar).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { level: 1, name: "Danh sách: Ghi danh mới" }),
  ).toBeVisible();
  await expect(seen(page, b1.names.new)).toHaveCount(1);
});

test("the legend hides and shows a series through the URL", async ({
  page,
  baseURL,
}, info) => {
  test.setTimeout(120_000);
  const { month } = await makeFixtures(info);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(
    url(baseURL, "/staff/reports/students", `?from=${month}&to=${month}`),
  );
  const left = page.getByTestId("student-report-legend-left");
  await expect(left).toHaveAttribute("data-state", "shown");
  await expect(page.getByTestId(`student-report-bar-left-${month}`)).toHaveCount(1);
  await page.waitForLoadState("networkidle");
  await left.click();
  await expect(page).toHaveURL(/hide=left/);
  await expect(page.getByTestId("student-report-legend-left")).toHaveAttribute("data-state", "hidden");
  // Gone from both charts, still in the summary cards.
  await expect(page.getByTestId(`student-report-bar-left-${month}`)).toHaveCount(0);
  await expect(
    page.locator('[data-testid^="student-report-bar-branch-left-"]'),
  ).toHaveCount(0);
  await expect(page.getByTestId("student-report-bar-new-" + month)).toHaveCount(1);
  await expect(page.getByTestId("student-report-total-left")).toBeVisible();
  // Applying the filter keeps the toggle.
  await page.getByRole("button", { name: "Xem báo cáo", exact: true }).click();
  await expect(page).toHaveURL(/hide=left/);
  await expect(page.getByTestId(`student-report-bar-left-${month}`)).toHaveCount(0);
  // A drill-down and the back link keep the toggle.
  await page.getByTestId("student-report-summary-link-new").click();
  await expect(page).toHaveURL(/hide=left/);
  await page.getByTestId("student-report-back").click();
  await expect(page).toHaveURL(/hide=left/);
  await expect(page.getByTestId("student-report-legend-left")).toHaveAttribute("data-state", "hidden");
  // Hide two more: the last visible series is not a link.
  await page.getByTestId("student-report-legend-renewal").click();
  await expect(page).toHaveURL(/hide=renewal%2Cleft|hide=renewal,left/);
  await page.getByTestId("student-report-legend-returning").click();
  await expect(page.getByTestId("student-report-legend-returning")).toHaveAttribute("data-state", "hidden");
  const last = page.getByTestId("student-report-legend-new");
  await expect(last).toHaveAttribute("data-state", "shown");
  expect(await last.evaluate((el) => el.tagName)).toBe("SPAN");
  // Show it again: no hide in the URL once nothing is hidden.
  for (const kind of ["left", "renewal", "returning"]) {
    await page.getByTestId(`student-report-legend-${kind}`).click();
    await expect(page.getByTestId(`student-report-legend-${kind}`)).toHaveAttribute("data-state", "shown");
  }
  await expect(page).not.toHaveURL(/hide=/);
  await expect(page.getByTestId(`student-report-bar-left-${month}`)).toHaveCount(1);
});

test("the combined trend chart fits the viewport and keeps a month's bars on one line", async ({
  page,
  baseURL,
}, info) => {
  test.setTimeout(120_000);
  const { month } = await makeFixtures(info);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(
    url(baseURL, "/staff/reports/students", `?from=${addMonth(month, -11)}&to=${month}`),
  );
  const trend = page.getByTestId("student-report-chart-trend");
  await expect(trend).toBeVisible();
  expect(
    await trend.evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(0);
  await noOverflow(page);
  const bars = ["new", "renewal", "returning", "left"].map((k) =>
    page.getByTestId(`student-report-bar-${k}-${month}`),
  );
  if (isDesktop(info)) {
    const bottoms: number[] = [];
    for (const b of bars) {
      const box = await b.boundingBox();
      bottoms.push(Math.round(box!.y + box!.height));
    }
    expect(new Set(bottoms).size).toBe(1);
  } else {
    // Phone: every cell names its series in text and is a comfortable tap target.
    for (const [i, label] of ["Mới", "Gia hạn", "Quay lại", "Nghỉ"].entries()) {
      await expect(bars[i]).toContainText(label);
      expect((await bars[i].boundingBox())!.height).toBeGreaterThanOrEqual(44);
    }
  }
});

test("AC3: the Excel download has the file name pattern, the three sheets and no amounts, and is audited", async ({
  page,
  baseURL,
}, info) => {
  test.setTimeout(120_000);
  const { b1, b2, month } = await makeFixtures(info);
  const user = seedUser(A, "accountant");
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  const since = new Date();
  // A range of several months, so the name has both ends.
  await page.goto(
    url(baseURL, "/staff/reports/students", `?from=2026-01&to=${month}`),
  );
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    page.getByTestId("student-report-export").click(),
  ]);
  expect(download.suggestedFilename()).toMatch(
    new RegExp(`^hoc-vien-2026-01-${month}-\\d{8}\\.xlsx$`),
  );
  const files = unzipSync(new Uint8Array(readFileSync(await download.path())));
  const workbook = strFromU8(files["xl/workbook.xml"]);
  const sheetNames = [...workbook.matchAll(/<sheet [^>]*name="([^"]+)"/g)].map(
    (m) => m[1],
  );
  expect(sheetNames).toEqual(["Tổng hợp", "Ghi danh", "Nghỉ học"]);
  const text = strFromU8(files["xl/sharedStrings.xml"]);
  for (const header of [
    "Ghi danh mới",
    "Gia hạn",
    "Quay lại học",
    "Mã học viên",
    "Ngày bắt đầu",
    "Ngày nghỉ",
    "Ngày quay lại",
    "Chưa ghi lý do",
  ])
    expect(text, header).toContain(header);
  for (const f of [b1, b2]) {
    expect(text).toContain(f.names.new);
    expect(text).toContain(f.names.returning);
    expect(text).toContain(f.names.left);
  }
  // No money in the file.
  expect(text).not.toMatch(/₫|VND|Số tiền|Hoa hồng|Thanh toán|Đơn giá/);
  const entries = await auditEntriesOf(
    A,
    user.id,
    "student_report.exported",
    since,
  );
  expect(new Set(entries.map((e) => e.branch_id))).toEqual(
    new Set(user.branchIds),
  );
  for (const e of entries)
    expect(e.data).toMatchObject({ month: "2026-01", toMonth: month });
});

for (const [role, own] of [
  ["sales", B2],
  ["branch_manager", B1],
] as const) {
  test(`AC4: ${role} sees counts and lists of their own branch only; another branch is refused`, async ({
    page,
    baseURL,
  }, info) => {
    test.setTimeout(120_000);
    const { b1, b2, month } = await makeFixtures(info);
    const mine = own.id === B1.id ? b1 : b2;
    const theirs = own.id === B1.id ? b2 : b1;
    const ownBranchIds = seedUser(A, role).branchIds;
    expect(ownBranchIds).toEqual([own.id]);
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(
      url(baseURL, "/staff/reports/students", `?from=${month}&to=${month}`),
    );
    await expect(
      page.getByRole("heading", { level: 1, name: "Học viên theo tháng" }),
    ).toBeVisible();
    // One branch: no branch filter. The counts are at least the fixture's own, and the lists hold only own-branch students.
    await expect(page.locator("#student-report-branch")).toHaveCount(0);
    expect(
      digits(await page.getByTestId("student-report-total-new").textContent()),
    ).toBeGreaterThanOrEqual(2);
    // One branch: the charts are there, the branch comparison is not, and no amounts anywhere.
    await expect(
      page.getByTestId("student-report-chart-trend"),
    ).toBeVisible();
    await expect(
      page.getByTestId("student-report-chart-branches"),
    ).toHaveCount(0);
    await expect(
      page.locator('[data-testid^="student-report-bar-branch-"]'),
    ).toHaveCount(0);
    await expect(page.getByTestId("student-report-branches")).toHaveCount(0);
    await expect(page.locator("main")).not.toContainText(
      /₫|VND|Số tiền|Hoa hồng/,
    );
    await page.getByTestId("student-report-summary-link-new").click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Danh sách: Ghi danh mới" }),
    ).toBeVisible();
    await expect(seen(page, mine.names.new)).toHaveCount(1);
    await expect(seen(page, theirs.names.new)).toHaveCount(0);
    await noOverflow(page);
    await page.goBack();
    await page.getByTestId("student-report-bar-reason-price").click();
    await expect(seen(page, mine.names.left)).toHaveCount(1);
    await expect(seen(page, theirs.names.left)).toHaveCount(0);

    // Another branch named in the URL: refused on the page, the list and the export.
    const otherBranch = own.id === B1.id ? B2 : B1;
    await page.goto(
      url(
        baseURL,
        "/staff/reports/students",
        `?branch=${otherBranch.id}&from=${month}&to=${month}`,
      ),
    );
    await expect(page.getByText(FORBIDDEN_TEXT)).toBeVisible();
    await page.goto(
      url(
        baseURL,
        "/staff/reports/students/list",
        `?kind=new&branch=${otherBranch.id}&from=${month}&to=${month}`,
      ),
    );
    await expect(page.getByText(FORBIDDEN_TEXT)).toBeVisible();
    await expect(seen(page, theirs.names.new)).toHaveCount(0);
    const refused = await api(
      page,
      baseURL,
      `/api/reports/students/export?branch=${otherBranch.id}&from=${month}&to=${month}`,
    );
    expect(refused.status()).toBe(403);
    // Their own branch downloads, and the file holds nobody of the other branch.
    const ok = await api(
      page,
      baseURL,
      `/api/reports/students/export?from=${month}&to=${month}`,
    );
    expect(ok.status()).toBe(200);
    const text = strFromU8(
      unzipSync(new Uint8Array(await ok.body()))["xl/sharedStrings.xml"],
    );
    expect(text).toContain(mine.names.new);
    expect(text).not.toContain(theirs.names.new);
    expect(text).not.toContain(theirs.names.left);
  });
}

for (const role of ["hr", "teacher"] as const) {
  test(`AC4: ${role} gets 403 on the report, the list and the export`, async ({
    page,
    baseURL,
  }, info) => {
    test.skip(!isDesktop(info), "permission checks run once (desktop project)");
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(url(baseURL, "/staff/reports/students"));
    await expect(page.getByText(FORBIDDEN_TEXT)).toBeVisible();
    await expect(page.getByTestId("student-report-totals")).toHaveCount(0);
    await page.goto(url(baseURL, "/staff/reports/students/list", "?kind=new"));
    await expect(page.getByText(FORBIDDEN_TEXT)).toBeVisible();
    await expect(page.getByTestId("student-report-list-row")).toHaveCount(0);
    const res = await api(page, baseURL, "/api/reports/students/export");
    expect(res.status()).toBe(403);
    expect(res.headers()["content-type"] ?? "").not.toContain("spreadsheet");
  });
}

test("the owner's branch filter limits the summary to one branch; a malformed list filter shows a problem", async ({
  page,
  baseURL,
}, info) => {
  test.setTimeout(120_000);
  const { b1, month } = await makeFixtures(info);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(
    url(
      baseURL,
      "/staff/reports/students",
      `?branch=${B1.id}&from=${month}&to=${month}`,
    ),
  );
  await expect(page.locator("#student-report-branch")).toHaveValue(B1.id);
  // One branch picked: the branch comparison is hidden, the trend stays.
  await expect(
    page.getByTestId("student-report-chart-trend"),
  ).toBeVisible();
  await expect(
    page.getByTestId("student-report-chart-branches"),
  ).toHaveCount(0);
  await expect(
    page.locator('[data-testid^="student-report-bar-branch-"]'),
  ).toHaveCount(0);
  await page.getByTestId("student-report-summary-link-new").click();
  await expect(seen(page, b1.names.new)).toHaveCount(1);
  await page.goto(
    url(baseURL, "/staff/reports/students/list", "?kind=nonsense"),
  );
  await expect(page.getByTestId("student-report-list-problem")).toBeVisible();
  await noOverflow(page);
});

test("a drill-down load writes exactly one student_report.list_viewed entry per branch in scope (issue #314)", async ({ browser, baseURL }, info) => {
  const viewport = info.project.use.viewport ?? null;
  for (const [role, branches] of [
    ["owner", [B1.id, B2.id]],
    ["branch_manager", seedUser(A, "branch_manager").branchIds],
  ] as const) {
    const ua = auditMarker();
    const since = new Date(Date.now() - 2000);
    const { page, context } = await signInTagged(browser, baseURL, CENTER_A.label, role, ua, viewport);
    const entries = async () => (await auditEntriesTagged(A, "student_report.list_viewed", ua, since)).map((e) => e.entity_id).sort();
    try {
      await page.goto(url(baseURL, "/staff/reports/students/list", "?kind=new"));
      await expect(page.getByTestId("student-report-back")).toBeVisible();
      await page.waitForTimeout(700);
      expect(await entries()).toEqual([...branches].sort());
      await page.reload();
      await expect(page.getByTestId("student-report-back")).toBeVisible();
      await page.waitForTimeout(700);
      expect(await entries()).toEqual([...branches, ...branches].sort());
    } finally {
      await context.close();
    }
  }
});
