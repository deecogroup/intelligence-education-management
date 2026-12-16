import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  deletePortalFamilyFixture,
  insertPortalFamilyFixture,
  insertStartedSession,
  portalAbsenceOf,
  SEED,
  type PortalFamilyFixture,
} from "./db";
import { grantPortalConsentIfAsked, portalSignIn, unknownFakePhone } from "./portal";
import { randomTestIp } from "./sign-in";
import { isoToDmy } from "./date-fields";

// Issue #97: a parent opens "Báo vắng" from the bottom navigation, picks a child (switcher, AC1),
// the dates and a reason, sees the sessions that would be missed before confirming (AC2), and
// sends it: one portal report, one queued confirmation with its delivery job, an audit entry
// (AC3). Dates without sessions say so first. A started session today is refused with "contact
// the center" (AC4). A student account reports for itself (AC5). One column with 44 px targets at
// 375 px (AC6). Another family's child is a 404. No message worker runs here: the confirmation
// is checked in the database (queued, with its `message.deliver` job).

const NOT_FOUND = "Không tìm thấy trang";
const TZ = "Asia/Ho_Chi_Minh";
const B1 = SEED.A.branches[0].id;
const COURSE = SEED.A.records.courses.find((c) => c.branchIds.includes(B1))!;
const NOTE = "Sốt nhẹ, nghỉ ở nhà (mẫu)";

/** `yyyy-mm-dd` of an instant in the center's time zone. */
const localDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const ddmmyyyy = (iso: string) => iso.split("-").reverse().join("/");
const url = (baseURL: string | undefined, path: string) => centerUrl(baseURL, CENTER_A.label, path);

async function expectNoHorizontalScroll(page: Page) {
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(page.viewportSize()!.width);
}

/** AC6: every control of the form is at least 44 px tall on a phone. */
async function expectTouchTargets(page: Page) {
  if (page.viewportSize()!.width > 400) return;
  const form = page.getByTestId("absence-form");
  for (const el of await form.locator('[data-testid="absence-reason"], input:not([type="radio"]):not([type="hidden"]), textarea, button').all()) {
    const box = (await el.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
  }
}

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${info.project.name === "phone" ? 375 : 1280}.png`, fullPage: true });
}

const reason = (page: Page, label: string) => page.getByTestId("absence-reason").filter({ hasText: label });

let fixture: PortalFamilyFixture | undefined;

test.beforeEach(async ({ page }, info) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
  const tag = `PB${info.project.name === "phone" ? "P" : "D"}${Date.now() % 1_000_000}${Math.floor(Math.random() * 100)}`;
  fixture = await insertPortalFamilyFixture(SEED.A, {
    tag,
    branchId: B1,
    courseId: COURSE.id,
    teacherDisplayName: `Cô Lan ${tag}`,
    phones: [unknownFakePhone(), unknownFakePhone(), unknownFakePhone()],
  });
});

test.afterEach(async () => {
  await deletePortalFamilyFixture(SEED.A, fixture);
  fixture = undefined;
});

test("a parent previews the sessions, sends the report and gets a confirmation queued", async ({ page, baseURL }, info) => {
  const f = fixture!;
  const [first, second] = f.children;
  // The fixture's sessions: daily from its first one, the second cancelled.
  const day0 = localDay(f.sessions[0].startsAt);
  const day2 = localDay(f.sessions[2].startsAt);
  await portalSignIn(page, baseURL, CENTER_A.label, f.guardianPhone);
  await grantPortalConsentIfAsked(page);

  // AC1: from the bottom navigation's "Thêm" (#176); the first child is chosen, with the switcher.
  await page.getByRole("navigation", { name: "Điều hướng chính" }).getByRole("link", { name: "Thêm" }).click();
  await page.getByTestId("more-absence").click();
  await expect(page).toHaveURL(url(baseURL, "/portal/absence"));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Báo vắng");
  await expect(page.getByRole("combobox", { name: "Báo vắng cho" })).toHaveText(first.fullName);
  await expect(page.getByLabel("Từ ngày")).toHaveValue(isoToDmy(localDay(new Date())));

  // AC1, AC2: dates and a reason, then the sessions before confirming (the cancelled one is not listed).
  await page.getByLabel("Từ ngày").fill(isoToDmy(day0));
  await page.getByLabel("Đến ngày").fill(isoToDmy(day2));
  await reason(page, "Ốm").click();
  await page.getByLabel("Ghi chú thêm").fill(NOTE);
  await expect(page.getByRole("button", { name: "Gửi báo vắng" })).toHaveCount(0);
  await page.getByRole("button", { name: "Xem buổi học" }).click();
  const items = page.getByTestId("absence-session");
  await expect(items).toHaveCount(2);
  await expect(items.first()).toContainText(ddmmyyyy(day0));
  await expect(items.first()).toContainText("18:00–19:30");
  await expect(items.first()).toContainText(f.className);
  await expect(items.nth(1)).toContainText(ddmmyyyy(day2));
  await expect(page.getByTestId("absence-preview")).toContainText("2 buổi học trong những ngày đã chọn.");
  await expect(page.getByTestId("absence-refusal")).toHaveCount(0);
  await expectNoHorizontalScroll(page);
  await expectTouchTargets(page);
  await shot(page, info, "form-preview");

  // Changing a date drops the preview: the parent confirms only what they have seen.
  await page.getByLabel("Đến ngày").fill(isoToDmy(day0));
  await expect(page.getByTestId("absence-preview")).toHaveCount(0);
  await page.getByLabel("Đến ngày").fill(isoToDmy(day2));
  await page.getByRole("button", { name: "Xem buổi học" }).click();
  await expect(items).toHaveCount(2);

  // AC3: sent; one report, one queued confirmation with its job, an audit entry without the reason.
  await page.getByRole("button", { name: "Gửi báo vắng" }).click();
  const success = page.getByTestId("absence-success");
  await expect(success).toContainText("Đã gửi báo vắng");
  await expect(success).toContainText(`Trung tâm đã ghi nhận báo vắng của học viên ${first.fullName} từ ngày ${ddmmyyyy(day0)} đến ngày ${ddmmyyyy(day2)}.`);
  await expect(success).toContainText("Giáo viên sẽ thấy học viên vắng có phép ở 2 buổi học.");
  await expect(success).toContainText("trung tâm sẽ gửi tin nhắn xác nhận.");
  await expectNoHorizontalScroll(page);
  await shot(page, info, "success");
  const w = await portalAbsenceOf(SEED.A, first.id);
  expect(w.reports).toEqual([expect.objectContaining({ from_date: day0, to_date: day2, reason: `Ốm: ${NOTE}`, source: "portal", status: "recorded" })]);
  expect(w.messages).toEqual([{ id: expect.any(String), recipient_kind: "guardian", status: "queued", job: true }]);
  expect(w.audits).toHaveLength(1);
  expect(w.audits[0].actor_type).toBe("anonymous");
  expect(JSON.stringify(w.audits[0].data)).not.toContain("Sốt");

  // The second child, on days without a session: the form says so first; the report is still recorded.
  await success.getByRole("button", { name: "Báo vắng thêm" }).click();
  await page.getByRole("combobox", { name: "Báo vắng cho" }).click();
  await page.getByRole("option", { name: second.fullName }).click();
  await expect(page).toHaveURL(url(baseURL, `/portal/absence?child=${second.id}`));
  await expect(page.getByRole("combobox", { name: "Báo vắng cho" })).toHaveText(second.fullName);
  const later = addDays(day0, 30);
  await page.getByLabel("Từ ngày").fill(isoToDmy(later));
  await reason(page, "Lý do khác").click();
  await expect(page.getByLabel("Lý do cụ thể")).toBeVisible();
  await page.getByRole("button", { name: "Xem buổi học" }).click();
  await expect(page.getByTestId("absence-no-sessions")).toHaveText(
    "Không có buổi học nào trong những ngày này. Trung tâm vẫn ghi nhận báo vắng nếu được gửi.",
  );
  // "Lý do khác" needs the parent's words.
  await page.getByRole("button", { name: "Gửi báo vắng" }).click();
  await expect(page.getByText("Vui lòng nhập thông tin này.")).toBeVisible();
  await page.getByLabel("Lý do cụ thể").fill("Đi khám răng (mẫu)");
  await page.getByRole("button", { name: "Gửi báo vắng" }).click();
  await expect(page.getByTestId("absence-success")).toContainText(`ngày ${ddmmyyyy(later)}`);
  await expect(page.getByTestId("absence-success")).toContainText("Không có buổi học nào trong những ngày này.");
  const w2 = await portalAbsenceOf(SEED.A, second.id);
  expect(w2.reports.map((r) => r.reason)).toEqual(["Lý do khác: Đi khám răng (mẫu)"]);
  expect(w2.messages).toHaveLength(1);
});

test("a student reports for themself; a session that has started is refused with “contact the center”", async ({ page, baseURL }, info) => {
  const f = fixture!;
  await insertStartedSession(SEED.A, f);
  await portalSignIn(page, baseURL, CENTER_A.label, f.adult.phone);
  await page.goto(url(baseURL, "/portal/absence"));

  // AC5: no switcher, the student is "bạn".
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Báo vắng");
  await expect(page.getByText("Báo trước những ngày bạn sẽ vắng.", { exact: false })).toBeVisible();
  await expect(page.getByRole("combobox")).toHaveCount(0);

  // AC4: today's class has started: listed with the reason, refused, no send button.
  await reason(page, "Việc gia đình").click();
  await page.getByRole("button", { name: "Xem buổi học" }).click();
  const started = page.locator('[data-testid="absence-session"][data-blocked="started"]');
  await expect(started).toHaveCount(1);
  await expect(started).toContainText("Đã bắt đầu");
  const refusal = page.getByTestId("absence-refusal");
  await expect(refusal).toContainText("Buổi học trong những ngày này đã bắt đầu. Vui lòng liên hệ trung tâm để báo vắng.");
  await expect(page.getByRole("button", { name: "Gửi báo vắng" })).toHaveCount(0);
  await expectNoHorizontalScroll(page);
  await shot(page, info, "refusal-started");
  if (info.project.name === "phone" && process.env.SHOTS_DIR) {
    // 320 px: the five nav labels must fit (no horizontal scroll).
    await page.setViewportSize({ width: 320, height: 640 });
    await expectNoHorizontalScroll(page);
    await page.getByRole("navigation", { name: "Điều hướng chính" }).screenshot({ path: `${process.env.SHOTS_DIR}/nav-320.png` });
    await page.setViewportSize({ width: 375, height: 667 });
  }
  expect((await portalAbsenceOf(SEED.A, f.adult.id)).reports).toHaveLength(0);

  // From tomorrow on it goes through; the confirmation goes to the student.
  const day1 = localDay(f.sessions[0].startsAt);
  await expect(refusal).toBeFocused();
  await page.getByRole("button", { name: "Báo vắng từ ngày mai" }).click();
  await expect(page.getByLabel("Từ ngày")).toHaveValue(isoToDmy(day1));
  await expect(page.getByRole("heading", { name: "Buổi học sẽ vắng" })).toBeFocused();
  await expect(page.getByTestId("absence-session")).toHaveCount(1);
  await page.getByRole("button", { name: "Gửi báo vắng" }).click();
  await expect(page.getByTestId("absence-success")).toContainText(`Trung tâm đã ghi nhận báo vắng của bạn ngày ${ddmmyyyy(day1)}.`);
  await expect(page.getByTestId("absence-success")).toContainText("trung tâm sẽ gửi tin nhắn xác nhận.");
  const w = await portalAbsenceOf(SEED.A, f.adult.id);
  expect(w.reports.map((r) => r.reason)).toEqual(["Việc gia đình"]);
  expect(w.messages).toEqual([{ id: expect.any(String), recipient_kind: "student", status: "queued", job: true }]);
});

test("another family's child is a 404, and so is a student account asking for someone else", async ({ page, baseURL }) => {
  const f = fixture!;
  await portalSignIn(page, baseURL, CENTER_A.label, f.guardianPhone);
  await grantPortalConsentIfAsked(page);
  await page.goto(url(baseURL, `/portal/absence?child=${f.classmate.id}`));
  await expect(page.getByText(NOT_FOUND)).toBeVisible();
  await expect(page.locator("body")).not.toContainText(f.classmate.fullName);
  await page.goto(url(baseURL, `/portal/absence?child=${f.adult.id}`));
  await expect(page.getByText(NOT_FOUND)).toBeVisible();
});
