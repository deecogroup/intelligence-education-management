import { expect, test, type Page } from "@playwright/test";
import { CENTER_A, CENTER_B, centerUrl } from "./center-url";

// Issue #42: one-time codes go through the fake channel into a dev-only outbox that tests
// read. The web server runs with DEPLOY_ENV=test (playwright.config.ts). Tests run in
// parallel against one server, so each uses its own fake number and reads only its entries.

function uniqueFakePhone(): string {
  return `0100${String(Math.floor(Math.random() * 1_000_000)).padStart(6, "0")}`;
}

async function sendTestCode(page: Page, phone: string) {
  await page.getByLabel("Số điện thoại").fill(phone);
  await page.getByRole("button", { name: "Gửi mã thử" }).click();
  await expect(page.getByTestId("outbox-result")).toHaveAttribute("data-result", "sent");
}

/** The newest code sent to `phone`, as a test of portal sign-in (#43) will read it. */
async function latestCode(page: Page, phone: string): Promise<string> {
  const entry = page.locator(`[data-testid="outbox-entry"][data-phone="${phone}"]`).first();
  await expect(entry).toBeVisible();
  return (await entry.getByTestId("outbox-code").textContent())!.trim();
}

test("a code sent through the fake channel appears in the center's outbox", async ({ page, baseURL }) => {
  const phone = uniqueFakePhone();
  const res = await page.goto(centerUrl(baseURL, CENTER_A.label, "/dev/outbox"));
  expect(res?.status()).toBe(200);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Hộp thư thử nghiệm");

  await sendTestCode(page, phone);
  const code = await latestCode(page, phone);
  expect(code).toMatch(/^[0-9]{6}$/);
  const entry = page.locator(`[data-testid="outbox-entry"][data-phone="${phone}"]`).first();
  await expect(entry.getByTestId("outbox-text")).toHaveText(
    `Mã xác nhận đăng nhập ${CENTER_A.name}: ${code}. Mã có hiệu lực trong 5 phút. Vui lòng không chia sẻ mã này cho bất kỳ ai.`,
  );

  // A second request shows the newer code first.
  await sendTestCode(page, phone);
  await expect(page.locator(`[data-testid="outbox-entry"][data-phone="${phone}"]`)).toHaveCount(2);
});

test("another center's outbox does not show the message", async ({ page, baseURL }) => {
  const phone = uniqueFakePhone();
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/dev/outbox"));
  await sendTestCode(page, phone);
  await latestCode(page, phone);

  await page.goto(centerUrl(baseURL, CENTER_B.label, "/dev/outbox"));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Hộp thư thử nghiệm");
  await expect(page.locator(`[data-testid="outbox-entry"][data-phone="${phone}"]`)).toHaveCount(0);
});

test("an invalid phone number is refused", async ({ page, baseURL }) => {
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/dev/outbox"));
  await page.getByLabel("Số điện thoại").fill("12345");
  await page.getByRole("button", { name: "Gửi mã thử" }).click();
  await expect(page.getByTestId("outbox-result")).toHaveText("Số điện thoại không hợp lệ.");
});

test("the outbox does not exist on the root domain", async ({ page, baseURL }) => {
  const res = await page.goto(new URL("/dev/outbox", baseURL).toString());
  expect(res?.status()).toBe(404);
});
