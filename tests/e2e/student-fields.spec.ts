import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { addDays } from "../../src/features/classes/plan";
import { todayIn } from "../../src/lib/format/date";
import { CENTER_A, CENTER_B, centerUrl } from "./center-url";
import { uniqueFakePhone } from "./fake-phone";
import {
  deleteRosterFixture,
  deleteStudentFields,
  deleteStudentsTagged,
  insertAttendance,
  insertStudentField,
  insertTimetableFixture,
  SEED,
  setStudentFieldValues,
  studentByName,
  studentFieldValuesOf,
  withStudentFieldsLock,
  type RosterFixture,
} from "./db";
import { contentLoaded } from "./loaded";
import { signIn } from "./sign-in";

// Issue #172: the center's own student fields ("Thông tin thêm của học viên"), behind FEATURE_STUDENT_FIELDS (on in
// playwright.config.ts). Fields are tenant-wide, so every test takes the student-fields lock (phone and desktop run in
// parallel) and removes its fields afterwards. The owner/sales stories run at center B (no other spec adds a student
// there while a field is required); the teacher/HR story and the import run on the seed center that has the roster data
// and use no required field.
// - Owner (Settings): add a text field and a list field, edit (an option is removed, kept for those who have it), reorder with
//   up/down, a duplicate name is refused, remove and "Dùng lại trường".
// - Sales: the form asks for the required field, saves the values; the profile and the edit form show them; a removed field is
//   hidden everywhere, and its values are back after "Dùng lại trường".
// - Teacher and HR see only fields marked for them (also in the page source); the owner sees all; others get 403 on Settings.
// - Import: a column maps to `custom:<key>` (suggested by header), the check names a bad list value by the field's label.
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const url = (baseURL: string | undefined, center: string, path: string) => centerUrl(baseURL, center, path);
const B = SEED.B;
const A = SEED.A;
const [A_BRANCH_1] = A.branches;
const [T1] = A.records.schedule.teachers;
const [starters] = A.records.courses;
const VN = "Asia/Ho_Chi_Minh";
const FORBIDDEN = "Bạn không có quyền xem trang này";

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}
const rowOf = (page: Page, label: string) => page.locator(`[data-testid="field-row"][data-field-label="${label}"]`);

// A test may wait for the other project's test to give up the lock.
test.beforeEach(() => test.setTimeout(120_000));

/** The lock, with both centers clean before and after (students first, they hold values; then the fields and their audit entries). */
async function locked(fn: () => Promise<void>) {
  await withStudentFieldsLock(async () => {
    const clean = async () => {
      await deleteStudentsTagged(B, "E2EF172");
      await deleteStudentFields(B);
      await deleteStudentFields(A);
    };
    await clean();
    try {
      await fn();
    } finally {
      await clean();
    }
  });
}

test("owner defines a list field and a text field, edits, reorders, is refused a duplicate name, removes and restores", async ({ page, baseURL }, info) => {
  await locked(async () => {
    await signIn(page, baseURL, CENTER_B.label, "owner");
    await page.goto(url(baseURL, CENTER_B.label, "/staff/settings/student-fields"));
    await expect(page.getByRole("heading", { level: 1, name: "Thông tin thêm của học viên" })).toBeVisible();
    await expect(page.getByText("Chưa có trường nào")).toBeVisible();
    await expect(page.getByTestId("fields-count")).toHaveText("0 / 20 trường đang dùng");
    await noOverflow(page);
    await shot(page, info, "settings-empty");

    // A list field: type, three options, required, visible to teachers.
    await page.getByTestId("add-field").click();
    const dialog = page.getByTestId("field-dialog");
    await expect(dialog.getByRole("heading", { name: "Thêm trường" })).toBeVisible();
    await dialog.getByLabel("Tên trường").fill("Ca học ở trường");
    await dialog.getByLabel("Loại").selectOption("list");
    await dialog.getByLabel("Lựa chọn 1").fill("Sáng");
    await dialog.getByLabel("Lựa chọn 2").fill("Chiều");
    await dialog.getByRole("button", { name: "Thêm lựa chọn" }).click();
    await dialog.getByLabel("Lựa chọn 3").fill("Cả ngày");
    await dialog.getByRole("checkbox", { name: "Bắt buộc" }).check();
    await dialog.getByRole("checkbox", { name: "Giáo viên xem được" }).check();
    await noOverflow(page);
    await shot(page, info, "settings-add");
    await dialog.getByRole("button", { name: "Lưu", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    const shift = rowOf(page, "Ca học ở trường");
    await expect(shift).toBeVisible();
    await expect(shift).toContainText("Danh sách");
    await expect(shift).toContainText("Bắt buộc");
    await expect(shift).toContainText("Giáo viên xem được");
    await expect(shift).not.toContainText("Chỉ văn phòng xem");

    // A text field, office only.
    await page.getByTestId("add-field").click();
    await dialog.getByLabel("Tên trường").fill("Tên gọi ở nhà");
    await dialog.getByRole("button", { name: "Lưu", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(rowOf(page, "Tên gọi ở nhà")).toContainText("Chỉ văn phòng xem");
    await expect(page.getByTestId("fields-count")).toHaveText("2 / 20 trường đang dùng");

    // The same name (any case) is refused at the name.
    await page.getByTestId("add-field").click();
    await dialog.getByLabel("Tên trường").fill("TÊN GỌI Ở NHÀ".toLowerCase());
    await dialog.getByRole("button", { name: "Lưu", exact: true }).click();
    await expect(dialog.getByText("Đã có trường đang dùng với tên này. Vui lòng chọn tên khác.")).toBeVisible();
    await expect(dialog.getByLabel("Tên trường")).toHaveAttribute("aria-invalid", "true");
    await dialog.getByRole("button", { name: "Hủy" }).click();
    await expect(dialog).toHaveCount(0);

    // Reorder with the buttons: the first goes down.
    await page.getByRole("button", { name: "Chuyển xuống: Ca học ở trường" }).click();
    await expect(page.getByTestId("field-row").first()).toHaveAttribute("data-field-label", "Tên gọi ở nhà");
    await expect(page.getByRole("button", { name: "Chuyển lên: Tên gọi ở nhà" })).toBeDisabled();
    await page.reload();
    await expect(page.getByTestId("field-row").first()).toHaveAttribute("data-field-label", "Tên gọi ở nhà");

    // Edit the list field: the type cannot change; removing "Chiều" keeps it as a removed option.
    await page.getByRole("button", { name: "Sửa Ca học ở trường" }).click();
    await expect(dialog.getByRole("heading", { name: "Sửa trường" })).toBeVisible();
    await expect(dialog.getByTestId("field-type-readonly")).toHaveText("Danh sách lựa chọn");
    await dialog.getByTestId("option-row").nth(1).getByRole("button", { name: "Gỡ lựa chọn" }).click();
    await expect(dialog.getByTestId("option-row").nth(1)).toHaveAttribute("data-archived", "true");
    await expect(dialog.getByText("Đã gỡ")).toBeVisible();
    await noOverflow(page);
    await shot(page, info, "settings-edit");
    await dialog.getByRole("button", { name: "Lưu", exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await page.reload();
    await page.getByRole("button", { name: "Sửa Ca học ở trường" }).click();
    await expect(dialog.getByTestId("option-row")).toHaveCount(3);
    await expect(dialog.getByTestId("option-row").nth(2)).toHaveAttribute("data-archived", "true");
    await dialog.getByRole("button", { name: "Hủy" }).click();

    // Remove: the dialog says what happens, the field moves to "Trường đã gỡ" and comes back with "Dùng lại trường".
    await page.getByRole("button", { name: "Gỡ trường Tên gọi ở nhà" }).click();
    const confirm = page.getByTestId("remove-dialog");
    await expect(confirm.getByRole("heading", { name: "Gỡ trường “Tên gọi ở nhà”?" })).toBeVisible();
    await expect(confirm).toContainText("Giá trị đã nhập ở 0 học viên được giữ lại, chỉ bị ẩn.");
    await noOverflow(page);
    await shot(page, info, "settings-remove");
    await confirm.getByTestId("confirm-remove").click();
    await expect(confirm).toHaveCount(0);
    await expect(rowOf(page, "Tên gọi ở nhà")).toHaveCount(0);
    const removed = page.getByTestId("removed-fields");
    await expect(removed.getByTestId("removed-row")).toContainText("Tên gọi ở nhà");
    await expect(removed.getByTestId("removed-row")).toContainText("Gỡ ngày");
    await expect(page.getByTestId("fields-count")).toHaveText("1 / 20 trường đang dùng");
    await shot(page, info, "settings-removed");
    await removed.getByRole("button", { name: "Dùng lại trường Tên gọi ở nhà" }).click();
    await expect(rowOf(page, "Tên gọi ở nhà")).toBeVisible();
    await expect(page.getByTestId("removed-fields")).toHaveCount(0);
    await shot(page, info, "settings-list");
  });
});

test("sales fills the fields on the student form; the profile and the edit form show them; a removed field is hidden and comes back", async ({ page, baseURL }, info) => {
  await locked(async () => {
    const shift = await insertStudentField(B, { label: "Ca học ở trường", type: "list", options: ["Sáng", "Chiều"], required: true, teachers: true, hr: true });
    await insertStudentField(B, { label: "Tên gọi ở nhà", type: "text", teachers: true });
    await insertStudentField(B, { label: "Số anh chị em", type: "number", hr: true });
    await insertStudentField(B, { label: "Ngày nhập học ở trường", type: "date" });
    const name = `Học Viên E2EF172${isDesktop(info) ? "D" : "P"} (Mẫu)`;

    await signIn(page, baseURL, CENTER_B.label, "sales");
    await page.goto(url(baseURL, CENTER_B.label, "/staff/students/new"));
    const section = page.getByTestId("custom-fields-section");
    // Visible, not only streamed into the page: the screenshot below would be blank.
    await expect(section).toBeVisible();
    await expect(section.locator("legend")).toHaveText("Thông tin thêm");
    await expect(section.locator("label")).toHaveText(["Ca học ở trường* (bắt buộc)", "Tên gọi ở nhà", "Số anh chị em", "Ngày nhập học ở trường"]);
    await noOverflow(page);
    await shot(page, info, "student-form");

    await page.getByLabel("Họ tên học viên").fill(name);
    await page.getByLabel("Số điện thoại phụ huynh").fill(uniqueFakePhone());
    await page.getByLabel("Họ tên phụ huynh").fill("Phụ Huynh Thông Tin Thêm (Mẫu)");
    // The required field is asked for, and a bad number is named at its field.
    await section.getByLabel("Số anh chị em").fill("abc");
    await page.getByRole("button", { name: "Lưu" }).click();
    await expect(section.getByText("Vui lòng nhập thông tin này.")).toBeVisible();
    await expect(section.getByText("Vui lòng nhập một số hợp lệ (tối đa 12 chữ số, 4 chữ số thập phân).")).toBeVisible();
    await expect(page.getByRole("heading", { level: 1, name: "Thêm học viên" })).toBeVisible();
    await shot(page, info, "student-form-error");

    await section.getByLabel("Ca học ở trường").selectOption({ label: "Sáng" });
    await section.getByLabel("Tên gọi ở nhà").fill("Bin");
    await section.getByLabel("Số anh chị em").fill("2");
    await section.getByLabel("Ngày nhập học ở trường").fill("05/09/2026");
    await page.getByRole("button", { name: "Lưu" }).click();
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    const extra = page.getByTestId("profile-extra-fields");
    await expect(extra).toContainText("Thông tin thêm");
    await expect(extra).toContainText("Ca học ở trường");
    await expect(extra).toContainText("Sáng");
    await expect(extra).toContainText("Bin");
    await expect(extra).toContainText("05/09/2026");
    await noOverflow(page);
    await shot(page, info, "student-profile");
    const student = await studentByName(B, name);
    expect(Object.values(await studentFieldValuesOf(B, student.id))).toEqual(expect.arrayContaining([shift.options[0].id, "Bin", 2, "2026-09-05"]));

    // The edit form shows them and saves a change; clearing the required field is refused.
    await page.goto(url(baseURL, CENTER_B.label, `/staff/students/${student.id}/edit`));
    await expect(page.getByTestId("custom-fields-section").getByLabel("Tên gọi ở nhà")).toHaveValue("Bin");
    await expect(page.getByTestId("custom-fields-section").getByLabel("Ca học ở trường")).toHaveValue(shift.options[0].id);
    await page.getByTestId("custom-fields-section").getByLabel("Tên gọi ở nhà").fill("Bin Bin");
    await page.getByTestId("custom-fields-section").getByLabel("Ca học ở trường").selectOption("");
    await page.getByRole("button", { name: "Lưu" }).click();
    await expect(page.getByTestId("custom-fields-section").getByText("Vui lòng nhập thông tin này.")).toBeVisible();
    await page.getByTestId("custom-fields-section").getByLabel("Ca học ở trường").selectOption({ label: "Chiều" });
    await page.getByRole("button", { name: "Lưu" }).click();
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    await expect(page.getByTestId("profile-extra-fields")).toContainText("Bin Bin");
    await expect(page.getByTestId("profile-extra-fields")).toContainText("Chiều");

    // The owner removes "Tên gọi ở nhà": hidden on the form and the profile; the value is kept; restored, it is back.
    const owner = await page.context().browser()!.newContext({ viewport: page.viewportSize() ?? undefined });
    const ownerPage = await owner.newPage();
    try {
      await signIn(ownerPage, baseURL, CENTER_B.label, "owner");
      await ownerPage.goto(url(baseURL, CENTER_B.label, "/staff/settings/student-fields"));
      await ownerPage.getByRole("button", { name: "Gỡ trường Tên gọi ở nhà" }).click();
      await expect(ownerPage.getByTestId("remove-dialog")).toContainText("Giá trị đã nhập ở 1 học viên được giữ lại, chỉ bị ẩn.");
      await ownerPage.getByTestId("confirm-remove").click();
      await expect(ownerPage.getByTestId("removed-row")).toContainText("còn giá trị của 1 học viên");

      await page.goto(url(baseURL, CENTER_B.label, `/staff/students/${student.id}`));
      await expect(page.getByTestId("profile-extra-fields")).toBeVisible();
      await expect(page.getByTestId("profile-extra-fields")).not.toContainText("Tên gọi ở nhà");
      await expect(page.getByTestId("profile-extra-fields")).not.toContainText("Bin Bin");
      await page.goto(url(baseURL, CENTER_B.label, `/staff/students/${student.id}/edit`));
      await expect(page.getByTestId("custom-fields-section").getByLabel("Ca học ở trường")).toBeVisible();
      await expect(page.getByTestId("custom-fields-section").getByLabel("Tên gọi ở nhà")).toHaveCount(0);

      await ownerPage.getByRole("button", { name: "Dùng lại trường Tên gọi ở nhà" }).click();
      await expect(rowOf(ownerPage, "Tên gọi ở nhà")).toBeVisible();
      await page.goto(url(baseURL, CENTER_B.label, `/staff/students/${student.id}`));
      await expect(page.getByTestId("profile-extra-fields")).toContainText("Tên gọi ở nhà");
      await expect(page.getByTestId("profile-extra-fields")).toContainText("Bin Bin");
    } finally {
      await owner.close();
    }

    // Sales cannot open the settings page.
    await page.goto(url(baseURL, CENTER_B.label, "/staff/settings/student-fields"));
    await expect(page.getByText(FORBIDDEN)).toBeVisible();
  });
});

test("teacher and HR see only the fields marked for them; the owner sees all; the others are refused in Settings", async ({ page, baseURL, browser }, info) => {
  await locked(async () => {
    const forTeachers = await insertStudentField(A, { label: "Ca học ở trường", type: "list", options: ["Sáng", "Chiều"], teachers: true });
    const forHr = await insertStudentField(A, { label: "Số anh chị em", type: "number", hr: true });
    const officeOnly = await insertStudentField(A, { label: "Ghi chú nội bộ văn phòng", type: "text" });
    const both = await insertStudentField(A, { label: "Tên gọi ở nhà", type: "text", teachers: true, hr: true });

    const startsAt = new Date(Date.now() - 20 * 60_000);
    const fixtures: RosterFixture[] = [];
    try {
      const f = await insertTimetableFixture(A, {
        code: `E2E-SF-${Date.now().toString(36)}`.slice(0, 30),
        branchId: A_BRANCH_1.id,
        courseId: starters.id,
        teacherId: T1.id,
        startDate: addDays(todayIn(VN, startsAt), -7),
        names: ["Học Viên Thông Tin An (Mẫu)", "Học Viên Thông Tin Bình (Mẫu)"],
        sessions: [{ startsAt, endsAt: new Date(startsAt.getTime() + 90 * 60_000) }],
      });
      fixtures.push(f);
      const [an, binh] = f.students;
      const sessionId = f.sessionIds[0];
      await setStudentFieldValues(A, an.id, {
        [forTeachers.key]: forTeachers.options[0].id,
        [forHr.key]: 3,
        [officeOnly.key]: "RIENGTUVANPHONG",
        [both.key]: "Na",
      });
      await setStudentFieldValues(A, binh.id, { [both.key]: "Su" });
      await insertAttendance(A, sessionId, [
        { studentId: an.id, status: "present" },
        { studentId: binh.id, status: "late" },
      ]);

      // Teacher (own session): the two fields marked for teachers, never the others, also not in the page source.
      await signIn(page, baseURL, CENTER_A.label, "teacher");
      await page.goto(url(baseURL, CENTER_A.label, `/teacher/sessions/${sessionId}/attendance`));
      await expect(page.getByRole("heading", { level: 1, name: "Điểm danh" })).toBeVisible();
      const anRow = page.locator(`[data-student-id="${an.id}"]`);
      await expect(anRow.getByTestId("attendance-extra")).toContainText("Ca học ở trường: Sáng");
      await expect(anRow.getByTestId("attendance-extra")).toContainText("Tên gọi ở nhà: Na");
      await expect(anRow.getByTestId("attendance-extra")).not.toContainText("Số anh chị em");
      await expect(page.locator(`[data-student-id="${binh.id}"]`).getByTestId("attendance-extra")).toHaveText("Tên gọi ở nhà: Su");
      const teacherSource = await page.content();
      expect(teacherSource).not.toContain("RIENGTUVANPHONG");
      expect(teacherSource).not.toContain("Ghi chú nội bộ văn phòng");
      expect(teacherSource).not.toContain("Số anh chị em");
      await noOverflow(page);
      await shot(page, info, "teacher-roster");
      // The teacher cannot reach the settings page.
      await page.goto(url(baseURL, CENTER_A.label, "/staff/settings/student-fields"));
      await expect(page.getByText(FORBIDDEN)).toBeVisible();

      // HR: the saved attendance with the two fields marked for HR, read-only.
      const hr = await browser.newContext({ viewport: page.viewportSize() ?? undefined });
      const hrPage = await hr.newPage();
      try {
        await signIn(hrPage, baseURL, CENTER_A.label, "hr");
        await hrPage.goto(url(baseURL, CENTER_A.label, `/staff/classes/${f.classId}/sessions/${sessionId}`));
        await expect(hrPage.getByTestId("attendance-read-only")).toBeVisible();
        const text = await hrPage.getByTestId("attendance-read-only").innerText();
        expect(text).toContain("Số anh chị em");
        expect(text).toContain("Tên gọi ở nhà");
        expect(text).not.toContain("Ca học ở trường");
        expect(text).not.toContain("RIENGTUVANPHONG");
        const hrSource = await hrPage.content();
        expect(hrSource).not.toContain("RIENGTUVANPHONG");
        expect(hrSource).not.toContain("Ghi chú nội bộ văn phòng");
        expect(hrSource).not.toContain("Ca học ở trường");
        await noOverflow(hrPage);
        await shot(hrPage, info, "hr-attendance");
        await hrPage.goto(url(baseURL, CENTER_A.label, "/staff/settings/student-fields"));
        await expect(hrPage.getByText(FORBIDDEN)).toBeVisible();
      } finally {
        await hr.close();
      }

      // The owner sees all four, in order, on the same sheet and in Settings.
      const owner = await browser.newContext({ viewport: page.viewportSize() ?? undefined });
      const ownerPage = await owner.newPage();
      try {
        await signIn(ownerPage, baseURL, CENTER_A.label, "owner");
        await ownerPage.goto(url(baseURL, CENTER_A.label, `/staff/classes/${f.classId}/sessions/${sessionId}`));
        await contentLoaded(ownerPage);
        const ownerText = await ownerPage.locator("main").innerText();
        for (const label of ["Ca học ở trường", "Số anh chị em", "Ghi chú nội bộ văn phòng", "Tên gọi ở nhà", "RIENGTUVANPHONG"]) expect(ownerText).toContain(label);
        await ownerPage.goto(url(baseURL, CENTER_A.label, "/staff/settings/student-fields"));
        await expect(ownerPage.getByTestId("field-row")).toHaveCount(4);
        await expect(rowOf(ownerPage, "Số anh chị em")).toContainText("Nhân sự xem được");
        await expect(rowOf(ownerPage, "Ghi chú nội bộ văn phòng")).toContainText("Chỉ văn phòng xem");
      } finally {
        await owner.close();
      }
    } finally {
      for (const f of fixtures) await deleteRosterFixture(A, f);
    }
  });
});

test("import: a column maps to a student field, the check names a bad list value by the field's label, the value is saved", async ({ page, baseURL }, info) => {
  await locked(async () => {
    // Headers unique to this run: a mapping saved by an earlier run for the same headers would be offered instead of the suggestion.
    const run = Date.now().toString(36);
    const shiftLabel = `Ca học ở trường ${run}`;
    await insertStudentField(B, { label: shiftLabel, type: "list", options: ["Sáng", "Chiều"] });
    await insertStudentField(B, { label: `Tên gọi ở nhà ${run}`, type: "text" });
    const tag = `E2EF172${isDesktop(info) ? "D" : "P"}`;
    const rows = [
      `Họ và tên,SĐT phụ huynh,${shiftLabel},Biệt danh ${run}`,
      `Học Viên ${tag} Một (Mẫu),${uniqueFakePhone()},Sáng,Su`,
      `Học Viên ${tag} Hai (Mẫu),${uniqueFakePhone()},Tối,Na`,
    ];
    await signIn(page, baseURL, CENTER_B.label, "owner");
    await page.goto(url(baseURL, CENTER_B.label, "/staff/students/import"));
    await page.getByLabel("File Excel hoặc CSV").setInputFiles({ name: "thong-tin-them.csv", mimeType: "text/csv", buffer: Buffer.from(rows.join("\n")) });
    await page.getByRole("button", { name: "Tải lên và xem trước" }).click();
    await expect(page.getByRole("heading", { name: "Bước 2: Ghép cột" })).toBeVisible();

    // The header "Ca học ở trường" is suggested as the field of that name; "Biệt danh" is mapped by hand, from its own group.
    const field = (column: number) => page.locator(`[data-column="${column}"]`);
    await expect(field(2)).toHaveText(shiftLabel);
    await expect(page.getByTestId("custom-target-note").first()).toContainText("Thông tin thêm");
    await expect(page.getByTestId("custom-target-note").first()).toContainText("Giá trị trong cột phải trùng tên một lựa chọn của danh sách.");
    // The picture first: a full-page screenshot resizes the page and closes an open list.
    await noOverflow(page);
    await shot(page, info, "import-mapping");
    await field(3).click();
    await expect(page.getByRole("group", { name: "Thông tin học viên" })).toBeVisible();
    await expect(page.getByRole("group", { name: "Thông tin thêm" })).toBeVisible();
    await page.getByRole("option", { name: `Tên gọi ở nhà ${run}`, exact: true }).click();
    await expect(field(3)).toHaveText(`Tên gọi ở nhà ${run}`);
    await page.getByRole("button", { name: "Lưu và kiểm tra dữ liệu" }).click();

    await expect(page.getByRole("heading", { name: "Bước 3: Kiểm tra dữ liệu" })).toBeVisible();
    const row = (n: number) => page.locator(`[data-row="${n}"]`);
    await expect(row(3)).toContainText(`${shiftLabel} có giá trị không hợp lệ, sẽ để trống.`);
    await noOverflow(page);
    await shot(page, info, "import-check");
    await page.getByRole("button", { name: "Nhập vào hệ thống" }).click();
    await expect(page.getByRole("heading", { name: "Bước 4: Xác nhận nhập" })).toBeVisible();
    await page.getByRole("button", { name: "Xác nhận nhập" }).click();
    await expect(page.getByRole("heading", { name: "Bước 5: Kết quả" })).toBeVisible();

    const one = await studentByName(B, `Học Viên ${tag} Một (Mẫu)`);
    const two = await studentByName(B, `Học Viên ${tag} Hai (Mẫu)`);
    const valuesOne = Object.values(await studentFieldValuesOf(B, one.id));
    expect(valuesOne).toHaveLength(2);
    expect(valuesOne).toContain("Su");
    // The bad value was left empty; the text column of that row was still saved.
    expect(Object.values(await studentFieldValuesOf(B, two.id))).toEqual(["Na"]);
    await page.goto(url(baseURL, CENTER_B.label, `/staff/students/${one.id}`));
    await expect(page.getByTestId("profile-extra-fields")).toContainText("Sáng");
    await expect(page.getByTestId("profile-extra-fields")).toContainText("Su");
  });
});
