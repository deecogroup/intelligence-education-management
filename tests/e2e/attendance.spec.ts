import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { addDays, localToUtc, toLocal } from "../../src/features/classes/plan";
import { formatDateTime, todayIn } from "../../src/lib/format/date";
import { CENTER_A, centerUrl } from "./center-url";
import {
  attendanceOf,
  auditEntriesOf,
  changeAttendance,
  deleteAbsencesOf,
  deleteRosterFixture,
  insertAttendance,
  insertTimetableFixture,
  SEED,
  setPlaceTag,
  seedUser,
  sessionStatusOf,
  type RosterFixture,
} from "./db";
import { startedTodayAt } from "./local-date";
import { signIn } from "./sign-in";
import { isoToDmy } from "./date-fields";

// Attendance (issue #41) on the seeded fake center A, with its own fixture classes (teacher 1,
// branch 1) removed afterwards. Phone (375 px): the teacher opens the sheet from the session
// page; saving is blocked while students are unmarked and they are highlighted (AC2); "mark all
// present", one change, a note, save: the rows are stored and the session is taught (AC1, AC3,
// AC4); a dropped connection keeps the marks and the save button retries (AC8); a save refused
// because someone else saved meanwhile re-reads the sheet, keeps the teacher's change and then
// saves (review); one-handed layout with
// 44 px buttons and a sticky save bar (AC9); a session next week cannot be opened and says when
// it opens (AC6). Desktop (1280 px): a branch manager corrects a mark after the teacher's
// window with a reason code (AC5); the accountant sees the attendance read-only on the class
// detail (AC7), without the notes (defaults row 92).
const VN = "Asia/Ho_Chi_Minh";
const [B1] = SEED.A.branches;
const [T1] = SEED.A.records.schedule.teachers;
const [starters] = SEED.A.records.courses;
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const NAMES = ["Học Viên Điểm Danh An (Mẫu)", "Học Viên Điểm Danh Bình (Mẫu)", "Học Viên Điểm Danh Chi (Mẫu)"];

/** Screenshots for the PR (SHOTS_DIR=/tmp/shots/41). */
async function shot(page: Page, info: TestInfo, name: string, fullPage = true) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage });
}

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

/** Every visible button and link in the main content is at least 44 px tall (phone). */
async function expectTouchTargets(page: Page) {
  const boxes = await page
    .locator("main a:visible, main button:visible, main input:visible")
    .evaluateAll((els) => els.map((e) => ({ text: (e.textContent ?? "").trim() || e.getAttribute("aria-label"), h: e.getBoundingClientRect().height })));
  expect(boxes.length).toBeGreaterThan(0);
  for (const b of boxes) expect(b.h, `${b.text}`).toBeGreaterThanOrEqual(44);
}

const fixtures: RosterFixture[] = [];
test.afterAll(async () => {
  for (const f of fixtures.splice(0)) {
    await deleteAbsencesOf(SEED.A, f.students.map((x) => x.id));
    await deleteRosterFixture(SEED.A, f);
  }
});

/** A fixture class of teacher 1 at branch 1 with one session starting `minutes` from now. */
async function sessionFixture(minutes: number, label: string, startsAt = new Date(Date.now() + minutes * 60_000)) {
  const code = `E2E-AT-${label}-${Date.now().toString(36)}`.slice(0, 30);
  const f = await insertTimetableFixture(SEED.A, {
    code,
    branchId: B1.id,
    courseId: starters.id,
    teacherId: T1.id,
    // Everyone on the roster well before the session's local date.
    startDate: addDays(todayIn(VN, startsAt), -7),
    names: NAMES,
    sessions: [{ startsAt, endsAt: new Date(startsAt.getTime() + 90 * 60_000) }],
  });
  fixtures.push(f);
  return { ...f, code, sessionId: f.sessionIds[0], startsAt };
}

const row = (page: Page, name: string) => page.locator("[data-student-id]").filter({ hasText: name });
const statusButton = (page: Page, name: string, label: string) => row(page, name).getByRole("radio", { name: label, exact: true });

/** Every status label on the row sits on one line (the text's own box is no taller than 1.5 lines). */
async function expectStatusLabelsOneLine(page: Page, name: string) {
  const labels = await row(page, name)
    .getByRole("radio")
    .evaluateAll((els) =>
      els.map((e) => {
        const range = document.createRange();
        range.selectNodeContents(e);
        return { text: e.textContent, h: range.getBoundingClientRect().height, lh: parseFloat(getComputedStyle(e).lineHeight) };
      }),
    );
  expect(labels).toHaveLength(4);
  for (const l of labels) expect(l.h, `${name}: "${l.text}" on one line`).toBeLessThan(l.lh * 1.5);
}

test("phone: the teacher marks everyone, is stopped while someone is unmarked, saves, and retries after a dropped connection", async ({ page, baseURL }, info) => {
  test.skip(isDesktop(info), "phone-first sheet (375 px)");
  const f = await sessionFixture(-20, "P");
  const [an, binh, chi] = f.students;

  await signIn(page, baseURL, CENTER_A.label, "teacher");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/teacher/sessions/${f.sessionId}`));
  await page.getByTestId("attendance-action").click();
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, `/teacher/sessions/${f.sessionId}/attendance`));
  await expect(page.getByRole("heading", { level: 1, name: "Điểm danh" })).toBeVisible();

  // AC1: every roster student, four status buttons with the glossary terms, no tuition.
  await expect(page.locator("[data-student-id]")).toHaveCount(3);
  for (const n of NAMES) {
    await expect(row(page, n).getByRole("radio")).toHaveText(["Có mặt", "Vắng không phép", "Đi trễ", "Vắng có phép"]);
  }
  await expect(page.getByText("₫")).toHaveCount(0);
  await expect(page.getByTestId("attendance-progress")).toHaveText("Đã điểm danh 0/3 học viên");

  // AC2: saving with unmarked students is blocked and they are highlighted.
  await statusButton(page, NAMES[0], "Có mặt").click();
  await page.getByTestId("attendance-save").click();
  await expect(page.getByTestId("attendance-unmarked")).toHaveText(
    "Còn 2 học viên chưa điểm danh. Vui lòng chọn trạng thái cho từng học viên rồi lưu.",
  );
  await expect(page.locator("[data-unmarked]")).toHaveCount(2);
  await expect(row(page, NAMES[1])).toHaveAttribute("data-unmarked", "true");
  await expect(row(page, NAMES[1]).getByText("Chưa điểm danh")).toBeVisible();
  expect((await attendanceOf(SEED.A, f.sessionId)).size).toBe(0);
  await shot(page, info, "unmarked");

  // AC3: mark all present fills the unmarked; one is then changed; a note on another.
  await page.getByTestId("attendance-mark-all").click();
  await expect(page.locator("[data-unmarked]")).toHaveCount(0);
  await expect(page.getByTestId("attendance-progress")).toHaveText("Đã điểm danh 3/3 học viên");
  await statusButton(page, NAMES[1], "Vắng không phép").click();
  await expect(statusButton(page, NAMES[1], "Vắng không phép")).toHaveAttribute("aria-checked", "true");
  await row(page, NAMES[2]).getByRole("button", { name: `Thêm ghi chú cho ${NAMES[2]}` }).click();
  await row(page, NAMES[2]).getByLabel(`Ghi chú cho ${NAMES[2]}`).fill("Đến sau 10 phút");

  // AC9: one row per student, 44 px targets, no horizontal scroll, the save bar stays in view.
  await expectNoHorizontalScroll(page);
  await expectTouchTargets(page);
  for (const n of NAMES) {
    const buttons = await row(page, n).getByRole("radio").evaluateAll((els) => els.map((e) => e.getBoundingClientRect()));
    // #613: two by two below md, so "Vắng không phép" fits on one line at 14 px.
    expect(new Set(buttons.map((b) => Math.round(b.top))).size, `${n}: the four buttons in two rows of two`).toBe(2);
    expect(new Set(buttons.map((b) => Math.round(b.left))).size, `${n}: two columns`).toBe(2);
    await expectStatusLabelsOneLine(page, n);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  const bar = page.getByTestId("attendance-save-bar");
  await expect(bar).toHaveCSS("position", "sticky");
  const box = (await page.getByTestId("attendance-save").boundingBox())!;
  const nav = (await page.getByRole("navigation", { name: "Điều hướng chính" }).boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(nav.y + 1);
  expect(box.y).toBeGreaterThan(0);
  await shot(page, info, "sheet", false);

  // AC4: save; rows stored, the session is taught.
  await page.getByTestId("attendance-save").click();
  await expect(page.getByText("Đã lưu điểm danh.")).toBeVisible();
  await expect.poll(async () => (await attendanceOf(SEED.A, f.sessionId)).size).toBe(3);
  const stored = await attendanceOf(SEED.A, f.sessionId);
  expect(stored.get(an.id)).toEqual({ status: "present", note: null });
  expect(stored.get(binh.id)).toEqual({ status: "absent", note: null });
  expect(stored.get(chi.id)).toEqual({ status: "present", note: "Đến sau 10 phút" });
  expect(await sessionStatusOf(SEED.A, f.sessionId)).toBe("taught");
  await expect(page.getByText("Đã dạy").first()).toBeVisible();
  await expect(page.getByText(/^Lưu lần cuối lúc /)).toBeVisible();
  await shot(page, info, "saved");

  // AC8: the connection drops while saving a change: marks stay, a retry is offered.
  await page.route("**/*", (route) =>
    route.request().method() === "POST" && route.request().headers()["next-action"] ? route.abort("internetdisconnected") : route.continue(),
  );
  await statusButton(page, NAMES[0], "Đi trễ").click();
  await page.getByTestId("attendance-save").click();
  await expect(page.getByTestId("attendance-error")).toHaveText(
    "Chưa lưu được điểm danh. Các lựa chọn vẫn được giữ; vui lòng kiểm tra mạng rồi bấm Thử lại.",
  );
  await expect(page.getByTestId("attendance-save")).toHaveText("Thử lại");
  await expect(page.getByTestId("attendance-retry")).toHaveCount(0);
  await expect(page.getByText("Đã lưu điểm danh.")).toHaveCount(0);
  await expect(statusButton(page, NAMES[0], "Đi trễ")).toHaveAttribute("aria-checked", "true");
  await expect(statusButton(page, NAMES[1], "Vắng không phép")).toHaveAttribute("aria-checked", "true");
  expect((await attendanceOf(SEED.A, f.sessionId)).get(an.id)?.status).toBe("present");
  await shot(page, info, "retry");
  await page.unroute("**/*");
  await page.getByTestId("attendance-save").click();
  await expect(page.getByTestId("attendance-error")).toHaveCount(0);
  await expect(page.getByTestId("attendance-save")).toHaveText("Lưu điểm danh");
  await expect.poll(async () => (await attendanceOf(SEED.A, f.sessionId)).get(an.id)?.status).toBe("late");

  // Someone else marks Bình excused meanwhile; the teacher changes Chi on the stale screen and
  // saves: refused, the sheet re-reads (Bình excused), Chi's change is kept, and saving again works.
  await changeAttendance(SEED.A, f.sessionId, binh.id, "excused");
  await statusButton(page, NAMES[2], "Đi trễ").click();
  await page.getByTestId("attendance-save").click();
  await expect(page.getByTestId("attendance-error")).toHaveText(
    "Vừa có người khác lưu điểm danh buổi này. Màn hình đã cập nhật bản mới nhất và vẫn giữ các thay đổi của bạn; vui lòng kiểm tra rồi bấm Lưu điểm danh.",
  );
  await expect(statusButton(page, NAMES[1], "Vắng có phép")).toHaveAttribute("aria-checked", "true");
  await expect(statusButton(page, NAMES[2], "Đi trễ")).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("attendance-save")).toHaveText("Lưu điểm danh");
  await shot(page, info, "stale");
  await page.getByTestId("attendance-save").click();
  await expect(page.getByText("Đã lưu điểm danh.")).toBeVisible();
  await expect.poll(async () => (await attendanceOf(SEED.A, f.sessionId)).get(chi.id)?.status).toBe("late");
  expect((await attendanceOf(SEED.A, f.sessionId)).get(binh.id)?.status).toBe("excused");
});

test("phone: a session next week cannot be opened yet and says when attendance opens", async ({ page, baseURL }, info) => {
  test.skip(isDesktop(info), "phone-first sheet (375 px)");
  const f = await sessionFixture(7 * 24 * 60, "W");
  const [opensDate, opensTime] = formatDateTime(new Date(f.startsAt.getTime() - 30 * 60_000), VN).split(" ");

  await signIn(page, baseURL, CENTER_A.label, "teacher");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/teacher/sessions/${f.sessionId}`));
  await expect(page.getByTestId("attendance-action")).toBeDisabled();
  await expect(page.getByText(`Điểm danh mở lúc ${opensTime} ngày ${opensDate}.`)).toBeVisible();

  await page.goto(centerUrl(baseURL, CENTER_A.label, `/teacher/sessions/${f.sessionId}/attendance`));
  await expect(page.getByText("Chưa đến giờ điểm danh", { exact: true })).toBeVisible();
  await expect(page.getByText(`Điểm danh mở lúc ${opensTime} ngày ${opensDate}.`, { exact: true })).toBeVisible();
  await expect(page.locator("[data-student-id]")).toHaveCount(0);
  await expect(page.getByTestId("attendance-save")).toHaveCount(0);
  await expectNoHorizontalScroll(page);
  await expectTouchTargets(page);
  await shot(page, info, "not-open");
});

test("desktop: a branch manager corrects a mark after the teacher's window, with a reason", async ({ page, baseURL }, info) => {
  test.skip(!isDesktop(info), "office screen (1280 px)");
  const f = await sessionFixture(-3 * 24 * 60, "M");
  await insertAttendance(SEED.A, f.sessionId, f.students.map((s) => ({ studentId: s.id, status: "present" })));
  const since = new Date(Date.now() - 1000);
  const local = toLocal(f.startsAt, VN);
  const [lastDate, lastTime] = formatDateTime(localToUtc(addDays(local.date, 1), "23:59", VN), VN).split(" ");

  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/classes/${f.classId}`));
  await page.getByRole("link", { name: "Điểm danh buổi 1" }).click();
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, `/staff/classes/${f.classId}/sessions/${f.sessionId}`));
  await expect(page.getByRole("heading", { level: 1, name: "Điểm danh" })).toBeVisible();
  await expect(page.getByTestId("attendance-after-window")).toContainText(`Đã hết hạn giáo viên sửa điểm danh (lúc ${lastTime} ngày ${lastDate}).`);

  // #622: at 1280 px a student's name stays on one line (never broken inside a word) and the
  // status buttons sit under it, each label on one line and at least 44 px high.
  for (const n of NAMES) {
    const name = row(page, n).getByTestId("attendance-student-name");
    const { h, lh } = await name.evaluate((e) => ({ h: e.getBoundingClientRect().height, lh: parseFloat(getComputedStyle(e).lineHeight) }));
    expect(h, `${n}: name on one line`).toBeLessThan(lh * 1.5);
    const nameBox = (await name.boundingBox())!;
    const buttons = await row(page, n).getByRole("radio").evaluateAll((els) => els.map((e) => ({ top: e.getBoundingClientRect().top, h: e.getBoundingClientRect().height, text: e.scrollHeight })));
    for (const b of buttons) {
      expect(b.top, `${n}: buttons below the name`).toBeGreaterThanOrEqual(nameBox.y + nameBox.height);
      expect(b.h, `${n}: button height`).toBeGreaterThanOrEqual(44);
    }
    await expectStatusLabelsOneLine(page, n);
  }
  await expectNoHorizontalScroll(page);
  await shot(page, info, "desktop-sheet");

  await statusButton(page, NAMES[0], "Vắng có phép").click();
  await page.getByTestId("attendance-save").click();
  const dialog = page.getByTestId("attendance-reason-dialog");
  await expect(dialog.getByRole("heading", { name: "Lý do sửa điểm danh" })).toBeVisible();
  await expect(dialog.getByTestId("attendance-changes")).toHaveText(`${NAMES[0]}: Có mặt → Vắng có phép`);
  await dialog.getByRole("button", { name: "Lưu điểm danh" }).click();
  await expect(dialog.getByText("Vui lòng chọn lý do.")).toBeVisible();
  await dialog.getByRole("combobox", { name: "Lý do" }).click();
  await page.getByRole("option", { name: "Báo muộn" }).click();
  await shot(page, info, "correction-dialog", false);
  await dialog.getByRole("button", { name: "Lưu điểm danh" }).click();
  await expect(page.getByText("Đã lưu điểm danh.")).toBeVisible();
  await expect.poll(async () => (await attendanceOf(SEED.A, f.sessionId)).get(f.students[0].id)?.status).toBe("excused");

  const audits = await auditEntriesOf(SEED.A, seedUser(SEED.A, "branch_manager").id, "attendance.corrected", since);
  const mine = audits.filter((a) => a.data?.classId === f.classId);
  expect(mine).toHaveLength(1);
  expect(mine[0]).toMatchObject({
    entity_type: "attendance",
    branch_id: B1.id,
    data: { studentId: f.students[0].id, previousStatus: "present", status: "excused", afterWindow: true, reasonCode: "late_report", fields: ["status"] },
  });
});

test("desktop: the accountant sees the saved attendance read-only on the class detail", async ({ page, baseURL }, info) => {
  test.skip(!isDesktop(info), "office screen (1280 px)");
  const f = await sessionFixture(-2 * 24 * 60, "R");
  await insertAttendance(SEED.A, f.sessionId, [
    { studentId: f.students[0].id, status: "present" },
    { studentId: f.students[1].id, status: "late", note: "Đến sau 15 phút" },
    { studentId: f.students[2].id, status: "excused" },
  ]);

  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/classes/${f.classId}`));
  await page.getByRole("link", { name: "Điểm danh buổi 1" }).click();
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, `/staff/classes/${f.classId}/sessions/${f.sessionId}`));
  const view = page.getByTestId("attendance-read-only");
  await expect(view.getByTestId("attendance-read-only-note")).toHaveText(
    "Chỉ xem. Giáo viên của buổi học, quản lý chi nhánh và chủ trung tâm mới được điểm danh hoặc sửa điểm danh.",
  );
  await expect(view.getByTestId("attendance-counts")).toHaveText("Có mặt 1 · Vắng không phép 0 · Đi trễ 1 · Vắng có phép 1");
  const table = view.getByRole("table");
  await expect(table.locator(`[data-student-id="${f.students[1].id}"]`)).toContainText("Đi trễ");
  // Notes are minors' data: not sent to the accountant at all (defaults row 92).
  await expect(page.getByText("Đến sau 15 phút")).toHaveCount(0);
  await expect(table.getByRole("columnheader", { name: "Ghi chú" })).toHaveCount(0);
  await expect(page.getByRole("radio")).toHaveCount(0);
  await expect(page.getByTestId("attendance-save")).toHaveCount(0);
  await expect(page.getByText("₫")).toHaveCount(0);
  await shot(page, info, "read-only");
});

test("tablet and desktop: a row with a trial, make-up or announced-absence tag keeps the name and tags clear of the status buttons", async ({ page, baseURL }, info) => {
  test.skip(!isDesktop(info), "checked at 768 px and 1280 px in the desktop project");
  // 20 minutes ago, kept on the center's current day: just after local midnight the absence form refuses yesterday.
  const f = await sessionFixture(-20, "G", startedTodayAt(20));
  const [an, binh, chi] = f.students;
  await setPlaceTag(SEED.A, { classId: f.classId, studentId: an.id, sessionId: f.sessionId, tag: "trial" });
  await setPlaceTag(SEED.A, { classId: f.classId, studentId: binh.id, sessionId: f.sessionId, tag: "makeup" });
  // Chi: an announced absence, recorded by the branch manager (the real path).
  const day = toLocal(f.startsAt, VN).date;
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${chi.id}/absences`));
  await page.getByLabel("Từ ngày").fill(isoToDmy(day));
  await page.getByLabel("Lý do", { exact: true }).fill("Con bị sốt (mẫu)");
  await page.getByRole("button", { name: "Lưu", exact: true }).click();
  await expect(page.getByTestId("absence-saved")).toBeVisible();

  await page.context().clearCookies();
  await signIn(page, baseURL, CENTER_A.label, "teacher");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/teacher/sessions/${f.sessionId}/attendance`));
  await expect(page.locator("[data-student-id]")).toHaveCount(3);
  await expect(row(page, NAMES[0]).getByTestId("trial-tag")).toHaveText("Học thử");
  await expect(row(page, NAMES[1]).getByText("Học bù", { exact: true })).toBeVisible();
  await expect(row(page, NAMES[2]).getByTestId("attendance-announced")).toHaveText("Đã báo vắng");

  for (const width of [768, 1280]) {
    await page.setViewportSize({ width, height: 900 });
    for (const n of NAMES) {
      const name = row(page, n).getByTestId("attendance-student-name");
      const nameBox = (await name.boundingBox())!;
      // The name and its tags are inside the name box, which ends above the first status button.
      const tags = await name.locator("[data-slot=badge], [data-testid]").evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ top: r.top, bottom: r.bottom, right: r.right })));
      const buttons = await row(page, n).getByRole("radio").evaluateAll((els) => els.map((e) => e.getBoundingClientRect()).map((r) => ({ top: r.top, left: r.left, right: r.right })));
      const rowBox = (await row(page, n).boundingBox())!;
      for (const b of buttons) expect(b.top, `${width}px ${n}: buttons below the name and tags`).toBeGreaterThanOrEqual(nameBox.y + nameBox.height - 0.5);
      for (const tg of tags) {
        expect(tg.bottom, `${width}px ${n}: tags end above the buttons`).toBeLessThanOrEqual(Math.min(...buttons.map((b) => b.top)) + 0.5);
        expect(tg.right, `${width}px ${n}: tags inside the row`).toBeLessThanOrEqual(rowBox.x + rowBox.width + 0.5);
      }
      await expectStatusLabelsOneLine(page, n);
    }
    await expectNoHorizontalScroll(page);
    await shot(page, info, `tagged-rows-${width}`, false);
  }
});
