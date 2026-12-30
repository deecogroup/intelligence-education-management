import { createHash, randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { createSimulatorLinkCode, deleteSimulatorData, SEED } from "./db";
import { expectHydrated } from "./hydrated";
import { generateLinkCode, hashLinkCode } from "../../src/lib/messaging/zalo-link/code";
import { signIn } from "./sign-in";

// Issue #135, ADR 0028: the simulator of incoming Zalo messages (owner only) and the signed webhook through the
// real server. The phone and desktop projects run at the same time on one database, so each uses its own seeded
// parent and its own marker in the texts, and removes what it made.

const PATH = "/dev/zalo-inbound";
const parents = [...new Set(SEED.A.records.studentGuardians.map((l) => l.guardianId))];

async function press(page: Page, button: string, outcome: string) {
  const result = page.getByTestId("sim-result");
  // The last result stays on screen until the next one: wait for this click's answer.
  const answered = page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes(PATH));
  await page.getByRole("button", { name: button, exact: true }).click();
  await answered;
  await expect(result).toHaveAttribute("data-outcome", outcome);
}

async function send(page: Page, button: string, outcome: "stored" | "duplicate", matched: boolean) {
  await press(page, button, outcome);
  await expect(page.getByTestId("sim-result")).toHaveAttribute("data-matched", String(matched));
}

test.describe("as the owner", () => {
  const marker = `e2e-${randomUUID().slice(0, 8)}`;
  let guardianId: string;

  test.afterEach(async () => {
    await deleteSimulatorData(SEED.A, { guardianId, marker });
  });

  test("links a test sender and sends each kind of message", async ({ page, baseURL }, info) => {
    guardianId = parents[parents.length - (info.project.name === "phone" ? 1 : 2)];
    await deleteSimulatorData(SEED.A, { guardianId, marker });
    await signIn(page, baseURL, CENTER_A.label);
    const res = await page.goto(centerUrl(baseURL, CENTER_A.label, `${PATH}?guardian=${guardianId}`));
    expect(res?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Mô phỏng tin nhắn Zalo đến");

    const state = page.getByTestId("sim-link-state");
    await expect(state).toHaveAttribute("data-linked", "false");
    const link = page.getByRole("button", { name: "Liên kết", exact: true });
    await expectHydrated(link);
    await link.click();
    await expect(state).toHaveAttribute("data-linked", "true");

    const text = page.getByLabel("Nội dung");
    await text.fill(`Con xin nghỉ ${marker}`);
    await send(page, "Gửi tin nhắn", "stored", true);
    const mine = page.getByTestId("sim-message").filter({ hasText: marker });
    await expect(mine.first()).toHaveAttribute("data-status", "received");
    await send(page, "Gửi lại đúng tin vừa rồi", "duplicate", true);
    await expect(mine).toHaveCount(1);

    await page.getByLabel("Từ ngày").fill("04/01/2027");
    await page.getByLabel("Đến ngày").fill("05/01/2027");
    await send(page, "Gửi báo vắng", "stored", true);
    await expect(page.getByTestId("sim-message-content").filter({ hasText: "Báo vắng" }).filter({ hasText: "04/01/2027" }).first()).toBeVisible();

    await send(page, "Gửi trả lời nhanh bị lỗi", "stored", true);
    await send(page, "Gửi hình ảnh", "stored", true);
    await expect(page.getByTestId("sim-message-content").filter({ hasText: "Hình ảnh hoặc tệp (không lưu)" }).first()).toBeVisible();

    await page.getByLabel("Người gửi").selectOption("unknown");
    await text.fill(`Người lạ hỏi ${marker}`);
    await send(page, "Gửi tin nhắn", "stored", false);
    await expect(page.getByTestId("sim-message").filter({ hasText: `Người lạ hỏi ${marker}` })).toHaveAttribute("data-status", "needs_review");

    // Nothing is wider than the screen (375 px on the phone project).
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

    await page.getByRole("button", { name: "Bỏ liên kết" }).click();
    await expect(state).toHaveAttribute("data-linked", "false");
  });

  test("links a test sender with a code or a phone number, and follows and unfollows", async ({ page, baseURL }, info) => {
    guardianId = parents[parents.length - (info.project.name === "phone" ? 1 : 2)];
    await deleteSimulatorData(SEED.A, { guardianId, marker });
    // A code as staff would show it, typed in lower case without dashes.
    const code = generateLinkCode();
    const { phone } = await createSimulatorLinkCode(SEED.A, { guardianId, codeHash: hashLinkCode(code) });
    await signIn(page, baseURL, CENTER_A.label);
    await page.goto(centerUrl(baseURL, CENTER_A.label, `${PATH}?guardian=${guardianId}`));

    const state = page.getByTestId("sim-link-state");
    await expect(state).toHaveAttribute("data-linked", "false");
    await expectHydrated(page.getByRole("button", { name: "Gửi mã liên kết" }));

    // Before the code: a message of an unmatched sender, which the link then names.
    await page.getByLabel("Nội dung").fill(`Trước khi liên kết ${marker}`);
    await send(page, "Gửi tin nhắn", "stored", false);

    await page.getByLabel("Mã liên kết").fill(code.toLowerCase().replaceAll("-", ""));
    await press(page, "Gửi mã liên kết", "linked");
    await expect(state).toHaveAttribute("data-linked", "true");
    const earlier = page.getByTestId("sim-message").filter({ hasText: `Trước khi liên kết ${marker}` });
    await expect(earlier).toHaveAttribute("data-matched", "true");
    await expect(earlier).toHaveAttribute("data-status", "needs_review");

    // A code inside a sentence is an ordinary message, stored without it.
    await page.getByLabel("Nội dung").fill(`Mã của tôi ${code} ${marker}`);
    await send(page, "Gửi tin nhắn", "stored", true);
    await expect(page.getByTestId("sim-message-content").filter({ hasText: `Mã của tôi *** ${marker}` })).toBeVisible();

    await press(page, "Bỏ theo dõi", "updated");
    await expect(state).toHaveAttribute("data-unfollowed", "true");
    await press(page, "Theo dõi", "updated");
    await expect(state).toHaveAttribute("data-unfollowed", "false");

    await page.getByRole("button", { name: "Bỏ liên kết" }).click();
    await expect(state).toHaveAttribute("data-linked", "false");

    await page.getByLabel("Số điện thoại").fill(phone);
    await press(page, "Chia sẻ số điện thoại", "linked");
    await expect(state).toHaveAttribute("data-linked", "true");

    // Nothing is wider than the screen (375 px on the phone project).
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });

  test("its actions refuse a session that is no longer the owner's", async ({ page, browser, baseURL }) => {
    guardianId = "";
    await signIn(page, baseURL, CENTER_A.label);
    await page.goto(centerUrl(baseURL, CENTER_A.label, PATH));
    const button = page.getByRole("button", { name: "Gửi tin nhắn", exact: true });
    await expectHydrated(button);
    await page.getByLabel("Nội dung").fill(`Không được lưu ${marker}`);

    // The same open page, now with a branch manager's cookie.
    const other = await browser.newContext();
    const otherPage = await other.newPage();
    await signIn(otherPage, baseURL, CENTER_A.label, "branch_manager");
    await page.context().clearCookies();
    await page.context().addCookies(await other.cookies());
    await other.close();

    await button.click();
    await expect(page.getByTestId("sim-result")).toHaveAttribute("data-outcome", "failed");
  });
});

for (const role of ["branch_manager", "teacher"]) {
  test(`the simulator is refused to a ${role}`, async ({ page, baseURL }) => {
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(centerUrl(baseURL, CENTER_A.label, PATH));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Mô phỏng tin nhắn Zalo đến");
    await expect(page.getByRole("button", { name: "Gửi tin nhắn" })).toHaveCount(0);
    await expect(page.getByTestId("sim-messages-empty")).toHaveCount(0);
  });
}

test("signed out goes to sign-in, and the root domain has no simulator", async ({ page, baseURL }) => {
  await page.goto(centerUrl(baseURL, CENTER_A.label, PATH));
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/login"));
  const res = await page.goto(new URL(PATH, baseURL).toString());
  expect(res?.status()).toBe(404);
});

test("the webhook takes a signed event on the root domain only", async ({ request, baseURL }, info) => {
  test.skip(info.project.name !== "desktop", "no screen: once is enough");
  const marker = `e2e-hook-${randomUUID()}`;
  const timestamp = String(Date.now());
  const body = JSON.stringify({
    app_id: "fake-app",
    event_name: "user_send_text",
    timestamp,
    sender: { id: "sim-webhook" },
    recipient: { id: `fake-oa-${CENTER_A.label}` },
    message: { msg_id: marker, text: marker },
  });
  // The public test-only values of playwright.config.ts.
  const mac = createHash("sha256").update(`fake-app${body}${timestamp}fake-webhook-secret-e2e`).digest("hex");
  const port = new URL(baseURL!).port;
  const post = (host: string, signature: string) =>
    request.post("/api/webhooks/zalo", { data: Buffer.from(body), headers: { host, "content-type": "application/json", "x-zevent-signature": signature } });
  try {
    expect((await post(`localhost:${port}`, `mac=${mac}`)).status()).toBe(200);
    expect((await post(`localhost:${port}`, `mac=${"0".repeat(64)}`)).status()).toBe(401);
    expect((await post(`${CENTER_A.label}.localhost:${port}`, `mac=${mac}`)).status()).toBe(404);
  } finally {
    await deleteSimulatorData(SEED.A, { marker });
  }
});
