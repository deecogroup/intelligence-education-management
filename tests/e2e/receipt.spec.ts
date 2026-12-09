import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  auditEntriesOf,
  auditEntriesTagged,
  deletePaymentFixture,
  deniedEntriesTagged,
  insertScheduleFixture,
  newEntries,
  auditMarker,
  receiptOfEnrolment,
  recordPaymentFixture,
  SEED,
  seedUser,
  voidPaymentFixture,
  type ScheduleFixture,
} from "./db";
import { signIn, signInTagged } from "./sign-in";

// Receipt view, A5 print layout and PDF (issue #85) on the seeded fake center A, at 375 px and
// 1280 px (both projects run every test, AC7). Each test makes its own fake student, enrolment
// and payment (removed afterwards with receipts and audit entries).
// - AC2: center, branch, number, date, student, course, amount in figures and words, method,
//   recorded by, balance after payment.
// - AC3: print layout (app chrome hidden, A5 page) and the server-made PDF download.
// - AC4: a voided payment's receipt is marked "Đã hủy" and keeps its number.
// - AC5: HR and teachers get 403; another branch is a 404.
// - AC6: every PDF download writes `receipt.downloaded`.
const A = SEED.A;
const [B1, B2] = A.branches;
const courseAt = (branchId: string) => A.records.courses.find((c) => c.branchIds.includes(branchId) && c.feeVnd > 0)!;
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const vnd = (n: number) => new Intl.NumberFormat("vi-VN", { style: "currency", currency: "VND", maximumFractionDigits: 0 }).format(n);
const FORBIDDEN = "Bạn không có quyền xem trang này";

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}

async function noOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

const fixtures: ScheduleFixture[] = [];
test.afterAll(async () => {
  for (const f of fixtures.splice(0)) await deletePaymentFixture(A, f);
});

/** A fake student with a priced enrolment and one payment (and its receipt). */
async function paid(info: TestInfo, label: string, o: { branchId?: string; priceVnd?: number; amountVnd?: number; method?: "cash" | "bank_transfer" | "card" } = {}) {
  const branchId = o.branchId ?? B1.id;
  const tag = `${label}${isDesktop(info) ? "D" : "P"}${Date.now().toString(36)}`;
  const f = await insertScheduleFixture(A, {
    code: `E2E-RC-${tag}`.slice(0, 40),
    fullName: `Học Viên Phiếu Thu ${tag} (mẫu)`,
    branchId,
    courseId: courseAt(branchId).id,
    startDate: "2027-01-04",
    priceVnd: o.priceVnd ?? 6_000_000,
  });
  fixtures.push(f);
  const receipt = await recordPaymentFixture(A, f.enrolmentId, { amountVnd: o.amountVnd ?? 1_500_000, method: o.method });
  return { f, receipt, name: `Học Viên Phiếu Thu ${tag} (mẫu)` };
}

const receiptUrl = (baseURL: string | undefined, id: string) => centerUrl(baseURL, CENTER_A.label, `/staff/receipts/${id}`);

/** GET the PDF from inside the page (same origin, with the session cookie). */
async function fetchPdf(page: Page, id: string) {
  return page.evaluate(async (url) => {
    const r = await fetch(url);
    const bytes = new Uint8Array(await r.arrayBuffer());
    return {
      status: r.status,
      type: r.headers.get("content-type"),
      disposition: r.headers.get("content-disposition"),
      cache: r.headers.get("cache-control"),
      head: String.fromCharCode(...bytes.slice(0, 5)),
      size: bytes.length,
      text: r.headers.get("content-type")?.includes("json") ? new TextDecoder().decode(bytes) : "",
    };
  }, `/api/receipts/${id}/pdf`);
}

test("AC2: the receipt shows the center, branch, number, student, course, amount in figures and words, method, recorder and balance", async ({ page, baseURL }, info) => {
  const { f, receipt, name } = await paid(info, "V", { amountVnd: 1_500_000, method: "cash" });
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  const since = new Date(Date.now() - 1000);
  await page.goto(receiptUrl(baseURL, receipt.id));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(`Phiếu thu số ${receipt.number}`);
  const paper = page.getByTestId("receipt-paper");
  await expect(page.getByTestId("receipt-center")).toHaveText(A.name);
  await expect(paper).toContainText(B1.name);
  await expect(page.getByTestId("receipt-title")).toHaveText("Phiếu thu");
  await expect(page.getByTestId("receipt-number")).toHaveText(`Số phiếu thu: ${receipt.number}`);
  await expect(page.getByTestId("receipt-student")).toContainText(name);
  await expect(page.getByTestId("receipt-course")).toContainText(courseAt(B1.id).name);
  await expect(page.getByTestId("receipt-amount")).toHaveText(vnd(1_500_000));
  await expect(page.getByTestId("receipt-words")).toHaveText("Một triệu năm trăm nghìn đồng");
  await expect(page.getByTestId("receipt-method")).toContainText("Tiền mặt");
  await expect(page.getByTestId("receipt-recordedBy")).toContainText(seedUser(A, "owner").fullName);
  await expect(page.getByTestId("receipt-balance")).toContainText(`Còn phải đóng: ${vnd(4_500_000)}`);
  await expect(page.getByTestId("receipt-voided")).toHaveCount(0);
  // Opening the page shows tuition and the student's name, so it writes student.viewed.
  const viewed = (await auditEntriesOf(A, seedUser(A, "accountant").id, "student.viewed", since)).filter((e) => e.entity_id === f.studentId);
  expect(viewed.length).toBeGreaterThan(0);
  expect(viewed[0]).toMatchObject({ entity_type: "student", branch_id: B1.id, data: { tuitionShown: true } });
  await noOverflow(page);
  await shot(page, info, "receipt");
});

test("AC3: print shows only the receipt (app chrome hidden) on an A5 page", async ({ page, baseURL }, info) => {
  const { receipt } = await paid(info, "R");
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(receiptUrl(baseURL, receipt.id));
  await expect(page.getByTestId("receipt-print")).toBeVisible();
  await expect(page.getByTestId("receipt-download")).toBeVisible();
  // The print button calls window.print(): count the calls without opening a dialog.
  await page.evaluate(() => {
    (window as unknown as { __prints: number }).__prints = 0;
    window.print = () => void ((window as unknown as { __prints: number }).__prints += 1);
  });
  await page.getByTestId("receipt-print").click();
  expect(await page.evaluate(() => (window as unknown as { __prints: number }).__prints)).toBe(1);

  await page.emulateMedia({ media: "print" });
  await expect(page.getByTestId("receipt-paper")).toBeVisible();
  await expect(page.getByTestId("receipt-print")).toBeHidden();
  await expect(page.getByTestId("receipt-download")).toBeHidden();
  await expect(page.locator("header").first()).toBeHidden();
  await expect(page.getByTestId("staff-sidebar")).toBeHidden();
  await expect(page.getByRole("heading", { level: 1 })).toBeHidden();
  // The page asks for A5 paper.
  const pageRule = await page.evaluate(() =>
    [...document.styleSheets].flatMap((s) => [...s.cssRules]).map((r) => r.cssText).concat([...document.querySelectorAll("style")].map((s) => s.textContent ?? "")).join("\n"),
  );
  expect(pageRule).toMatch(/@page\s*\{[^}]*size:\s*A5/);
  await shot(page, info, "receipt-print");
  await page.emulateMedia({ media: "screen" });
});

test("AC3, AC6: the download is an attachment PDF, private and uncached, and writes receipt.downloaded", async ({ page, baseURL }, info) => {
  const { receipt } = await paid(info, "D");
  const accountant = seedUser(A, "accountant");
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(receiptUrl(baseURL, receipt.id));
  const since = new Date(Date.now() - 1000);
  // The button downloads a file.
  const [download] = await Promise.all([page.waitForEvent("download"), page.getByTestId("receipt-download").click()]);
  expect(download.suggestedFilename()).toBe(`${receipt.number}.pdf`);
  // The response itself.
  const pdf = await fetchPdf(page, receipt.id);
  expect(pdf).toMatchObject({ status: 200, type: "application/pdf", head: "%PDF-" });
  expect(pdf.disposition).toBe(`attachment; filename="${receipt.number}.pdf"`);
  expect(pdf.cache).toBe("private, no-store");
  expect(pdf.size).toBeGreaterThan(5_000);
  const entries = (await auditEntriesOf(A, accountant.id, "receipt.downloaded", since)).filter((e) => e.entity_id === receipt.id);
  expect(entries).toHaveLength(2);
  expect(entries[0]).toMatchObject({ entity_type: "receipt", branch_id: B1.id, data: { paymentId: receipt.paymentId, voided: false } });
});

test("AC4: a voided payment's receipt is marked Đã hủy, keeps its number, and so does its PDF", async ({ page, baseURL }, info) => {
  const { receipt } = await paid(info, "X");
  await voidPaymentFixture(A, receipt.paymentId, "Nhập nhầm số tiền");
  const since = new Date(Date.now() - 1000);
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(receiptUrl(baseURL, receipt.id));
  await expect(page.getByRole("heading", { level: 1 })).toContainText(receipt.number);
  const voided = page.getByTestId("receipt-voided");
  await expect(voided).toContainText("Đã hủy");
  await expect(voided).toContainText("Lý do: Nhập nhầm số tiền");
  await expect(page.getByTestId("receipt-number")).toHaveText(`Số phiếu thu: ${receipt.number}`);
  await noOverflow(page);
  await shot(page, info, "receipt-voided");
  const pdf = await fetchPdf(page, receipt.id);
  expect(pdf.status).toBe(200);
  const entries = (await auditEntriesOf(A, seedUser(A, "accountant").id, "receipt.downloaded", since)).filter((e) => e.entity_id === receipt.id);
  expect(entries).toHaveLength(1);
  expect(entries[0].data).toMatchObject({ voided: true });
});

test("AC1: after recording a payment the dialog links to its receipt", async ({ page, baseURL }, info) => {
  const tag = `L${isDesktop(info) ? "D" : "P"}${Date.now().toString(36)}`;
  const f = await insertScheduleFixture(A, {
    code: `E2E-RC-${tag}`.slice(0, 40),
    fullName: `Học Viên Phiếu Thu ${tag} (mẫu)`,
    branchId: B1.id,
    courseId: courseAt(B1.id).id,
    startDate: "2027-01-04",
    priceVnd: 3_000_000,
  });
  fixtures.push(f);
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${f.studentId}/enrolments/${f.enrolmentId}`));
  await page.getByTestId("enrolment-tuition").getByTestId("record-payment").click();
  const dialog = page.getByTestId("record-payment-dialog");
  await dialog.getByLabel("Số tiền (đồng)").fill("1000000");
  await dialog.getByLabel("Hình thức thanh toán").click();
  await page.getByRole("option", { name: "Tiền mặt" }).click();
  await dialog.getByRole("button", { name: "Ghi nhận", exact: true }).click();
  await expect(dialog.getByTestId("receipt-number")).toBeVisible();
  await dialog.getByTestId("receipt-link").click();
  const stored = await receiptOfEnrolment(A, f.enrolmentId);
  await expect(page).toHaveURL(receiptUrl(baseURL, stored.id));
  await expect(page.getByTestId("receipt-words")).toHaveText("Một triệu đồng");
});

test("AC5: HR and teachers get 403 on the page and the PDF; sales of another branch and bad ids get 404", async ({ browser, page, baseURL }, info) => {
  test.skip(!isDesktop(info), "permission checks run once (desktop project)");
  const { receipt } = await paid(info, "P");
  const since = new Date(Date.now() - 1000);

  for (const role of ["hr", "teacher"]) {
    const ua = auditMarker();
    const context = await browser.newContext({ userAgent: ua });
    try {
      const p = await context.newPage();
      const user = seedUser(A, role);
      const before = await deniedEntriesTagged(A, user.id, ua);
      await signIn(p, baseURL, CENTER_A.label, role);
      await p.goto(receiptUrl(baseURL, receipt.id));
      await expect(p.getByText(FORBIDDEN)).toBeVisible();
      await expect(p.getByText(receipt.number)).toHaveCount(0);
      await expect(p.getByTestId("receipt-download")).toHaveCount(0);
      const pdf = await fetchPdf(p, receipt.id);
      expect(pdf.status).toBe(403);
      expect(JSON.parse(pdf.text)).toEqual({ error: { code: "auth.forbidden" } });
      // One permission.denied entry for the page, one for the PDF.
      expect(newEntries(before, await deniedEntriesTagged(A, user.id, ua))).toHaveLength(2);
      expect(await auditEntriesOf(A, user.id, "receipt.downloaded", since)).toEqual([]);
    } finally {
      await context.close();
    }
  }

  // Sales of center A work at branch 2 only: the branch-1 receipt does not exist for them.
  await page.context().clearCookies();
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(receiptUrl(baseURL, receipt.id));
  await expect(page.getByText("Không tìm thấy trang")).toBeVisible();
  await expect(page.getByText(receipt.number)).toHaveCount(0);
  const hidden = await fetchPdf(page, receipt.id);
  expect(hidden.status).toBe(404);
  expect(JSON.parse(hidden.text)).toEqual({ error: { code: "not_found" } });
  // A malformed id and an unknown id are 404 too.
  for (const id of ["khong-phai-uuid", "00000000-0000-4000-8000-000000000000"]) {
    await page.goto(receiptUrl(baseURL, id));
    await expect(page.getByText("Không tìm thấy trang")).toBeVisible();
    expect((await fetchPdf(page, id)).status).toBe(404);
  }
  expect(await auditEntriesOf(A, seedUser(A, "sales").id, "receipt.downloaded", since)).toEqual([]);

  // Sales read receipts of their own branch.
  const own = await paid(info, "Q", { branchId: B2.id });
  await page.goto(receiptUrl(baseURL, own.receipt.id));
  await expect(page.getByTestId("receipt-number")).toHaveText(`Số phiếu thu: ${own.receipt.number}`);
});

test("opening a receipt writes exactly one student.viewed entry per load (issue #314)", async ({ browser, baseURL }, info) => {
  const { f, receipt } = await paid(info, "W");
  const ua = auditMarker();
  const since = new Date(Date.now() - 2000);
  const { page, context } = await signInTagged(browser, baseURL, CENTER_A.label, "accountant", ua, info.project.use.viewport ?? null);
  const count = async () => (await auditEntriesTagged(A, "student.viewed", ua, since)).filter((e) => e.entity_id === f.studentId).length;
  try {
    await page.goto(receiptUrl(baseURL, receipt.id));
    await expect(page.getByTestId("receipt-paper")).toBeVisible();
    await page.waitForTimeout(700);
    expect(await count()).toBe(1);
    await page.reload();
    await expect(page.getByTestId("receipt-paper")).toBeVisible();
    await page.waitForTimeout(700);
    expect(await count()).toBe(2);
  } finally {
    await context.close();
  }
});

test("recording a payment refreshes the enrolment page without a new student.viewed entry (issue #314)", async ({ browser, baseURL }, info) => {
  const tag = `V${isDesktop(info) ? "D" : "P"}${Date.now().toString(36)}`;
  const f = await insertScheduleFixture(A, {
    code: `E2E-RC-${tag}`.slice(0, 40),
    fullName: `Học Viên Phiếu Thu ${tag} (mẫu)`,
    branchId: B1.id,
    courseId: courseAt(B1.id).id,
    startDate: "2027-01-04",
    priceVnd: 3_000_000,
  });
  fixtures.push(f);
  const ua = auditMarker();
  const since = new Date(Date.now() - 2000);
  const { page, context } = await signInTagged(browser, baseURL, CENTER_A.label, "accountant", ua, info.project.use.viewport ?? null);
  const count = async () => (await auditEntriesTagged(A, "student.viewed", ua, since)).filter((e) => e.entity_id === f.studentId).length;
  try {
    await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${f.studentId}/enrolments/${f.enrolmentId}`));
    await expect(page.getByTestId("enrolment-tuition")).toBeVisible();
    await page.waitForTimeout(700);
    expect(await count()).toBe(1);
    await page.getByTestId("enrolment-tuition").getByTestId("record-payment").click();
    const dialog = page.getByTestId("record-payment-dialog");
    await dialog.getByLabel("Số tiền (đồng)").fill("1000000");
    await dialog.getByLabel("Hình thức thanh toán").click();
    await page.getByRole("option", { name: "Tiền mặt" }).click();
    await dialog.getByRole("button", { name: "Ghi nhận", exact: true }).click();
    await expect(dialog.getByTestId("receipt-number")).toBeVisible();
    await page.waitForTimeout(1000);
    expect(await count()).toBe(1);
  } finally {
    await context.close();
  }
});
