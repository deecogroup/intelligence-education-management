import { expect, test, type Browser, type Locator, type Page, type TestInfo } from "@playwright/test";
import { addDays } from "../../src/features/classes/plan";
import { formatDate, fromLocalInput, todayIn } from "../../src/lib/format/date";
import { isoToDmy } from "./date-fields";
import { CENTER_A, CENTER_B, centerUrl } from "./center-url";
import {
  auditMarker,
  deletePlacementFixtures,
  deniedEntriesTagged,
  insertLeadFixture,
  insertPlacementTestFixture,
  leadStageOf,
  placementAuditOf,
  placementRowsOf,
  SEED,
  seedUser,
} from "./db";
import { SESSION_COOKIE, signIn } from "./sign-in";
import { contentLoaded } from "./loaded";

// Placement tests of leads (issue #165) on the seeded fake centers.
// AC1: sales book a lead into a room (booking with purpose placement test, clash refused, the lead moves to the placement test stage).
// AC2: the result (score, scale, level, comment) is stored, shown on the profile, and the level is suggested when enrolling.
// AC3: HR, accountant and teacher cannot book (no control, and the Server Action refuses with an audit entry); the assigned teacher
//      enters the result of their own test only.
// Leads are fake fixtures of branch 2 (the sales user's branch); every slot is a few weeks ahead in the center's time zone (the
// teacher's page lists 14 days back and 30 days ahead), in the project's own room so the phone and desktop projects, which run in
// parallel, never meet. Fixtures are removed afterwards. Set SHOTS_DIR to save screenshots.
const A = SEED.A;
const [, B2] = A.branches;
const VN = "Asia/Ho_Chi_Minh";
const [T1, , T2] = A.records.schedule.teachers; // T2: another teacher of branch 2 (no login)
const [starters] = A.records.courses;
const rooms = A.records.schedule.rooms.filter((r) => r.branchId === B2.id);
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const roomOf = (info: TestInfo) => rooms[isDesktop(info) ? 1 : 0];
const FORBIDDEN = "Bạn không có quyền xem trang này";

/**
 * A free evening slot: `day` days from today, `hour` o'clock, 45 minutes. Each --repeat-each copy (they run in parallel in the same
 * room) gets its own days; all stay inside the teacher page's window of 30 days ahead.
 */
function slot(info: TestInfo, day: number, hour: number) {
  const date = addDays(todayIn(VN), day + info.repeatEachIndex * 4);
  const hh = String(hour).padStart(2, "0");
  return {
    date,
    start: `${hh}:00`,
    end: `${hh}:45`,
    startsAt: fromLocalInput(`${date}T${hh}:00`, VN)!,
    endsAt: fromLocalInput(`${date}T${hh}:45`, VN)!,
  };
}

const leadNames: string[] = [];
test.afterAll(async () => {
  await deletePlacementFixtures(A, leadNames.splice(0));
});

let counter = 0;
async function newLead(info: TestInfo, label: string) {
  const name = `Học Viên Đầu Vào ${label} ${isDesktop(info) ? "D" : "P"}${Date.now().toString(36)}${++counter} (Mẫu)`;
  leadNames.push(name);
  const id = await insertLeadFixture(A, { name, branchId: B2.id, assignee: null });
  return { id, name };
}
const leadPage = (baseURL: string | undefined, id: string, center: string = CENTER_A.label) => centerUrl(baseURL, center, `/staff/students/${id}`);

async function expectNoHorizontalScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

async function shot(page: Page, info: TestInfo, name: string, fullPage = true) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage });
}

/** Clicks `button` until its dialog is open (a click before the page is interactive does nothing). */
async function openDialog(page: Page, button: Locator, dialogTestId: string) {
  const dialog = page.getByTestId(dialogTestId);
  await expect(async () => {
    if (!(await dialog.isVisible())) await button.click({ timeout: 2000 });
    await expect(dialog).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 15_000 });
  return dialog;
}

/** Opens the booking dialog and fills room, day, times and (optionally) the teacher; does not submit. */
async function fillBooking(page: Page, room: string, s: { date: string; start: string; end: string }, teacher?: string) {
  const dialog = await openDialog(page, page.getByTestId("book-placement"), "book-placement-dialog");
  await expect(dialog.getByRole("heading", { name: "Đặt lịch kiểm tra đầu vào" })).toBeVisible();
  await dialog.getByTestId("placement-room").click();
  await page.getByRole("option", { name: new RegExp(`^${room}`) }).click();
  await dialog.getByTestId("placement-date").fill(isoToDmy(s.date));
  await dialog.getByTestId("placement-start").fill(s.start);
  await dialog.getByTestId("placement-end").fill(s.end);
  if (teacher) {
    await dialog.getByTestId("placement-teacher").click();
    await page.getByRole("option", { name: teacher }).click();
  }
  return dialog;
}

async function fillResult(page: Page, r: { score?: string; max?: string; scale?: string; level?: string; comment?: string }) {
  const dialog = page.getByTestId("placement-result-dialog");
  await expect(dialog).toBeVisible();
  if (r.score !== undefined) await dialog.getByTestId("placement-score").fill(r.score);
  if (r.max !== undefined) await dialog.getByTestId("placement-max-score").fill(r.max);
  if (r.scale !== undefined) await dialog.getByTestId("placement-scale").fill(r.scale);
  if (r.level !== undefined) await dialog.getByTestId("placement-level").fill(r.level);
  if (r.comment !== undefined) await dialog.getByTestId("placement-comment").fill(r.comment);
  return dialog;
}

// ----- Server Actions called directly ---------------------------------------------------------------------

type Captured = { id: string; contentType: string };

/** The id of the Server Action a click sends (the request is a real one from the screen). */
async function capturing(page: Page, click: () => Promise<void>): Promise<Captured> {
  const sent = page.waitForRequest((r) => r.method() === "POST" && !!r.headers()["next-action"]);
  await click();
  const r = await sent;
  return { id: r.headers()["next-action"]!, contentType: r.headers()["content-type"] ?? "text/plain;charset=UTF-8" };
}

/** Calls a captured Server Action as the signed-in user of `page` with `input`; returns the answer text. */
async function callAction(page: Page, baseURL: string | undefined, center: string, path: string, action: Captured, input: unknown, userAgent: string): Promise<string> {
  const cookie = (await page.context().cookies())
    .filter((c) => c.name === SESSION_COOKIE)
    .map((c) => `${c.name}=${c.value}`)
    .join("; ");
  const target = centerUrl(baseURL, center, path);
  const res = await page.request.fetch(target.replace(/^https?:\/\/[^/]+/, new URL(baseURL!).origin), {
    method: "POST",
    headers: {
      host: new URL(target).host,
      origin: `http://${new URL(target).host}`,
      cookie,
      "user-agent": userAgent,
      "next-action": action.id,
      "content-type": action.contentType,
      accept: "text/x-component",
    },
    data: JSON.stringify([input]),
  });
  return res.text();
}

async function asRole<T>(browser: Browser, page: Page, baseURL: string | undefined, role: string, userAgent: string | undefined, fn: (p: Page) => Promise<T>): Promise<T> {
  const context = await browser.newContext({ baseURL, viewport: page.viewportSize() ?? undefined, userAgent });
  try {
    const other = await context.newPage();
    await signIn(other, baseURL, CENTER_A.label, role);
    return await fn(other);
  } finally {
    await context.close();
  }
}

// ----- AC1 --------------------------------------------------------------------------------------------------

test("AC1: sales book a lead into a room: booking, stage, audit; a clash is refused; cancel gives the room back", async ({ page, baseURL }, info) => {
  const lead = await newLead(info, "Đặt lịch");
  const other = await newLead(info, "Trùng phòng");
  const room = roomOf(info);
  const s = slot(info, 10, 21);
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(leadPage(baseURL, lead.id));
  await expect(page.getByRole("heading", { level: 1, name: lead.name })).toBeVisible();
  const section = page.getByTestId("profile-lead-placement-tests");
  await expect(section.getByRole("heading", { name: "Kiểm tra đầu vào" })).toBeVisible();
  await expect(page.getByTestId("lead-placement-empty")).toHaveText("Chưa đặt lịch kiểm tra đầu vào nào.");

  const dialog = await fillBooking(page, room.name, s, T1.fullName);
  await expectNoHorizontalScroll(page);
  await shot(page, info, "placement-book", false);
  await dialog.getByTestId("book-placement-submit").click();
  await expect(page.getByText("Đã đặt lịch kiểm tra đầu vào và chuyển học viên sang giai đoạn Kiểm tra đầu vào.")).toBeVisible();

  // The test is listed with day, time, room and teacher, and the lead moved to the placement test stage.
  const card = page.getByTestId("lead-placement-test");
  await expect(card).toHaveCount(1);
  await expect(card.getByTestId("lead-placement-state")).toHaveText("Đã đặt lịch");
  await expect(card).toContainText(`${formatDate(s.date)} · ${s.start}–${s.end}`);
  await expect(card).toContainText(room.name);
  await expect(card).toContainText(`Giáo viên ${T1.fullName}`);
  await expect(page.getByTestId("lead-history")).toContainText("Kiểm tra đầu vào");
  expect(await leadStageOf(A, lead.id)).toBe("placement_test");
  const [row] = await placementRowsOf(A, lead.id);
  expect(row).toMatchObject({ purpose: "placement_test", booking_status: "booked", room_id: room.id, teacher_id: T1.id, assessment_id: null });
  expect(new Date(row.starts_at).toISOString()).toBe(s.startsAt.toISOString());
  const [booked] = await placementAuditOf(A, "placement_test.booked", row.placement_test_id);
  expect(booked.data).toMatchObject({ studentId: lead.id });
  await expectNoHorizontalScroll(page);
  await shot(page, info, "placement-booked");

  // A second lead in the same room at an overlapping time: refused with what the room is used for; nothing is stored, the stage stays.
  await page.goto(leadPage(baseURL, other.id));
  const clashDialog = await fillBooking(page, room.name, { date: s.date, start: "21:15", end: "22:00" });
  await clashDialog.getByTestId("book-placement-submit").click();
  const clash = page.getByTestId("placement-clash");
  await expect(clash).toBeVisible();
  await expect(clash).toContainText("Phòng đã có lịch vào lúc này");
  await expectNoHorizontalScroll(page);
  await shot(page, info, "placement-clash", false);
  expect(await placementRowsOf(A, other.id)).toEqual([]);
  expect(await leadStageOf(A, other.id)).toBe("enquiry");
  // A free time in the same room works.
  await clashDialog.getByTestId("placement-start").fill("22:30");
  await clashDialog.getByTestId("placement-end").fill("23:15");
  await clashDialog.getByTestId("book-placement-submit").click();
  await expect(page.getByTestId("lead-placement-test")).toHaveCount(1);
  expect(await placementRowsOf(A, other.id)).toHaveLength(1);

  // Cancel the first test: the room booking is cancelled, the stage stays.
  await page.goto(leadPage(baseURL, lead.id));
  await openDialog(page, page.getByTestId("cancel-placement"), "cancel-placement-dialog");
  await page.getByTestId("cancel-placement-confirm").click();
  await expect(page.getByText("Đã hủy lịch kiểm tra đầu vào.")).toBeVisible();
  await expect(page.getByTestId("lead-placement-state")).toHaveText("Đã hủy");
  await expect(page.getByTestId("cancel-placement")).toHaveCount(0);
  const [cancelled] = await placementRowsOf(A, lead.id);
  expect(cancelled.booking_status).toBe("cancelled");
  expect(await leadStageOf(A, lead.id)).toBe("placement_test");
  expect(await placementAuditOf(A, "placement_test.cancelled", cancelled.placement_test_id)).toHaveLength(1);
});

// ----- AC2 --------------------------------------------------------------------------------------------------

test("AC2: sales enter and change the result, the profile shows it, enrolling suggests the level; the assigned teacher can only read it", async ({ page, browser, baseURL }, info) => {
  const lead = await newLead(info, "Kết quả");
  const s = slot(info, 11, 21);
  const { placementTestId } = await insertPlacementTestFixture(A, { studentId: lead.id, branchId: B2.id, roomId: roomOf(info).id, startsAt: s.startsAt, endsAt: s.endsAt, teacherId: T1.id });
  const sales = seedUser(A, "sales");
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(leadPage(baseURL, lead.id));
  await expect(page.getByTestId("lead-placement-state")).toHaveText("Đã đặt lịch");

  // An empty form is refused with the "at least one" message.
  const dialog = await openDialog(page, page.getByTestId("enter-placement-result"), "placement-result-dialog");
  await dialog.getByTestId("save-placement-result").click();
  await expect(page.getByTestId("placement-need-one")).toContainText("Vui lòng nhập ít nhất một trong ba");
  // A score without its maximum is refused too.
  await fillResult(page, { score: "7,5" });
  await dialog.getByTestId("save-placement-result").click();
  await expect(dialog).toBeVisible(); // refused: the dialog stays open
  expect(await placementRowsOf(A, lead.id)).toMatchObject([{ assessment_id: null }]);

  await fillResult(page, { score: "7,5", max: "10", scale: "Thang điểm 10 (mẫu)", level: "Starters", comment: "Nghe tốt, cần luyện viết (mẫu)." });
  await expectNoHorizontalScroll(page);
  await shot(page, info, "placement-result-form", false);
  await dialog.getByTestId("save-placement-result").click();
  await expect(page.getByText("Đã lưu kết quả kiểm tra đầu vào.")).toBeVisible();

  const summary = page.getByTestId("placement-result");
  await expect(summary).toContainText("Điểm: 7,5 / 10");
  await expect(summary).toContainText("Thang điểm: Thang điểm 10 (mẫu)");
  await expect(page.getByTestId("placement-result-level")).toHaveText("Trình độ: Starters");
  await expect(summary).toContainText("Nhận xét: Nghe tốt, cần luyện viết (mẫu).");
  await expect(page.getByTestId("lead-placement-state")).toHaveText("Đã có kết quả");
  await expect(page.getByTestId("cancel-placement")).toHaveCount(0); // a test with a result is not cancelled: remove the result first
  await expectNoHorizontalScroll(page);
  await shot(page, info, "placement-result");
  const [stored] = await placementRowsOf(A, lead.id);
  expect(stored).toMatchObject({ kind: "placement", scale: "Thang điểm 10 (mẫu)", level: "Starters", comment: "Nghe tốt, cần luyện viết (mẫu).", entered_by: sales.id });
  expect(Number(stored.score)).toBe(7.5);
  expect(Number(stored.max_score)).toBe(10);
  const [saved] = await placementAuditOf(A, "placement_test.result_saved", placementTestId);
  expect(saved.data).toMatchObject({ studentId: lead.id, created: true });
  // The audit entry carries field names, never the score or the comment.
  expect(JSON.stringify(saved.data)).not.toContain("Starters");
  expect(JSON.stringify(saved.data)).not.toContain("luyện viết");

  // Change the result.
  await openDialog(page, page.getByTestId("edit-placement-result"), "placement-result-dialog");
  await fillResult(page, { comment: "Đã sửa nhận xét (mẫu)." });
  await dialog.getByTestId("save-placement-result").click();
  await expect(page.getByTestId("placement-result")).toContainText("Nhận xét: Đã sửa nhận xét (mẫu).");
  expect((await placementRowsOf(A, lead.id))[0].comment).toBe("Đã sửa nhận xét (mẫu).");

  // Enrolling: the level is suggested, the matching course is listed as fitting and preselected.
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${lead.id}/enrol`));
  const suggested = page.getByTestId("enrol-suggested-level");
  await expect(suggested).toBeVisible();
  await expect(suggested).toContainText("Trình độ đề xuất: Starters");
  const courseSelect = page.locator("select").filter({ has: page.locator("option", { hasText: "Phù hợp trình độ" }) });
  await expect(courseSelect).toHaveValue(starters.id);
  await expect(courseSelect.locator("option:checked")).toContainText("Phù hợp trình độ");
  await expectNoHorizontalScroll(page);
  await shot(page, info, "placement-enrol");

  // The assigned teacher reads the result of a test whose result someone else entered, and has no button to change it.
  await asRole(browser, page, baseURL, "teacher", undefined, async (teacher) => {
    await teacher.goto(centerUrl(baseURL, CENTER_A.label, "/teacher/placement-tests"));
    const card = teacher.getByTestId("my-placement-test").filter({ hasText: lead.name });
    await expect(card).toBeVisible();
    await expect(card.getByTestId("placement-result-level")).toHaveText("Trình độ: Starters");
    await expect(card).toContainText("Kết quả do người khác nhập, bạn chỉ xem.");
    await expect(card.getByRole("button")).toHaveCount(0);
    await expectNoHorizontalScroll(teacher);
  });

  // Remove the result: the suggestion goes, and the test can be cancelled again.
  await page.goto(leadPage(baseURL, lead.id));
  await openDialog(page, page.getByTestId("edit-placement-result"), "placement-result-dialog");
  await page.getByTestId("remove-placement-result").click();
  await page.getByTestId("remove-placement-result-confirm").click();
  await expect(page.getByText("Đã xóa kết quả kiểm tra đầu vào.")).toBeVisible();
  await expect(page.getByTestId("placement-result")).toHaveCount(0);
  await expect(page.getByTestId("cancel-placement")).toBeVisible();
  expect((await placementRowsOf(A, lead.id))[0].assessment_id).toBeNull();
  expect(await placementAuditOf(A, "placement_test.result_removed", placementTestId)).toHaveLength(1);
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${lead.id}/enrol`));
  await contentLoaded(page);
  await expect(page.getByTestId("enrol-suggested-level")).toHaveCount(0);
});

// ----- AC3: the assigned teacher ----------------------------------------------------------------------------

test("AC3: the assigned teacher sees only their own tests and enters the result on the phone page; another teacher's test is refused", async ({ page, baseURL }, info) => {
  const mine = await newLead(info, "Của tôi");
  const theirs = await newLead(info, "Của GV khác");
  const room = roomOf(info);
  const s1 = slot(info, 12, 20);
  const s2 = slot(info, 12, 22);
  const t1 = await insertPlacementTestFixture(A, { studentId: mine.id, branchId: B2.id, roomId: room.id, startsAt: s1.startsAt, endsAt: s1.endsAt, teacherId: T1.id });
  const t2 = await insertPlacementTestFixture(A, { studentId: theirs.id, branchId: B2.id, roomId: room.id, startsAt: s2.startsAt, endsAt: s2.endsAt, teacherId: T2.id });
  const teacherUser = seedUser(A, "teacher");
  const ua = auditMarker();
  await signIn(page, baseURL, CENTER_A.label, "teacher");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/teacher/placement-tests"));
  await expect(page.getByRole("heading", { level: 1, name: "Kiểm tra đầu vào của tôi" })).toBeVisible();
  const card = page.getByTestId("my-placement-test").filter({ hasText: mine.name });
  await expect(card).toBeVisible();
  await expect(card).toContainText("Chờ nhập kết quả");
  await expect(card).toContainText(`${formatDate(s1.date)}, ${s1.start}–${s1.end}`);
  await expect(page.getByTestId("my-placement-test").filter({ hasText: theirs.name })).toHaveCount(0);
  await expect(page.getByTestId("my-placement-test").filter({ hasText: "Minh Hà" })).toHaveCount(0);
  await expectNoHorizontalScroll(page);
  await shot(page, info, "teacher-placement-list");

  // Enter the result of the own test.
  await openDialog(page, card.getByTestId("enter-placement-result"), "placement-result-dialog");
  const dialog = await fillResult(page, { score: "62", max: "100", scale: "Thang điểm 100 (mẫu)", level: "A2", comment: "Cần luyện nói (mẫu)." });
  await expectNoHorizontalScroll(page);
  await shot(page, info, "teacher-placement-form", false);
  const saveAction = await capturing(page, () => dialog.getByTestId("save-placement-result").click());
  await expect(page.getByText("Đã lưu kết quả kiểm tra đầu vào.")).toBeVisible();
  await expect(card.getByTestId("placement-result-level")).toHaveText("Trình độ: A2");
  await expect(card).toContainText("Điểm: 62 / 100");
  await expect(card.getByTestId("edit-placement-result")).toBeVisible(); // their own result: they may change it
  const [stored] = await placementRowsOf(A, mine.id);
  expect(stored).toMatchObject({ kind: "placement", level: "A2", entered_by: teacherUser.id });
  await shot(page, info, "teacher-placement-done");

  // Their own test again, changed through the action: fine. Another teacher's test: refused, nothing stored.
  const answer = await callAction(page, baseURL, CENTER_A.label, "/teacher/placement-tests", saveAction, { placementTestId: t2.placementTestId, assessedOn: s2.date, score: "9", maxScore: "10", level: "C1" }, ua);
  expect(answer).toMatch(/"code":"(not_found|auth\.forbidden)"/);
  expect(await placementRowsOf(A, theirs.id)).toMatchObject([{ assessment_id: null }]);
  expect(await placementAuditOf(A, "placement_test.result_saved", t2.placementTestId)).toEqual([]);
  expect(await placementAuditOf(A, "placement_test.result_saved", t1.placementTestId)).toHaveLength(1);
  // The lead profile of the office is not theirs: no lead data for a teacher.
  await page.goto(leadPage(baseURL, theirs.id));
  await contentLoaded(page);
  await expect(page.getByTestId("profile-lead-placement-tests")).toHaveCount(0);
  await expect(page.getByTestId("book-placement")).toHaveCount(0);
});

// ----- AC3: roles that cannot book, and tenants and branches -----------------------------------------------

test("AC3: HR, accountant and teacher cannot book or enter results (no control, the Server Action refuses and audits); other branch and other center see nothing", async ({ page, browser, baseURL }, info) => {
  test.setTimeout(180_000);
  const room = roomOf(info);
  const booked = await newLead(info, "Đã đặt");
  const resulted = await newLead(info, "Có kết quả");
  const free = await newLead(info, "Chưa đặt");
  const sBook = slot(info, 13, 20);
  const sResult = slot(info, 13, 22);
  const fixture = await insertPlacementTestFixture(A, { studentId: resulted.id, branchId: B2.id, roomId: room.id, startsAt: sResult.startsAt, endsAt: sResult.endsAt, teacherId: T1.id });

  // Real requests from the sales screens give the action ids (book, save result, cancel).
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(leadPage(baseURL, booked.id));
  const bookDialog = await fillBooking(page, room.name, sBook);
  const book = await capturing(page, () => bookDialog.getByTestId("book-placement-submit").click());
  await expect(page.getByTestId("lead-placement-test")).toHaveCount(1);
  const cancel = await capturing(page, async () => {
    await openDialog(page, page.getByTestId("cancel-placement"), "cancel-placement-dialog");
    await page.getByTestId("cancel-placement-confirm").click();
  });
  await expect(page.getByTestId("lead-placement-state")).toHaveText("Đã hủy");
  await page.goto(leadPage(baseURL, resulted.id));
  await openDialog(page, page.getByTestId("enter-placement-result"), "placement-result-dialog");
  const resultDialog = await fillResult(page, { level: "B1" });
  const save = await capturing(page, () => resultDialog.getByTestId("save-placement-result").click());
  await expect(page.getByTestId("placement-result-level")).toHaveText("Trình độ: B1");

  const profile = `/staff/students/${free.id}`;
  const bookInput = { studentId: free.id, roomId: room.id, startsAt: slot(info, 13, 23).startsAt.toISOString(), endsAt: slot(info, 13, 23).endsAt.toISOString(), teacherId: null, note: null };
  const cancelInput = { placementTestId: fixture.placementTestId, version: 1 };
  const saveInput = { placementTestId: fixture.placementTestId, assessedOn: sResult.date, level: "C2" };
  const stored = async () => (await placementRowsOf(A, resulted.id))[0];
  expect(await stored()).toMatchObject({ level: "B1", booking_status: "booked" });

  for (const role of ["hr", "accountant", "teacher"] as const) {
    const user = seedUser(A, role);
    const ua = auditMarker();
    await asRole(browser, page, baseURL, role, ua, async (other) => {
      await other.goto(leadPage(baseURL, resulted.id));
      await contentLoaded(other);
      // The controls are only for writers (HR and teachers read no lead data; the accountant reads the list).
      for (const control of ["book-placement", "enter-placement-result", "edit-placement-result", "cancel-placement"]) await expect(other.getByTestId(control)).toHaveCount(0);
      if (role === "accountant") await expect(other.getByTestId("placement-result-level")).toHaveText("Trình độ: B1");
      else await expect(other.getByTestId("profile-lead-placement-tests")).toHaveCount(0);

      const before = (await deniedEntriesTagged(A, user.id, ua)).length; // the visit itself may be refused and audited (HR, teacher)
      const answers = [
        await callAction(other, baseURL, CENTER_A.label, profile, book, bookInput, ua),
        await callAction(other, baseURL, CENTER_A.label, profile, cancel, cancelInput, ua),
      ];
      // The teacher's own-result action is a different one; the office action to write a result is refused for HR and the accountant.
      if (role !== "teacher") answers.push(await callAction(other, baseURL, CENTER_A.label, profile, save, saveInput, ua));
      for (const answer of answers) expect(answer, `${role}`).toContain("auth.forbidden");
      const denied = await deniedEntriesTagged(A, user.id, ua);
      expect(denied.length - before, `${role} refusals are audited`).toBe(answers.length);
      for (const d of denied) expect(d.data?.role).toBe(role);

      // The teacher's page: HR is refused, the accountant is pointed to the lead list.
      await other.goto(centerUrl(baseURL, CENTER_A.label, "/teacher/placement-tests"));
      if (role === "hr") await expect(other.getByText(FORBIDDEN)).toBeVisible();
      if (role === "accountant") await expect(other.getByText("Trang này dành cho giáo viên")).toBeVisible();
    });
    expect(await placementRowsOf(A, free.id), role).toEqual([]);
    expect(await leadStageOf(A, free.id), role).toBe("enquiry");
    expect(await stored(), role).toMatchObject({ level: "B1", booking_status: "booked" });
  }

  // The branch-1 manager has no sight of a branch-2 lead: not found, nothing stored. Sales see the "not a teacher" pointer page.
  const uaBm = auditMarker();
  await asRole(browser, page, baseURL, "branch_manager", uaBm, async (other) => {
    await other.goto(leadPage(baseURL, resulted.id));
    await contentLoaded(other);
    await expect(other.getByTestId("profile-lead-placement-tests")).toHaveCount(0);
    for (const answer of [
      await callAction(other, baseURL, CENTER_A.label, profile, book, bookInput, uaBm),
      await callAction(other, baseURL, CENTER_A.label, profile, cancel, cancelInput, uaBm),
      await callAction(other, baseURL, CENTER_A.label, profile, save, saveInput, uaBm),
    ]) {
      expect(answer).toContain("not_found");
    }
  });
  expect(await placementRowsOf(A, free.id)).toEqual([]);
  expect(await stored()).toMatchObject({ level: "B1", booking_status: "booked" });
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/teacher/placement-tests"));
  await expect(page.getByText("Trang này dành cho giáo viên")).toBeVisible();

  // Center B's owner, with a valid session of B, replays the actions against center A's ids: nothing is found, nothing changes.
  const ownerB = await browser.newContext({ baseURL, viewport: page.viewportSize() ?? undefined });
  try {
    const b = await ownerB.newPage();
    await signIn(b, baseURL, CENTER_B.label, "owner");
    const roomB = SEED.B.records.schedule.rooms[0];
    const uaB = auditMarker();
    // The actions live in the lead profile's bundle: replay them on that route of center B (the id in the path is center A's).
    for (const answer of [
      await callAction(b, baseURL, CENTER_B.label, profile, book, { ...bookInput, roomId: roomB.id }, uaB),
      await callAction(b, baseURL, CENTER_B.label, profile, cancel, cancelInput, uaB),
      await callAction(b, baseURL, CENTER_B.label, profile, save, saveInput, uaB),
    ]) {
      expect(answer).toContain("not_found");
    }
    // Center A's lead profile on center B's subdomain: not found, no placement data.
    await b.goto(leadPage(baseURL, resulted.id, CENTER_B.label));
    await expect(b.getByRole("heading", { level: 1, name: "Không tìm thấy trang" })).toBeVisible(); // the page streams, so the status may be 200
    await expect(b.getByText(resulted.name)).toHaveCount(0);
    await expect(b.getByTestId("profile-lead-placement-tests")).toHaveCount(0);
  } finally {
    await ownerB.close();
  }
  expect(await placementRowsOf(A, free.id)).toEqual([]);
  expect(await stored()).toMatchObject({ level: "B1", booking_status: "booked" });
  expect(await placementAuditOf(A, "placement_test.result_saved", fixture.placementTestId)).toHaveLength(1);
});
