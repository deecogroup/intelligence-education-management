import { expect, test } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { auditEntriesOf, SEED, seedUser } from "./db";
import { signIn } from "./sign-in";
import { isoToDmy } from "./date-fields";

// Issue #96: the branch manager records an absence a parent announced, from the student's
// profile, sees the lesson it covers, then deletes it (it has not started), at 375 px and
// 1280 px. Each project uses its own session day, so the two runs never merge.
const A = SEED.A;
const B1 = A.branches[0].id;
const SCHED = A.records.schedule;
const ROSTER = SCHED.classEnrolments.find((ce) => ce.branchId === B1 && ce.leftOn === null)!;
const STUDENT = A.records.students.find((s) => s.id === ROSTER.studentId)!;
const localDay = (d: Date) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
/** Scheduled sessions of the student's class from tomorrow on (tenant time). */
const upcoming = () => {
  const tomorrow = localDay(new Date(Date.now() + 86_400_000));
  return SCHED.sessions.filter((s) => s.classId === ROSTER.classId && s.status === "scheduled" && localDay(new Date(s.startsAt)) >= tomorrow);
};

test("the branch manager records an announced absence and deletes it before it starts", async ({ page, baseURL }, info) => {
  const sessions = upcoming();
  test.skip(sessions.length < 5, "the seeded class has no sessions left ahead");
  const day = localDay(new Date(sessions[info.project.name === "phone" ? 1 : 4].startsAt));
  const reason = `Đi khám răng ${Date.now() % 100000} (mẫu)`;
  const since = new Date(Date.now() - 1000);

  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${STUDENT.id}`));
  await page.getByTestId("profile-absences-link").click();
  await expect(page.getByRole("heading", { level: 1, name: "Ghi nhận vắng có báo trước" })).toBeVisible();

  await page.getByLabel("Từ ngày").fill(isoToDmy(day));
  await page.getByLabel("Lý do", { exact: true }).fill(reason);
  await page.getByRole("button", { name: "Lưu", exact: true }).click();
  await expect(page.getByTestId("absence-saved")).toContainText("Có 1 buổi học");
  const item = page.getByTestId("absence-item").filter({ hasText: reason });
  await expect(item).toBeVisible();
  await expect(item.getByTestId("absence-sessions").locator("li")).toHaveCount(1);
  const recorded = await auditEntriesOf(A, seedUser(A, "branch_manager").id, "absence.recorded", since);
  expect(recorded.length).toBeGreaterThanOrEqual(1);

  page.once("dialog", (d) => d.accept());
  await item.getByRole("button", { name: "Xóa" }).click();
  await expect(item).toHaveCount(0);
  const deleted = await auditEntriesOf(A, seedUser(A, "branch_manager").id, "absence.deleted", since);
  expect(deleted.length).toBeGreaterThanOrEqual(1);
});

test("the accountant sees no record link and is refused on the absences page", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${STUDENT.id}`));
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByTestId("profile-absences-link")).toHaveCount(0);
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${STUDENT.id}/absences`));
  await expect(page.getByText("Bạn không có quyền", { exact: false })).toBeVisible();
});
