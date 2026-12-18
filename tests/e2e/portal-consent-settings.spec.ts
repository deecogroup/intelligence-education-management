import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  deleteConsent175Of,
  deletePortalFamilyFixture,
  insertAdultConsents,
  insertPortalFamilyFixture,
  SEED,
  type PortalFamilyFixture,
} from "./db";
import { PORTAL_COOKIE, grantPortalConsentIfAsked, portalSignIn, unknownFakePhone } from "./portal";
import { randomTestIp } from "./sign-in";

// Issue #175: Portal > Thêm > Cài đặt đồng ý (FEATURE_CONSENT_WITHDRAWAL=on in playwright.config.ts;
// the flag-off paths are unit tests next to the page: settings/consent/flag-off.test.ts). Each test
// makes its own family (fixture of #44) so seeded data is never touched. SHOTS_DIR saves
// screenshots of the real screens.

const B1 = SEED.A.branches[0].id;
const COURSE = SEED.A.records.courses.find((c) => c.branchIds.includes(B1))!;
const PATH = "/portal/settings/consent";
const url = (baseURL: string | undefined, p: string) => centerUrl(baseURL, CENTER_A.label, p);

let f: PortalFamilyFixture | undefined;

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${info.project.name === "phone" ? 375 : 1280}.png`, fullPage: true });
}
async function noHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
}

test.beforeEach(async ({ page }, info) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
  const tag = `CS${info.project.name === "phone" ? "P" : "D"}${Date.now() % 1_000_000}${Math.floor(Math.random() * 100)}`;
  f = await insertPortalFamilyFixture(SEED.A, {
    tag,
    branchId: B1,
    courseId: COURSE.id,
    teacherDisplayName: `Cô Mai ${tag}`,
    phones: [unknownFakePhone(), unknownFakePhone(), unknownFakePhone()],
  });
});
test.afterEach(async () => {
  if (!f) return;
  await deleteConsent175Of(SEED.A, f.studentIds);
  await deletePortalFamilyFixture(SEED.A, f);
  f = undefined;
});

const card = (page: Page, name: string) => page.getByTestId("consent-settings-child").filter({ hasText: name });

test("the Thêm menu has the entry and a parent withdraws and grants messages again, per child", async ({ page, baseURL }, info) => {
  await portalSignIn(page, baseURL, CENTER_A.label, f!.guardianPhone);
  await grantPortalConsentIfAsked(page);
  await page.goto(url(baseURL, "/portal/more"));
  await page.getByTestId("more-consent").click();
  await expect(page).toHaveURL(url(baseURL, PATH));
  await expect(page.getByRole("heading", { level: 1, name: "Cài đặt đồng ý" })).toBeVisible();
  await expect(page.getByTestId("consent-settings-child")).toHaveCount(2);
  await noHorizontalScroll(page);
  await shot(page, info, "portal-consent");

  const [a, b] = f!.children;
  const withdraw = page.getByRole("button", { name: `Rút lại đồng ý: Nhận tin nhắn, Học viên ${a.fullName}` });
  await expect(card(page, a.fullName).getByTestId("consent-chip-messages")).toHaveText("Đã đồng ý");
  await expect(card(page, a.fullName).getByTestId("consent-date-messages")).toContainText(/Đồng ý ngày \d\d\/\d\d\/\d{4}/);
  await withdraw.click();
  await expect(card(page, a.fullName).getByTestId("consent-chip-messages")).toHaveText("Đã rút lại");
  await expect(card(page, a.fullName).getByTestId("consent-date-messages")).toContainText("Rút lại ngày");
  await expect(page.getByText("Đã lưu. Trung tâm sẽ không gửi tin nhắn nữa.")).toBeVisible();
  // The other child is untouched, and data use has no button.
  await expect(card(page, b.fullName).getByTestId("consent-chip-messages")).toHaveText("Đã đồng ý");
  await expect(card(page, a.fullName).getByTestId("consent-scope-data_use").getByRole("button")).toHaveCount(0);
  await shot(page, info, "portal-consent-messages-withdrawn");

  // The decision is kept after a reload; grant again.
  await page.reload();
  await expect(card(page, a.fullName).getByTestId("consent-chip-messages")).toHaveText("Đã rút lại");
  await page.getByRole("button", { name: `Đồng ý lại: Nhận tin nhắn, Học viên ${a.fullName}` }).click();
  await expect(card(page, a.fullName).getByTestId("consent-chip-messages")).toHaveText("Đã đồng ý");
});

test("withdrawing the portal asks first; keeping changes nothing; another child remains so no sign-out; grant again", async ({ page, baseURL }, info) => {
  await portalSignIn(page, baseURL, CENTER_A.label, f!.guardianPhone);
  await grantPortalConsentIfAsked(page);
  await page.goto(url(baseURL, PATH));
  const a = f!.children[0];
  const open = page.getByRole("button", { name: `Rút lại đồng ý: Cổng thông tin, Học viên ${a.fullName}` });

  await open.click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText(`Rút lại đồng ý dùng cổng thông tin cho học viên ${a.fullName}?`);
  await expect(page.getByTestId("consent-last-warning")).toHaveCount(0);
  await shot(page, info, "portal-consent-confirm");
  await dialog.getByRole("button", { name: "Giữ nguyên" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(card(page, a.fullName).getByTestId("consent-chip-portal")).toHaveText("Đã đồng ý");

  await open.click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Rút lại đồng ý" }).click();
  await expect(card(page, a.fullName).getByTestId("consent-chip-portal")).toHaveText("Đã rút lại");
  await expect(card(page, a.fullName).getByTestId("consent-notice")).toContainText("Cổng thông tin đang ẩn thông tin của học viên này");
  await expect(page.getByText(`Đã rút lại đồng ý dùng cổng thông tin cho học viên ${a.fullName}.`)).toBeVisible();
  await expect(page).toHaveURL(url(baseURL, PATH));
  await noHorizontalScroll(page);
  await shot(page, info, "portal-consent-after");

  await page.getByRole("button", { name: `Đồng ý lại: Cổng thông tin, Học viên ${a.fullName}` }).click();
  await expect(card(page, a.fullName).getByTestId("consent-chip-portal")).toHaveText("Đã đồng ý");
  await expect(card(page, a.fullName).getByTestId("consent-notice")).toHaveCount(0);
});

test("withdrawing the portal for the last child warns and signs the parent out", async ({ page, baseURL }, info) => {
  await portalSignIn(page, baseURL, CENTER_A.label, f!.emptyGuardianPhone);
  await grantPortalConsentIfAsked(page);
  await page.goto(url(baseURL, PATH));
  await expect(page.getByTestId("consent-settings-child")).toHaveCount(1);
  await page.getByRole("button", { name: `Rút lại đồng ý: Cổng thông tin, Học viên ${f!.emptyChild.fullName}` }).click();
  await expect(page.getByTestId("consent-last-warning")).toContainText("Phụ huynh sẽ bị đăng xuất");
  await shot(page, info, "portal-consent-confirm-last");
  await page.getByRole("alertdialog").getByRole("button", { name: "Rút lại đồng ý" }).click();

  await expect(page).toHaveURL(/\/portal\/sign-in/);
  await expect(page.getByTestId("portal-sign-in-notice")).toContainText("vui lòng liên hệ trung tâm");
  expect((await page.context().cookies()).some((c) => c.name === PORTAL_COOKIE)).toBe(false);
  await shot(page, info, "portal-signed-out");
});

test("an adult student sees and changes only their own decisions; withdrawing the portal signs them out", async ({ page, baseURL }, info) => {
  await insertAdultConsents(SEED.A, f!.adult.id);
  await portalSignIn(page, baseURL, CENTER_A.label, f!.adult.phone);
  await page.goto(url(baseURL, PATH));
  await expect(page.getByTestId("consent-adult-you")).toContainText("Bạn đã đủ 18 tuổi");
  await expect(page.getByTestId("consent-settings-child")).toHaveCount(1);
  await expect(page.getByRole("heading", { level: 2, name: "Bạn" })).toBeVisible();
  await noHorizontalScroll(page);
  await shot(page, info, "portal-consent-student");

  await page.getByRole("button", { name: "Rút lại đồng ý: Nhận tin nhắn, Bạn" }).click();
  await expect(page.getByTestId("consent-chip-messages")).toHaveText("Đã rút lại");
  await page.getByRole("button", { name: "Đồng ý lại: Nhận tin nhắn, Bạn" }).click();
  await expect(page.getByTestId("consent-chip-messages")).toHaveText("Đã đồng ý");

  await page.getByRole("button", { name: "Rút lại đồng ý: Cổng thông tin, Bạn" }).click();
  await expect(page.getByRole("alertdialog")).toContainText("Phụ huynh của bạn cũng không xem được");
  await expect(page.getByTestId("consent-last-warning")).toContainText("Bạn sẽ bị đăng xuất");
  await shot(page, info, "portal-consent-confirm-student");
  await page.getByRole("alertdialog").getByRole("button", { name: "Rút lại đồng ý" }).click();
  await expect(page).toHaveURL(/\/portal\/sign-in/);
  await expect(page.getByTestId("portal-sign-in-notice")).toBeVisible();
});

test("a parent sees an adult child read only", async ({ page, baseURL }, info) => {
  const parentPhone = unknownFakePhone();
  await insertAdultConsents(SEED.A, f!.adult.id, parentPhone);
  await portalSignIn(page, baseURL, CENTER_A.label, parentPhone);
  await grantPortalConsentIfAsked(page);
  await page.goto(url(baseURL, PATH));
  const c = card(page, f!.adult.fullName);
  await expect(c).toBeVisible();
  await expect(c).toContainText("Từ 18 tuổi");
  await expect(c.getByTestId("consent-notice")).toContainText("chỉ học viên tự thay đổi được");
  await expect(c.getByRole("button")).toHaveCount(0);
  await noHorizontalScroll(page);
  await shot(page, info, "portal-consent-adult-child");
});

test("an adult student with no consent rows sees Chưa quyết định, can decline messages and withdraw the portal directly", async ({ page, baseURL }, info) => {
  // No insertAdultConsents: the student has never decided anything.
  await portalSignIn(page, baseURL, CENTER_A.label, f!.adult.phone);
  await page.goto(url(baseURL, PATH));
  await expect(page.getByTestId("consent-settings-child")).toHaveCount(1);
  await expect(page.getByTestId("consent-chip-messages")).toHaveText("Chưa quyết định");
  await expect(page.getByTestId("consent-chip-portal")).toHaveText("Chưa quyết định");
  // Messages: both choices, never "Đồng ý lại".
  await expect(page.getByRole("button", { name: "Đồng ý: Nhận tin nhắn, Bạn", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Không đồng ý: Nhận tin nhắn, Bạn" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Đồng ý lại/ })).toHaveCount(0);
  await noHorizontalScroll(page);
  await shot(page, info, "portal-consent-undecided");

  await page.getByRole("button", { name: "Không đồng ý: Nhận tin nhắn, Bạn" }).click();
  await expect(page.getByTestId("consent-chip-messages")).toHaveText("Đã rút lại");
  await expect(page.getByRole("button", { name: "Đồng ý lại: Nhận tin nhắn, Bạn" })).toBeVisible();

  // Portal: withdraw is offered although nothing was ever granted.
  await page.getByRole("button", { name: "Rút lại đồng ý: Cổng thông tin, Bạn" }).click();
  await expect(page.getByTestId("consent-last-warning")).toContainText("Bạn sẽ bị đăng xuất");
  await page.getByRole("alertdialog").getByRole("button", { name: "Rút lại đồng ý" }).click();
  await expect(page).toHaveURL(/\/portal\/sign-in/);
  await expect(page.getByTestId("portal-sign-in-notice")).toBeVisible();
});
