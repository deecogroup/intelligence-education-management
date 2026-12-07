import { expect, test, type Page } from "@playwright/test";
import { centerUrl } from "./center-url";

// Issue #4: each center opens on its own subdomain. Needs the seeded fake centers
// (`pnpm db:seed`): mau-a = "Trung tâm Mẫu A", mau-b = "Trung tâm Mẫu B".

const NOT_FOUND_TITLE = "Không tìm thấy trang";

async function expectNotFound(page: Page, url: string) {
  const res = await page.goto(url);
  expect(res?.status()).toBe(404);
  await expect(page.locator("html")).toHaveAttribute("lang", "vi");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(NOT_FOUND_TITLE);
}

test("center A's subdomain shows center A", async ({ page, baseURL }) => {
  const res = await page.goto(centerUrl(baseURL, "mau-a"));
  expect(res?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Trung tâm Mẫu A");
  await expect(page.getByText("Trung tâm Mẫu B")).toHaveCount(0);
});

test("center B's subdomain shows center B", async ({ page, baseURL }) => {
  const res = await page.goto(centerUrl(baseURL, "mau-b"));
  expect(res?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Trung tâm Mẫu B");
});

test("subdomain is case-insensitive", async ({ page, baseURL }) => {
  await page.goto(centerUrl(baseURL, "MAU-A"));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Trung tâm Mẫu A");
});

test("unknown subdomain shows the Vietnamese not-found page with 404", async ({ page, baseURL }) => {
  await expectNotFound(page, centerUrl(baseURL, "khong-ton-tai"));
});

for (const reserved of ["www", "app", "admin", "api"]) {
  test(`reserved subdomain ${reserved} is not found`, async ({ page, baseURL }) => {
    await expectNotFound(page, centerUrl(baseURL, reserved));
  });
}

test("more than one label in front of the domain is not found", async ({ page, baseURL }) => {
  await expectNotFound(page, centerUrl(baseURL, "x.mau-a"));
});

test("unknown path on a center is not found", async ({ page, baseURL }) => {
  await expectNotFound(page, centerUrl(baseURL, "mau-a", "/khong-co-trang-nay"));
});

test("root domain shows the neutral page and no center", async ({ page }) => {
  const res = await page.goto("/");
  expect(res?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Quản lý trung tâm ngoại ngữ");
  await expect(page.getByText("Trung tâm Mẫu A")).toHaveCount(0);
});

test("root domain answers 404 for any other path, including center pages", async ({ page }) => {
  for (const path of ["/dang-nhap", "/login", "/staff", "/teacher", "/portal"]) {
    await expectNotFound(page, path);
  }
});

test("the design system is served on the root domain only", async ({ page, baseURL }) => {
  expect((await page.goto("/design-system"))?.status()).toBe(200);
  await expectNotFound(page, centerUrl(baseURL, "mau-a", "/design-system"));
});

// Placeholder: no page sets a cookie yet, so this passes trivially and proves nothing today.
// Real coverage comes with sign-in in #5 (the __Host- session cookie must have no Domain); keep
// this test and extend it to sign in first once #5 lands.
test("no cookie is set with a Domain attribute", async ({ page, baseURL, context }) => {
  await page.goto(centerUrl(baseURL, "mau-a"));
  for (const cookie of await context.cookies()) {
    expect(cookie.domain.startsWith("."), cookie.name).toBe(false);
  }
});

test("layout fits the viewport without horizontal scrolling", async ({ page, baseURL }) => {
  for (const url of [centerUrl(baseURL, "mau-a"), centerUrl(baseURL, "khong-ton-tai")]) {
    await page.goto(url);
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(overflow, url).toBeLessThanOrEqual(0);
  }
});
