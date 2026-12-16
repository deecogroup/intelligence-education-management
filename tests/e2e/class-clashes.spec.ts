import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { addDays, localToUtc, mondayOf } from "../../src/features/classes/plan";
import { formatDate, todayIn } from "../../src/lib/format/date";
import { CENTER_A, centerUrl } from "./center-url";
import { auditEntriesOf, deleteClassesCoded, deleteRoomBookingFixtures, insertRoomSessionFixture, SEED, seedUser } from "./db";
import { signIn } from "./sign-in";
import { isoToDmy } from "./date-fields";

// Clash panel of the create-class form (issue #100) on the seeded fake center A, at phone (375 px)
// and desktop (1280 px). A branch manager sees a teacher clash (named, same branch), a room double
// booking (blocks saving) and a warning (teacher outside their hours) inline with the date; after
// the room is freed the manager saves with a reason, and the audit entry is written. Sales see a
// teacher clash at another branch as "busy" only and cannot save it; a warning alone saves with no
// reason. Each project and repeat works in its own time window on Mondays far ahead and tags every
// fixture session with its own sequence numbers, and removes what it made.
const VN = "Asia/Ho_Chi_Minh";
const [B1, B2] = SEED.A.branches;
const { rooms, teachers, classes } = SEED.A.records.schedule;
const [starters] = SEED.A.records.courses;
const [T1, T2] = teachers;
const [R101, R102] = rooms.filter((r) => r.branchId === B1.id);
const R201 = rooms.find((r) => r.branchId === B2.id && r.capacity === 12)!;
const TN1A = classes.find((c) => c.code === "TN1-A")!;
const GTB1 = classes.find((c) => c.code === "GT-B1")!;

// Photos for the PR, sharp on phones too.
test.use({ deviceScaleFactor: 2 });

const slotIndex = (info: TestInfo) => (info.project.name === "phone" ? 0 : 1) + 2 * info.repeatEachIndex;
/** A time window of 90 minutes per project and repeat (Mondays), so classes made in parallel never meet. */
const WINDOWS = [
  { start: "06:00", end: "07:30" },
  { start: "08:00", end: "09:30" },
  { start: "10:00", end: "11:30" },
  { start: "12:00", end: "13:30" },
  { start: "14:00", end: "15:30" },
  { start: "16:00", end: "17:30" },
  { start: "20:00", end: "21:30" },
  { start: "22:00", end: "23:30" },
];
const windowOf = (info: TestInfo) => WINDOWS[slotIndex(info) % WINDOWS.length];
/** The first Monday of the class, far ahead and in the tenant's calendar. */
const START = () => mondayOf(addDays(todayIn(VN), 500));
const at = (date: string, time: string) => localToUtc(date, time, VN).toISOString();
const SEQ = (info: TestInfo) => [800, 801, 802].map((n) => n + 10 * slotIndex(info));
const codeFor = (info: TestInfo, who: string) => `E2E-CL-${who}-${info.project.name}${info.repeatEachIndex}-${Date.now().toString(36)}`.slice(0, 30);
const mark = (info: TestInfo) => `Kiểm thử trùng lịch ${info.project.name} #${info.repeatEachIndex} (mẫu)`;
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

const created: string[] = [];
test.afterEach(async ({}, info) => {
  await deleteClassesCoded(SEED.A, created.splice(0));
  await deleteRoomBookingFixtures(SEED.A, { notePrefix: mark(info), sessions: { classId: TN1A.id, sequenceNos: SEQ(info) } });
  await deleteRoomBookingFixtures(SEED.A, { notePrefix: mark(info), sessions: { classId: GTB1.id, sequenceNos: SEQ(info) } });
});
test.beforeEach(async ({}, info) => {
  await deleteRoomBookingFixtures(SEED.A, { notePrefix: mark(info), sessions: { classId: TN1A.id, sequenceNos: SEQ(info) } });
  await deleteRoomBookingFixtures(SEED.A, { notePrefix: mark(info), sessions: { classId: GTB1.id, sequenceNos: SEQ(info) } });
});

async function pick(page: Page, scope: Locator, label: string, option: string) {
  await scope.getByRole("combobox", { name: label }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

/** Opens the add form and fills everything a preview needs: Mondays in the project's window. */
async function fillForm(page: Page, info: TestInfo, o: { code: string; teacher: string; roomLabel: string }) {
  const w = windowOf(info);
  await page.getByRole("button", { name: "Thêm lớp học" }).first().click();
  const dialog = page.getByRole("dialog");
  await pick(page, dialog, "Khóa học", starters.name);
  await dialog.getByLabel("Mã lớp").fill(o.code);
  await dialog.getByLabel("Tên lớp").fill(`Lớp Kiểm Thử Trùng Lịch (mẫu)`);
  await dialog.getByLabel("Ngày khai giảng").fill(isoToDmy(START()));
  const slot1 = dialog.getByRole("group", { name: "Khung giờ 1" });
  await pick(page, slot1, "Thứ", "Thứ Hai");
  await slot1.getByLabel("Giờ bắt đầu").fill(w.start);
  await slot1.getByLabel("Giờ kết thúc").fill(w.end);
  await pick(page, dialog, "Giáo viên", o.teacher);
  await pick(page, dialog, "Phòng học", o.roomLabel);
  await dialog.getByLabel("Sĩ số tối đa").fill("10");
  return dialog;
}

/** The viewport with the panel scrolled to the top of the form dialog (optional; SHOTS_DIR=/tmp/shots100). */
async function shot(page: Page, info: TestInfo, target: Locator, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  await target.evaluate((el) => el.scrollIntoView({ block: "start" }));
  await page.screenshot({ path: `${dir}/${name}-${info.project.name === "phone" ? 375 : 1280}.png` });
}

test("a branch manager sees the teacher clash and a blocking room clash inline, frees the room, then saves with a reason (audited)", async ({ page, baseURL }, info) => {
  const code = codeFor(info, "bm");
  const w = windowOf(info);
  const date1 = START();
  const date2 = addDays(date1, 7);
  const [s1, s2] = SEQ(info);
  // Teacher 2 teaches TN1-A in Phòng 101 on the first Monday; Phòng 102 is in use by GT-B1 on the second.
  await insertRoomSessionFixture(SEED.A, { classId: TN1A.id, branchId: B1.id, roomId: R101.id, teacherId: T2.id, sequenceNo: s1, startsAt: at(date1, w.start), endsAt: at(date1, w.end) });
  await insertRoomSessionFixture(SEED.A, { classId: GTB1.id, branchId: B1.id, roomId: R102.id, teacherId: T1.id, sequenceNo: s2, startsAt: at(date2, w.start), endsAt: at(date2, w.end) });
  created.push(code);
  const since = new Date(Date.now() - 1000);

  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/classes"));
  const dialog = await fillForm(page, info, { code, teacher: T2.fullName, roomLabel: `${R102.name} (16 chỗ)` });
  const panel = dialog.getByTestId("clash-panel");
  const items = panel.getByTestId("clash-item");

  // The clashes appear inline with the date and the clashing item.
  const teacherItem = panel.locator(`[data-testid="clash-item"][data-kind="teacher"][data-date="${date1}"]`);
  await expect(teacherItem).toContainText(formatDate(date1));
  await expect(teacherItem).toContainText(`${w.start}–${w.end}`);
  await expect(teacherItem).toContainText(`Giáo viên đang dạy lớp TN1-A – ${TN1A.name}`);
  const roomItem = panel.locator(`[data-testid="clash-item"][data-kind="room"][data-date="${date2}"]`);
  await expect(roomItem).toContainText(formatDate(date2));
  await expect(roomItem).toContainText(`Phòng học đã có lớp GT-B1 – ${GTB1.name}`);
  // Room double booking blocks: the group says so, and Lưu is off.
  await expect(panel.getByTestId("clash-group-block")).toContainText("Không lưu được");
  await expect(panel.getByTestId("clash-group-override")).toContainText("Cần quản lý xác nhận");
  await expect(dialog.getByRole("button", { name: "Lưu", exact: true })).toBeDisabled();
  expect(await items.count()).toBeGreaterThanOrEqual(2);
  await noOverflow(page);
  await shot(page, info, panel, "clash-panel-blocked");

  // Free the room (as another planner would) and change the maximum: the panel asks again.
  await deleteRoomBookingFixtures(SEED.A, { notePrefix: mark(info), sessions: { classId: GTB1.id, sequenceNos: [s2] } });
  await dialog.getByLabel("Sĩ số tối đa").fill("11");
  await expect(panel.getByTestId("clash-group-block")).toHaveCount(0);
  await expect(teacherItem).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Lưu", exact: true })).toBeEnabled();

  // A teacher outside their hours is only a warning, shown beside the teacher clash.
  await expect(panel.getByTestId("clash-group-warning")).toContainText("Cần lưu ý");
  await expect(panel.locator('[data-testid="clash-item"][data-kind="teacher_unavailable"]').first()).toContainText("ngoài giờ giáo viên có thể dạy");
  await shot(page, info, panel, "clash-panel-override");

  // Saving needs a reason.
  await dialog.getByRole("button", { name: "Lưu", exact: true }).click();
  await expect(dialog.getByText("Vui lòng chọn lý do để lưu lớp.")).toBeVisible();
  await expect(dialog).toBeVisible();
  await pick(page, dialog, "Lý do vẫn lưu lớp", "Giáo viên đồng ý");
  await dialog.getByRole("button", { name: "Lưu", exact: true }).click();
  await expect(dialog).toBeHidden();

  const row = info.project.name === "desktop" ? page.locator(`[data-class="${code}"]`) : page.locator(`[data-class-card="${code}"]`);
  await expect(row).toContainText("Lớp Kiểm Thử Trùng Lịch (mẫu)");
  // Parallel projects write their own entries: ours is the one at this project's first session.
  const entries = (await auditEntriesOf(SEED.A, seedUser(SEED.A, "branch_manager").id, "class.clash_overridden", since)).filter((e) => e.data?.firstStartsAt === at(date1, w.start));
  expect(entries).toHaveLength(1);
  expect(entries[0].data).toMatchObject({ reasonCode: "teacher_agreed", via: "class_created", kinds: ["teacher"], clashCount: 1, teacherIds: [T2.id] });
  expect(entries[0].branch_id).toBe(B1.id);
  expect(JSON.stringify(entries[0].data)).not.toContain("TN1-A");
});

test("sales see a teacher clash at another branch as 'busy' only, are told a manager must save it, and cannot", async ({ page, baseURL }, info) => {
  const code = codeFor(info, "sales");
  const w = windowOf(info);
  const date1 = START();
  const [s1] = SEQ(info);
  // Teacher 1 teaches TN1-A at branch 1 on the first Monday; the class being made is at branch 2.
  await insertRoomSessionFixture(SEED.A, { classId: TN1A.id, branchId: B1.id, roomId: R101.id, teacherId: T1.id, sequenceNo: s1, startsAt: at(date1, w.start), endsAt: at(date1, w.end) });
  created.push(code);

  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/classes"));
  const dialog = await fillForm(page, info, { code, teacher: T1.fullName, roomLabel: `${R201.name} (12 chỗ)` });
  const panel = dialog.getByTestId("clash-panel");
  const busy = panel.locator(`[data-testid="clash-item"][data-kind="teacher"][data-date="${date1}"]`);
  await expect(busy).toContainText("Giáo viên bận ở chi nhánh khác vào giờ này.");
  await expect(busy).toContainText(formatDate(date1));
  // The other branch's class is never named.
  await expect(panel).not.toContainText("TN1-A");
  await expect(panel).not.toContainText(TN1A.name);
  await expect(panel).not.toContainText(R101.name);
  await expect(panel).toContainText("Vui lòng nhờ quản lý chi nhánh hoặc chủ trung tâm lưu lớp này.");
  await expect(panel.getByRole("combobox", { name: "Lý do vẫn lưu lớp" })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Lưu", exact: true })).toBeDisabled();
  await noOverflow(page);
  await shot(page, info, panel, "clash-panel-sales");
});

test("a warning alone does not block: a teacher outside their hours is shown, and the class saves with no reason", async ({ page, baseURL }, info) => {
  const code = codeFor(info, "warn");
  created.push(code);
  const since = new Date(Date.now() - 1000);
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/classes"));
  const dialog = await fillForm(page, info, { code, teacher: T2.fullName, roomLabel: `${R102.name} (16 chỗ)` });
  const panel = dialog.getByTestId("clash-panel");
  await expect(panel.getByTestId("clash-group-warning")).toContainText("Cần lưu ý");
  await expect(panel.getByTestId("clash-group-block")).toHaveCount(0);
  await expect(panel.getByTestId("clash-group-override")).toHaveCount(0);
  await expect(panel).toContainText("Lớp vẫn lưu được.");
  await expect(panel.getByRole("combobox", { name: "Lý do vẫn lưu lớp" })).toHaveCount(0);
  await noOverflow(page);
  await shot(page, info, panel, "clash-panel-warning");
  await dialog.getByRole("button", { name: "Lưu", exact: true }).click();
  await expect(dialog).toBeHidden();
  const row = info.project.name === "desktop" ? page.locator(`[data-class="${code}"]`) : page.locator(`[data-class-card="${code}"]`);
  await expect(row).toBeVisible();
  // No clash needing an override: no override entry.
  const w = windowOf(info);
  const own = (await auditEntriesOf(SEED.A, seedUser(SEED.A, "branch_manager").id, "class.clash_overridden", since)).filter((e) => e.data?.firstStartsAt === at(START(), w.start));
  expect(own).toHaveLength(0);
});
