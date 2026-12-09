import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { strFromU8, unzipSync } from "fflate";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  auditEntriesOf,
  deleteStudentReportFixture,
  insertStudentReportFixture,
  SEED,
  seedUser,
  tenantToday,
  type StudentReportFixture,
} from "./db";
import { signIn } from "./sign-in";

// Reports > Students (issue #169) on the seeded fake center A, at 375 px and 1280 px.
// Fixtures (fake students, dated today in the center's calendar) at branch 1 and branch 2: one new
// enrolment, one returning student, one renewal and one leaver (reason Học phí) each. Parallel
// tests (phone, desktop, other specs) add to the same month, so figures are checked as "at least
// the fixture" and the lists by the fixture's own names. Each test removes its rows afterwards.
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
  // The headline: two branches' fixtures, so at least 2 new + 2 returning... (the renewal student's first enrolment is "new").
  const totals = page.getByTestId("student-report-totals");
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

  // Drill-down: new enrolments of the month list the new students (not the returning or the leaver).
  await totalLink(page, "enrolments", "new").click();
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

  // Renewals: the renewal students only.
  await totalLink(page, "enrolments", "renewal").click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Danh sách: Gia hạn" }),
  ).toBeVisible();
  for (const f of [b1, b2]) {
    await expect(seen(page, f.names.renewal)).toHaveCount(1);
    await expect(seen(page, f.names.new)).toHaveCount(0);
  }

  // Returning.
  await page.goBack();
  await totalLink(page, "enrolments", "returning").click();
  await expect(
    page.getByRole("heading", { level: 1, name: "Danh sách: Quay lại học" }),
  ).toBeVisible();
  for (const f of [b1, b2]) {
    await expect(seen(page, f.names.returning)).toHaveCount(1);
    await expect(seen(page, f.names.new)).toHaveCount(0);
  }

  // Leavers by reason: Học phí lists the fixture leavers, with the reason and "Chưa quay lại".
  await page.goBack();
  await totalLink(page, "leavers", "reason-price").click();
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
    // No amounts anywhere on the page.
    await expect(page.locator("main")).not.toContainText(
      /₫|VND|Số tiền|Hoa hồng/,
    );
    await totalLink(page, "enrolments", "new").click();
    await expect(
      page.getByRole("heading", { level: 1, name: "Danh sách: Ghi danh mới" }),
    ).toBeVisible();
    await expect(seen(page, mine.names.new)).toHaveCount(1);
    await expect(seen(page, theirs.names.new)).toHaveCount(0);
    await noOverflow(page);
    await page.goBack();
    await totalLink(page, "leavers", "reason-price").click();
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
  await totalLink(page, "enrolments", "new").click();
  await expect(seen(page, b1.names.new)).toHaveCount(1);
  await page.goto(
    url(baseURL, "/staff/reports/students/list", "?kind=nonsense"),
  );
  await expect(page.getByTestId("student-report-list-problem")).toBeVisible();
  await noOverflow(page);
});
