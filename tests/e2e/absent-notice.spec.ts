import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { addDays } from "../../src/features/classes/plan";
import { todayIn } from "../../src/lib/format/date";
import { CENTER_A, centerUrl } from "./center-url";
import { absentNoticesOf, auditEntriesOf, deleteRosterFixture, insertTimetableFixture, SEED, seedUser, type RosterFixture } from "./db";
import { signIn } from "./sign-in";
import { uniqueFakePhone } from "./fake-phone";
import { isoToDmy } from "./date-fields";
import { startedTodayAt } from "./local-date";

// Issue #98: the absent notice. The teacher saves attendance on the phone with one student
// absent: one notice request is queued for that student only, and saving the same sheet again
// adds none (AC1). Office staff change a student's message recipient on the profile (AC5) at
// 375 px and 1280 px; the teacher is refused. Quiet hours, consent and cancellation are
// proved against the database in tests/db/absent-notice.test.ts (the worker does not run here).
const VN = "Asia/Ho_Chi_Minh";
const A = SEED.A;
const [B1] = A.branches;
const [T1] = A.records.schedule.teachers;
const [starters] = A.records.courses;
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const NAMES = ["Học Viên Vắng An (Mẫu)", "Học Viên Vắng Bình (Mẫu)"];
const freshPhone = uniqueFakePhone;

/** Screenshots for the PR (SHOTS_DIR=/tmp/shots/98). */
async function shot(page: Page, info: TestInfo, name: string, fullPage = true) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage });
}

const fixtures: RosterFixture[] = [];
test.afterAll(async () => {
  for (const f of fixtures.splice(0)) await deleteRosterFixture(A, f);
});

const row = (page: Page, name: string) => page.locator("[data-student-id]").filter({ hasText: name });
const statusButton = (page: Page, name: string, label: string) => row(page, name).getByRole("radio", { name: label, exact: true });

test("phone: the teacher saves one student absent; one notice request is queued for that student, once", async ({ page, baseURL }, info) => {
  test.skip(isDesktop(info), "phone-first sheet (375 px)");
  const startsAt = startedTodayAt(20);
  const code = `E2E-AN-${Date.now().toString(36)}`.slice(0, 30);
  const f = await insertTimetableFixture(A, {
    code,
    branchId: B1.id,
    courseId: starters.id,
    teacherId: T1.id,
    startDate: addDays(todayIn(VN, startsAt), -7),
    names: NAMES,
    sessions: [{ startsAt, endsAt: new Date(startsAt.getTime() + 90 * 60_000) }],
  });
  fixtures.push(f);
  const sessionId = f.sessionIds[0];
  const [an, binh] = f.students;

  await signIn(page, baseURL, CENTER_A.label, "teacher");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/teacher/sessions/${sessionId}/attendance`));
  await statusButton(page, NAMES[0], "Có mặt").click();
  await statusButton(page, NAMES[1], "Vắng không phép").click();
  await page.getByTestId("attendance-save").click();
  await expect(page.getByText("Đã lưu điểm danh.")).toBeVisible();

  const notices = await absentNoticesOf(A, sessionId);
  expect(notices).toHaveLength(1);
  expect(notices[0]).toMatchObject({ student_id: binh.id, status: "queued", recipient_kind: "student", requested_by: seedUser(A, "teacher").id });
  expect(notices.some((n) => n.student_id === an.id)).toBe(false);

  // Saving again with a change elsewhere (Bình stays absent) files nothing new.
  await statusButton(page, NAMES[0], "Đi trễ").click();
  await page.getByTestId("attendance-save").click();
  await expect(page.getByText("Đã lưu điểm danh.")).toBeVisible();
  await expect.poll(async () => (await page.getByTestId("attendance-save").textContent())?.trim()).toBe("Lưu điểm danh");
  expect(await absentNoticesOf(A, sessionId)).toHaveLength(1);
});

test("office staff choose who receives a student's messages; the teacher cannot", async ({ page, baseURL }, info) => {
  const since = new Date(Date.now() - 1000);
  const name = `Học Viên Nhận Tin ${Date.now() % 100000} (Mẫu)`;
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/new"));
  await page.getByLabel("Họ tên học viên").fill(name);
  await page.getByLabel("Ngày sinh").fill(isoToDmy("2016-05-04"));
  await page.getByLabel("Nguồn").fill("Facebook");
  const phone = freshPhone();
  await page.getByLabel("Số điện thoại phụ huynh").fill(`${phone.slice(0, 4)} ${phone.slice(4, 7)} ${phone.slice(7)}`);
  await page.getByLabel("Họ tên phụ huynh").fill("Phụ Huynh E2E (Mẫu)");
  // The default is the parent.
  await expect(page.getByLabel("Người nhận tin nhắn")).toHaveValue("parent");
  await page.getByRole("button", { name: "Lưu" }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  await expect(page.getByTestId("profile-details")).toContainText("Người nhận tin nhắn");
  await expect(page.getByTestId("profile-details")).toContainText("Phụ huynh");
  const profileUrl = page.url();

  await page.getByRole("link", { name: "Sửa hồ sơ" }).click();
  const select = page.getByLabel("Người nhận tin nhắn").filter({ visible: true });
  await expect(select).toBeVisible();
  await expect(page.getByText("Thông báo vắng và các tin nhắn tự động khác sẽ gửi đến người được chọn.").filter({ visible: true })).toBeVisible();
  await expect(select.locator("option")).toHaveText(["Phụ huynh", "Học viên", "Phụ huynh và học viên"]);
  await select.scrollIntoViewIfNeeded();
  await shot(page, info, "recipient-edit");
  await select.selectOption("both");
  await page.getByRole("button", { name: "Lưu", exact: true }).filter({ visible: true }).first().click();
  await expect(page.getByTestId("profile-details")).toContainText("Phụ huynh và học viên");
  await expect(page).toHaveURL(profileUrl);
  await shot(page, info, "recipient-profile");
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);

  const audited = await auditEntriesOf(A, seedUser(A, "branch_manager").id, "student.updated", since);
  expect(audited.map((e) => e.data)).toEqual(expect.arrayContaining([expect.objectContaining({ recipientFrom: "parent", recipientTo: "both" })]));

  // The teacher is refused the edit page.
  const studentId = profileUrl.split("/").pop()!;
  await page.context().clearCookies();
  await signIn(page, baseURL, CENTER_A.label, "teacher");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${studentId}/edit`));
  await expect(page.getByText("Bạn không có quyền xem trang này")).toBeVisible();
  await expect(page.getByLabel("Người nhận tin nhắn")).toHaveCount(0);
});
