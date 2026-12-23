import { mkdirSync } from "node:fs";
import {
  expect,
  test,
  type Locator,
  type Page,
  type TestInfo,
} from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  auditEntriesOf,
  clearSettings,
  putSetting,
  SEED,
  seedUser,
  settingRowsOf,
} from "./db";
import { SESSION_COOKIE, signIn } from "./sign-in";
import { contentLoaded } from "./loaded";

// Settings → Center rules (issue #78, ADR 0013) on the seeded fake center A, at 375 px and 1280 px.
// The phone and desktop projects share the center, so each edits its own setting and cleans up.
// Quiet hours are only ever refused here (nothing is stored), so they are shared safely.
const A = SEED.A;
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
/** The setting this project edits: [key, label, unit-less new value]. */
const mine = (info: TestInfo) =>
  isDesktop(info)
    ? {
        key: "schedule.travel_buffer_minutes",
        label: "Thời gian di chuyển giữa các chi nhánh",
        value: "45",
        stored: 45,
        def: 30,
        other: 60,
      }
    : {
        key: "attendance.teacher_edit_days_after",
        label: "Giáo viên được sửa điểm danh trong",
        value: "2",
        stored: 2,
        def: 1,
        other: 3,
      };
const url = (baseURL: string | undefined) =>
  centerUrl(baseURL, CENTER_A.label, "/staff/settings/rules");
const row = (page: Page, key: string) => page.locator(`[data-rule="${key}"]`);
async function pick(scope: Locator, name: string, option: string) {
  await scope.getByRole("combobox", { name }).click();
  await scope.page().getByRole("option", { name: option, exact: true }).click();
}

test.afterEach(async ({}, info) => {
  await clearSettings(A, [mine(info).key]);
});

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({
    path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`,
    fullPage: true,
  });
}

async function noOverflow(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
  ).toBeLessThanOrEqual(0);
}

test("owner sees every group with current values and badges, and screenshots", async ({
  page,
  baseURL,
}, info) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  await expect(
    page.getByRole("heading", { level: 1, name: "Quy định của trung tâm" }),
  ).toBeVisible();
  for (const g of [
    "Tin nhắn tự động",
    "Học phí",
    "Lịch học",
    "Chăm sóc học viên",
    "Tư vấn và bán hàng",
    "Cổng phụ huynh và học viên",
  ]) {
    await expect(
      page.getByRole("heading", { level: 2, name: g, exact: true }),
    ).toBeVisible();
  }
  // Default values, the "not applied yet" mark for a setting no story reads yet.
  const quiet = row(page, "messaging.quiet_hours_start_minute");
  await expect(
    quiet.getByRole("group", { name: "Không gửi tin nhắn từ" }),
  ).toBeVisible();
  await expect(quiet.getByRole("combobox", { name: "Giờ" })).toHaveText("21");
  await expect(quiet.getByRole("combobox", { name: "Phút" })).toHaveText("00");
  await expect(quiet.getByText("Đã thay đổi")).toHaveCount(0);
  await expect(
    row(page, "payments.overdue_grace_days").getByText("Chưa có tác dụng"),
  ).toBeVisible();
  await expect(quiet.getByText("Chưa có tác dụng")).toHaveCount(0);
  await expect(
    page.getByRole("navigation", { name: "Nhóm quy định" }).getByRole("link"),
  ).toHaveCount(6);
  await expect(page.getByText("Chưa có thay đổi nào để lưu.")).toHaveCount(6);
  await expect(
    page.getByRole("button", { name: "Lưu" }).first(),
  ).toBeDisabled();
  await expect(page.getByRole("button", { name: "Lưu" })).toHaveCount(6);
  // No raw message key leaks into the page (a missing translation shows its key).
  await expect(page.getByText(/centerRules\.|shell\.roles/)).toHaveCount(0);
  await expect(
    row(page, "payments.record_roles").getByText("Kế toán"),
  ).toBeVisible();
  await noOverflow(page);
  await shot(page, info, "center-rules");
  for (const group of [
    "messages",
    "tuition",
    "schedule",
    "student_care",
    "sales",
    "portal",
  ]) {
    await page.locator(`[data-group="${group}"]`).screenshot({
      path: process.env.SHOTS_DIR
        ? `${process.env.SHOTS_DIR}/group-${group}-${isDesktop(info) ? 1280 : 375}.png`
        : undefined,
    });
  }
});

test("owner changes a value, sees it saved with an audit entry, then goes back to the default", async ({
  page,
  baseURL,
}, info) => {
  const m = mine(info);
  // The seed may already store this key (version 1); start from the default so the save is version 1.
  await clearSettings(A, [m.key]);
  const since = new Date(Date.now() - 1000);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  await contentLoaded(page);
  const field = row(page, m.key);
  await expect(field.getByText("Đã thay đổi")).toHaveCount(0);
  await field.getByLabel(m.label, { exact: true }).fill(m.value);
  const group = field.locator("xpath=ancestor::form");
  await expect(
    page
      .locator(
        `[data-group="${await group.evaluate((f) => f.closest("[data-group]")!.getAttribute("data-group"))}"]`,
      )
      .getByText("Có thay đổi chưa lưu"),
  ).toBeVisible();
  await group.getByRole("button", { name: "Lưu" }).click();
  await expect(group.getByRole("status")).toHaveText("Đã lưu quy định.");
  await expect(field.getByText("Đã thay đổi")).toBeVisible();
  await expect(field.getByLabel(m.label, { exact: true })).toHaveValue(m.value);
  expect(await settingRowsOf(A, [m.key])).toEqual([
    { key: m.key, value: m.stored, version: 1 },
  ]);
  let audit = (
    await auditEntriesOf(A, seedUser(A, "owner").id, "setting.changed", since)
  ).filter((e) => e.entity_id === m.key);
  expect(audit).toHaveLength(1);
  expect(audit[0].data).toMatchObject({
    setting: m.key,
    oldValue: m.def,
    newValue: m.stored,
    wasDefault: true,
    isDefault: false,
  });
  await noOverflow(page);

  await field.getByRole("button", { name: /^Dùng mặc định/ }).click();
  await expect(field.getByText("Đã thay đổi")).toHaveCount(0);
  await expect(field.getByLabel(m.label, { exact: true })).toHaveValue(
    String(m.def),
  );
  expect(await settingRowsOf(A, [m.key])).toEqual([]);
  audit = (
    await auditEntriesOf(A, seedUser(A, "owner").id, "setting.changed", since)
  ).filter((e) => e.entity_id === m.key);
  expect(audit).toHaveLength(2);
  expect(audit[0].data).toMatchObject({
    oldValue: m.stored,
    newValue: m.def,
    isDefault: true,
  });
});

test("an invalid value is refused next to the field and nothing is stored", async ({
  page,
  baseURL,
}, info) => {
  const m = mine(info);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  // Negative number: out of range.
  const field = row(page, m.key);
  await field.getByLabel(m.label, { exact: true }).fill("-1");
  await field
    .locator("xpath=ancestor::form")
    .getByRole("button", { name: "Lưu" })
    .click();
  await expect(field.getByLabel(m.label, { exact: true })).toBeFocused();
  await expect(
    page.getByText("Chưa lưu được. Vui lòng kiểm tra các ô báo lỗi."),
  ).toBeVisible();
  await expect(field.getByRole("alert")).toHaveText(
    "Giá trị phải nằm trong khoảng cho phép.",
  );
  expect(await settingRowsOf(A, [m.key])).toEqual([]);
  // Quiet hours start equal to end: the error sits next to the end field.
  const start = row(page, "messaging.quiet_hours_start_minute");
  const end = row(page, "messaging.quiet_hours_end_minute");
  await pick(start, "Giờ", "07");
  await pick(start, "Phút", "00");
  await start
    .locator("xpath=ancestor::form")
    .getByRole("button", { name: "Lưu" })
    .click();
  await expect(end.getByRole("alert")).toHaveText(
    "Giờ bắt đầu và giờ kết thúc không được trùng nhau.",
  );
  await expect(end.getByRole("combobox", { name: "Giờ" })).toBeFocused();
  await expect(start.getByRole("alert")).toHaveCount(0);
  expect(
    await settingRowsOf(A, [
      "messaging.quiet_hours_start_minute",
      "messaging.quiet_hours_end_minute",
    ]),
  ).toEqual([]);
  await noOverflow(page);
  await shot(page, info, "center-rules-error");
});

test("a stale version is refused with a reload hint", async ({
  page,
  baseURL,
}, info) => {
  const m = mine(info);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  const field = row(page, m.key);
  await field.getByLabel(m.label, { exact: true }).fill(m.value);
  // Someone else stores a value after this page loaded.
  await putSetting(A, m.key, m.other);
  await field
    .locator("xpath=ancestor::form")
    .getByRole("button", { name: "Lưu" })
    .click();
  await expect(field.getByRole("alert")).toContainText(
    "vừa được người khác thay đổi",
  );
  await expect(page.getByRole("button", { name: "Tải lại" })).toBeVisible();
  expect(await settingRowsOf(A, [m.key])).toEqual([
    { key: m.key, value: m.other, version: 1 },
  ]);
  await page.getByRole("button", { name: "Tải lại" }).click();
  await expect(
    row(page, m.key).getByLabel(m.label, { exact: true }),
  ).toHaveValue(String(m.other));
});

test("Dùng mặc định keeps what was typed into the other fields of the group", async ({
  page,
  baseURL,
}, info) => {
  const m = mine(info);
  await putSetting(A, m.key, m.stored);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  const field = row(page, m.key);
  const group = field.locator("xpath=ancestor::form");
  const otherKey = isDesktop(info)
    ? "pay.period_start_day"
    : "attendance.opens_minutes_before";
  const otherInput = row(page, otherKey).getByRole("spinbutton");
  const typed = "5";
  await otherInput.fill(typed);
  await field.getByRole("button", { name: /^Dùng mặc định/ }).click();
  await expect(field.getByLabel(m.label, { exact: true })).toHaveValue(
    String(m.def),
  );
  await expect(otherInput).toHaveValue(typed);
  await expect(group.getByRole("button", { name: "Lưu" })).toBeEnabled();
});

test("at 375 px the controls are 44 px tall and the save bar stays in view", async ({
  page,
  baseURL,
}, info) => {
  test.skip(isDesktop(info), "phone only");
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  const tall = async (loc: Locator) => {
    await expect(loc.first()).toBeVisible();
    const n = await loc.count();
    expect(n, String(loc)).toBeGreaterThan(0);
    for (let i = 0; i < n; i++)
      expect(
        (await loc.nth(i).boundingBox())!.height,
        `${i}`,
      ).toBeGreaterThanOrEqual(43.5);
  };
  await tall(page.getByRole("link", { name: "Học phí", exact: true }));
  await tall(page.locator('[data-rule="payments.record_roles"] label'));
  await tall(
    row(page, "messaging.payment_reminder_days_before").getByRole("button", {
      name: /^Bỏ mốc/,
    }),
  );
  // A reset button exists once a value is stored.
  await putSetting(A, mine(info).key, mine(info).stored);
  await page.reload();
  await tall(
    row(page, mine(info).key).getByRole("button", { name: /^Dùng mặc định/ }),
  );
  const group = row(page, mine(info).key).locator("xpath=ancestor::form");
  const save = group.getByRole("button", { name: "Lưu" });
  await row(page, "payments.receipt_number_format").scrollIntoViewIfNeeded();
  const tallGroup = page.locator('[data-group="tuition"]');
  await tallGroup.scrollIntoViewIfNeeded();
  const box = (await tallGroup
    .getByRole("button", { name: "Lưu" })
    .boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(
    page.viewportSize()!.height + 1,
  );
  expect(await save.count()).toBe(1);
});

test("a branch manager sees the screen read-only", async ({
  page,
  baseURL,
}, info) => {
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  if (!isDesktop(info))
    await page.getByRole("button", { name: "Mở menu" }).click();
  const nav = page.getByRole("navigation");
  await expect(
    nav.getByRole("link", { name: "Quy định của trung tâm" }).first(),
  ).toBeVisible();
  await expect(
    nav.getByRole("link", { name: "Cài đặt", exact: true }),
  ).toHaveCount(0);
  await page.goto(url(baseURL));
  await expect(
    page.getByRole("heading", { level: 1, name: "Quy định của trung tâm" }),
  ).toBeVisible();
  await expect(
    page.getByText(
      "Chỉ chủ trung tâm được thay đổi các quy định này. Bạn chỉ có thể xem.",
    ),
  ).toBeVisible();
  const quiet = row(page, "messaging.quiet_hours_start_minute");
  await expect(quiet.getByTestId("rule-value")).toHaveText("21:00");
  await expect(
    row(page, "payments.record_roles").getByTestId("rule-value"),
  ).toHaveText(/Chủ trung tâm, .*Kế toán/);
  await expect(
    page.locator(
      "main input, main select, main [role=combobox], main textarea",
    ),
  ).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Lưu" })).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: /^Dùng mặc định/ }),
  ).toHaveCount(0);
  await noOverflow(page);
  await shot(page, info, "center-rules-read-only");
});

for (const role of ["accountant", "teacher", "sales", "hr"]) {
  test(`${role}: no menu entry, the page refuses and the save answers forbidden`, async ({
    page,
    baseURL,
    browser,
  }, info) => {
    // Capture a real save from the owner (its Server Action id and body), then replay it as `role`.
    const m = mine(info);
    const owner = await browser.newContext({
      viewport: page.viewportSize() ?? undefined,
    });
    const op = await owner.newPage();
    await signIn(op, baseURL, CENTER_A.label, "owner");
    await op.goto(url(baseURL));
    const sent = op.waitForRequest(
      (r) => r.method() === "POST" && !!r.headers()["next-action"],
    );
    await op
      .locator(`[data-rule="${m.key}"]`)
      .getByLabel(m.label, { exact: true })
      .fill(m.value);
    await op
      .locator(`[data-rule="${m.key}"]`)
      .locator("xpath=ancestor::form")
      .getByRole("button", { name: "Lưu" })
      .click();
    const req = await sent;
    await expect(
      op.locator(`[data-rule="${m.key}"]`).getByText("Đã thay đổi"),
    ).toBeVisible();
    await clearSettings(A, [m.key]);
    await owner.close();

    await signIn(page, baseURL, CENTER_A.label, role);
    if (!isDesktop(info))
      await page.getByRole("button", { name: "Mở menu" }).click();
    await expect(
      page.getByRole("link", { name: "Quy định của trung tâm" }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("link", { name: "Cài đặt", exact: true }),
    ).toHaveCount(0);
    await page.goto(url(baseURL));
    await expect(
      page.getByText("Bạn không có quyền xem trang này"),
    ).toBeVisible();
    await expect(page.getByLabel(m.label, { exact: true })).toHaveCount(0);

    const cookie = (await page.context().cookies())
      .filter((c) => c.name === SESSION_COOKIE)
      .map((c) => `${c.name}=${c.value}`)
      .join("; ");
    const h = req.headers();
    const res = await page.request.fetch(
      url(baseURL).replace(/^https?:\/\/[^/]+/, new URL(baseURL!).origin),
      {
        method: "POST",
        headers: {
          host: new URL(url(baseURL)).host,
          cookie,
          "next-action": h["next-action"],
          "content-type": h["content-type"],
          accept: "text/x-component",
        },
        data: req.postData() ?? "",
      },
    );
    expect(await res.text()).toContain("auth.forbidden");
    expect(await settingRowsOf(A, [m.key])).toEqual([]);
  });
}
