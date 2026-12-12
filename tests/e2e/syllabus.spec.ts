import { expect, test } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { auditEntriesOf, SEED, seedUser } from "./db";
import { signIn } from "./sign-in";

// Issue #90: syllabus editor at 375 px and 1280 px. The phone run is the branch manager on a
// course offered only at their branch, the desktop run the owner on another course, so the two
// runs never save the same syllabus at once. The edit is a new lesson at the end, removed again
// in the same test, so the seeded syllabus stays as other specs expect it.
const A = SEED.A;
const B1 = A.branches[0].id;
const B1_COURSE = A.records.courses.find((c) => c.branchIds.length === 1 && c.branchIds[0] === B1 && c.billingUnit === "sessions")!;
const FIRST_LESSON = A.records.schedule.syllabusLessons.find((l) => l.courseId === B1_COURSE.id && l.sequenceNo === 1)!;
const MONTHS_COURSE = A.records.courses.find((c) => c.billingUnit === "months")!;

test("staff who manage the course add a lesson, cannot remove a taught one, and remove theirs again", async ({ page, baseURL }, info) => {
  const [role, course] = info.project.name === "phone" ? (["branch_manager", B1_COURSE] as const) : (["owner", MONTHS_COURSE] as const);
  const since = new Date(Date.now() - 1000);
  const title = `Bài thêm ${info.project.name} ${Date.now() % 100000} (mẫu)`;
  await signIn(page, baseURL, CENTER_A.label, role);
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/courses"));
  await page.getByRole("link", { name: `Chương trình học của khóa ${course.name}` }).filter({ visible: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: `Chương trình học: ${course.name}` })).toBeVisible();

  const lessons = page.getByTestId("syllabus-lesson");
  const before = await lessons.count();
  // AC3: the first lesson was taught: it cannot be removed.
  await expect(lessons.first().getByText("Đã dạy", { exact: true })).toBeVisible();
  await expect(lessons.first().getByRole("button", { name: "Xóa bài học" })).toBeDisabled();

  await page.getByRole("button", { name: "Thêm bài học" }).click();
  const added = lessons.nth(before);
  await added.getByLabel("Tên bài học").fill(title);
  await added.getByLabel("Từ vựng").fill("apple\nbanana");
  await added.getByRole("button", { name: "Thêm tài liệu" }).click();
  await added.getByLabel("Đường dẫn").fill("ftp://example.com/x");
  await page.getByRole("button", { name: "Lưu chương trình học" }).click();
  await expect(added.getByText("Đường dẫn phải bắt đầu bằng http:// hoặc https://.")).toBeVisible();
  await added.getByLabel("Đường dẫn").fill("https://example.com/tai-lieu");
  await added.getByLabel("Tên tài liệu").fill("Tài liệu thêm (mẫu)");
  await page.getByRole("button", { name: "Lưu chương trình học" }).click();
  await expect(page.getByTestId("syllabus-saved")).toBeVisible();
  await expect(lessons).toHaveCount(before + 1);
  await expect(lessons.nth(before).getByLabel("Tên bài học")).toHaveValue(title);

  // Move it up one place and back down, then remove it.
  await lessons.nth(before).getByRole("button", { name: "Chuyển bài học lên" }).click();
  await expect(lessons.nth(before - 1).getByLabel("Tên bài học")).toHaveValue(title);
  await lessons.nth(before - 1).getByRole("button", { name: "Chuyển bài học xuống" }).click();
  await lessons.nth(before).getByRole("button", { name: "Xóa bài học" }).click();
  await page.getByRole("button", { name: "Lưu chương trình học" }).click();
  await expect(page.getByTestId("syllabus-saved")).toBeVisible();
  await expect(lessons).toHaveCount(before);

  const entries = await auditEntriesOf(A, seedUser(A, role).id, "syllabus.changed", since);
  expect(entries.length).toBeGreaterThanOrEqual(2);
});

test("a teacher reads the syllabus without edit controls, with the lesson-count warning", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "teacher");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/courses/${B1_COURSE.id}/syllabus`));
  await expect(page.getByRole("heading", { level: 1, name: `Chương trình học: ${B1_COURSE.name}` })).toBeVisible();
  // AC2: fewer lessons than sessions is pointed out (saving stays allowed for editors).
  await expect(page.getByTestId("syllabus-mismatch")).toContainText(`${B1_COURSE.sessionCount} buổi`);
  await expect(page.getByText("Bạn chỉ có quyền xem chương trình học này.")).toBeVisible();
  // The row shows the number label ("Bài học 1") and the plain seed topic as its title.
  const first = page.getByTestId("syllabus-lesson").first();
  await expect(first.getByRole("heading", { level: 2 })).toContainText("Bài học 1");
  await expect(first).toContainText(FIRST_LESSON.title);
  await expect(page.getByRole("button", { name: "Lưu chương trình học" })).toHaveCount(0);
  await expect(page.getByLabel("Tên bài học")).toHaveCount(0);
});
