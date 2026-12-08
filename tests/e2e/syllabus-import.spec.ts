import { expect, test, type Page } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { deleteSyllabusImportCourse, insertCourse, SEED } from "./db";
import { signIn } from "./sign-in";

// Syllabus import (#91): the import wizard's third kind. The owner fills an empty course's
// syllabus from a file, imports a second file with "replace", sees the lessons on the syllabus
// page, then undoes the replace from the import history, which brings back the first lessons.
// A course of its own per project (no class, branch 1 only), removed at the end.
const [BRANCH_1] = SEED.A.branches;

const csv = (name: string, lines: string[]) => ({ name, mimeType: "text/csv", buffer: Buffer.from(lines.join("\n")) });

async function importFile(page: Page, baseURL: string | undefined, courseName: string, file: ReturnType<typeof csv>) {
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import"));
  const step = page.getByRole("region", { name: "Bước 1: Tải file lên" });
  await step.getByLabel("Chi nhánh").click();
  await page.getByRole("option", { name: BRANCH_1.name, exact: true }).click();
  await step.getByLabel("Loại dữ liệu").click();
  await page.getByRole("option", { name: "Chương trình học của khóa học (danh sách bài học)" }).click();
  await step.getByLabel("Khóa học").click();
  await page.getByRole("option", { name: courseName, exact: true }).click();
  await page.getByLabel("File Excel hoặc CSV").setInputFiles(file);
  await page.getByRole("button", { name: "Tải lên và xem trước" }).click();
  await expect(page.locator('[data-column="0"]')).toHaveText("Số thứ tự bài học");
  await expect(page.locator('[data-column="1"]')).toHaveText("Tên bài học (bắt buộc)");
  await page.getByRole("button", { name: "Lưu và kiểm tra dữ liệu" }).click();
  await expect(page.getByRole("heading", { name: "Bước 3: Kiểm tra dữ liệu" })).toBeVisible();
}

test("import a course syllabus, replace it, then undo the replace", async ({ page, baseURL }, testInfo) => {
  const tag = `${testInfo.project.name}-${Date.now().toString(36)}`;
  const courseName = `Khóa nhập giáo trình ${tag} (mẫu)`;
  let courseId: string | undefined;
  try {
    courseId = await insertCourse(SEED.A, { name: courseName, branchId: BRANCH_1.id });
    await signIn(page, baseURL, CENTER_A.label);

    // First file: the course has no lessons, so no mode is asked.
    await importFile(page, baseURL, courseName, csv(`giao-trinh-1-${tag}.csv`, ["Bài,Tên bài,Từ vựng", "1,Chào hỏi (mẫu),hello", "2,Gia đình (mẫu),mother"]));
    await expect(page.locator('[data-summary="lessonsToCreate"] dd')).toHaveText("2");
    await expect(page.locator('[data-summary="existingLessons"] dd')).toHaveText("0");
    await page.getByRole("button", { name: "Nhập vào hệ thống" }).click();
    await expect(page.locator("[data-confirm-counts]")).toContainText("Nhập 2 bài học.");
    await expect(page.locator("[data-syllabus-mode]")).toHaveCount(0);
    await page.getByRole("button", { name: "Xác nhận nhập" }).click();
    await expect(page.getByRole("heading", { name: "Bước 5: Kết quả" })).toBeVisible();
    await expect(page.locator('[data-result="lessonsCreated"] dd')).toHaveText("2");

    // Second file: one row with a repeated number is skipped; replace the two lessons.
    await importFile(
      page,
      baseURL,
      courseName,
      csv(`giao-trinh-2-${tag}.csv`, ["Bài,Tên bài,Từ vựng", "1,Trường học (mẫu),school", "1,Lặp lại (mẫu),", "2,Thể thao (mẫu),", "3,Âm nhạc (mẫu),"]),
    );
    await expect(page.locator('[data-summary="existingLessons"] dd')).toHaveText("2");
    await expect(page.locator('[data-summary="errors"] dd')).toHaveText("2");
    await expect(page.locator('[data-row="3"]')).toContainText("Số thứ tự bài học trùng với dòng 2.");
    for (const row of [2, 3]) {
      await page.getByRole("combobox", { name: `Xử lý dòng ${row}` }).click();
      await page.getByRole("option", { name: "Bỏ qua", exact: true }).click();
    }
    await expect(page.locator('[data-summary="lessonsToCreate"] dd')).toHaveText("2");
    await page.getByRole("button", { name: "Nhập vào hệ thống" }).click();
    const confirm = page.getByRole("button", { name: "Xác nhận nhập" });
    await expect(confirm).toBeDisabled();
    await page.getByLabel("Thay thế toàn bộ chương trình học hiện có (xóa 2 bài học cũ)").check();
    await confirm.click();
    await expect(page.locator('[data-result="lessonsCreated"] dd')).toHaveText("2");
    await expect(page.locator('[data-result="lessonsRemoved"] dd')).toHaveText("2");
    await page.getByRole("link", { name: "Mở chương trình học" }).click();
    await expect(page).toHaveURL(new RegExp(`/staff/courses/${courseId}/syllabus`));
    const titles = page.getByLabel("Tên bài học");
    await expect(titles).toHaveCount(2);
    await expect(titles.nth(0)).toHaveValue("Thể thao (mẫu)");
    await expect(titles.nth(1)).toHaveValue("Âm nhạc (mẫu)");

    // Undo the replace from the history: the first file's lessons come back.
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import"));
    const job = page.locator("[data-history-job]").filter({ hasText: `giao-trinh-2-${tag}.csv` }).filter({ visible: true });
    await expect(job).toContainText("2 bài học");
    await job.getByRole("button", { name: `Hoàn tác lần nhập file giao-trinh-2-${tag}.csv` }).click();
    const dialog = page.getByRole("dialog", { name: "Hoàn tác lần nhập" });
    await expect(dialog.locator("[data-undo-ready]")).toContainText("Hệ thống sẽ xóa 2 bài học");
    await dialog.getByRole("button", { name: "Hoàn tác lần nhập" }).click();
    await expect(dialog).toBeHidden();
    await expect(job).toContainText("Đã hoàn tác");
    await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/courses/${courseId}/syllabus`));
    await expect(titles).toHaveCount(2);
    await expect(titles.nth(0)).toHaveValue("Chào hỏi (mẫu)");
    await expect(titles.nth(1)).toHaveValue("Gia đình (mẫu)");
  } finally {
    await deleteSyllabusImportCourse(SEED.A, courseId);
  }
});

test("sales does not get the syllabus kind; the upload API refuses it (403)", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import"));
  const step = page.getByRole("region", { name: "Bước 1: Tải file lên" });
  await step.getByLabel("Loại dữ liệu").click();
  await expect(page.getByRole("option", { name: "Chương trình học của khóa học (danh sách bài học)" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  const course = SEED.A.records.courses.find((c) => c.branchIds.length === 2)!;
  const status = await page.evaluate(
    async ({ branch, courseId }) => {
      const form = new FormData();
      form.set("branchId", branch);
      form.set("kind", "syllabus");
      form.set("courseId", courseId);
      form.set("file", new File(["Tên bài\nA\n"], "a.csv", { type: "text/csv" }));
      return (await fetch("/api/import/files", { method: "POST", body: form })).status;
    },
    { branch: SEED.A.branches[1].id, courseId: course.id },
  );
  expect(status).toBe(403);
});
