import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { addDays, localToUtc, mondayOf } from "../../src/features/classes/plan";
import { formatDateRange, todayIn } from "../../src/lib/format/date";
import { CENTER_A, centerUrl } from "./center-url";
import {
  auditEntriesOf,
  auditEntriesOfEntity,
  deleteHolidays,
  deleteRoomBookingFixtures,
  insertHoliday,
  insertRoomBookingFixture,
  insertRoomSessionFixture,
  roomBookingsNoted,
  SEED,
  seedUser,
} from "./db";
import { expectHydrated } from "./hydrated";
import { signIn } from "./sign-in";

// Room calendar and bookings (issue #107) on the seeded fake center A, at phone (375 px) and
// desktop (1280 px): the week of a branch with classes and bookings per room and closed days
// (AC1, AC6); booking a room, the clash with a class and with another booking shown, the room's
// capacity (AC2, AC3); moving and cancelling, with the audit entries (AC4); HR, accountants and
// teachers read only, a teacher only their own (AC5). Each project works in its own week far
// ahead, with every booking marked by a note prefix, and removes what it made.
const VN = "Asia/Ho_Chi_Minh";
const [B1] = SEED.A.branches.map((b) => b.id);
const { rooms, teachers, classes } = SEED.A.records.schedule;
const [R101, R102] = rooms;
const [T1, T2] = teachers;
const TN1A = classes.find((c) => c.code === "TN1-A")!;

const desktop = (info: TestInfo) => info.project.name === "desktop";
// Unique per project and per repeat, so parallel workers (and --repeat-each) never share a fixture.
const tag = (info: TestInfo) => `${info.project.name} #${info.repeatEachIndex}`;
const mark = (info: TestInfo) => `Kiểm thử đặt phòng ${tag(info)} (mẫu)`;
/** The Monday of this project's week, 400 or 420 days ahead (nothing is planned there). */
const weekOf = (info: TestInfo) => mondayOf(addDays(todayIn(VN), (desktop(info) ? 400 : 420) + 14 * info.repeatEachIndex));
const SEQ = (info: TestInfo) => (desktop(info) ? [91, 92] : [93, 94]).map((n) => n + 10 * info.repeatEachIndex);
const display = (iso: string) => iso.split("-").reverse().join("/");
/** Fills the booking form's date and times from two 'YYYY-MM-DDTHH:mm' values on the same day. */
const setWhen = async (dialog: ReturnType<Page["getByRole"]>, start: string, end: string) => {
  await dialog.getByLabel("Ngày", { exact: true }).fill(display(start.slice(0, 10)));
  await dialog.getByLabel("Giờ bắt đầu", { exact: true }).fill(start.slice(11));
  await dialog.getByLabel("Giờ kết thúc", { exact: true }).fill(end.slice(11));
};
const at = (date: string, time: string) => localToUtc(date, time, VN).toISOString();
const url = (baseURL: string | undefined, info: TestInfo, week = weekOf(info)) => centerUrl(baseURL, CENTER_A.label, `/staff/rooms/calendar?branch=${B1}&week=${week}`);
/** Opens the week and waits until the calendar is hydrated, so the first click on an entry is not lost (#583). */
const openWeek = async (page: Page, baseURL: string | undefined, info: TestInfo) => {
  await page.goto(url(baseURL, info));
  await expectHydrated(page.getByTestId("calendar-week"));
};
const items = (page: Page) => page.locator('[data-testid="calendar-item"]:visible');
const holidayName = (info: TestInfo) => `Nghỉ kiểm thử đặt phòng ${tag(info)} (mẫu)`;

test.beforeEach(async ({}, info) => {
  await deleteRoomBookingFixtures(SEED.A, { notePrefix: mark(info), sessions: { classId: TN1A.id, sequenceNos: SEQ(info) } });
  await deleteHolidays(SEED.A, { names: [holidayName(info)] });
});
test.afterEach(async ({}, info) => {
  await deleteRoomBookingFixtures(SEED.A, { notePrefix: mark(info), sessions: { classId: TN1A.id, sequenceNos: SEQ(info) } });
  await deleteHolidays(SEED.A, { names: [holidayName(info)] });
});

/** A class session of teacher 1 in room 101 on Tuesday 18:00-19:30 and two bookings in room 102 on Wednesday. */
async function fixtures(info: TestInfo) {
  const week = weekOf(info);
  const tue = addDays(week, 1);
  const wed = addDays(week, 2);
  const [seq] = SEQ(info);
  await insertRoomSessionFixture(SEED.A, { classId: TN1A.id, branchId: B1, roomId: R101.id, teacherId: T1.id, sequenceNo: seq, startsAt: at(tue, "18:00"), endsAt: at(tue, "19:30") });
  await insertRoomBookingFixture(SEED.A, {
    branchId: B1, roomId: R102.id, startsAt: at(wed, "09:00"), endsAt: at(wed, "10:00"), purpose: "trial", peopleCount: 6, teacherId: T1.id, note: `${mark(info)} A`,
  });
  await insertRoomBookingFixture(SEED.A, {
    branchId: B1, roomId: R102.id, startsAt: at(wed, "11:00"), endsAt: at(wed, "12:00"), purpose: "meeting", peopleCount: 3, teacherId: T2.id, note: `${mark(info)} B`,
  });
}

async function noHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
}

test("AC1, AC6: the week shows classes and bookings per room, closed days and works at both widths", async ({ page, baseURL }, info) => {
  await fixtures(info);
  const week = weekOf(info);
  await insertHoliday(SEED.A, { name: holidayName(info), branchId: B1, startDate: addDays(week, 4) });
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await openWeek(page, baseURL, info);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Lịch phòng học");
  await expect(page.getByTestId("calendar-week")).toHaveText(`Tuần ${formatDateRange(week, addDays(week, 6))}`);

  // The desktop grid or the phone list, not both.
  await expect(page.getByTestId(desktop(info) ? "calendar-grid" : "calendar-list")).toBeVisible();
  await expect(page.getByTestId(desktop(info) ? "calendar-list" : "calendar-grid")).toBeHidden();

  await expect(items(page)).toHaveCount(3);
  const session = items(page).filter({ hasText: "Lớp TN1-A" });
  await expect(session).toContainText("18:00–19:30");
  const trial = items(page).filter({ hasText: "Học thử · 6 người" });
  await expect(trial).toContainText("09:00–10:00");
  await expect(items(page).filter({ hasText: "Họp · 3 người" })).toContainText("11:00–12:00");
  if (desktop(info)) {
    // Rooms by days: the session sits in room 101's row, the bookings in room 102's.
    await expect(page.locator(`[data-room="${R101.id}"]`)).toContainText("Lớp TN1-A");
    await expect(page.locator(`[data-room="${R102.id}"]`)).toContainText("Học thử · 6 người");
    await expect(page.locator(`[data-room="${R102.id}"]`)).not.toContainText("Lớp TN1-A");
  } else {
    // Stacked list: each entry names its room.
    await expect(session).toContainText(R101.name);
    await expect(trial).toContainText(R102.name);
    expect((await trial.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
  // The closed day is shown.
  await expect(page.locator('[data-testid="calendar-closed"]:visible')).toHaveCount(1);
  await expect(page.locator('[data-testid="calendar-closed"]:visible')).toContainText("Ngày nghỉ");

  // Details of a booking.
  await trial.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Học thử");
  await expect(dialog).toContainText("6");
  await expect(dialog).toContainText(T1.fullName);
  await dialog.getByRole("button", { name: "Đóng", exact: true }).first().click();
  await expect(dialog).toBeHidden();

  // Week navigation: the next week is empty.
  await page.getByRole("link", { name: "Tuần sau" }).click();
  await expect(page.getByTestId("calendar-week")).toHaveText(`Tuần ${formatDateRange(addDays(week, 7), addDays(week, 13))}`);
  await expect(items(page)).toHaveCount(0);
  await noHorizontalScroll(page);
});

test("AC2, AC3: booking a room; a clash with a class or a booking is refused and shows the clashing item; over capacity is refused", async ({ page, baseURL }, info) => {
  await fixtures(info);
  const week = weekOf(info);
  const tue = addDays(week, 1);
  const thu = addDays(week, 3);
  const fri = addDays(week, 4);
  await insertHoliday(SEED.A, { name: holidayName(info), branchId: B1, startDate: fri });
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await openWeek(page, baseURL, info);

  const open = async () => {
    await page.getByRole("button", { name: "Đặt phòng", exact: true }).first().click();
    return page.getByRole("dialog");
  };
  const fill = async (dialog: ReturnType<Page["getByRole"]>, v: { room: string; purpose?: string; start: string; end: string; people: string; note?: string }) => {
    await dialog.getByRole("combobox", { name: "Phòng học", exact: true }).click();
    await page.getByRole("option", { name: new RegExp(`^${v.room}`) }).click();
    if (v.purpose) {
      await dialog.getByRole("combobox", { name: "Mục đích", exact: true }).click();
      await page.getByRole("option", { name: v.purpose, exact: true }).click();
    }
    await setWhen(dialog, v.start, v.end);
    await dialog.getByLabel("Số người", { exact: true }).fill(v.people);
    await dialog.getByLabel("Ghi chú", { exact: true }).fill(v.note ?? `${mark(info)} lần thử`);
  };

  // A clash with the class session (Tuesday 18:00-19:30 in room 101).
  let dialog = await open();
  await fill(dialog, { room: R101.name, start: `${tue}T18:30`, end: `${tue}T19:30`, people: "4" });
  await dialog.getByRole("button", { name: "Đặt phòng", exact: true }).click();
  const clashes = dialog.getByTestId("booking-clashes");
  await expect(clashes).toContainText("Lớp TN1-A");
  await expect(clashes).toContainText("18:00–19:30");
  await expect(dialog).toContainText("Phòng đã có lớp học hoặc lượt đặt phòng khác");
  expect(await roomBookingsNoted(SEED.A, `${mark(info)} lần thử`)).toHaveLength(0);

  // Over capacity (room 101 holds 12) on the closed Friday: the warning shows and does not block.
  await fill(dialog, { room: R101.name, purpose: "Họp", start: `${fri}T09:00`, end: `${fri}T10:00`, people: String(R101.capacity + 1) });
  await expect(dialog.getByTestId("booking-closed-warning")).toContainText("là ngày nghỉ");
  await dialog.getByRole("button", { name: "Đặt phòng", exact: true }).click();
  await expect(dialog).toContainText(`tối đa ${R101.capacity} người`);
  expect(await roomBookingsNoted(SEED.A, `${mark(info)} lần thử`)).toHaveLength(0);

  // A good booking on the closed day (allowed), then it shows on the calendar.
  await dialog.getByLabel("Số người", { exact: true }).fill(String(R101.capacity));
  await dialog.getByLabel("Ghi chú", { exact: true }).fill(`${mark(info)} đặt thành công`);
  await dialog.getByRole("button", { name: "Đặt phòng", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Đã đặt phòng.")).toBeVisible();
  const made = items(page).filter({ hasText: `Họp · ${R101.capacity} người` });
  await expect(made).toHaveCount(1);
  await expect(made).toContainText("09:00–10:00");
  const stored = await roomBookingsNoted(SEED.A, `${mark(info)} đặt thành công`);
  expect(stored).toHaveLength(1);
  expect(stored[0]).toMatchObject({ status: "booked", room_id: R101.id, people_count: R101.capacity });
  const created = await auditEntriesOf(SEED.A, seedUser(SEED.A, "owner").id, "room_booking.created", new Date(Date.now() - 60_000));
  const entry = created.find((e) => e.entity_id === stored[0].id);
  expect(entry).toBeTruthy();
  expect(JSON.stringify(entry!.data)).not.toContain("đặt thành công");

  // A clash with that booking: shown with its purpose and time.
  dialog = await open();
  await fill(dialog, { room: R101.name, purpose: "Kiểm tra đầu vào", start: `${fri}T09:30`, end: `${fri}T10:30`, people: "2" });
  await dialog.getByRole("button", { name: "Đặt phòng", exact: true }).click();
  await expect(dialog.getByTestId("booking-clashes")).toContainText("Họp");
  await expect(dialog.getByTestId("booking-clashes")).toContainText("09:00–10:00");
  // Touching times are no clash: it starts when the other ends.
  await setWhen(dialog, `${fri}T10:00`, `${fri}T11:00`);
  await dialog.getByLabel("Ghi chú", { exact: true }).fill(`${mark(info)} liền kề`);
  await dialog.getByRole("button", { name: "Đặt phòng", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(items(page).filter({ hasText: "Kiểm tra đầu vào · 2 người" })).toHaveCount(1);
  expect(thu).toBeTruthy();
  await noHorizontalScroll(page);
});

test("AC4: moving and cancelling a booking are logged", async ({ page, baseURL }, info) => {
  await fixtures(info);
  const week = weekOf(info);
  const wed = addDays(week, 2);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await openWeek(page, baseURL, info);
  // Audit entries are read by this project's own booking id, never by user and time, so other workers' entries do not count.
  const meeting = (await roomBookingsNoted(SEED.A, `${mark(info)} B`))[0];

  // Move the 11:00 meeting to 15:00-16:00 (same room).
  await items(page).filter({ hasText: "Họp · 3 người" }).click();
  await page.getByRole("button", { name: "Sửa hoặc dời" }).click();
  const dialog = page.getByRole("dialog");
  await setWhen(dialog, `${wed}T15:00`, `${wed}T16:00`);
  await dialog.getByRole("button", { name: "Lưu", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Đã lưu lượt đặt phòng.")).toBeVisible();
  const moved = items(page).filter({ hasText: "Họp · 3 người" });
  await expect(moved).toContainText("15:00–16:00");
  const updated = await auditEntriesOfEntity(SEED.A, "room_booking.updated", meeting.id);
  expect(updated).toHaveLength(1);
  expect(updated[0].data).toMatchObject({ moved: true, fields: ["startsAt", "endsAt"], previousStartsAt: at(wed, "11:00"), startsAt: at(wed, "15:00") });

  // A move onto the 09:00 trial in the same room is refused with that booking shown.
  await moved.click();
  await page.getByRole("button", { name: "Sửa hoặc dời" }).click();
  await setWhen(dialog, `${wed}T09:30`, `${wed}T10:30`);
  await dialog.getByRole("button", { name: "Lưu", exact: true }).click();
  await expect(dialog.getByTestId("booking-clashes")).toContainText("Học thử");
  await dialog.locator("form").getByRole("button", { name: "Đóng", exact: true }).click();
  await expect(dialog).toBeHidden();

  // Cancel it: asked first, then gone from the calendar but kept (status cancelled) and logged.
  await moved.click();
  await page.getByRole("button", { name: "Hủy đặt phòng", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "Hủy lượt đặt phòng?" })).toBeVisible();
  await dialog.getByRole("button", { name: "Giữ lại" }).click();
  await expect(dialog).toBeHidden();
  await expect(moved).toHaveCount(1);
  await moved.click();
  await page.getByRole("button", { name: "Hủy đặt phòng", exact: true }).click();
  await dialog.getByRole("button", { name: "Hủy đặt phòng", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Đã hủy lượt đặt phòng.")).toBeVisible();
  await expect(items(page).filter({ hasText: "Họp · 3 người" })).toHaveCount(0);
  const kept = (await roomBookingsNoted(SEED.A, `${mark(info)} B`))[0];
  expect(kept).toMatchObject({ status: "cancelled", version: 3 });
  const cancelled = await auditEntriesOfEntity(SEED.A, "room_booking.cancelled", meeting.id);
  expect(cancelled.map((e) => e.entity_id)).toEqual([kept.id]);
  await noHorizontalScroll(page);
});

test("overnight booking: typing a new start date key by key moves the end date by the same days (#515)", async ({ page, baseURL }, info) => {
  const week = weekOf(info);
  const mon = week;
  const tue = addDays(week, 1);
  const thu = addDays(week, 3);
  await insertRoomBookingFixture(SEED.A, {
    branchId: B1, roomId: R102.id, startsAt: at(mon, "22:00"), endsAt: at(tue, "06:00"), purpose: "meeting", peopleCount: 2, note: `${mark(info)} đêm`,
  });
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await openWeek(page, baseURL, info);
  await items(page).filter({ hasText: "Họp · 2 người" }).first().click();
  await page.getByRole("button", { name: "Sửa hoặc dời" }).click();
  const dialog = page.getByRole("dialog");
  const start = dialog.getByLabel("Ngày bắt đầu", { exact: true });
  const end = dialog.getByLabel("Ngày kết thúc", { exact: true });
  await expect(end).toHaveValue(display(tue));
  // Select the start date and type the new one key by key: every keystroke reaches the form.
  await start.click();
  await page.keyboard.press("ControlOrMeta+a");
  await start.pressSequentially(display(thu), { delay: 20 });
  await expect(start).toHaveValue(display(thu));
  // Monday -> Thursday is three days, so Tuesday becomes Friday.
  await expect(end).toHaveValue(display(addDays(week, 4)));
  await dialog.getByRole("button", { name: "Lưu", exact: true }).click();
  await expect(dialog).toBeHidden();
  const [row] = await roomBookingsNoted(SEED.A, `${mark(info)} đêm`);
  expect(new Date(row.starts_at).toISOString()).toBe(at(thu, "22:00"));
  expect(new Date(row.ends_at).toISOString()).toBe(at(addDays(week, 4), "06:00"));
});

test("AC5: HR and accountants only read; a teacher sees only their own bookings and sessions; sales book", async ({ page, baseURL, context }, info) => {
  await fixtures(info);
  for (const role of ["hr", "accountant"] as const) {
    await context.clearCookies();
    await signIn(page, baseURL, CENTER_A.label, role);
    await openWeek(page, baseURL, info);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Lịch phòng học");
    await expect(page.getByTestId("calendar-read-only")).toHaveText("Bạn chỉ xem được lịch phòng học.");
    await expect(page.getByRole("button", { name: "Đặt phòng", exact: true })).toHaveCount(0);
    await expect(items(page)).toHaveCount(3);
    await items(page).filter({ hasText: "Học thử · 6 người" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("Học thử");
    await expect(dialog.getByRole("button", { name: "Sửa hoặc dời" })).toHaveCount(0);
    await expect(dialog.getByRole("button", { name: "Hủy đặt phòng" })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Đóng", exact: true }).first().click();
  }

  // The teacher login is teacher 1: their trial and their own session, not teacher 2's meeting.
  await context.clearCookies();
  await signIn(page, baseURL, CENTER_A.label, "teacher");
  await openWeek(page, baseURL, info);
  await expect(page.getByTestId("calendar-read-only")).toContainText("Bạn chỉ thấy các buổi học bạn dạy");
  await expect(page.getByRole("button", { name: "Đặt phòng", exact: true })).toHaveCount(0);
  await expect(items(page)).toHaveCount(2);
  await expect(items(page).filter({ hasText: "Học thử · 6 người" })).toHaveCount(1);
  await expect(items(page).filter({ hasText: "Lớp TN1-A" })).toHaveCount(1);
  await expect(items(page).filter({ hasText: "Họp" })).toHaveCount(0);
  await noHorizontalScroll(page);

  // Sales book at their own branch (branch 2).
  await context.clearCookies();
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/rooms/calendar"));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Lịch phòng học");
  await expect(page.getByRole("button", { name: "Đặt phòng", exact: true }).first()).toBeVisible();
  await noHorizontalScroll(page);
});
