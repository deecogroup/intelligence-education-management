import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  deleteMessagesOf,
  deleteRenewalFixture,
  insertRenewalFixture,
  messageCountOfStudent,
  putRenewalReminderSetting,
  renewalPreviewAuditOf,
  renewalReminderSettingOf,
  SEED,
  seedUser,
  withRenewalReminderModeLock,
  type RenewalFixture,
} from "./db";
import { signIn } from "./sign-in";

// Issue #128 AC3: when renewal reminders wait for staff approval, the renewal list shows the text
// the family would get, before it goes. Seeded fake center A, at 375 px and 1280 px. The sending
// mode is tenant-wide: the test holds one lock, sets staff approval and restores the stored setting.
// The preview inserts no message and writes one `renewal.reminder_previewed` audit entry.
const A = SEED.A;
const B2 = A.branches[1];
const course = A.records.courses[0];
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const listUrl = (baseURL: string | undefined) => centerUrl(baseURL, CENTER_A.label, "/staff/renewals");

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}
const row = (page: Page, name: string) =>
  (page.viewportSize()?.width ?? 0) >= 1024 ? page.getByTestId("renewal-row").filter({ hasText: name }) : page.getByTestId("renewal-card").filter({ hasText: name });

let fixture: RenewalFixture | undefined;
test.afterEach(async () => {
  const f = fixture;
  fixture = undefined;
  if (!f) return;
  await deleteMessagesOf(A, [f.studentId]);
  await deleteRenewalFixture(A, f);
});

test("sales preview the reminder under staff approval; it shows the next course and price, sends nothing and is audited; the accountant has no preview", async ({ page, baseURL }, info) => {
  test.setTimeout(180_000);
  const sales = seedUser(A, "sales");
  const tag = `${isDesktop(info) ? "D" : "P"}${info.parallelIndex}${randomUUID().slice(0, 8)}`;
  const name = `Học Viên Nhắc Gia Hạn ${tag} (mẫu)`;
  fixture = await insertRenewalFixture(A, { code: `E2E-RP-${tag}`.slice(0, 40), fullName: name, branchId: B2.id, courseId: course.id, salespersonUserId: sales.id });
  const f = fixture;

  await withRenewalReminderModeLock(async () => {
    const previous = await renewalReminderSettingOf(A);
    try {
      // Automatic sending (the default): nothing to approve, so no preview.
      await putRenewalReminderSetting(A, null);
      await signIn(page, baseURL, CENTER_A.label, "sales");
      await page.goto(listUrl(baseURL));
      await expect(row(page, name)).toHaveCount(1);
      await expect(row(page, name).getByTestId("renewal-contact")).toBeVisible();
      await expect(row(page, name).getByTestId("renewal-preview")).toHaveCount(0);

      // Staff approval: the preview appears.
      await putRenewalReminderSetting(A, { sending_mode: "staff_approval", enabled: true });
      await page.goto(listUrl(baseURL));
      const before = await messageCountOfStudent(A, f.studentId);
      await row(page, name).getByTestId("renewal-preview").click();
      const dialog = page.getByTestId("renewal-preview-dialog");
      const text = dialog.getByTestId("renewal-preview-text");
      await expect(text).toContainText("Khóa học tiếp theo:");
      await expect(text).toContainText(/Học phí áp dụng: [\d.]+\s₫/);
      await expect(text).toContainText("Học Viên Nhắc Gia Hạn");
      await expect(text).toContainText("Xem chi tiết: ");
      await shot(page, info, "renewal-preview");
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
      await dialog.getByRole("button", { name: "Đóng" }).first().click();
      await expect(dialog).toHaveCount(0);

      // No message was inserted; one audit entry by this user, ids and flags only.
      expect(await messageCountOfStudent(A, f.studentId)).toBe(before);
      const audit = await renewalPreviewAuditOf(A, f.renewalId);
      expect(audit).toHaveLength(1);
      expect(audit[0].actor_user_id).toBe(sales.id);
      expect(audit[0].data).toMatchObject({ enrolmentId: f.enrolmentId, approvalMode: true });
      expect(JSON.stringify(audit[0].data)).not.toContain("Khóa học");

      // The accountant reads the list and has no actions at all.
      await page.context().clearCookies();
      await signIn(page, baseURL, CENTER_A.label, "accountant");
      await page.goto(listUrl(baseURL));
      await expect(page.getByTestId("renewal-read-only")).toBeVisible();
      await expect(page.getByTestId("renewal-preview")).toHaveCount(0);
    } finally {
      await putRenewalReminderSetting(A, previous);
    }
  });
});
