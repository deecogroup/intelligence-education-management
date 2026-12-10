import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  expect,
  test,
  type APIResponse,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  clearSettings,
  deletePortalFamilyFixture,
  deletePortalPaymentsFixture,
  insertPortalFamilyFixture,
  insertPortalPaymentsFixture,
  putSetting,
  receiptDownloadsOf,
  SEED,
  withStudentPaymentsSettingLock,
  type PortalFamilyFixture,
  type PortalPaymentsFixture,
} from "./db";
import {
  grantPortalConsentIfAsked,
  portalSignIn,
  unknownFakePhone,
} from "./portal";
import { randomTestIp } from "./sign-in";

// Issue #132: a parent opens Học phí and sees, per enrolment, the agreed price, what was paid,
// the balance, the status with the overdue amount and days, the next due date and the instalments,
// then the payments with a receipt download; the PDF downloads (same layout as staff, no
// "recorded by" line) and a `receipt.downloaded` entry is written; another family's child and
// receipt, a voided payment's receipt and a student account hidden by the center setting
// (defaults row 31) are 404 and the navigation entry is gone. Fake data only.

const NOT_FOUND = "Không tìm thấy trang";
const SETTING = "portal.students_see_payments";
const B1 = SEED.A.branches[0].id;
const COURSE = SEED.A.records.courses.find((c) => c.branchIds.includes(B1))!;

async function expectNoHorizontalScroll(page: Page) {
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(page.viewportSize()!.width);
}
async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({
    path: `${dir}/${info.project.name}-${name}.png`,
    fullPage: true,
  });
}
const url = (baseURL: string | undefined, p: string) =>
  centerUrl(baseURL, CENTER_A.label, p);
/** GET with the signed-in session: Node cannot resolve *.localhost, so go to the server with the center's Host header. */
async function api(
  page: Page,
  baseURL: string | undefined,
  path: string,
): Promise<APIResponse> {
  const cookie = (await page.context().cookies())
    .map((c) => `${c.name}=${c.value}`)
    .join("; ");
  return page.request.get(new URL(path, baseURL).toString(), {
    headers: { host: new URL(centerUrl(baseURL, CENTER_A.label)).host, cookie },
    maxRedirects: 0,
  });
}
const pdfText = (bytes: Buffer): string | null => {
  const dir = mkdtempSync(path.join(tmpdir(), "portal-receipt-"));
  try {
    const file = path.join(dir, "r.pdf");
    writeFileSync(file, bytes);
    return execFileSync("pdftotext", ["-layout", file, "-"], {
      encoding: "utf8",
    }).normalize("NFC");
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};

let fixture: PortalFamilyFixture | undefined;
let money: PortalPaymentsFixture | undefined;

test.beforeEach(async ({ page }, info) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
  const tag = `PP${info.project.name === "phone" ? "P" : "D"}${Date.now() % 1_000_000}${Math.floor(Math.random() * 100)}`;
  fixture = await insertPortalFamilyFixture(SEED.A, {
    tag,
    branchId: B1,
    courseId: COURSE.id,
    teacherDisplayName: `Cô Mai ${tag}`,
    phones: [unknownFakePhone(), unknownFakePhone(), unknownFakePhone()],
  });
  money = await insertPortalPaymentsFixture(SEED.A, fixture);
});

test.afterEach(async () => {
  await deletePortalPaymentsFixture(SEED.A, fixture);
  await deletePortalFamilyFixture(SEED.A, fixture);
  fixture = undefined;
  money = undefined;
});

test("a parent sees figures, overdue, instalments and payments, and downloads a receipt that is audited", async ({
  page,
  baseURL,
}, info) => {
  const f = fixture!;
  const m = money!;
  const [first, second] = f.children;
  await portalSignIn(page, baseURL, CENTER_A.label, f.guardianPhone);
  await grantPortalConsentIfAsked(page);

  // The bottom navigation has "Học phí" as its fifth entry.
  await page.goto(url(baseURL, "/portal"));
  await page
    .locator('[data-shell="portal"] nav')
    .getByRole("link", { name: "Học phí" })
    .click();
  await expect(page).toHaveURL(/\/portal\/payments$/);

  await expect(
    page.getByRole("combobox", { name: "Đang xem học phí của" }),
  ).toHaveText(first.fullName);
  const card = page.locator(
    `[data-testid="portal-tuition"][data-enrolment-id="${m.overdue.enrolmentId}"]`,
  );
  await expect(card).toHaveAttribute("data-status", "overdue");
  await expect(card.getByTestId("portal-tuition-agreed")).toHaveText(
    "3.000.000 ₫",
  );
  await expect(card.getByTestId("portal-tuition-paid")).toHaveText("400.000 ₫");
  await expect(card.getByTestId("portal-tuition-balance")).toHaveText(
    "2.600.000 ₫",
  );
  await expect(card.getByTestId("portal-tuition-status")).toHaveText("Quá hạn");
  await expect(card.getByTestId("portal-tuition-overdue")).toContainText(
    "Quá hạn 600.000 ₫",
  );
  await expect(card.getByTestId("portal-tuition-overdue")).toContainText(
    "30 ngày",
  );
  await expect(card.getByTestId("portal-tuition-next-due")).toContainText(
    "600.000 ₫ trước",
  );
  await expect(card.getByTestId("portal-instalment")).toHaveCount(2);
  await expect(card.getByTestId("portal-instalment").nth(0)).toContainText(
    "Đóng một phần",
  );
  await expect(card.getByTestId("portal-instalment").nth(1)).toContainText(
    "Chưa đóng",
  );
  await expect(card.getByTestId("portal-instalment-due").nth(1)).toContainText(
    "Hạn ",
  );

  // The voided payment is not listed; the payment has its receipt number and a download link.
  const payments = page.getByTestId("portal-payment");
  await expect(payments).toHaveCount(1);
  await expect(payments.getByTestId("portal-payment-amount")).toHaveText(
    "400.000 ₫",
  );
  await expect(
    payments.getByTestId("portal-payment-receipt-number"),
  ).toContainText(m.overdue.receiptNumber);
  await expect(page.locator("main")).not.toContainText("Ghi nhầm");
  await expectNoHorizontalScroll(page);
  await shot(page, info, "payments-overdue");

  // AC2: the download is a PDF, audited as an anonymous portal download.
  const link = payments.getByTestId("portal-receipt-download");
  await expect(link).toHaveAttribute(
    "href",
    `/portal/payments/receipts/${m.overdue.receiptId}/pdf`,
  );
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    link.click(),
  ]);
  expect(download.suggestedFilename()).toBe(`${m.overdue.receiptNumber}.pdf`);
  const res = await api(
    page,
    baseURL,
    `/portal/payments/receipts/${m.overdue.receiptId}/pdf`,
  );
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toBe("application/pdf");
  expect(res.headers()["cache-control"]).toBe("private, no-store");
  const bytes = await res.body();
  expect(bytes.subarray(0, 5).toString()).toBe("%PDF-");
  if (process.env.SHOTS_DIR && info.project.name === "phone") {
    mkdirSync(process.env.SHOTS_DIR, { recursive: true });
    writeFileSync(`${process.env.SHOTS_DIR}/receipt.pdf`, bytes);
  }
  const text = pdfText(bytes);
  if (text) {
    expect(text).toContain(m.overdue.receiptNumber);
    expect(text).not.toContain("Người ghi nhận");
  }
  const entries = await receiptDownloadsOf(SEED.A, m.overdue.receiptId);
  expect(entries).toHaveLength(2);
  expect(entries[0]).toMatchObject({ actor_type: "anonymous", branch_id: B1 });
  expect(entries[0].data).toMatchObject({
    paymentId: m.overdue.paymentId,
    enrolmentId: m.overdue.enrolmentId,
    voided: false,
    source: "portal",
  });
  expect(entries[0].data.portalAccountId).toEqual(
    expect.stringMatching(/^[0-9a-f-]{36}$/),
  );

  // The second child: paid in full, no overdue, nothing next due.
  await page.goto(url(baseURL, `/portal/payments?child=${second.id}`));
  await expect(
    page.getByRole("combobox", { name: "Đang xem học phí của" }),
  ).toHaveText(second.fullName);
  const paid = page.getByTestId("portal-tuition");
  await expect(paid).toHaveAttribute("data-status", "paid");
  await expect(paid.getByTestId("portal-tuition-status")).toHaveText(
    "Đã đóng đủ",
  );
  await expect(paid.getByTestId("portal-tuition-balance")).toHaveText("0 ₫");
  await expect(paid.getByTestId("portal-tuition-overdue")).toHaveCount(0);
  await expect(paid.getByTestId("portal-tuition-next-due")).toHaveCount(0);
  await expectNoHorizontalScroll(page);
  await shot(page, info, "payments-paid");
});

test("an enrolment without a price shows the no-price card and no payments", async ({
  page,
  baseURL,
}, info) => {
  const f = fixture!;
  await portalSignIn(page, baseURL, CENTER_A.label, f.emptyGuardianPhone);
  await grantPortalConsentIfAsked(page);
  await page.goto(url(baseURL, "/portal/payments"));
  await expect(page.getByTestId("portal-payments-title")).toContainText(
    f.emptyChild.fullName,
  );
  // The fixture enrols this child without a price: the card says so, no figures, no payments.
  await expect(page.getByTestId("portal-tuition-status")).toHaveText(
    "Chưa có học phí áp dụng",
  );
  await expect(page.getByTestId("portal-tuition-agreed")).toHaveCount(0);
  await expect(page.getByText("Chưa có khoản thanh toán nào.")).toBeVisible();
  await expectNoHorizontalScroll(page);
  await shot(page, info, "payments-no-price");
});

test("another family's child, receipt, a voided payment's receipt and a malformed id are 404", async ({
  page,
  baseURL,
}, info) => {
  const f = fixture!;
  const m = money!;
  await portalSignIn(page, baseURL, CENTER_A.label, f.emptyGuardianPhone);
  await grantPortalConsentIfAsked(page);
  await page.goto(url(baseURL, `/portal/payments?child=${f.children[0].id}`));
  await expect(
    page.getByRole("heading", { level: 1, name: NOT_FOUND }),
  ).toBeVisible();
  await expectNoHorizontalScroll(page);
  await shot(page, info, "payments-404");
  for (const id of [
    m.overdue.receiptId,
    m.paid.receiptId,
    "khong-phai-ma",
    "00000000-0000-4000-8000-000000000000",
  ]) {
    const res = await api(page, baseURL, `/portal/payments/receipts/${id}/pdf`);
    expect(res.status(), id).toBe(404);
    expect(res.headers()["cache-control"]).toBe("private, no-store");
  }
  expect(await receiptDownloadsOf(SEED.A, m.overdue.receiptId)).toHaveLength(0);

  // The owning parent: the voided payment's receipt is 404 too, and wrote no entry.
  await page.context().clearCookies();
  await portalSignIn(page, baseURL, CENTER_A.label, f.guardianPhone);
  await grantPortalConsentIfAsked(page);
  const voided = await api(
    page,
    baseURL,
    `/portal/payments/receipts/${m.overdue.voidedReceiptId}/pdf`,
  );
  expect(voided.status()).toBe(404);
  expect(
    await receiptDownloadsOf(SEED.A, m.overdue.voidedReceiptId),
  ).toHaveLength(0);
});

test("a student account sees its own page and the navigation entry while the center shows payments to students", async ({
  page,
  baseURL,
}) => {
  const f = fixture!;
  await withStudentPaymentsSettingLock("shared", async () => {
    await portalSignIn(page, baseURL, CENTER_A.label, f.adult.phone);
    await grantPortalConsentIfAsked(page);
    await page.goto(url(baseURL, "/portal"));
    await expect(
      page
        .locator('[data-shell="portal"] nav')
        .getByRole("link", { name: "Học phí" }),
    ).toBeVisible();
    await page.goto(url(baseURL, "/portal/payments"));
    await expect(page.getByTestId("portal-payments-title")).toHaveText(
      "Học phí của bạn",
    );
    await expect(page.getByRole("combobox")).toHaveCount(0);
    // Not another family's child.
    await page.goto(url(baseURL, `/portal/payments?child=${f.children[0].id}`));
    await expect(
      page.getByRole("heading", { level: 1, name: NOT_FOUND }),
    ).toBeVisible();
  });
});

test("a student account gets 404 and no navigation entry when the center hides payments from students", async ({
  page,
  baseURL,
}, info) => {
  const f = fixture!;
  await withStudentPaymentsSettingLock("exclusive", async () => {
    try {
      await portalSignIn(page, baseURL, CENTER_A.label, f.adult.phone);
      await grantPortalConsentIfAsked(page);
      await putSetting(SEED.A, SETTING, false);
      await page.goto(url(baseURL, "/portal/payments"));
      await expect(
        page.getByRole("heading", { level: 1, name: NOT_FOUND }),
      ).toBeVisible();
      await shot(page, info, "payments-hidden-404");
      await page.goto(url(baseURL, "/portal"));
      const nav = page.locator('[data-shell="portal"] nav');
      await expect(nav.getByRole("link", { name: "Trang chủ" })).toBeVisible();
      await expect(nav.getByRole("link", { name: "Học phí" })).toHaveCount(0);
      expect(
        (
          await api(
            page,
            baseURL,
            "/portal/payments/receipts/00000000-0000-4000-8000-000000000000/pdf",
          )
        ).status(),
      ).toBe(404);
    } finally {
      await clearSettings(SEED.A, [SETTING]);
    }
  });
});

test("a parent still sees payments and downloads receipts when students are hidden from them", async ({
  page,
  baseURL,
}) => {
  const f = fixture!;
  const m = money!;
  await withStudentPaymentsSettingLock("exclusive", async () => {
    try {
      await putSetting(SEED.A, SETTING, false);
      await portalSignIn(page, baseURL, CENTER_A.label, f.guardianPhone);
      await grantPortalConsentIfAsked(page);
      await page.goto(url(baseURL, "/portal/payments"));
      await expect(
        page.getByTestId("portal-tuition-agreed").first(),
      ).toHaveText("3.000.000 ₫");
      expect(
        (
          await api(
            page,
            baseURL,
            `/portal/payments/receipts/${m.overdue.receiptId}/pdf`,
          )
        ).status(),
      ).toBe(200);
    } finally {
      await clearSettings(SEED.A, [SETTING]);
    }
  });
});
