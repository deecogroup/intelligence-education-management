import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, CENTER_B, centerUrl } from "./center-url";
import { grantPortalConsentIfAsked, guardianPhone, portalSignIn } from "./portal";
import { randomTestIp, signIn } from "./sign-in";
import { contentLoaded } from "./loaded";

// Issue #8: shells at 375 px (project "phone") and 1280 px (project "desktop").
// Each test attaches a full-page screenshot to the report for UX review.
// Login, staff, teacher and portal are center pages: they run on the seeded fake center
// mau-a (`pnpm db:seed`) and show its branding. The design system lives on the root domain.
// Staff, teacher and portal need a signed-in user (#5): tests sign in with the seed password.

const isPhone = (info: TestInfo) => info.project.name === "phone";

async function attachScreenshot(page: Page, info: TestInfo, name: string) {
  await info.attach(`${name}-${info.project.name}`, {
    body: await page.screenshot({ fullPage: true, animations: "disabled" }),
    contentType: "image/png",
  });
}

async function expectTouchTargets(page: Page, selector: string, count: number) {
  const items = page.locator(selector);
  await expect(items).toHaveCount(count);
  for (const box of await items.evaluateAll((els) => els.map((e) => e.getBoundingClientRect()))) {
    expect(box.height).toBeGreaterThanOrEqual(44);
    expect(box.width).toBeGreaterThanOrEqual(44);
  }
}

/** The page uses the center's theme: its name in the header, its primary color behind it. */
async function expectCenterTheme(page: Page, center: typeof CENTER_A | typeof CENTER_B) {
  await expect(page.locator("style[data-tenant-theme]")).toHaveAttribute("data-tenant-theme", "branded");
  const header = page.locator("header.bg-primary");
  await expect(header.getByText(center.name, { exact: true })).toBeVisible();
  await expect(header).toHaveCSS("background-color", center.primaryRgb);
}

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

test("login page uses the center's theme and fits the screen", async ({ page, baseURL }, info) => {
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/login"));
  await expect(page.getByRole("heading", { level: 1, name: "Đăng nhập" })).toBeVisible();
  await expect(page.getByLabel("Email")).toBeVisible();
  await expect(page.getByLabel("Mật khẩu")).toBeVisible();
  const submit = page.getByRole("button", { name: "Đăng nhập" });
  expect((await submit.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await expectCenterTheme(page, CENTER_A);
  await expect(page.getByText(CENTER_B.name)).toHaveCount(0);
  await expectNoHorizontalScroll(page);
  await attachScreenshot(page, info, "login");
});

test("each center's login page shows its own branding", async ({ page, baseURL }) => {
  await page.goto(centerUrl(baseURL, CENTER_B.label, "/login"));
  await contentLoaded(page);
  await expectCenterTheme(page, CENTER_B);
  await expect(page.getByText(CENTER_A.name)).toHaveCount(0);
});

test("staff shell: sidebar on desktop, menu on phone", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label);
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff"));
  await expectCenterTheme(page, CENTER_A);
  const userMenu = page.getByRole("button", { name: "Tài khoản" });
  await expect(userMenu).toBeVisible();
  const menuButton = page.getByRole("button", { name: "Mở menu" });

  if (isPhone(info)) {
    await expect(page.getByTestId("staff-sidebar")).toBeHidden();
    await expect(menuButton).toBeVisible();
    await expectNoHorizontalScroll(page);
    await attachScreenshot(page, info, "staff");
    await menuButton.click();
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByRole("combobox", { name: "Chi nhánh" })).toHaveText("Tất cả chi nhánh");
    await attachScreenshot(page, info, "staff-menu");
    await sheet.getByRole("link", { name: "Ghi danh", exact: true }).click();
    await expect(page).toHaveURL(/\/staff\/enrolments$/);
    await expect(page.getByRole("dialog")).toBeHidden();
  } else {
    const sidebar = page.getByTestId("staff-sidebar");
    await expect(sidebar).toBeVisible();
    await expect(menuButton).toBeHidden();
    await expect(sidebar.getByRole("combobox", { name: "Chi nhánh" })).toHaveText("Tất cả chi nhánh");
    await expect(sidebar.getByRole("link", { name: "Tổng quan", exact: true })).toHaveAttribute("aria-current", "page");
    await attachScreenshot(page, info, "staff");
    await sidebar.getByRole("link", { name: "Ghi danh", exact: true }).click();
    await expect(page).toHaveURL(/\/staff\/enrolments$/);
  }
  await expect(page.getByRole("heading", { level: 1, name: "Ghi danh" })).toBeVisible();
  // Previous routes stay mounted but hidden (cacheComponents), so match the visible one.
  await expect(page.getByText("Tính năng đang được xây dựng").filter({ visible: true })).toBeVisible();

  await userMenu.click();
  await expect(page.getByRole("menuitem", { name: "Đăng xuất" })).toBeVisible();
});

for (const shell of [
  { path: "/teacher", name: "teacher", links: ["Hôm nay", "Thời khóa biểu", "Báo cáo", "Cá nhân"] },
  { path: "/portal", name: "portal", links: ["Trang chủ", "Lịch học", "Học tập", "Học phí", "Thêm"] },
]) {
  test(`${shell.name} shell: bottom navigation with 44 px touch targets`, async ({ page, baseURL }, info) => {
    if (shell.name === "portal") {
      // Parents sign in with a phone and a one-time code (#43).
      await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
      await portalSignIn(page, baseURL, CENTER_A.label, guardianPhone("mau-a", 4, info.project.name));
      await grantPortalConsentIfAsked(page);
    } else {
      await signIn(page, baseURL, CENTER_A.label, "teacher");
    }
    await page.goto(centerUrl(baseURL, CENTER_A.label, shell.path));
    await expectCenterTheme(page, CENTER_A);
    const nav = page.getByRole("navigation", { name: "Điều hướng chính" });
    await expect(nav).toBeVisible();
    for (const name of shell.links) await expect(nav.getByRole("link", { name })).toBeVisible();
    await expect(nav.getByRole("link", { name: shell.links[0] })).toHaveAttribute("aria-current", "page");
    await expectTouchTargets(page, `[data-shell="${shell.name}"] nav a`, shell.links.length);
    await expect(page.getByRole("button", { name: "Tài khoản" })).toBeVisible();
    await expectNoHorizontalScroll(page);

    // Bottom navigation stays at the bottom of the viewport.
    const box = (await nav.boundingBox())!;
    const viewport = page.viewportSize()!;
    expect(Math.round(box.y + box.height)).toBe(viewport.height);
    await attachScreenshot(page, info, shell.name);

    await nav.getByRole("link", { name: shell.links[1] }).click();
    await expect(page.getByRole("heading", { level: 1, name: shell.links[1] })).toBeVisible();
  });
}

test("design system (root domain): default theme, sample branding, dialog and toast", async ({ page }, info) => {
  await page.goto("/design-system");
  // The root domain has no center, so the page itself uses the neutral default theme.
  await expect(page.locator("style[data-tenant-theme]")).toHaveAttribute("data-tenant-theme", "default");
  const branded = page.getByTestId("theme-branded");
  const logo = branded.getByTestId("tenant-logo");
  await expect(logo).toBeVisible();
  // The sample logo actually loads (it is a public/ file served on the root domain).
  await expect.poll(() => logo.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  await expect(branded.getByText("Trung tâm Mẫu")).toBeVisible();
  await expect(branded.locator(".bg-primary").first()).toHaveCSS("background-color", "rgb(15, 118, 110)");
  await expect(page.getByTestId("theme-default").locator(".bg-primary").first()).toHaveCSS(
    "background-color",
    "rgb(29, 78, 216)",
  );
  await expectNoHorizontalScroll(page);
  await attachScreenshot(page, info, "design-system");

  await page.getByRole("button", { name: "Mở hộp thoại" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Xác nhận lưu thay đổi" })).toBeVisible();
  await dialog.getByRole("button", { name: "Đóng" }).click();
  await expect(dialog).toBeHidden();

  await page.getByRole("button", { name: "Hiện thông báo" }).click();
  await expect(page.getByText("Đã lưu thay đổi.")).toBeVisible();
});
