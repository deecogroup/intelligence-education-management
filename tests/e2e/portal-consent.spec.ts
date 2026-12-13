import { expect, test, type Page } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { PORTAL_COOKIE, readCodeFromOutbox, requestPortalCode, submitPortalCode } from "./portal";
import { randomTestIp, signIn } from "./sign-in";
import { uniqueFakePhone } from "./fake-phone";
import { isoToDmy } from "./date-fields";

// Issue #45: a parent confirms consent at first portal sign-in (FEATURE_PORTAL_CONSENT=on in
// playwright.config.ts). Each test makes its own family through the staff form with a fresh fake
// phone (0100 1-9xx xxx), so it starts with no consent and the seed stays as other specs expect.

const freshPhone = uniqueFakePhone;

async function newFamily(page: Page, baseURL: string | undefined): Promise<{ name: string; phone: string; profile: string }> {
  const name = `Học Viên Đồng Ý ${Date.now() % 100000} (Mẫu)`;
  const phone = freshPhone();
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/new"));
  await page.getByLabel("Họ tên học viên").fill(name);
  await page.getByLabel("Ngày sinh").fill(isoToDmy("2015-03-02"));
  await page.getByLabel("Số điện thoại phụ huynh").fill(phone);
  await page.getByLabel("Họ tên phụ huynh").fill("Phụ Huynh Cổng (Mẫu)");
  await page.getByRole("button", { name: "Lưu" }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  return { name, phone, profile: page.url() };
}

async function parentSignsIn(page: Page, baseURL: string | undefined, phone: string) {
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/portal/sign-in"));
  await requestPortalCode(page, phone);
  await submitPortalCode(page, await readCodeFromOutbox(page, baseURL, CENTER_A.label, phone));
}

const choose = (page: Page, scope: string, answer: "Đồng ý" | "Không đồng ý") =>
  page.getByRole("group", { name: scope }).getByLabel(answer, { exact: true }).check();

test.beforeEach(async ({ page }) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
});

test("a parent confirms consent before any child data; declining messages only opens the portal", async ({ page, baseURL }) => {
  const family = await newFamily(page, baseURL);
  await parentSignsIn(page, baseURL, family.phone);

  // AC1, AC2: the consent screen first, one card per child, separate choices, placeholder text.
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/portal/consent"));
  await expect(page.getByRole("heading", { level: 1, name: "Xác nhận đồng ý" })).toBeVisible();
  await expect(page.getByTestId("consent-placeholder")).toBeVisible();
  await expect(page.getByTestId("consent-child")).toHaveCount(1);
  await expect(page.getByTestId("consent-child")).toContainText(family.name);
  // Nothing is pre-selected.
  await expect(page.getByRole("radio", { checked: true })).toHaveCount(0);
  // Any other portal page sends the parent back here.
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/portal"));
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/portal/consent"));

  await choose(page, "Nhận tin nhắn", "Không đồng ý");
  await choose(page, "Cổng thông tin", "Đồng ý");
  await choose(page, "Sử dụng dữ liệu", "Đồng ý");
  await page.getByRole("button", { name: "Xác nhận" }).click();

  // AC5: messages declined only, so the portal opens; AC6: the screen is not shown again.
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/portal"));
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/portal/consent"));
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/portal"));

  // AC3: the office profile shows the portal records.
  await page.goto(family.profile);
  const consent = page.getByTestId("profile-consent");
  await expect(consent).toContainText("Đã rút lại");
  await expect(consent).toContainText("Đã đồng ý");
});

test("declining the portal signs the parent out with a message", async ({ page, baseURL }) => {
  const family = await newFamily(page, baseURL);
  await parentSignsIn(page, baseURL, family.phone);
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/portal/consent"));

  await choose(page, "Nhận tin nhắn", "Đồng ý");
  await choose(page, "Cổng thông tin", "Không đồng ý");
  await choose(page, "Sử dụng dữ liệu", "Đồng ý");
  await page.getByRole("button", { name: "Xác nhận" }).click();

  // AC4: signed out, told to contact the center.
  await expect(page).toHaveURL(new RegExp("/portal/sign-in"));
  await expect(page.getByTestId("portal-sign-in-notice")).toContainText("vui lòng liên hệ trung tâm");
  expect((await page.context().cookies()).some((c) => c.name === PORTAL_COOKIE)).toBe(false);
  // The browser still holds the office session used to create the family: without a portal
  // session, portal pages answer 403 for it (#44 AC8).
  const res = await page.goto(centerUrl(baseURL, CENTER_A.label, "/portal"));
  expect(res?.status()).toBe(403);
});
