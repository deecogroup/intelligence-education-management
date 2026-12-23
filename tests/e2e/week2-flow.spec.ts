import { expect, test, type Page } from "@playwright/test";
import { todayIn } from "../../src/lib/format/date";
import { CENTER_A, centerUrl } from "./center-url";
import { deleteClassesCoded, deleteHolidays, deleteRosterFixture, deleteStudentsTagged, insertHoliday, SEED, studentByName } from "./db";
import { isoToDmy } from "./date-fields";
import { uniqueFakePhone } from "./fake-phone";
import { expectHydrated } from "./hydrated";
import { contentLoaded } from "./loaded";
import { signIn } from "./sign-in";

// Issue #46 AC1 and AC2, one journey on the seeded fake center A at 1280 px: import a students
// file (an error fixed by loading a corrected file, a repeated row skipped), import an enrolments
// file for those students, check the counts and a student profile; then create a class with a
// closure and the same class without one, check the sessions skip the closure and end exactly one
// week later, and add two of the imported students to the roster.
//
// The room, the teacher and the closure come from the seed and the database helper (insertHoliday):
// creating them on screen is covered by rooms-holidays.spec.ts and teachers.spec.ts. Detailed
// checks of each screen live in import-wizard, class-sessions, closure-replan and class-roster specs.
// The students use generated fake names (not hoc-vien-mau.csv) so a rerun never meets its own rows.
const [B1] = SEED.A.branches;
const [starters] = SEED.A.records.courses;
const { teachers, rooms } = SEED.A.records.schedule;
const [T1] = teachers;
const room102 = rooms.find((r) => r.branchId === B1.id && r.capacity === 16)!;
const TODAY = todayIn("Asia/Ho_Chi_Minh");

/** First Monday of a far-future January (no seeded class, session or other spec uses these years). */
const firstMonday = (year: number) => {
  const d = new Date(Date.UTC(year, 0, 1));
  while (d.getUTCDay() !== 1) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
};
const PLAIN_YEAR = 2160;
const CLOSED_YEAR = 2161;
const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const dmyToIso = (dmy: string) => dmy.split("/").reverse().join("-");
const daysBetween = (from: string, to: string) => (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000;

const classCodes: string[] = [];
const classIds: string[] = [];
let tag = "";
test.afterAll(async () => {
  // Only what this run made (the tag is empty when the test was skipped, e.g. on the phone project), each step on its own
  // so one failure does not skip the rest.
  const steps: (() => Promise<void>)[] = [];
  if (tag) {
    for (const id of classIds) steps.push(() => deleteRosterFixture(SEED.A, { classId: id, roomId: "00000000-0000-4000-8000-000000000000", students: [] }));
    steps.push(() => deleteClassesCoded(SEED.A, classCodes));
    steps.push(() => deleteHolidays(SEED.A, { names: [`Nghỉ hành trình ${tag} (mẫu)`] }));
    steps.push(() => deleteStudentsTagged(SEED.A, tag));
  }
  for (const step of steps) {
    try {
      await step();
    } catch (e) {
      console.warn("week2-flow cleanup step failed:", e);
    }
  }
});

async function pick(page: Page, scope: ReturnType<Page["getByRole"]>, label: string, option: string) {
  await scope.getByRole("combobox", { name: label }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

/** Step 1 of the wizard: the file and the kind of data, then up to the check step (mapping saved as proposed). */
async function uploadAndCheck(page: Page, file: { name: string; text: string }, kind?: string) {
  const step = page.getByRole("region", { name: "Bước 1: Tải file lên" });
  await step.getByLabel("Chi nhánh").click();
  await page.getByRole("option", { name: B1.name, exact: true }).click();
  if (kind) {
    await step.getByLabel("Loại dữ liệu").click();
    await page.getByRole("option", { name: kind }).click();
  }
  await page.getByLabel("File Excel hoặc CSV").setInputFiles({ name: file.name, mimeType: "text/csv", buffer: Buffer.from(file.text) });
  await page.getByRole("button", { name: "Tải lên và xem trước" }).click();
  await page.getByRole("button", { name: "Lưu và kiểm tra dữ liệu" }).click();
  await expect(page.getByRole("heading", { name: "Bước 3: Kiểm tra dữ liệu" })).toBeVisible();
}

async function commit(page: Page) {
  await page.getByRole("button", { name: "Nhập vào hệ thống" }).click();
  await expect(page.getByRole("heading", { name: "Bước 4: Xác nhận nhập" })).toBeVisible();
  await page.getByRole("button", { name: "Xác nhận nhập" }).click();
  await expect(page.getByRole("heading", { name: "Bước 5: Kết quả" })).toBeVisible();
}

/** Creates a class on the class page (one weekly Monday slot) and returns its id from the URL of its detail page. */
async function createClass(page: Page, baseURL: string | undefined, code: string, startIso: string): Promise<string> {
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/classes"));
  const add = page.getByRole("button", { name: "Thêm lớp học" }).first();
  await expectHydrated(add);
  await add.click();
  const dialog = page.getByRole("dialog");
  await pick(page, dialog, "Khóa học", starters.name);
  await dialog.getByLabel("Mã lớp").fill(code);
  await dialog.getByLabel("Tên lớp").fill(`Lớp Hành Trình ${code} (Mẫu)`);
  await dialog.getByLabel("Ngày khai giảng").fill(isoToDmy(startIso));
  const slot = dialog.getByRole("group", { name: "Khung giờ 1" });
  await pick(page, slot, "Thứ", "Thứ Hai");
  await slot.getByLabel("Giờ bắt đầu").fill("18:00");
  await slot.getByLabel("Giờ kết thúc").fill("19:30");
  await pick(page, dialog, "Giáo viên", T1.fullName);
  await pick(page, dialog, "Phòng học", `${room102.name} (16 chỗ)`);
  await dialog.getByLabel("Sĩ số tối đa").fill("12");
  await dialog.getByRole("button", { name: "Lưu" }).click();
  await expect(dialog).toBeHidden();
  await page.getByRole("link", { name: `Xem buổi học của lớp ${code}` }).click();
  await expect(page).toHaveURL(/\/staff\/classes\/[0-9a-f-]{36}$/);
  const id = page.url().split("/").pop()!;
  classIds.push(id);
  return id;
}

test("import students and enrolments, then a class with a closure ends a week later and takes two students", async ({ page, baseURL }, info) => {
  test.skip(info.project.name !== "desktop", "AC1 and AC2 are checked at 1280 px (issue #46)");
  test.setTimeout(180_000);
  tag = `W2${Date.now().toString(36).toUpperCase()}`;
  const names = [1, 2, 3].map((n) => `Học Viên Tuần Hai ${n} ${tag} (Mẫu)`);
  const phones = names.map(() => uniqueFakePhone());

  // 1. Students file: row 3 has no name (an error that blocks the import).
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import"));
  const header = "Họ và tên,SĐT phụ huynh,Họ tên phụ huynh";
  const row = (name: string, phone: string) => `${name},${phone},Phụ Huynh ${tag} (Mẫu)`;
  await uploadAndCheck(page, { name: `hv-loi-${tag}.csv`, text: [header, row(names[0], phones[0]), row("", phones[1]), row(names[2], phones[2])].join("\n") });
  await expect(page.locator('[data-summary="errors"] dd')).toHaveText("1");
  await expect(page.locator('[data-row="3"]')).toContainText("Thiếu Họ và tên học viên.");
  await expect(page.getByRole("button", { name: "Nhập vào hệ thống" })).toBeDisabled();

  // 2. Fix the error: load the corrected file (the saved mapping is offered again); it also repeats the first student.
  await page.getByRole("button", { name: "Sửa cách ghép cột" }).click();
  await page.getByRole("button", { name: "Tải file khác" }).click();
  await uploadAndCheck(page, {
    name: `hv-sua-${tag}.csv`,
    text: [header, row(names[0], phones[0]), row(names[1], phones[1]), row(names[2], phones[2]), row(names[0], phones[0])].join("\n"),
  });
  await expect(page.locator('[data-summary="errors"] dd')).toHaveText("0");
  await expect(page.locator('[data-row="5"]')).toContainText("Có thể là hồ sơ trùng với dòng 2");
  // 3. Skip the repeated row, commit, and check the counts.
  await page.getByRole("combobox", { name: "Xử lý dòng 5" }).click();
  await page.getByRole("option", { name: "Bỏ qua", exact: true }).click();
  await expect(page.locator('[data-summary="skipped"] dd')).toHaveText("1");
  await commit(page);
  await expect(page.locator('[data-result="created"] dd')).toHaveText("3");
  await expect(page.locator('[data-result="skipped"] dd')).toHaveText("1");
  await expect(page.locator('[data-result="familiesCreated"] dd')).toHaveText("3");
  const codes: string[] = [];
  for (const n of [2, 3, 4]) {
    const text = (await page.locator(`[data-result-row="${n}"]`).textContent()) ?? "";
    codes.push(/HV\d{6}/.exec(text)?.[0] ?? "");
  }
  expect(codes.every((c) => c !== "")).toBe(true);
  await expect(page.locator('[data-result-row="5"]')).toContainText("Bỏ qua");

  // 4. Enrolments file for those students (by code), one active enrolment each in the course the class will use.
  await page.getByRole("button", { name: "Nhập file khác" }).click();
  await expect(page.getByRole("heading", { name: "Bước 1: Tải file lên" })).toBeVisible();
  const [d, m, y] = isoToDmy(TODAY).split("/");
  const enrolRows = ["Mã HV,Khóa học,Ngày bắt đầu,Học phí", ...codes.map((c) => `${c},${starters.name},${d}/${m}/${y},"4.500.000"`)];
  await uploadAndCheck(page, { name: `ghi-danh-${tag}.csv`, text: enrolRows.join("\n") }, "Ghi danh (khóa học đang học và đã học)");
  await expect(page.locator('[data-summary="enrolmentsToCreate"] dd')).toHaveText("3");
  await expect(page.locator('[data-summary="errors"] dd')).toHaveText("0");
  await commit(page);
  await expect(page.locator('[data-result="enrolmentsCreated"] dd')).toHaveText("3");
  await expect(page.locator('[data-result="pricesUnknown"] dd')).toHaveText("0");

  // 5. The enrolment shows on the student's profile.
  const first = await studentByName(SEED.A, names[0]);
  expect(first.code).toBe(codes[0]);
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${first.id}`));
  await expect(page.getByRole("heading", { level: 1, name: names[0] })).toBeVisible();
  await contentLoaded(page);
  await expect(page.locator("main")).toContainText(starters.name);
  await expect(page.locator("main")).toContainText("4.500.000");

  // 6. Two classes of the same shape, weekly on Monday: one without a closure, one with a closure
  // on the Monday of its second week (a center-wide closure from the database helper).
  await deleteHolidays(SEED.A, { years: [PLAIN_YEAR, CLOSED_YEAR] });
  const plainStart = firstMonday(PLAIN_YEAR);
  const closedStart = firstMonday(CLOSED_YEAR);
  const closure = addDays(closedStart, 7);
  await insertHoliday(SEED.A, { name: `Nghỉ hành trình ${tag} (mẫu)`, branchId: null, startDate: closure });
  await page.context().clearCookies(); // sign out the owner
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");

  const plainCode = `E2E-W2-P-${tag}`.slice(0, 30);
  const closedCode = `E2E-W2-C-${tag}`.slice(0, 30);
  classCodes.push(plainCode, closedCode);
  await createClass(page, baseURL, plainCode, plainStart);
  await expect(page.getByTestId("class-session-count")).toHaveText("24 buổi");
  const plainEnd = dmyToIso(((await page.getByTestId("class-planned-end").textContent()) ?? "").trim());
  expect(daysBetween(plainStart, plainEnd)).toBe(23 * 7);

  const closedClassId = await createClass(page, baseURL, closedCode, closedStart);
  await expect(page.getByTestId("class-session-count")).toHaveText("24 buổi");
  const closedEnd = dmyToIso(((await page.getByTestId("class-planned-end").textContent()) ?? "").trim());
  // The closed Monday has no session, and the last session is exactly one week later than without a closure.
  await expect(page.getByTestId("class-sessions").getByText(isoToDmy(closure))).toHaveCount(0);
  await expect(page.locator('[data-session="2"]')).toContainText(isoToDmy(addDays(closedStart, 14)));
  expect(daysBetween(closedStart, closedEnd) - daysBetween(plainStart, plainEnd)).toBe(7);

  // 7. Add exactly two of the imported students to the closed class's roster.
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/classes/${closedClassId}?tab=roster`));
  await expect(page.getByTestId("class-roster")).toBeVisible();
  await expect(page.getByTestId("roster-count")).toHaveText("Sĩ số 0/12");
  await page.getByRole("button", { name: "Thêm học viên" }).click();
  const dialog = page.getByRole("dialog");
  for (const code of codes.slice(0, 2)) await dialog.getByRole("checkbox", { name: new RegExp(code) }).check();
  await expect(dialog.getByTestId("roster-selected")).toHaveText("Đã chọn 2 học viên");
  await dialog.getByRole("button", { name: "Thêm 2 học viên" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Đã thêm 2 học viên vào lớp.")).toBeVisible();
  await expect(page.getByTestId("roster-count")).toHaveText("Sĩ số 2/12");
  await expect(page.locator(`[data-roster-row="${codes[0]}"]`)).toContainText(names[0]);
  await expect(page.locator(`[data-roster-row="${codes[1]}"]`)).toContainText(names[1]);
  await expect(page.locator(`[data-roster-row="${codes[2]}"]`)).toHaveCount(0);
});
