import { mkdirSync } from "node:fs";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { deleteClassesCoded, deleteHolidays, SEED } from "./db";
import { signIn } from "./sign-in";
import { isoToDmy } from "./date-fields";

// Closure re-plan (issue #102) on the seeded fake center A, at 375 and 1280 px. A branch manager
// makes a class (24 sessions, Mondays and Wednesdays) and a second class of the same teacher that
// starts on the Monday after the first one ends, adds a closure for their branch over the first
// Monday to Wednesday, sees the impact preview (AC1), confirms (AC2: both sessions cancelled, two
// replacements after the last session, AC3: the first one clashes with the teacher's other class
// and is created and flagged; the second is not flagged, a time outside the teacher's hours is
// only a note), clears the flag with a reason, then removes the closure and puts
// the sessions back (AC4). HR sees no buttons for any of it. Each project works in its own year
// with its own classes, and the closure is for branch 1 only, so no other spec is affected.
const [B1] = SEED.A.branches;
const { teachers, rooms } = SEED.A.records.schedule;
const [starters] = SEED.A.records.courses;
const [, T2] = teachers;
const room102 = rooms.find((r) => r.branchId === B1.id && r.capacity === 16)!;
const room101 = rooms.find((r) => r.branchId === B1.id && r.capacity === 12)!;
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const year = (info: TestInfo) => (isDesktop(info) ? 2031 : 2059);

/** The first Monday of the year and a date `days` later, as `YYYY-MM-DD`. */
function firstMonday(y: number): string {
  const d = new Date(Date.UTC(y, 0, 1));
  while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}
const plus = (date: string, days: number) => new Date(new Date(`${date}T00:00:00Z`).getTime() + days * 86_400_000).toISOString().slice(0, 10);
const dmy = (date: string) => `${date.slice(8, 10)}/${date.slice(5, 7)}/${date.slice(0, 4)}`;

test.use({ deviceScaleFactor: 2 });

const created: string[] = [];
test.beforeAll(async ({}, info) => {
  await deleteHolidays(SEED.A, { years: [year(info)] });
});
test.afterAll(async ({}, info) => {
  await deleteClassesCoded(SEED.A, created);
  await deleteHolidays(SEED.A, { years: [year(info)] });
});

/** Optional screenshots for the PR (SHOTS_DIR=/mnt/project-files/screenshots/102/). */
async function shot(page: Page, info: TestInfo, name: string, part?: Locator) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const path = `${dir.replace(/\/$/, "")}/${name}-${isDesktop(info) ? 1280 : 375}.png`;
  await (part ? part.screenshot({ path }) : page.screenshot({ path, fullPage: true }));
}
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
const sessionRow = (page: Page, info: TestInfo, n: number) => (isDesktop(info) ? page.locator(`[data-session="${n}"]`) : page.locator(`[data-session-card="${n}"]`));
const classRow = (page: Page, info: TestInfo, code: string) => (isDesktop(info) ? page.locator(`[data-class="${code}"]`) : page.locator(`[data-class-card="${code}"]`));
const holidayRow = (page: Page, info: TestInfo, name: string) => (isDesktop(info) ? page.locator(`[data-holiday="${name}"]`) : page.locator(`[data-holiday-card="${name}"]`));

async function pick(page: Page, scope: ReturnType<Page["getByRole"]>, label: string, option: string) {
  await scope.getByRole("combobox", { name: label, exact: true }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

type Slot = { weekday: string };
async function createClass(page: Page, baseURL: string | undefined, code: string, opts: { startDate: string; slots: Slot[]; room: { name: string; capacity: number } }) {
  created.push(code);
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/classes"));
  await page.getByRole("button", { name: "Thêm lớp học" }).first().click();
  const dialog = page.getByRole("dialog");
  await pick(page, dialog, "Khóa học", starters.name);
  await dialog.getByLabel("Mã lớp").fill(code);
  await dialog.getByLabel("Tên lớp").fill("Lớp Nghỉ Lễ E2E");
  await dialog.getByLabel("Ngày khai giảng").fill(isoToDmy(opts.startDate));
  for (const [i, slot] of opts.slots.entries()) {
    if (i > 0) await dialog.getByRole("button", { name: "Thêm khung giờ" }).click();
    const group = dialog.getByRole("group", { name: `Khung giờ ${i + 1}` });
    await pick(page, group, "Thứ", slot.weekday);
    await group.getByLabel("Giờ bắt đầu").fill("18:00");
    await group.getByLabel("Giờ kết thúc").fill("19:30");
  }
  await pick(page, dialog, "Giáo viên", T2.fullName);
  await pick(page, dialog, "Phòng học", `${opts.room.name} (${opts.room.capacity} chỗ)`);
  await dialog.getByLabel("Sĩ số tối đa").fill("12");
  await dialog.getByRole("button", { name: "Lưu" }).click();
  // A teacher clash or warning of the plan may ask for a reason; none expected for these classes.
  await expect(dialog).toBeHidden();
}

test("a branch manager adds a closure, previews and confirms the move, clears the flagged session and puts the sessions back", async ({ page, baseURL }, info) => {
  const y = year(info);
  const m1 = firstMonday(y);
  const w13 = plus(m1, 84); // the Monday after session 24 (Wednesday of week 12)
  const stamp = Date.now().toString(36);
  const codeA = `E2E-CR-A-${info.project.name}-${stamp}`.slice(0, 30);
  const codeB = `E2E-CR-B-${info.project.name}-${stamp}`.slice(0, 30);
  const closure = `Nghỉ Dời Lịch ${info.project.name} ${stamp}`;
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await createClass(page, baseURL, codeA, { startDate: m1, slots: [{ weekday: "Thứ Hai" }, { weekday: "Thứ Tư" }], room: room102 });
  // The same teacher teaches class B on Mondays from week 13: the first replacement of class A lands on it.
  await createClass(page, baseURL, codeB, { startDate: w13, slots: [{ weekday: "Thứ Hai" }], room: room101 });

  // AC1: adding the closure (Monday to Wednesday of week 1) opens the impact preview.
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/holidays?year=${y}`));
  await page.getByRole("button", { name: "Thêm ngày nghỉ" }).first().click();
  const form = page.getByRole("dialog");
  await form.getByLabel("Tên ngày nghỉ").fill(closure);
  await form.getByLabel("Từ ngày").fill(isoToDmy(m1));
  await form.getByLabel("Đến ngày").fill(isoToDmy(plus(m1, 2)));
  await form.getByRole("button", { name: "Lưu" }).click();
  const impact = page.getByTestId("replan-dialog");
  await expect(impact).toBeVisible();
  const klass = impact.locator(`[data-replan-class="${codeA}"]`);
  await expect(klass).toBeVisible();
  await expect(klass.locator("[data-replan-session]")).toHaveCount(2);
  await expect(klass.locator('[data-replan-session="1"]')).toContainText(`${dmy(m1)} 18:00 → ${dmy(w13)} 18:00`);
  await expect(klass.locator('[data-replan-session="2"]')).toContainText(`${dmy(plus(m1, 2))} 18:00 → ${dmy(plus(w13, 2))} 18:00`);
  // The first replacement meets the teacher's class B; the preview says so before anything is written.
  await expect(klass.locator('[data-replan-session="1"]')).toContainText("Giáo viên trùng lịch");
  await expect(klass.locator('[data-replan-session="1"] [data-flags]')).toHaveCount(1);
  // The second one meets nothing that needs fixing (outside the teacher's recorded hours is only a note).
  await expect(klass.locator('[data-replan-session="2"] [data-flags]')).toHaveCount(0);
  await expect(impact).toContainText("Hệ thống kiểm tra trùng lịch lần cuối khi bạn xác nhận");
  await noOverflow(page);
  await shot(page, info, "preview", impact);

  // AC2, AC3: confirm.
  await impact.getByTestId("replan-confirm").click();
  const result = impact.getByTestId("replan-result");
  await expect(result).toBeVisible();
  await expect(impact).toContainText("Đã hủy 2 buổi và thêm 2 buổi học thêm vào cuối lịch");
  await expect(result.getByTestId("replan-flagged")).toBeVisible();
  await shot(page, info, "result", impact);
  await impact.getByTestId("replan-close").click();
  await expect(impact).toBeHidden();
  // Nothing is pending on the closure any more.
  await expect(holidayRow(page, info, closure).getByTestId("holiday-pending")).toHaveCount(0);

  // The class list marks the class; the class shows the cancelled sessions, the replacements and the flag.
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/classes"));
  await expect(classRow(page, info, codeA).locator('[data-testid="class-flagged-count"]:visible')).toContainText("Cần xử lý: 1");
  await shot(page, info, "flagged-list");
  await classRow(page, info, codeA).getByRole("link", { name: `Xem buổi học của lớp ${codeA}` }).click();
  await expect(sessionRow(page, info, 1)).toContainText("Đã hủy");
  await expect(sessionRow(page, info, 2)).toContainText("Đã hủy");
  await expect(sessionRow(page, info, 25)).toContainText(dmy(w13));
  await expect(sessionRow(page, info, 25)).toContainText("Đã lên lịch");
  await expect(sessionRow(page, info, 26)).toContainText(dmy(plus(w13, 2)));
  await expect(page.getByTestId("class-planned-end")).toHaveText(dmy(plus(w13, 2)));
  await expect(page.getByTestId("class-flagged-badge")).toContainText("Cần xử lý: 1");
  await expect(sessionRow(page, info, 25).locator("[data-flagged-session]:visible")).toContainText("Giáo viên trùng lịch");
  await expect(sessionRow(page, info, 26).locator("[data-flagged-session]:visible")).toHaveCount(0);
  await noOverflow(page);
  await shot(page, info, "flagged-detail");

  // Clearing a teacher clash needs a reason from a manager; then the flag is gone.
  await sessionRow(page, info, 25).locator("[data-clear-flag]:visible").click();
  const clear = page.getByTestId("flag-clear-dialog");
  await clear.getByTestId("flag-clear-confirm").click();
  await expect(clear.getByText("Vui lòng chọn lý do.")).toBeVisible();
  await pick(page, clear, "Lý do vẫn giữ buổi học", "Quyết định của quản lý");
  await shot(page, info, "clear-flag", clear);
  await clear.getByTestId("flag-clear-confirm").click();
  await expect(clear).toBeHidden();
  await expect(sessionRow(page, info, 25).locator("[data-flagged-session]:visible")).toHaveCount(0);
  await expect(page.getByTestId("class-flagged-badge")).toHaveCount(0);

  // AC4: removing the closure changes nothing by itself; the restore offer puts the sessions back.
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/holidays?year=${y}`));
  await holidayRow(page, info, closure).getByRole("button", { name: `Xóa ngày nghỉ ${closure}` }).click();
  await expect(page.getByTestId("delete-restore-hint")).toContainText("Có 2 buổi học");
  await page.getByRole("dialog").getByRole("button", { name: "Xóa ngày nghỉ" }).click();
  const restore = page.getByTestId("restore-dialog");
  await expect(restore).toBeVisible();
  const restoreClass = restore.locator(`[data-restore-class="${codeA}"]`);
  await expect(restoreClass.locator("[data-restore-session]")).toHaveCount(2);
  await expect(restoreClass).toContainText("Đưa buổi học thêm về ngày cũ");
  await noOverflow(page);
  await shot(page, info, "restore-offer", restore);
  await restore.getByTestId("restore-confirm").click();
  await expect(restore.getByTestId("restore-result")).toBeVisible();
  await expect(restore).toContainText("Đã đưa 2 buổi về ngày cũ");
  await shot(page, info, "restore-result", restore);
  await restore.getByTestId("restore-close").click();
  await expect(restore).toBeHidden();

  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/classes"));
  await classRow(page, info, codeA).getByRole("link", { name: `Xem buổi học của lớp ${codeA}` }).click();
  // The replacements are back on their original days (moved); the cancelled sessions stay cancelled.
  await expect(sessionRow(page, info, 25)).toContainText(dmy(m1));
  await expect(sessionRow(page, info, 25)).toContainText("Đã dời");
  await expect(sessionRow(page, info, 26)).toContainText(dmy(plus(m1, 2)));
  await expect(sessionRow(page, info, 1)).toContainText("Đã hủy");
  // Session 24 (Wednesday of week 12) is the last one standing again.
  await expect(page.getByTestId("class-planned-end")).toHaveText(dmy(plus(m1, 79)));
});

test("HR reads the holiday calendar without any way to add, move or restore sessions", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "hr");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/holidays?year=${year(info)}`));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Lịch nghỉ");
  await expect(page.getByRole("button", { name: "Thêm ngày nghỉ" })).toHaveCount(0);
  await expect(page.getByTestId("replan-open")).toHaveCount(0);
  await expect(page.getByTestId("holiday-pending")).toHaveCount(0);
});
