import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, CENTER_B, centerUrl } from "./center-url";
import {
  auditEntriesTagged,
  auditMarker,
  deletePortalFamilyFixture,
  insertPortalFamilyFixture,
  markStudentsLeft,
  mintPortalLink,
  SEED,
  type PortalFamilyFixture,
} from "./db";
import { grantPortalConsentIfAsked, PORTAL_COOKIE, portalSignIn, readCodeFromOutbox, unknownFakePhone } from "./portal";
import { randomTestIp, SESSION_COOKIE, signIn } from "./sign-in";

// Issue #79: a link in a message signs a parent into the portal page it points to (ADR 0010 §4).
// Each test has its own family (fresh fake phone, signed in once so the account exists) and mints
// links the way the worker does. Opening the link changes nothing; the button redeems it.

const B1 = SEED.A.branches[0].id;
const COURSE = SEED.A.records.courses.find((c) => c.branchIds.includes(B1))!;
const NOT_VALID = "Liên kết không dùng được";
const TARGET = "/portal/learning";

let fixture: PortalFamilyFixture | undefined;

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${info.project.name === "phone" ? "375" : "1280"}.png`, fullPage: true });
}

async function expectNoHorizontalScroll(page: Page) {
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(page.viewportSize()!.width);
}

test.beforeEach(async ({ page, baseURL }, info) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
  const tag = `PK${info.project.name === "phone" ? "P" : "D"}${Date.now() % 1_000_000}${Math.floor(Math.random() * 100)}`;
  fixture = await insertPortalFamilyFixture(SEED.A, {
    tag,
    branchId: B1,
    courseId: COURSE.id,
    teacherDisplayName: `Cô Lan ${tag}`,
    phones: [unknownFakePhone(), unknownFakePhone(), unknownFakePhone()],
  });
  // The account exists once the parent has signed in; then this browser forgets the session.
  await portalSignIn(page, baseURL, CENTER_A.label, fixture.guardianPhone);
  await grantPortalConsentIfAsked(page);
  await page.context().clearCookies();
});

test.afterEach(async () => {
  await deletePortalFamilyFixture(SEED.A, fixture);
  fixture = undefined;
});

const mint = (path = TARGET) => mintPortalLink(SEED.A, { guardianPhone: fixture!.guardianPhone, studentId: fixture!.children[0].id, targetPath: path });
const cookieOf = async (page: Page) => (await page.context().cookies()).find((c) => c.name === PORTAL_COOKIE);

test("opening the link changes nothing; the button signs in and lands on the target", async ({ page, baseURL, request }, info) => {
  const token = (await mint())!;
  const link = centerUrl(baseURL, CENTER_A.label, `/l/${token}`);

  // A chat-app preview is a plain GET: it must not use the link up (twice, to be sure).
  for (let i = 0; i < 2; i++) {
    const preview = await request.get(new URL(`/l/${token}`, baseURL).toString(), { headers: { host: new URL(link).host } });
    expect(preview.status()).toBe(200);
  }

  await page.goto(link);
  await expect(page.getByRole("heading", { name: "Mở cổng thông tin" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Tiếp tục" })).toBeVisible();
  expect(await cookieOf(page)).toBeUndefined();
  await expectNoHorizontalScroll(page);
  await shot(page, info, "continue");

  await page.getByRole("button", { name: "Tiếp tục" }).click();
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, TARGET));
  await expect(page.locator('[data-shell="portal"]')).toBeVisible();
  expect(await cookieOf(page)).toMatchObject({ httpOnly: true, secure: true, sameSite: "Lax", path: "/" });
});

test("signing in through a link is audited without the token", async ({ browser, baseURL }) => {
  const token = (await mint())!;
  const marker = auditMarker();
  const context = await browser.newContext({ userAgent: marker, extraHTTPHeaders: { "x-forwarded-for": randomTestIp() } });
  const page = await context.newPage();
  const since = new Date(Date.now() - 1000);
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/l/${token}`));
  await page.getByRole("button", { name: "Tiếp tục" }).click();
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, TARGET));
  const entries = await auditEntriesTagged(SEED.A, "portal.link_sign_in", marker, since);
  expect(entries).toHaveLength(1);
  expect(entries[0].data).toEqual({ method: "portal_link", recipientMasked: `*******${fixture!.guardianPhone.slice(-3)}` });
  expect(JSON.stringify(entries)).not.toContain(token);
  await context.close();
});

test("a used link shows the sign-in page with the masked number, and a code reaches the target", async ({ page, baseURL }, info) => {
  const token = (await mint())!;
  const link = centerUrl(baseURL, CENTER_A.label, `/l/${token}`);
  await page.goto(link);
  await page.getByRole("button", { name: "Tiếp tục" }).click();
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, TARGET));
  await page.context().clearCookies();

  await page.goto(link);
  await page.getByRole("button", { name: "Tiếp tục" }).click();
  const masked = `*******${fixture!.guardianPhone.slice(-3)}`;
  await expect(page.getByTestId("portal-link-notice")).toHaveAttribute("data-notice", "used");
  await expect(page.getByTestId("portal-link-notice")).toHaveAttribute("role", "status");
  await expect(page.getByRole("button", { name: `Gửi mã tới ${masked}` })).toBeVisible();
  // The full number is nowhere on the page.
  expect(await page.content()).not.toContain(fixture!.guardianPhone);
  expect(await page.content()).not.toContain(fixture!.guardianPhone.slice(1));
  expect(await cookieOf(page)).toBeUndefined();
  await expectNoHorizontalScroll(page);
  await shot(page, info, "used-link-sign-in");

  await page.getByRole("button", { name: `Gửi mã tới ${masked}` }).click();
  await expect(page.getByTestId("portal-code-sent")).toContainText(masked);
  const code = await readCodeFromOutbox(page, baseURL, CENTER_A.label, fixture!.guardianPhone);
  await page.getByLabel("Mã xác nhận").fill(code);
  await page.getByRole("button", { name: "Đăng nhập", exact: true }).click();
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, TARGET));
  expect(await cookieOf(page)).toBeDefined();
});

test("another center's link is not found, and an unknown token too", async ({ page, baseURL }) => {
  const token = (await mint())!;
  // Center B's subdomain does not know a center A link: refused as not found, nothing signed in.
  await page.goto(centerUrl(baseURL, CENTER_B.label, `/l/${token}`));
  await page.getByRole("button", { name: "Tiếp tục" }).click();
  await expect(page.getByTestId("portal-link-refused")).toHaveAttribute("data-reason", "not_found");
  await expect(page.getByText(NOT_VALID)).toBeVisible();
  expect(await cookieOf(page)).toBeUndefined();

  // Center A's own link was not used up by that.
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/l/${token}`));
  await page.getByRole("button", { name: "Tiếp tục" }).click();
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, TARGET));

  // Not even the shape of a token: the 404 page, without a database query.
  const bad = await page.goto(centerUrl(baseURL, CENTER_A.label, "/l/not-a-token"));
  expect(bad?.status()).toBe(404);
  // An unknown subdomain is the ordinary 404.
  const unknown = await page.goto(centerUrl(baseURL, "khong-co-trung-tam", `/l/${token}`));
  expect(unknown?.status()).toBe(404);
});

test("a parent who lost access gets no session and the plain sign-in form", async ({ page, baseURL }, info) => {
  const token = (await mint())!;
  await markStudentsLeft(SEED.A, fixture!.studentIds);
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/l/${token}`));
  await page.getByRole("button", { name: "Tiếp tục" }).click();
  await expect(page.getByTestId("portal-link-notice")).toHaveAttribute("data-notice", "cannot_sign_in");
  await expect(page.getByLabel("Số điện thoại")).toHaveValue("");
  expect(await cookieOf(page)).toBeUndefined();
  await expectNoHorizontalScroll(page);
  await shot(page, info, "no-access-sign-in");
});

test("a staff session on the same browser is not touched, and the link opens the parent's portal only", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  const staff = (await page.context().cookies()).find((c) => c.name === SESSION_COOKIE)!;
  const token = (await mint())!;
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/l/${token}`));
  await page.getByRole("button", { name: "Tiếp tục" }).click();
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, TARGET));
  const cookies = await page.context().cookies();
  expect(cookies.find((c) => c.name === SESSION_COOKIE)?.value).toBe(staff.value);
  expect(cookies.find((c) => c.name === PORTAL_COOKIE)?.value).not.toBe(staff.value);
});
