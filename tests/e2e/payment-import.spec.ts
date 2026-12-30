import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, CENTER_B, centerUrl } from "./center-url";
import {
  auditMarker,
  commissionJobsOf,
  deletePaymentFixture,
  deniedEntriesTagged,
  enrolmentIdStartingOn,
  importedPaymentsOf,
  insertScheduleFixture,
  newEntries,
  receiptCounterSlack,
  recordPaymentFixture,
  SEED,
  seedUser,
  voidPaymentFixture,
  type ScheduleFixture,
} from "./db";
import { signIn } from "./sign-in";

// Payment history import (#87), the wizard's fourth kind, on the seeded fake center A at 375 px
// and 1280 px (both projects run every test). Each test makes its own fake student and enrolment
// (removed afterwards with payments, receipts and audit entries).
// - AC1-3: mapping offers the payment fields; matched rows, an unmatched row, an unknown method
//   and a zero amount are told apart in the check; amounts read as VND integers.
// - AC4: the file's receipt number is kept as the external number; no receipt, no counter use.
// - AC5: all-or-nothing commit, undo of the whole import, refused once a payment is voided;
//   imported payments queue no commission accrual.
// - AC6: HR and teachers get 403 on the wizard and every job route; the accountant cannot choose
//   other kinds; other centers and other branches see 404.
const A = SEED.A;
const [B1, B2] = A.branches;
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const vnd = (n: number) => new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND", maximumFractionDigits: 0 }).format(n);
const course = A.records.courses.find((c) => c.branchIds.includes(B1.id) && c.feeVnd > 0)!;

async function noOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}

const fixtures: ScheduleFixture[] = [];
test.afterAll(async () => {
  for (const f of fixtures.splice(0)) await deletePaymentFixture(A, f);
});

type Fixture = ScheduleFixture & { code: string; tag: string };

async function fixture(info: TestInfo, label: string): Promise<Fixture> {
  const tag = `${label}${isDesktop(info) ? "D" : "P"}${Date.now().toString(36).toUpperCase()}`;
  const code = `E2E-PI-${tag}`.slice(0, 40);
  const f = await insertScheduleFixture(A, {
    code,
    fullName: `Học Viên Nhập Thanh Toán ${tag} (mẫu)`,
    branchId: B1.id,
    courseId: course.id,
    startDate: "2027-01-04",
    priceVnd: 6_000_000,
  });
  fixtures.push(f);
  return { ...f, code, tag };
}

const enrolmentPath = (f: { studentId: string; enrolmentId: string }) => `/staff/students/${f.studentId}/enrolments/${f.enrolmentId}`;

/** Two matched payments, one with an unknown method, an unmatched student and a zero amount. */
function paymentsCsv(f: Fixture) {
  const lines = [
    "Mã HV,Khóa học,Ngày bắt đầu,Ngày thanh toán,Số tiền,Hình thức,Số phiếu thu,Ghi chú",
    `${f.code},${course.name},04/01/2027,05/11/2026,2.000.000,Tiền mặt,PT-${f.tag}-1,Đợt 1 (mẫu)`,
    `${f.code},${course.name},04/01/2027,20/11/2026,"1.500.000 đ",Chuyển khoản,PT-${f.tag}-2,`,
    `${f.code},${course.name},04/01/2027,21/11/2026,500000,Ví Mẫu Pay,,`,
    `E2E-KHONG-CO-${f.tag},${course.name},04/01/2027,22/11/2026,1.000.000,Tiền mặt,,`,
    `${f.code},${course.name},04/01/2027,23/11/2026,0,Tiền mặt,,`,
  ];
  return { name: `thanh-toan-${f.tag}.csv`, mimeType: "text/csv", buffer: Buffer.from(lines.join("\n")) };
}

/** Wizard steps 1-3 for a payments file, as the signed-in role; ends on the check step. */
async function toCheck(page: Page, baseURL: string | undefined, file: { name: string; mimeType: string; buffer: Buffer }, mapped?: (page: Page) => Promise<void>) {
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import"));
  const step = page.getByRole("region", { name: "Bước 1: Tải file lên" });
  await step.getByLabel("Chi nhánh").click();
  await page.getByRole("option", { name: B1.name, exact: true }).click();
  await step.getByLabel("Loại dữ liệu").click();
  await page.getByRole("option", { name: "Lịch sử thanh toán (các khoản đã đóng)" }).click();
  await expect(page.getByText("Mỗi dòng trong file là một khoản thanh toán")).toBeVisible();
  await page.getByLabel("File Excel hoặc CSV").setInputFiles(file);
  await page.getByRole("button", { name: "Tải lên và xem trước" }).click();
  await expect(page.getByRole("heading", { name: "Bước 2: Ghép cột" })).toBeVisible();
  if (mapped) await mapped(page);
  await page.getByRole("button", { name: "Lưu và kiểm tra dữ liệu" }).click();
  await expect(page.getByRole("heading", { name: "Bước 3: Kiểm tra dữ liệu" })).toBeVisible();
}

async function skipRow(page: Page, row: number) {
  await page.getByRole("combobox", { name: `Xử lý dòng ${row}` }).click();
  await page.getByRole("option", { name: "Bỏ qua", exact: true }).click();
}

/** Checks the file, skips the two error rows, confirms; ends on the result step. Returns the file name. */
async function importFully(page: Page, baseURL: string | undefined, info: TestInfo, f: Fixture): Promise<string> {
  const file = paymentsCsv(f);
  await toCheck(page, baseURL, file, async (p) => {
    const col = (n: number) => p.locator(`[data-column="${n}"]`);
    await expect(col(0)).toHaveText("Mã học viên");
    await expect(col(1)).toHaveText("Khóa học (bắt buộc)");
    await expect(col(2)).toHaveText("Ngày bắt đầu khóa học (ghi danh)");
    await expect(col(3)).toHaveText("Ngày thanh toán (bắt buộc)");
    await expect(col(4)).toHaveText("Số tiền đã đóng (bắt buộc)");
    await expect(col(5)).toHaveText("Hình thức thanh toán");
    await expect(col(6)).toHaveText("Số phiếu thu trong file");
    await expect(col(7)).toHaveText("Ghi chú");
    await noOverflow(p);
    await shot(p, info, "payment-import-mapping");
  });

  // Matched rows are ready; the unknown method (row 4) is a warning; the unmatched student (row 5)
  // and the zero amount (row 6) are errors. Row 1 is the header.
  await expect(page.locator('[data-summary="paymentsToCreate"] dd')).toHaveText("3");
  await expect(page.locator('[data-summary="paymentsTotal"] dd')).toHaveText(vnd(4_000_000));
  await expect(page.locator('[data-summary="paymentsEnrolments"] dd')).toHaveText("1");
  await expect(page.locator('[data-summary="paymentsUnknownMethod"] dd')).toHaveText("1");
  await expect(page.locator('[data-summary="errors"] dd')).toHaveText("2");
  await expect(page.locator('[data-row="4"]')).toContainText("Cần xem lại");
  await expect(page.locator('[data-row="4"]')).toContainText("Chưa rõ hình thức thanh toán “Ví Mẫu Pay”, sẽ lưu là “Khác”.");
  await expect(page.locator('[data-row="5"]')).toContainText("Lỗi");
  await expect(page.locator('[data-row="5"]')).toContainText(`E2E-KHONG-CO-${f.tag}`);
  await expect(page.locator('[data-row="6"]')).toContainText("Lỗi");
  await expect(page.locator('[data-row="6"]')).toContainText("Số tiền đã đóng phải lớn hơn 0.");
  await page.getByRole("combobox", { name: "Hiển thị" }).click();
  await page.getByRole("option", { name: "Tất cả các dòng" }).click();
  for (const row of [2, 3]) await expect(page.locator(`[data-row="${row}"]`)).toContainText("Sẵn sàng");
  await noOverflow(page);
  await shot(page, info, "payment-import-check");

  const commit = page.getByRole("button", { name: "Nhập vào hệ thống" });
  await expect(commit).toBeDisabled();
  await skipRow(page, 5);
  await skipRow(page, 6);
  await expect(page.locator('[data-summary="errors"] dd')).toHaveText("0");
  await expect(page.locator('[data-summary="paymentsToCreate"] dd')).toHaveText("3");
  await commit.click();
  await expect(page.getByRole("heading", { name: "Bước 4: Xác nhận nhập" })).toBeVisible();
  await expect(page.locator("[data-confirm-counts]")).toContainText("3 khoản thanh toán cho 1 ghi danh");
  await expect(page.getByText("không có phiếu thu của hệ thống")).toBeVisible();
  await page.getByRole("button", { name: "Xác nhận nhập" }).click();
  await expect(page.getByRole("heading", { name: "Bước 5: Kết quả" })).toBeVisible();
  await expect(page.locator('[data-result="paymentsCreated"] dd')).toHaveText("3");
  await expect(page.locator('[data-result="skipped"] dd')).toHaveText("2");
  await noOverflow(page);
  await shot(page, info, "payment-import-result");
  return file.name;
}

for (const role of ["accountant", "owner"] as const) {
  test(`AC1-5: ${role} imports a payments file; the enrolment shows them with the import mark and no receipt`, async ({ page, baseURL }, info) => {
    const f = await fixture(info, role === "owner" ? "O" : "A");
    await signIn(page, baseURL, CENTER_A.label, role);
    const slackBefore = await receiptCounterSlack(A, B1.id);
    await importFully(page, baseURL, info, f);

    // Stored: three payments, ordered by date, no receipt, the file's numbers kept, unknown method = other.
    const stored = await importedPaymentsOf(A, f.enrolmentId);
    expect(stored.map((p) => [p.amount_vnd, p.method, p.external_receipt_number, p.receipts, p.voided])).toEqual([
      ["2000000", "cash", `PT-${f.tag}-1`, 0, false],
      ["1500000", "bank_transfer", `PT-${f.tag}-2`, 0, false],
      ["500000", "other", null, 0, false],
    ]);
    expect(stored.every((p) => p.import_job_id !== null)).toBe(true);
    // AC5: no commission accrual for imported payments.
    expect(await commissionJobsOf(A, f.enrolmentId)).toBe(0);

    // The enrolment page: payments with the marker and the file's receipt number, no receipt link; balance counts them.
    await page.goto(centerUrl(baseURL, CENTER_A.label, enrolmentPath(f)));
    const tuition = page.getByTestId("enrolment-tuition");
    await expect(tuition.getByTestId("tuition-paid")).toHaveText(vnd(4_000_000));
    await expect(tuition.getByTestId("tuition-balance")).toHaveText(vnd(2_000_000));
    await expect(tuition.getByTestId("tuition-status")).toHaveText("Đóng một phần");
    const items = page.getByTestId("payment-item");
    await expect(items).toHaveCount(3);
    await expect(page.getByTestId("payment-imported-mark")).toHaveCount(3);
    await expect(page.getByTestId("payment-imported-mark").first()).toHaveText("Nhập từ file");
    await expect(page.getByTestId("payment-receipt-link")).toHaveCount(0);
    await expect(page.getByTestId("payment-external-receipt")).toHaveText([
      `Số phiếu thu trong file: PT-${f.tag}-1`,
      `Số phiếu thu trong file: PT-${f.tag}-2`,
    ]);
    await expect(items.filter({ hasText: vnd(2_000_000) })).toContainText("Tiền mặt");
    await expect(items.filter({ hasText: "Khác · 21/11/2026" })).toContainText(vnd(500_000));
    await noOverflow(page);
    await shot(page, info, "payment-import-enrolment");

    // No receipt number was used: the branch's counter is not further ahead of its receipts than before the
    // import (three imported payments would have left it three ahead), also after a desk payment.
    expect(await receiptCounterSlack(A, B1.id)).toBeLessThanOrEqual(slackBefore);
    const desk = await recordPaymentFixture(A, f.enrolmentId, { amountVnd: 100_000, role: "accountant" });
    expect(desk.number).toMatch(/^CS1-\d{4}-\d{5,}$/);
    expect(await receiptCounterSlack(A, B1.id)).toBeLessThanOrEqual(slackBefore);
    // The student's own page lists the same payments.
    await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${f.studentId}`));
    await expect(page.getByTestId("payment-imported-mark").first()).toBeVisible();
    await noOverflow(page);
  });
}

test("AC5: undo of the whole payments import from the history; the balance returns", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "U");
  await signIn(page, baseURL, CENTER_A.label, "owner");
  const fileName = await importFully(page, baseURL, info, f);
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import"));
  const job = page.locator("[data-history-job]").filter({ hasText: fileName }).filter({ visible: true });
  await expect(job).toContainText("Thanh toán");
  await expect(job).toContainText("3 khoản thanh toán");
  await noOverflow(page);
  await job.getByRole("button", { name: `Hoàn tác lần nhập file ${fileName}` }).click();
  const dialog = page.getByRole("dialog", { name: "Hoàn tác lần nhập" });
  await expect(dialog.locator("[data-undo-ready]")).toContainText("Hệ thống sẽ xóa 3 khoản thanh toán do lần nhập này tạo ra");
  await noOverflow(page);
  await shot(page, info, "payment-import-undo");
  await dialog.getByRole("button", { name: "Hoàn tác lần nhập" }).click();
  await expect(dialog).toBeHidden();
  await expect(job).toContainText("Đã hoàn tác");
  expect(await importedPaymentsOf(A, f.enrolmentId)).toEqual([]);

  await page.goto(centerUrl(baseURL, CENTER_A.label, enrolmentPath(f)));
  await expect(page.getByTestId("enrolment-tuition").getByTestId("tuition-paid")).toHaveText(vnd(0));
  await expect(page.getByTestId("enrolment-tuition").getByTestId("tuition-balance")).toHaveText(vnd(6_000_000));
  await expect(page.getByTestId("payment-item")).toHaveCount(0);
});

test("AC5: undo is refused once an imported payment is voided (reason shown, nothing removed)", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "V");
  await signIn(page, baseURL, CENTER_A.label, "owner");
  const fileName = await importFully(page, baseURL, info, f);
  const [first] = await importedPaymentsOf(A, f.enrolmentId);
  await voidPaymentFixture(A, first.id, "Nhập nhầm (mẫu)");

  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import"));
  const job = page.locator("[data-history-job]").filter({ hasText: fileName }).filter({ visible: true });
  await job.getByRole("button", { name: `Hoàn tác lần nhập file ${fileName}` }).click();
  const dialog = page.getByRole("dialog", { name: "Hoàn tác lần nhập" });
  await expect(dialog).toContainText("Không thể hoàn tác");
  await expect(dialog).toContainText("khoản thanh toán đã bị hủy hoặc sửa");
  await expect(dialog.getByRole("button", { name: "Hoàn tác lần nhập" })).toHaveCount(0);
  await noOverflow(page);
  await shot(page, info, "payment-import-undo-blocked-voided");
  await dialog.getByRole("button", { name: "Đóng" }).first().click();
  await expect(job).toContainText("Đã nhập");
  expect((await importedPaymentsOf(A, f.enrolmentId)).length).toBe(3);
});

test("AC5: a desk payment recorded after the import does not block the undo and is kept with its receipt", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "W");
  await signIn(page, baseURL, CENTER_A.label, "owner");
  const fileName = await importFully(page, baseURL, info, f);
  const desk = await recordPaymentFixture(A, f.enrolmentId, { amountVnd: 100_000, role: "accountant" });

  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import"));
  const job = page.locator("[data-history-job]").filter({ hasText: fileName }).filter({ visible: true });
  await job.getByRole("button", { name: `Hoàn tác lần nhập file ${fileName}` }).click();
  const dialog = page.getByRole("dialog", { name: "Hoàn tác lần nhập" });
  await expect(dialog.locator("[data-undo-ready]")).toContainText("Hệ thống sẽ xóa 3 khoản thanh toán");
  await dialog.getByRole("button", { name: "Hoàn tác lần nhập" }).click();
  await expect(dialog).toBeHidden();
  await expect(job).toContainText("Đã hoàn tác");
  const left = await importedPaymentsOf(A, f.enrolmentId);
  expect(left.map((p) => [p.amount_vnd, p.import_job_id, p.receipts])).toEqual([["100000", null, 1]]);
  expect(desk.paymentId).toBe(left[0].id);
});

test("AC5: undoing an enrolments import is refused once its enrolment has a payment (reason shown at both widths)", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "R");
  const [y, m, d] = ["2027", "03", "01"];
  let importedEnrolmentId: string | undefined;
  try {
    await signIn(page, baseURL, CENTER_A.label, "owner");
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import"));
    const step = page.getByRole("region", { name: "Bước 1: Tải file lên" });
    await step.getByLabel("Chi nhánh").click();
    await page.getByRole("option", { name: B1.name, exact: true }).click();
    await step.getByLabel("Loại dữ liệu").click();
    await page.getByRole("option", { name: "Ghi danh (khóa học đang học và đã học)" }).click();
    const fileName = `ghi-danh-${f.tag}.csv`;
    const rows = ["Mã HV,Khóa học,Ngày bắt đầu,Học phí", `${f.code},${course.name},${d}/${m}/${y},"3.000.000"`];
    await page.getByLabel("File Excel hoặc CSV").setInputFiles({ name: fileName, mimeType: "text/csv", buffer: Buffer.from(rows.join("\n")) });
    await page.getByRole("button", { name: "Tải lên và xem trước" }).click();
    await page.getByRole("button", { name: "Lưu và kiểm tra dữ liệu" }).click();
    await expect(page.locator('[data-summary="enrolmentsToCreate"] dd')).toHaveText("1");
    await page.getByRole("button", { name: "Nhập vào hệ thống" }).click();
    await page.getByRole("button", { name: "Xác nhận nhập" }).click();
    await expect(page.locator('[data-result="enrolmentsCreated"] dd')).toHaveText("1");

    importedEnrolmentId = await enrolmentIdStartingOn(A, f.studentId, `${y}-${m}-${d}`);
    await recordPaymentFixture(A, importedEnrolmentId, { amountVnd: 100_000, role: "accountant" });

    await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import"));
    const job = page.locator("[data-history-job]").filter({ hasText: fileName }).filter({ visible: true });
    await job.getByRole("button", { name: `Hoàn tác lần nhập file ${fileName}` }).click();
    const dialog = page.getByRole("dialog", { name: "Hoàn tác lần nhập" });
    await expect(dialog).toContainText("Không thể hoàn tác");
    await expect(dialog).toContainText("ghi danh đã có khoản thanh toán");
    await noOverflow(page);
    await shot(page, info, "payment-import-undo-blocked-payment");
    await expect(dialog.getByRole("button", { name: "Hoàn tác lần nhập" })).toHaveCount(0);
  } finally {
    // The imported enrolment (with its payment) goes first; the fixture's own enrolment and student after.
    if (importedEnrolmentId) await deletePaymentFixture(A, { studentId: "00000000-0000-4000-8000-000000000000", enrolmentId: importedEnrolmentId, priceVnd: 0, startDate: `${y}-${m}-${d}` });
  }
});

test("AC6: the accountant sees the payments type only and the history of payment imports", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import"));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Nhập dữ liệu từ file");
  const step = page.getByRole("region", { name: "Bước 1: Tải file lên" });
  await step.getByLabel("Loại dữ liệu").click();
  await expect(page.getByRole("option")).toHaveText(["Lịch sử thanh toán (các khoản đã đóng)"]);
  await page.keyboard.press("Escape");
  // The history lists payment imports only (students, enrolments and syllabus imports are not theirs to see).
  const jobs = page.locator("[data-history-job]").filter({ visible: true });
  for (const text of await jobs.allInnerTexts()) expect(text).toContain("Thanh toán");
  await noOverflow(page);
});

// ---- API: roles, kinds, other centers, other branches ----

const paymentRows = "Mã HV,Khóa học,Ngày thanh toán,Số tiền\nE2E-KHONG-CO,Khóa Mẫu,05/11/2026,1.000.000\n";
const PAYMENT_MAPPING = ["studentCode", "courseName", "paidOn", "amountVnd"];

async function api(browser: import("@playwright/test").Browser, baseURL: string | undefined, role: string, center: string = CENTER_A.label) {
  const ua = auditMarker();
  const context = await browser.newContext({ userAgent: ua });
  await signIn(await context.newPage(), baseURL, center, role);
  const cookie = (await context.cookies()).map((c) => `${c.name}=${c.value}`).join("; ");
  // The Origin a page of the center sends: mutating routes refuse a request without one (#255).
  const url = new URL(centerUrl(baseURL, center));
  const headers = { host: url.host, cookie, "user-agent": ua, origin: url.origin };
  return { context, headers, ua, request: context.request };
}

type Api = Awaited<ReturnType<typeof api>>;

/** Uploads, maps and checks a payments job at `branchId` as `c` (a role allowed to). */
async function paymentsJob(c: Api, branchId: string): Promise<string> {
  const up = await c.request.post("/api/import/files", {
    headers: c.headers,
    multipart: { branchId, kind: "payments", file: { name: "tt.csv", mimeType: "text/csv", buffer: Buffer.from(paymentRows) } },
  });
  expect(up.status(), await up.text()).toBe(201);
  const { jobId } = (await up.json()) as { jobId: string };
  const map = await c.request.put(`/api/import/jobs/${jobId}/mapping`, { headers: { ...c.headers, "content-type": "application/json" }, data: { mapping: PAYMENT_MAPPING } });
  expect(map.status(), await map.text()).toBe(200);
  const check = await c.request.post(`/api/import/jobs/${jobId}/check`, { headers: c.headers });
  expect(check.status(), await check.text()).toBe(200);
  return jobId;
}

/** Every route of a job, as [label, call]. */
function jobCalls(c: Api, jobId: string) {
  const json = { ...c.headers, "content-type": "application/json" };
  const r = c.request;
  return [
    ["GET rows", () => r.get(`/api/import/jobs/${jobId}/rows?filter=all`, { headers: c.headers })],
    ["PUT rows/2", () => r.put(`/api/import/jobs/${jobId}/rows/2`, { headers: json, data: { action: "skip" } })],
    ["GET error-file", () => r.get(`/api/import/jobs/${jobId}/error-file`, { headers: c.headers })],
    ["GET result", () => r.get(`/api/import/jobs/${jobId}/result`, { headers: c.headers })],
    ["PUT mapping", () => r.put(`/api/import/jobs/${jobId}/mapping`, { headers: json, data: { mapping: PAYMENT_MAPPING } })],
    ["POST check", () => r.post(`/api/import/jobs/${jobId}/check`, { headers: c.headers })],
    ["POST commit", () => r.post(`/api/import/jobs/${jobId}/commit`, { headers: c.headers })],
    ["GET undo", () => r.get(`/api/import/jobs/${jobId}/undo`, { headers: c.headers })],
    ["POST undo", () => r.post(`/api/import/jobs/${jobId}/undo`, { headers: c.headers })],
  ] as const;
}

test("AC6: HR and teachers get 403 on the payments wizard page and upload; job routes answer teachers 403 (audited), HR 404", async ({ browser, baseURL }, info) => {
  test.skip(!isDesktop(info), "API checks run once (desktop project)");
  const accountant = await api(browser, baseURL, "accountant");
  const jobId = await paymentsJob(accountant, B1.id);
  // Positive control: the accountant reads the rows and the error file.
  const rows = await accountant.request.get(`/api/import/jobs/${jobId}/rows?filter=all`, { headers: accountant.headers });
  expect(rows.status()).toBe(200);
  expect((await accountant.request.get(`/api/import/jobs/${jobId}/error-file`, { headers: accountant.headers })).status()).toBe(200);

  for (const role of ["hr", "teacher"]) {
    const c = await api(browser, baseURL, role);
    const user = seedUser(A, role);
    const up = await c.request.post("/api/import/files", {
      headers: c.headers,
      multipart: { branchId: B1.id, kind: "payments", file: { name: "tt.csv", mimeType: "text/csv", buffer: Buffer.from(paymentRows) } },
    });
    expect(up.status(), `${role} upload`).toBe(403);
    expect(await up.json()).toEqual({ error: { code: "auth.forbidden" } });
    // HR imports teacher files (#177), so it passes the first gate; the database hides the payments job from it,
    // as it hides another center's (404, nothing to audit). ADR 0022 section 9.
    const hidden = role === "hr";
    for (const [label, run] of jobCalls(c, jobId)) {
      const before = await deniedEntriesTagged(A, user.id, c.ua);
      const res = await run();
      const body = await res.text();
      expect(res.status(), `${role} ${label}: ${body}`).toBe(hidden ? 404 : 403);
      expect(JSON.parse(body), `${role} ${label}`).toEqual({ error: { code: hidden ? "not_found" : "auth.forbidden" } });
      expect(body).not.toContain("E2E-KHONG-CO");
      expect(newEntries(before, await deniedEntriesTagged(A, user.id, c.ua)).length, `${role} ${label} audited`).toBe(hidden ? 0 : 1);
    }
    // The page itself shows the refusal, not the wizard.
    const p = await c.context.newPage();
    await p.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import"));
    // HR opens the wizard for teacher files only (#177): it offers no payments kind.
    if (role === "hr") {
      await expect(p.getByLabel("Loại dữ liệu")).toHaveText("Giáo viên");
    } else {
      await expect(p.getByText("Bạn không có quyền xem trang này")).toBeVisible();
      await expect(p.getByLabel("File Excel hoặc CSV")).toHaveCount(0);
    }
    await c.context.close();
  }
  await accountant.context.close();
});

test("AC6: the accountant cannot upload students, enrolments or syllabus files (403, audited)", async ({ browser, baseURL }, info) => {
  test.skip(!isDesktop(info), "API checks run once (desktop project)");
  const c = await api(browser, baseURL, "accountant");
  const user = seedUser(A, "accountant");
  const csv = { name: "a.csv", mimeType: "text/csv", buffer: Buffer.from("Họ tên,SĐT phụ huynh\nA,0100000001\n") };
  const kinds: Record<string, Record<string, string>> = {
    students: { kind: "students" },
    default: {},
    enrolments: { kind: "enrolments" },
    syllabus: { kind: "syllabus", courseId: course.id },
  };
  for (const [name, extra] of Object.entries(kinds)) {
    const before = await deniedEntriesTagged(A, user.id, c.ua);
    const res = await c.request.post("/api/import/files", { headers: c.headers, multipart: { branchId: B1.id, ...extra, file: csv } });
    expect(res.status(), `kind ${name}: ${await res.text()}`).toBe(403);
    expect(newEntries(before, await deniedEntriesTagged(A, user.id, c.ua)).length, `kind ${name} audited`).toBe(1);
  }
  // An accountant's students job made by someone else is also not theirs to work on.
  const owner = await api(browser, baseURL, "owner");
  const up = await owner.request.post("/api/import/files", { headers: owner.headers, multipart: { branchId: B1.id, file: csv } });
  const { jobId } = (await up.json()) as { jobId: string };
  for (const [label, run] of jobCalls(c, jobId)) {
    const res = await run();
    expect(res.status(), `accountant on a students job: ${label}`).toBe(403);
  }
  await owner.context.close();
  await c.context.close();
});

test("tenant and branch isolation for payments jobs: another center and another branch get 404, never the rows", async ({ browser, baseURL }, info) => {
  test.skip(!isDesktop(info), "API checks run once (desktop project)");
  const owner = await api(browser, baseURL, "owner");
  const inBranch1 = await paymentsJob(owner, B1.id);
  const inBranch2 = await paymentsJob(owner, B2.id);
  const other = await api(browser, baseURL, "owner", CENTER_B.label);
  const bm = await api(browser, baseURL, "branch_manager"); // branch 1 only
  const sales = await api(browser, baseURL, "sales"); // branch 2 only
  try {
    // Positive controls.
    for (const [c, id] of [[owner, inBranch1], [bm, inBranch1], [sales, inBranch2]] as const) {
      const res = await c.request.get(`/api/import/jobs/${id}/rows?filter=all`, { headers: c.headers });
      expect(res.status(), await res.text()).toBe(200);
    }
    const hidden: [string, Api, string][] = [
      ["center B owner on A's branch-1 job", other, inBranch1],
      ["center B owner on A's branch-2 job", other, inBranch2],
      ["branch-1 manager on the branch-2 job", bm, inBranch2],
      ["branch-2 sales on the branch-1 job", sales, inBranch1],
    ];
    for (const [label, c, id] of hidden) {
      for (const [call, run] of jobCalls(c, id)) {
        const res = await run();
        const text = await res.text();
        expect(res.status(), `${label}: ${call} -> ${text}`).toBe(404);
        expect(text).not.toContain("E2E-KHONG-CO");
        expect(text).not.toContain("Khóa Mẫu");
      }
    }
    // Replaying center A's session on center B's subdomain is not signed in.
    const replay = await owner.request.get(`/api/import/jobs/${inBranch1}/rows`, {
      headers: { host: other.headers.host, cookie: owner.headers.cookie, "user-agent": owner.ua },
    });
    expect(replay.status()).toBe(401);
    // A branch the user does not work in is refused by name (403) on upload.
    const up = await bm.request.post("/api/import/files", {
      headers: bm.headers,
      multipart: { branchId: B2.id, kind: "payments", file: { name: "tt.csv", mimeType: "text/csv", buffer: Buffer.from(paymentRows) } },
    });
    expect(up.status()).toBe(403);
  } finally {
    for (const c of [owner, other, bm, sales]) await c.context.close();
  }
});
