import { mkdirSync } from "node:fs";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { auditEntriesOf, deleteClassesCoded, deleteHolidays, insertHoliday, SEED, seedUser } from "./db";
import { signIn } from "./sign-in";
import { contentLoaded } from "./loaded";
import { isoToDmy } from "./date-fields";

// One-off session changes (issue #101) on the seeded fake center A, at 375 and 1280 px. A branch
// manager makes a class far ahead (24 sessions, Mondays and Wednesdays), moves a session onto a
// closed day and sees the clash warning before saving (AC1), cancels a session with the
// replacement ticked by default and finds it after the last session (AC2), adds a one-off
// session (AC3), and sees each change in the history and the audit log (AC5). Taught sessions of
// the seeded class show no move or cancel (AC4); teacher, accountant and HR get no editor (the
// server answers 403 for them: tests/db/session-changes-service.test.ts). Each project works in
// its own year, so the phone and desktop runs never meet.
const [B1] = SEED.A.branches;
const { teachers, rooms, classes } = SEED.A.records.schedule;
const [starters] = SEED.A.records.courses;
const [, T2] = teachers;
const room102 = rooms.find((r) => r.branchId === B1.id && r.capacity === 16)!;
const tn1a = classes.find((c) => c.code === "TN1-A")!;
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
/** 1 January is a Monday in both years, and neither is a leap year: session 24 is Wednesday 21 March. */
const year = (info: TestInfo) => (isDesktop(info) ? 2029 : 2057);

test.use({ deviceScaleFactor: 2 });

const created: string[] = [];
test.beforeAll(async ({}, info) => {
  await deleteHolidays(SEED.A, { years: [year(info)] });
  // A closed day for the whole center, on a Thursday the class does not meet.
  await insertHoliday(SEED.A, { name: `Nghỉ E2E ${year(info)}`, branchId: null, startDate: `${year(info)}-02-15` });
});
test.afterAll(async ({}, info) => {
  await deleteClassesCoded(SEED.A, created);
  await deleteHolidays(SEED.A, { years: [year(info)] });
});

/** Optional screenshots for the PR (SHOTS_DIR=/mnt/project-files/screenshots/101). */
async function shot(page: Page, info: TestInfo, name: string, part?: Locator) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const path = `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`;
  await (part ? part.screenshot({ path }) : page.screenshot({ path, fullPage: true }));
}

const sessionRow = (page: Page, info: TestInfo, n: number) =>
  isDesktop(info) ? page.locator(`[data-session="${n}"]`) : page.locator(`[data-session-card="${n}"]`);
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

async function pick(page: Page, scope: ReturnType<Page["getByRole"]>, label: string, option: string) {
  await scope.getByRole("combobox", { name: label, exact: true }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

/** A class with 24 sessions on Mondays and Wednesdays from 1 January of the project's year. */
async function createClassWithSessions(page: Page, baseURL: string | undefined, info: TestInfo): Promise<string> {
  const code = `E2E-SC-${info.project.name}-${Date.now().toString(36)}`.slice(0, 30);
  created.push(code);
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/classes"));
  await page.getByRole("button", { name: "Thêm lớp học" }).first().click();
  const dialog = page.getByRole("dialog");
  await pick(page, dialog, "Khóa học", starters.name);
  await dialog.getByLabel("Mã lớp").fill(code);
  await dialog.getByLabel("Tên lớp").fill("Lớp Đổi Lịch E2E");
  await dialog.getByLabel("Ngày khai giảng").fill(isoToDmy(`${year(info)}-01-01`));
  const slot1 = dialog.getByRole("group", { name: "Khung giờ 1" });
  await pick(page, slot1, "Thứ", "Thứ Hai");
  await slot1.getByLabel("Giờ bắt đầu").fill("18:00");
  await slot1.getByLabel("Giờ kết thúc").fill("19:30");
  await dialog.getByRole("button", { name: "Thêm khung giờ" }).click();
  const slot2 = dialog.getByRole("group", { name: "Khung giờ 2" });
  await pick(page, slot2, "Thứ", "Thứ Tư");
  await slot2.getByLabel("Giờ bắt đầu").fill("18:00");
  await slot2.getByLabel("Giờ kết thúc").fill("19:30");
  await pick(page, dialog, "Giáo viên", T2.fullName);
  await pick(page, dialog, "Phòng học", `${room102.name} (16 chỗ)`);
  await dialog.getByLabel("Sĩ số tối đa").fill("12");
  await dialog.getByRole("button", { name: "Lưu" }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("link", { name: `Xem buổi học của lớp ${code}` }).click();
  await expect(page.getByTestId("class-session-count")).toHaveText("24 buổi");
  return code;
}

test("a branch manager moves a session onto a closed day, cancels one with its replacement and adds a one-off session", async ({ page, baseURL }, info) => {
  const since = new Date(Date.now() - 1000);
  const y = year(info);
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await createClassWithSessions(page, baseURL, info);
  const sessions = page.getByTestId("class-sessions");
  await expect(page.getByTestId("class-change-history-empty")).toBeVisible();
  await expect(page.getByTestId("class-planned-end")).toHaveText(`21/03/${y}`);
  await shot(page, info, "sessions-with-actions");

  // AC1: move session 3 (Monday 08/01) to the closed day: the clash panel warns, saving is allowed.
  await sessionRow(page, info, 3).locator("[data-move-session]").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Dời buổi 3" })).toBeVisible();
  await dialog.getByLabel("Ngày học").fill(isoToDmy(`${y}-02-15`));
  const warnings = dialog.getByTestId("clash-group-warning");
  await expect(warnings).toContainText(`Ngày nghỉ của trung tâm: Nghỉ E2E ${y}.`);
  await expect(dialog.getByRole("button", { name: "Dời buổi học" })).toBeEnabled();
  await noOverflow(page);
  await shot(page, info, "move-clash-warning", dialog);
  await pick(page, dialog, "Lý do (không bắt buộc)", "Phòng học không dùng được");
  await dialog.getByRole("button", { name: "Dời buổi học" }).click();
  await expect(dialog).toBeHidden();
  await expect(sessionRow(page, info, 3)).toContainText(`15/02/${y}`);
  await expect(sessionRow(page, info, 3)).toContainText("Đã dời");
  // The old values stay in the history.
  const history = page.getByTestId("class-change-history");
  await expect(history.locator('[data-change="moved"]:visible')).toHaveCount(1);
  await expect(history.locator('[data-change="moved"]:visible')).toContainText(`08/01/${y}`);
  await expect(history.locator('[data-change="moved"]:visible')).toContainText("Phòng học không dùng được");

  // AC2: cancel session 4 (Wednesday 10/01): the replacement is ticked and goes after the last session.
  await sessionRow(page, info, 4).locator("[data-cancel-session]").click();
  await expect(dialog.getByRole("heading", { name: "Hủy buổi 4" })).toBeVisible();
  const replacement = dialog.getByRole("checkbox", { name: /Thêm một buổi học vào cuối lịch/ });
  await expect(replacement).toBeChecked();
  await expect(dialog.getByTestId("replacement-when")).toContainText(`26/03/${y}`);
  await dialog.getByRole("button", { name: "Hủy buổi học" }).click();
  // A reason is required.
  await expect(dialog.getByText("Vui lòng chọn lý do hủy buổi học.")).toBeVisible();
  await pick(page, dialog, "Lý do", "Giáo viên bận");
  await shot(page, info, "cancel-with-replacement", dialog);
  await dialog.getByRole("button", { name: "Hủy buổi học" }).click();
  await expect(dialog).toBeHidden();
  await expect(sessionRow(page, info, 4)).toContainText("Đã hủy");
  await expect(page.getByTestId("class-session-count")).toHaveText("25 buổi");
  await expect(sessionRow(page, info, 25)).toContainText(`26/03/${y}`);
  await expect(sessionRow(page, info, 25)).toContainText("Đã lên lịch");
  await expect(page.getByTestId("class-planned-end")).toHaveText(`26/03/${y}`);
  await expect(history.locator('[data-change="cancelled"]:visible')).toHaveCount(1);
  await expect(history.locator('[data-change="replacement"]:visible')).toHaveCount(1);
  // A cancelled session has no more actions.
  await expect(sessionRow(page, info, 4).locator("[data-move-session]")).toHaveCount(0);

  // Cancel without a replacement: untick it; no session is added.
  await sessionRow(page, info, 5).locator("[data-cancel-session]").click();
  await dialog.getByRole("checkbox", { name: /Thêm một buổi học vào cuối lịch/ }).uncheck();
  await pick(page, dialog, "Lý do", "Trung tâm nghỉ");
  await dialog.getByRole("button", { name: "Hủy buổi học" }).click();
  await expect(dialog).toBeHidden();
  await expect(sessionRow(page, info, 5)).toContainText("Đã hủy");
  await expect(page.getByTestId("class-session-count")).toHaveText("25 buổi");

  // AC3: add a one-off session on Tuesday 27/03, inside the teacher's seeded availability (Tuesdays 08:00-12:00); it takes the next number.
  await sessions.getByTestId("add-session").click();
  await expect(dialog.getByRole("heading", { name: "Thêm buổi học" })).toBeVisible();
  await dialog.getByLabel("Ngày học").fill(isoToDmy(`${y}-03-27`));
  await dialog.getByLabel("Giờ bắt đầu").fill("09:00");
  await dialog.getByLabel("Giờ kết thúc").fill("10:30");
  await expect(dialog.getByTestId("clash-none")).toBeVisible();
  await shot(page, info, "add-session", dialog);
  await dialog.getByRole("button", { name: "Thêm buổi học" }).click();
  await expect(dialog).toBeHidden();
  await expect(sessionRow(page, info, 26)).toContainText(`27/03/${y}`);
  await expect(sessionRow(page, info, 26)).toContainText("09:00–10:30");
  await expect(page.getByTestId("class-planned-end")).toHaveText(`27/03/${y}`);
  await expect(history.locator('[data-change="added"]:visible')).toHaveCount(1);
  await noOverflow(page);
  await shot(page, info, "history");

  // AC5: the audit log has an entry per change (two for the cancel with a replacement).
  // Only this project's year: other specs (the closure re-plan, #102) sign in as the same branch manager in parallel.
  const user = seedUser(SEED.A, "branch_manager");
  const mine = async (action: string) =>
    (await auditEntriesOf(SEED.A, user.id, action, since)).filter((e) => String(e.data?.startsAt ?? "").startsWith(`${y}-`));
  expect(await mine("class_session.moved")).toHaveLength(1);
  expect(await mine("class_session.cancelled")).toHaveLength(2);
  const added = await mine("class_session.added");
  expect(added.map((e) => e.data?.kind).sort()).toEqual(["one_off", "replacement"]);
  // The note and names never reach the audit log.
  for (const e of added) expect(JSON.stringify(e.data)).not.toContain("Nghỉ E2E");
});

test("a taught session shows no move or cancel (AC4); teacher, accountant and HR get no editor (AC6)", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/classes/${tn1a.id}`));
  await expect(sessionRow(page, info, 1)).toContainText("Đã dạy");
  await expect(sessionRow(page, info, 1).locator("[data-move-session], [data-cancel-session]")).toHaveCount(0);
  // The same class has sessions still to teach: they can be changed.
  await expect(page.locator("[data-move-session]:visible").first()).toBeVisible();
  await expect(page.getByTestId("add-session")).toBeVisible();
  await shot(page, info, "taught-no-actions");

  for (const role of ["teacher", "accountant", "hr"]) {
    await page.context().clearCookies();
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/classes/${tn1a.id}`));
    await contentLoaded(page);
    if (role === "hr") {
      // HR reads sessions only where the permission map lets them; either way no editor.
      await expect(page.locator("[data-move-session], [data-cancel-session], [data-testid='add-session']")).toHaveCount(0);
      continue;
    }
    await expect(sessionRow(page, info, 1)).toBeVisible();
    await expect(page.locator("[data-move-session], [data-cancel-session]")).toHaveCount(0);
    await expect(page.getByTestId("add-session")).toHaveCount(0);
    await expect(page.getByTestId("class-change-history")).toHaveCount(0);
  }
});
