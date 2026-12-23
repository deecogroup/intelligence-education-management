import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { addDays, toLocal } from "../../src/features/classes/plan";
import { todayIn } from "../../src/lib/format/date";
import { CENTER_A, centerUrl } from "./center-url";
import { isoToDmy } from "./date-fields";
import {
  bookMakeupPlace,
  deleteAttendanceOfClass,
  deleteClassesCoded,
  deleteMakeupSchedulingOf,
  deleteTrialFixtures,
  insertAttendance,
  insertLeadFixture,
  insertTimetableFixture,
  insertTrialPlace,
  makeupCreditsOf,
  makeupCreditState,
  SEED,
  syncMakeupMarks,
  trialPlacesOf,
  withMakeupSettingLock,
  type RosterFixture,
} from "./db";
import { signIn } from "./sign-in";

// #399 on the seeded fake center A, at 375 and 1280 px. Items 1 and 7:
// (1) moving a session to another day and cancelling one name the one-day guests (a make-up credit, a trial lead) in the
//     dialog, the button states the cost, the result lists who to contact; their bookings are undone;
// (7) the class form offers "Thông báo cho phụ huynh/học viên" for a room change (ticked), not for a name change, unticked with a
//     hint for a teacher change; the history says "Đã thông báo" / "Chưa thông báo".
const VN = "Asia/Ho_Chi_Minh";
const A = SEED.A;
const [B1] = A.branches;
const { teachers, rooms } = A.records.schedule;
const [T1, T2] = teachers;
const [starters] = A.records.courses;
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const tag = (info: TestInfo) => (isDesktop(info) ? "D" : "P");
const makeupName = (info: TestInfo) => `Học Viên Học Bù Một Ngày ${tag(info)} (Mẫu)`;
const trialName = (info: TestInfo) => `Học Viên Học Thử Một Ngày ${tag(info)} (Mẫu)`;

test.use({ deviceScaleFactor: 2 });

/** Optional screenshots for the PR (SHOTS_DIR=...): the open dialog, in a tall window so nothing scrolls. */
async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: size.width, height: 2000 });
  const dialog = page.getByRole("dialog");
  const target = (await dialog.count()) > 0 ? dialog : null;
  const path = `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`;
  await (target ? target.screenshot({ path }) : page.screenshot({ path, fullPage: true }));
  await page.setViewportSize(size);
}
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
async function pick(page: Page, scope: ReturnType<Page["getByRole"]>, label: string, option: string) {
  await scope.getByRole("combobox", { name: label, exact: true }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}
const sessionRow = (page: Page, info: TestInfo, n: number) => (isDesktop(info) ? page.locator(`[data-session="${n}"]`) : page.locator(`[data-session-card="${n}"]`));

const fixtures: RosterFixture[] = [];
let studentIds: string[] = [];
const leadNames: string[] = [];
const created: string[] = [];
test.afterAll(async () => {
  await deleteMakeupSchedulingOf(A, studentIds);
  for (const f of fixtures) await deleteAttendanceOfClass(A, f.classId);
  const all = fixtures.splice(0).reverse();
  await deleteTrialFixtures(A, { leadNames, classes: all });
  await deleteClassesCoded(A, created);
});

test("moving to another day and cancelling a session name the one-day guests, undo their bookings and list who to contact", async ({ page, baseURL }, info) => {
  await withMakeupSettingLock("shared", async () => {
    const now = new Date();
    const MAKEUP_NAME = makeupName(info);
    const TRIAL_NAME = trialName(info);
    // The phone and desktop runs use the same teacher: their lessons are a week apart so they never clash.
    const off = isDesktop(info) ? 0 : 7;
    const stamp = Date.now().toString(36);
    const base = { branchId: B1.id, courseId: starters.id, teacherId: T1.id, startDate: addDays(todayIn(VN, now), -7) };
    const homeAt = new Date(now.getTime() - 3 * 3_600_000);
    const home = await insertTimetableFixture(A, { ...base, code: `E2E-SG-H${tag(info)}-${stamp}`.slice(0, 30), names: [MAKEUP_NAME], sessions: [{ startsAt: homeAt, endsAt: new Date(homeAt.getTime() + 3_600_000) }] });
    // The host class: two lessons on different days, 3 and 6 days ahead, at 07:00 UTC (14:00 local).
    // 14:00 on purpose: the seeded timetable has teacher 1 teaching at 17:30-19:30 on Mondays, Wednesdays and Fridays,
    // so an evening slot would clash (and need a manager's reason) on whichever weekday the run happens to fall.
    const at = (days: number) => new Date(`${addDays(todayIn(VN, now), days)}T07:00:00.000Z`);
    const host = await insertTimetableFixture(A, {
      ...base,
      code: `E2E-SG-C${tag(info)}-${stamp}`.slice(0, 30),
      names: ["Học Viên Lớp Thường (Mẫu)"],
      sessions: [3 + off, 6 + off].map((d) => ({ startsAt: at(d), endsAt: new Date(at(d).getTime() + 90 * 60_000) })),
    });
    fixtures.push(home, host);
    const makeup = home.students[0];
    studentIds = [makeup.id];
    await insertAttendance(A, home.sessionIds[0], [{ studentId: makeup.id, status: "excused" }]);
    await syncMakeupMarks(A, home.sessionIds[0], [makeup.id]);
    const [credit] = await makeupCreditsOf(A, makeup.id);
    await bookMakeupPlace(A, { creditId: credit.id, sessionId: host.sessionIds[0], day: toLocal(at(3 + off), VN).date });
    const leadId = await insertLeadFixture(A, { name: TRIAL_NAME, branchId: B1.id, assignee: null });
    leadNames.push(TRIAL_NAME);
    await insertTrialPlace(A, { classId: host.classId, studentId: leadId, sessionId: host.sessionIds[0] });

    await signIn(page, baseURL, CENTER_A.label, "branch_manager");
    await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/classes/${host.classId}`));
    const dialog = page.getByRole("dialog");

    // Cancel session 2 first: it has no guests, so the dialog says nothing about them.
    await sessionRow(page, info, 2).locator("[data-cancel-session]").click();
    await expect(dialog.getByRole("heading", { name: "Hủy buổi 2" })).toBeVisible();
    await expect(dialog.getByTestId("session-guests-warning")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Đóng" }).first().click();

    // Move session 1 to the next day: both guests are named, with their tags.
    await sessionRow(page, info, 1).locator("[data-move-session]").click();
    await expect(dialog.getByRole("heading", { name: "Dời buổi 1" })).toBeVisible();
    await expect(dialog.getByTestId("session-guests-warning")).toHaveCount(0);
    await dialog.getByLabel("Ngày học").fill(isoToDmy(addDays(todayIn(VN, now), 4 + off)));
    const warning = dialog.getByTestId("session-guests-warning");
    await expect(warning).toContainText("Buổi này có 2 học viên đặt chỗ một ngày");
    await expect(warning.locator('[data-guest-kind="makeup"]')).toContainText(MAKEUP_NAME);
    await expect(warning.locator('[data-guest-kind="makeup"]')).toContainText("Học bù");
    await expect(warning.locator('[data-guest-kind="trial"]')).toContainText(TRIAL_NAME);
    await expect(warning.locator('[data-guest-kind="trial"]')).toContainText("Học thử");
    await expect(warning).toContainText("Hệ thống không tự gửi tin nhắn cho các học viên này");
    await expect(dialog.getByRole("button", { name: "Dời buổi học và hủy 2 lịch đặt" })).toBeEnabled();
    await noOverflow(page);
    await shot(page, info, "move-guests");
    // The same day, another time: nothing is undone.
    await dialog.getByLabel("Ngày học").fill(isoToDmy(toLocal(at(3 + off), VN).date));
    await dialog.getByLabel("Giờ bắt đầu").fill("16:00");
    await dialog.getByLabel("Giờ kết thúc").fill("17:00");
    await expect(warning).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Dời buổi học", exact: true })).toBeEnabled();
    await dialog.getByLabel("Ngày học").fill(isoToDmy(addDays(todayIn(VN, now), 4 + off)));
    await dialog.getByLabel("Giờ bắt đầu").fill("14:00");
    await dialog.getByLabel("Giờ kết thúc").fill("15:30");
    await expect(warning).toBeVisible();
    await dialog.getByRole("button", { name: "Dời buổi học và hủy 2 lịch đặt" }).click();

    // The result: who to contact, with the next step for each.
    const result = page.getByTestId("session-editor-result");
    await expect(result.getByRole("heading", { name: /^Đã dời buổi 1 sang / })).toBeVisible();
    const list = result.getByTestId("session-guests-result");
    await expect(list).toContainText("Đã hủy lịch đặt của 2 học viên.");
    await expect(list.getByRole("link", { name: `Xếp lịch học bù cho ${MAKEUP_NAME}` })).toHaveAttribute("href", `/staff/students/${makeup.id}`);
    await expect(list.getByRole("link", { name: `Đặt lịch học thử cho ${TRIAL_NAME}` })).toBeVisible();
    await noOverflow(page);
    await shot(page, info, "move-result");
    expect((await makeupCreditState(A, credit.id)).status).toBe("available");
    expect(await trialPlacesOf(A, leadId)).toHaveLength(0);
    await result.getByRole("button", { name: "Đóng" }).first().click();
    await expect(result).toBeHidden();
    // A moved session can still be moved or cancelled.
    await expect(sessionRow(page, info, 1)).toContainText("Đã dời");
    await expect(sessionRow(page, info, 1).locator("[data-move-session]")).toBeVisible();
    await expect(sessionRow(page, info, 1).locator("[data-cancel-session]")).toBeVisible();
    // Cancel session 2 (no guests): the cancel button names no cost, and the session loses its buttons.
    await sessionRow(page, info, 2).locator("[data-cancel-session]").click();
    await dialog.getByRole("checkbox", { name: /Thêm một buổi học vào cuối lịch/ }).uncheck();
    await pick(page, dialog, "Lý do", "Giáo viên bận");
    await expect(dialog.getByTestId("session-guests-warning")).toHaveCount(0);
    await dialog.getByRole("button", { name: "Hủy buổi học", exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(sessionRow(page, info, 2)).toContainText("Đã hủy");
    await expect(sessionRow(page, info, 2).locator("[data-cancel-session]")).toHaveCount(0);
  });
});

/** A class with sessions on Wednesdays and Fridays from 1 January of the year (a Wednesday in 2031 and 2059). */
async function createClass(page: Page, baseURL: string | undefined, info: TestInfo, times: [string, string] = ["18:00", "19:30"]): Promise<string> {
  const year = isDesktop(info) ? 2031 : 2059;
  const code = `E2E-SG-F${tag(info)}-${Date.now().toString(36)}`.slice(0, 30);
  created.push(code);
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/classes"));
  await page.getByRole("button", { name: "Thêm lớp học" }).first().click();
  const dialog = page.getByRole("dialog");
  await pick(page, dialog, "Khóa học", starters.name);
  await dialog.getByLabel("Mã lớp").fill(code);
  await dialog.getByLabel("Tên lớp").fill("Lớp Thông Báo E2E");
  await dialog.getByLabel("Ngày khai giảng").fill(isoToDmy(`${year}-01-01`));
  const slot1 = dialog.getByRole("group", { name: "Khung giờ 1" });
  await pick(page, slot1, "Thứ", "Thứ Tư");
  await slot1.getByLabel("Giờ bắt đầu").fill(times[0]);
  await slot1.getByLabel("Giờ kết thúc").fill(times[1]);
  await pick(page, dialog, "Giáo viên", T1.fullName);
  const room = rooms.find((r) => r.branchId === B1.id)!;
  await pick(page, dialog, "Phòng học", `${room.name} (${room.capacity} chỗ)`);
  await dialog.getByLabel("Sĩ số tối đa").fill("10");
  await dialog.getByRole("button", { name: "Lưu" }).click();
  await expect(dialog).toBeHidden();
  return code;
}

test("the class form offers the notice box for a room or teacher change, not for a name change; the history says whether families were told", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  const code = await createClass(page, baseURL, info);
  const dialog = page.getByRole("dialog");
  const edit = async () => {
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/classes"));
    await page.getByRole("button", { name: `Sửa lớp học ${code}` }).first().click();
    await expect(dialog.getByRole("heading", { name: new RegExp(code) })).toBeVisible();
  };
  const current = rooms.find((r) => r.branchId === B1.id)!;
  const other = rooms.find((r) => r.branchId === B1.id && r.id !== current.id)!;

  // A name change only: no box.
  await edit();
  await dialog.getByLabel("Tên lớp").fill("Lớp Thông Báo E2E (đổi tên)");
  await expect(dialog.getByTestId("class-notice-box")).toHaveCount(0);
  await expect(dialog.getByText("Chỉ đổi được ngày khai giảng và lịch học hằng tuần khi lớp chưa có buổi học đã dạy hoặc đã điểm danh.").first()).toBeVisible();
  await dialog.getByRole("button", { name: "Lưu" }).click();
  await expect(dialog).toBeHidden();

  // A room change: the box is there and ticked.
  await edit();
  await pick(page, dialog, "Phòng học", `${other.name} (${other.capacity} chỗ)`);
  const box = dialog.getByTestId("class-notice-box");
  await expect(box).toBeVisible();
  await expect(box.getByRole("checkbox", { name: "Thông báo cho phụ huynh/học viên" })).toBeChecked();
  await expect(box).toContainText("phòng học mới");
  await noOverflow(page);
  await shot(page, info, "class-form-room");
  await dialog.getByRole("button", { name: "Lưu" }).click();
  await expect(dialog).toBeHidden();

  // A teacher change: unticked, with the hint to call first; saved without telling.
  await edit();
  await pick(page, dialog, "Giáo viên", T2.fullName);
  await expect(box).toBeVisible();
  await expect(box.getByRole("checkbox")).not.toBeChecked();
  await expect(box).toContainText("Nên gọi điện giải thích với phụ huynh trước");
  await shot(page, info, "class-form-teacher");
  await dialog.getByRole("button", { name: "Lưu" }).click();
  await expect(dialog).toBeHidden();

  // The history of the class.
  await page.getByRole("link", { name: `Xem buổi học của lớp ${code}` }).click();
  const history = page.getByTestId("class-change-history");
  const told = history.locator('[data-change="class_update"]:visible').filter({ hasText: "Đổi phòng học" });
  const untold = history.locator('[data-change="class_update"]:visible').filter({ hasText: "Đổi giáo viên" });
  await expect(told.getByTestId("class-update-notified")).toContainText("Đã thông báo");
  await expect(untold.getByTestId("class-update-notified")).toContainText("Chưa thông báo");
  await expect(told).toContainText(`${current.name} → ${other.name}`);
  await noOverflow(page);
  await shot(page, info, "class-history");
});

test("Save waits for the families box: a fast save after a room change is not possible until the preview answers", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  const code = await createClass(page, baseURL, info, ["20:00", "21:30"]); // another hour: no clash with the classes of the other tests
  const dialog = page.getByRole("dialog");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/classes"));
  await page.getByRole("button", { name: `Sửa lớp học ${code}` }).first().click();
  await expect(dialog.getByRole("heading", { name: new RegExp(code) })).toBeVisible();
  // Slow every server action, so the preview answers well after the edit.
  await page.route("**/*", async (route) => {
    if (route.request().method() === "POST" && route.request().headers()["next-action"]) await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  const current = rooms.find((r) => r.branchId === B1.id)!;
  const other = rooms.find((r) => r.branchId === B1.id && r.id !== current.id)!;
  await pick(page, dialog, "Phòng học", `${other.name} (${other.capacity} chỗ)`);
  const save = dialog.getByRole("button", { name: "Lưu" });
  await expect(save).toBeDisabled();
  await expect(dialog.getByTestId("class-notice-box")).toBeVisible();
  await expect(save).toBeEnabled();
  await expect(dialog.getByRole("checkbox", { name: "Thông báo cho phụ huynh/học viên" })).toBeChecked();
});

test("an invalid edit shows the server's field error (no retry box), and clearing the start date is refused instead of saved silently", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  const code = await createClass(page, baseURL, info, ["21:30", "22:30"]);
  const dialog = page.getByRole("dialog");
  const edit = async () => {
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/classes"));
    await page.getByRole("button", { name: `Sửa lớp học ${code}` }).first().click();
    await expect(dialog.getByRole("heading", { name: new RegExp(code) })).toBeVisible();
  };
  const save = () => dialog.getByRole("button", { name: "Lưu" });

  // A second slot overlapping the first: the real message shows, no "Thử lại" box, Save stays off until fixed.
  await edit();
  await dialog.getByRole("button", { name: "Thêm khung giờ" }).click();
  const slot2 = dialog.getByRole("group", { name: "Khung giờ 2" });
  await pick(page, slot2, "Thứ", "Thứ Tư");
  await slot2.getByLabel("Giờ bắt đầu").fill("22:00");
  await slot2.getByLabel("Giờ kết thúc").fill("23:00");
  await expect(dialog.getByText("Khung giờ này trùng với khung giờ 1 trong cùng ngày.").first()).toBeVisible();
  await expect(dialog.getByTestId("class-preview-failed")).toHaveCount(0);
  await expect(save()).toBeDisabled();
  await slot2.getByLabel("Giờ bắt đầu").fill("23:00");
  await slot2.getByLabel("Giờ kết thúc").fill("23:30");
  await expect(dialog.getByText("Khung giờ này trùng với khung giờ 1")).toHaveCount(0);

  // Start date cleared and the room changed: the server refuses the empty date; nothing is saved with "do not tell".
  await edit();
  const current = rooms.find((r) => r.branchId === B1.id)!;
  const other = rooms.find((r) => r.branchId === B1.id && r.id !== current.id)!;
  await dialog.getByLabel("Ngày khai giảng").fill("");
  await pick(page, dialog, "Phòng học", `${other.name} (${other.capacity} chỗ)`);
  await save().click();
  await expect(dialog).toBeVisible();
  await expect(dialog.locator("[id$='-startDate-error']")).toBeVisible();
});

test("move and cancel wait for the guest check: submit is disabled while checking", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  const code = await createClass(page, baseURL, info, ["16:00", "17:00"]);
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/classes"));
  await page.getByRole("link", { name: `Xem buổi học của lớp ${code}` }).click();
  await page.route("**/*", async (route) => {
    if (route.request().method() === "POST" && route.request().headers()["next-action"]) await new Promise((r) => setTimeout(r, 1500));
    await route.continue();
  });
  await sessionRow(page, info, 1).locator("[data-cancel-session]").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Hủy buổi 1" })).toBeVisible();
  const submit = dialog.locator("form button[type=submit]");
  await expect(submit).toBeDisabled();
  await expect(submit).toBeEnabled({ timeout: 15000 });
});
