import { mkdirSync } from "node:fs";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { addDays } from "../../src/features/classes/plan";
import { formatDate, todayIn } from "../../src/lib/format/date";
import { CENTER_A, centerUrl } from "./center-url";
import { classChangeMessagesOf, deleteMessageConsentOf, deleteRosterFixture, grantMessageConsent, insertClassSessions, insertRosterFixture, SEED, type RosterFixture } from "./db";
import { signIn } from "./sign-in";
import { isoToDmy } from "./date-fields";

// Moving a student to another class of the same course (issue #144) on the seeded fake center A, at
// 375 and 1280 px: a branch manager opens "Chuyển lớp" on a roster row, picks the other class, sees
// the preview (last day in the old class, first new session, the lessons that would be skipped) and
// must tick the lesson warning before saving; both rosters then show "moved from / to" notes.
// Teacher and accountant get no action (the server answers 403 for them: tests/db/class-move-service.test.ts).
// Each project builds its own classes and fake students and removes them. Dates are relative to
// today in the tenant's zone.
const [B1] = SEED.A.branches;
const { teachers } = SEED.A.records.schedule;
const [starters] = SEED.A.records.courses;
const [T1] = teachers;
const TODAY = todayIn("Asia/Ho_Chi_Minh");

const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const tag = (info: TestInfo) => (isDesktop(info) ? "D" : "P");

/** Optional screenshots for the PR (SHOTS_DIR=/tmp/shots/144). */
async function shot(page: Page, info: TestInfo, name: string, part?: Locator) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const path = `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`;
  if (part) {
    // The dialog scrolls inside the viewport: grow the viewport so the whole dialog (with its buttons) is captured.
    const size = page.viewportSize();
    await page.setViewportSize({ width: size?.width ?? 1280, height: 1800 });
    await part.screenshot({ path });
    await page.setViewportSize(size ?? { width: 1280, height: 800 });
  } else {
    // The page content without the sticky header and sidebar, which a full-page capture repeats mid-page.
    await page.addStyleTag({ content: "header, [data-sonner-toaster], [role=status] { visibility: hidden !important; }" });
    await page.locator("main").first().screenshot({ path });
  }
}
const noOverflow = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
const rosterRow = (page: Page, info: TestInfo, code: string) => (isDesktop(info) ? page.locator(`[data-roster-row="${code}"]`) : page.locator(`[data-roster-card="${code}"]`));

const fixtures: RosterFixture[] = [];
test.afterAll(async () => {
  // Newest first: a moved student's enrolment is still placed in the target class until its fixture is gone.
  for (const f of fixtures.splice(0).reverse()) {
    await deleteMessageConsentOf(SEED.A, f.students.map((s) => s.id)); // a consent record references its student
    await deleteRosterFixture(SEED.A, f);
  }
});

async function pair(info: TestInfo, name: string) {
  const stamp = Date.now().toString(36);
  const make = async (suffix: string, names: string[], placed: number) => {
    const code = `E2E-M${name}${suffix}-${tag(info)}-${stamp}`.slice(0, 30);
    const f = await insertRosterFixture(SEED.A, { code, branchId: B1.id, courseId: starters.id, teacherId: T1.id, startDate: "2026-11-02", max: 10, roomCapacity: 12, names, placed });
    fixtures.push(f);
    return { ...f, code };
  };
  const from = await make("A", [`Lê Minh Chuyển ${tag(info)} (Mẫu)`], 1);
  const to = await make("B", [], 0);
  // The old class is at lesson 3; the new one starts at lesson 6 (lessons 4 and 5 would be skipped).
  await insertClassSessions(SEED.A, from.classId, [
    { day: addDays(TODAY, -14), lessonNo: 1 },
    { day: addDays(TODAY, -7), lessonNo: 2 },
    { day: addDays(TODAY, -3), lessonNo: 3 },
  ]);
  await insertClassSessions(SEED.A, to.classId, [
    { day: addDays(TODAY, 2), lessonNo: 6 },
    { day: addDays(TODAY, 9), lessonNo: 7 },
  ]);
  return { from, to };
}

async function openRoster(page: Page, baseURL: string | undefined, classId: string) {
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/classes/${classId}`));
  await page.getByTestId("class-tabs").getByRole("link", { name: "Danh sách lớp" }).click();
  await expect(page).toHaveURL(/\?tab=roster$/);
  await expect(page.getByTestId("class-roster")).toBeVisible();
}

test("a branch manager moves a student to another class: preview, lesson warning, notes on both rosters", async ({ page, baseURL }, info) => {
  const { from, to } = await pair(info, "BM");
  const student = from.students[0];
  await grantMessageConsent(SEED.A, student.id);
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await openRoster(page, baseURL, from.classId);
  await shot(page, info, "roster-move-action");

  await rosterRow(page, info, student.code).getByRole("button", { name: `Chuyển ${student.fullName} sang lớp khác` }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: `Chuyển ${student.fullName} sang lớp khác` })).toBeVisible();
  // The targets: the other class of the course at the branch, with its places.
  const targets = dialog.getByTestId("move-targets");
  await expect(targets.getByRole("radio", { name: new RegExp(to.code) })).toBeVisible();
  await expect(targets.locator("li").filter({ hasText: to.code }).getByText("Còn 10 chỗ (0/10)")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Chuyển lớp" })).toBeDisabled();
  await noOverflow(page);

  await targets.getByRole("radio", { name: new RegExp(to.code) }).check();
  await expect(dialog.getByLabel("Ngày bắt đầu học lớp mới")).toHaveValue(isoToDmy(TODAY));
  const preview = dialog.getByTestId("move-preview");
  await expect(preview.getByTestId("move-last-day")).toHaveText(formatDate(addDays(TODAY, -1)));
  await expect(preview.getByTestId("move-first-session")).toContainText(`${formatDate(addDays(TODAY, 2))} lúc 18:00`);
  await expect(preview.getByTestId("move-capacity")).toHaveText("Sĩ số lớp mới từ ngày chuyển: 0/10.");
  // #380: the target list shows the same count as the preview (both count from the move date).
  await expect(targets.locator("li").filter({ hasText: to.code }).getByText("Còn 10 chỗ (0/10)")).toBeVisible();
  // AC2: lessons 4 and 5 are skipped; the move needs the tick.
  const gap = preview.getByTestId("move-lesson-gap");
  await expect(gap).toContainText("Học viên sẽ bỏ qua 2 bài học");
  await expect(gap.getByText(/^Bài 4:/)).toBeVisible();
  await expect(gap.getByText(/^Bài 5:/)).toBeVisible();
  await expect(dialog.getByTestId("clash-none")).toBeVisible();
  // #378: the family message box is offered and ticked (consent is recorded).
  const notify = dialog.getByRole("checkbox", { name: "Gửi tin báo cho phụ huynh" });
  await expect(notify).toBeChecked();
  await expect(notify).toBeEnabled();
  await noOverflow(page);
  await shot(page, info, "move-dialog-preview", dialog);
  await dialog.getByRole("button", { name: "Chuyển lớp" }).click();
  await expect(dialog.getByText("Vui lòng tích xác nhận để chuyển lớp.")).toBeVisible();
  await gap.getByRole("checkbox").check();
  await dialog.getByRole("button", { name: "Chuyển lớp" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Đã gửi tin báo cho phụ huynh.")).toBeAttached();
  const filed = await classChangeMessagesOf(SEED.A, student.id);
  expect(filed).toHaveLength(1);
  expect(filed[0].recipient_kind).toBe("student");

  // The old roster: the student left yesterday, with the "moved to" note (the page revalidated, no reload).
  await page.getByTestId("roster-past").locator("summary").click();
  await expect(page.getByTestId("roster-past").getByTestId("moved-to").filter({ visible: true })).toHaveText(`Chuyển sang lớp ${to.code} từ ngày ${formatDate(TODAY)}`);
  await shot(page, info, "roster-moved-to");
  // The new roster: the student from today, with the "moved from" note.
  await openRoster(page, baseURL, to.classId);
  await expect(rosterRow(page, info, student.code)).toContainText(student.fullName);
  await expect(rosterRow(page, info, student.code).getByTestId("moved-from").filter({ visible: true })).toHaveText(`Chuyển từ lớp ${from.code} ngày ${formatDate(TODAY)}`);
  await expect(page.getByTestId("roster-count")).toHaveText("Sĩ số 1/10");
  await noOverflow(page);
  await shot(page, info, "roster-moved-from");
  // No second move out of the moved-out place: the old roster offers none for the student any more.
  await openRoster(page, baseURL, from.classId);
  await expect(page.getByRole("button", { name: `Chuyển ${student.fullName} sang lớp khác` })).toHaveCount(0);
});

test("without a messages consent the family box is disabled with the reason, and nothing is sent", async ({ page, baseURL }, info) => {
  const { from, to } = await pair(info, "NC");
  const student = from.students[0];
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await openRoster(page, baseURL, from.classId);
  await rosterRow(page, info, student.code).getByRole("button", { name: `Chuyển ${student.fullName} sang lớp khác` }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByTestId("move-targets").getByRole("radio", { name: new RegExp(to.code) }).check();
  const notify = dialog.getByRole("checkbox", { name: "Gửi tin báo cho phụ huynh" });
  await expect(notify).toBeDisabled();
  await expect(notify).not.toBeChecked();
  await expect(dialog.getByTestId("move-notify")).toContainText("Chưa ghi nhận đồng ý nhận tin nhắn của phụ huynh");
  await noOverflow(page);
  await dialog.getByTestId("move-lesson-gap").getByRole("checkbox").check();
  await dialog.getByRole("button", { name: "Chuyển lớp" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Chưa gửi tin báo vì chưa ghi nhận đồng ý nhận tin nhắn.")).toBeAttached();
  expect(await classChangeMessagesOf(SEED.A, student.id)).toHaveLength(0);
});

test("teacher and accountant get no move action on the roster", async ({ page, baseURL }, info) => {
  const { from } = await pair(info, "RO");
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await openRoster(page, baseURL, from.classId);
  await expect(rosterRow(page, info, from.students[0].code)).toBeVisible();
  await expect(page.getByRole("button", { name: /Chuyển .* sang lớp khác/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Cho rời lớp" })).toHaveCount(0);

  await page.context().clearCookies();
  await signIn(page, baseURL, CENTER_A.label, "teacher");
  await openRoster(page, baseURL, from.classId);
  await expect(page.getByTestId("roster-note")).toContainText("Giáo viên chỉ xem được họ tên");
  await expect(page.getByRole("button", { name: /Chuyển .* sang lớp khác/ })).toHaveCount(0);
});
