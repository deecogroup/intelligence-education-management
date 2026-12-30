import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { addUnmatchedMessage, deleteUnmatchedMessages, SEED } from "./db";
import { expectHydrated } from "./hydrated";
import { signIn } from "./sign-in";

// Issue #135: the owner's list of incoming Zalo messages that matched no parent. The phone and desktop projects
// share one database: each makes its own messages with a marker (dated 2093 / 2094, so they are on the first
// page) and removes them and their audit entries.

const PATH = "/staff/messages/unmatched";

test.describe("as the owner", () => {
  const marker = `e2e-unmatched-${randomUUID().slice(0, 8)}`;
  const ids: string[] = [];

  test.afterEach(async () => {
    await deleteUnmatchedMessages(SEED.A, { marker, ids: ids.splice(0) });
  });

  test("sees the messages and marks one handled", async ({ page, baseURL }, info) => {
    const year = info.project.name === "phone" ? 2093 : 2094;
    const phone = info.project.name === "phone";
    ids.push(await addUnmatchedMessage(SEED.A, { body: `${marker} hỏi lịch học`, receivedAt: `${year}-03-04T02:30:00Z` }));
    ids.push(await addUnmatchedMessage(SEED.A, { body: null, payload: { kind: "unsupported", event: "user_send_image" }, receivedAt: `${year}-03-03T02:30:00Z` }));
    ids.push(await addUnmatchedMessage(SEED.A, { body: null, payload: { kind: "contact", outcome: "no_match" }, senderPhone: "0100999001", receivedAt: `${year}-03-02T02:30:00Z` }));
    ids.push(await addUnmatchedMessage(SEED.A, { body: null, payload: { kind: "link_code", outcome: "expired" }, receivedAt: `${year}-03-01T02:30:00Z` }));
    await signIn(page, baseURL, CENTER_A.label);
    const res = await page.goto(centerUrl(baseURL, CENTER_A.label, PATH));
    expect(res?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Tin nhắn chưa khớp phụ huynh");

    const items = page.getByTestId(phone ? "unmatched-card" : "unmatched-row");
    const mine = items.filter({ hasText: `${marker} hỏi lịch học` });
    await expect(mine).toContainText(`04/03/${year}`);
    await expect(mine).toContainText("09:30");
    await expect(mine).toContainText("Chưa xử lý");
    await expect(items.filter({ hasText: `03/03/${year}` })).toContainText("Hình ảnh hoặc tệp (không lưu)");
    const contact = items.filter({ hasText: `02/03/${year}` });
    await expect(contact).toContainText("Chia sẻ số điện thoại: không có phụ huynh nào dùng số này");
    await expect(contact).toContainText("Số điện thoại: 0100 999 001");
    await expect(items.filter({ hasText: `01/03/${year}` })).toContainText("Mã liên kết đã hết hạn");
    expect(await page.content()).not.toContain("sim-e2e");

    const button = mine.getByTestId("unmatched-dismiss");
    await expectHydrated(button);
    await button.click();
    await expect(mine).toHaveAttribute("data-status", "dismissed");
    await expect(mine).toContainText("Đã xử lý");
    await expect(mine.getByTestId("unmatched-dismiss")).toHaveCount(0);

    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
});

for (const role of ["branch_manager", "teacher"]) {
  test(`the list is refused to a ${role}`, async ({ page, baseURL }) => {
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(centerUrl(baseURL, CENTER_A.label, PATH));
    await expect(page.getByText("Bạn không có quyền xem trang này")).toBeVisible();
    await expect(page.getByTestId("unmatched-row")).toHaveCount(0);
    await expect(page.getByTestId("unmatched-card")).toHaveCount(0);
  });
}
