import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  deleteClassesCodedLike,
  deleteRoomBookings,
  deleteRoomsNamed,
  deleteScheduleFixture,
  deleteTeachersNamed,
  insertRoomBooking,
  insertRoomFixture,
  insertScheduleFixture,
  insertTeacher,
  insertTeacherContact,
  roomIdNamed,
  SEED,
  teacherRecordOf,
  type ScheduleFixture,
} from "./db";
import { uniqueFakePhone } from "./fake-phone";
import { signIn } from "./sign-in";

// Import of teachers, rooms and classes (#177, ADR 0022), the wizard's new kinds, on the seeded fake center A at
// 375 px and 1280 px (both projects run every test). Every test makes its own fake records with a unique tag and
// removes them afterwards; imports are undone through the history where the test saved them.
// - teachers: a possible match is a question (link, new or skip), a certain one is linked; undo takes the link back.
// - HR: only the teacher file; routes of other kinds refuse it.
// - classes: an unreadable schedule is typed in, a room clash is skipped (the check is offered again), a teacher
//   clash needs a reason, the save plans the class and its students; undo removes them.
// - rooms: undo is refused, naming the room and why, once the room is booked.
// - teacher form: phone and email are shown and edited.
const A = SEED.A;
const [B1, B2] = A.branches;
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const course = A.records.courses.find((c) => c.billingUnit === "sessions" && c.branchIds.includes(B1.id) && c.feeVnd > 0)!;

async function noOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow).toBeLessThanOrEqual(0);
}

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`, fullPage: true });
}

/** Runs every clean-up step even when one fails, and reports failures without hiding the test's own error. */
async function cleanUp(...steps: (() => Promise<void>)[]) {
  for (const step of steps) await step().catch((e: unknown) => console.warn("clean-up failed:", e instanceof Error ? e.message.split("\n")[0] : e));
}

const tagOf = (info: TestInfo, label: string) => `${label}${isDesktop(info) ? "D" : "P"}${Date.now().toString(36).toUpperCase()}`;
const csv = (name: string, lines: string[]) => ({ name, mimeType: "text/csv", buffer: Buffer.from(lines.join("\n")) });

/** Wizard steps 1 and 2 as the signed-in role: branch, kind, file; ends on the mapping step. */
async function upload(page: Page, baseURL: string | undefined, kindLabel: string, file: ReturnType<typeof csv>, branchName = B1.name) {
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import"));
  const step = page.getByRole("region", { name: "Bước 1: Tải file lên" });
  await step.getByLabel("Chi nhánh").click();
  await page.getByRole("option", { name: branchName, exact: true }).click();
  await step.getByLabel("Loại dữ liệu").click();
  await page.getByRole("option", { name: kindLabel, exact: true }).click();
  await page.getByLabel("File Excel hoặc CSV").setInputFiles(file);
  await page.getByRole("button", { name: "Tải lên và xem trước" }).click();
  await expect(page.getByRole("heading", { name: "Bước 2: Ghép cột" })).toBeVisible();
}

async function toCheck(page: Page, baseURL: string | undefined, kindLabel: string, file: ReturnType<typeof csv>, branchName = B1.name) {
  await upload(page, baseURL, kindLabel, file, branchName);
  await page.getByRole("button", { name: "Lưu và kiểm tra dữ liệu" }).click();
  await expect(page.getByRole("heading", { name: "Bước 3: Kiểm tra dữ liệu" })).toBeVisible();
  await expect(page.locator("[data-summary]").first()).toBeVisible();
}

const row = (page: Page, n: number) => page.locator(`[data-row="${n}"]`);
const summary = (page: Page, key: string) => page.locator(`[data-summary="${key}"] dd`);
const result = (page: Page, key: string) => page.locator(`[data-result="${key}"] dd`);
async function choose(page: Page, rowNumber: number, option: string | RegExp) {
  await page.getByRole("combobox", { name: `Xử lý dòng ${rowNumber}` }).click();
  await page.getByRole("option", { name: option, exact: typeof option === "string" }).click();
}
async function showAllRows(page: Page) {
  await page.getByRole("combobox", { name: "Hiển thị" }).click();
  await page.getByRole("option", { name: "Tất cả các dòng" }).click();
}

/** Opens the undo dialog of the history row of `file`. */
async function openUndo(page: Page, file: string) {
  await page.getByRole("button", { name: `Hoàn tác lần nhập file ${file}` }).click();
  await expect(page.getByRole("dialog", { name: "Hoàn tác lần nhập" })).toBeVisible();
}

// ----- teachers -----

test("teacher file: a possible match is a question (link, new or skip), a certain match is linked, undo takes the link back", async ({ page, baseURL }, info) => {
  const tag = tagOf(info, "GV");
  const existing = `Giáo Viên Có Sẵn ${tag} (mẫu)`; // at branch 2, no contact: matched by name only
  const skipped = `Giáo Viên Bỏ Qua ${tag} (mẫu)`; // at branch 2, no contact
  const certain = `Giáo Viên Chắc Chắn ${tag} (mẫu)`; // at branch 2, same name and phone as the file
  const fresh = `Giáo Viên Mới ${tag} (mẫu)`;
  const certainPhone = uniqueFakePhone();
  const freshPhone = uniqueFakePhone();
  const freshEmail = `moi.${tag.toLowerCase()}@mau.example`;
  const names = [existing, skipped, certain, fresh];
  const fileName = `giao-vien-${tag}.csv`;
  try {
    for (const n of [existing, skipped, certain]) await insertTeacher(A, { fullName: n, homeBranchId: B2.id, branchIds: [B2.id] });
    await insertTeacherContact(A, certain, { phone: certainPhone });
    await signIn(page, baseURL, CENTER_A.label);
    await toCheck(
      page,
      baseURL,
      "Giáo viên",
      csv(fileName, [
        "Họ và tên giáo viên,SĐT giáo viên,Email giáo viên",
        `${existing},,`,
        `${skipped},,`,
        `${certain},${certainPhone},`,
        `${fresh},${freshPhone},${freshEmail}`,
      ]),
    );
    await noOverflow(page);

    // Two rows wait for a choice and block the save; a candidate shows the name, the branches and why, never the contact.
    await expect(page.locator("[data-pending]")).toContainText("Còn 2 dòng chờ bạn xử lý");
    await expect(page.getByRole("button", { name: "Nhập vào hệ thống" })).toBeDisabled();
    await expect(row(page, 2)).toContainText("Có thể là giáo viên đã có");
    const candidate = row(page, 2).locator("[data-candidate]");
    await expect(candidate).toContainText(existing);
    await expect(candidate).toContainText(B2.name);
    await expect(candidate).toContainText("Trùng họ và tên");
    await expect(page.locator("main")).not.toContainText(certainPhone);
    await expect(row(page, 4)).toContainText("Sẽ gắn giáo viên đã có vào chi nhánh này");
    await expect(row(page, 5)).toContainText("Sẽ tạo giáo viên mới");
    await shot(page, info, "teachers-check");

    await choose(page, 2, `${existing}, ${B2.name}`);
    await choose(page, 3, "Bỏ qua dòng");
    await expect(page.locator("[data-pending]")).toHaveCount(0);
    await expect(summary(page, "teachersToCreate")).toHaveText("1");
    await expect(summary(page, "teachersToLink")).toHaveText("2");
    await expect(summary(page, "skipped")).toHaveText("1");

    await page.getByRole("button", { name: "Nhập vào hệ thống" }).click();
    await expect(page.getByRole("heading", { name: "Bước 4: Xác nhận nhập" })).toBeVisible();
    await expect(page.getByText("1 giáo viên mới")).toBeVisible();
    await expect(page.getByText("2 giáo viên đã có được gắn thêm chi nhánh này")).toBeVisible();
    await page.getByRole("button", { name: "Xác nhận nhập" }).click();
    await expect(page.getByRole("heading", { name: "Bước 5: Kết quả" })).toBeVisible();
    await expect(result(page, "profilesCreated")).toHaveText("1");
    await expect(result(page, "matchedCount")).toHaveText("2");
    await expect(result(page, "skipped")).toHaveText("1");
    await shot(page, info, "teachers-result");

    // Linked teachers teach at branch 1 as well; the new teacher has the contact of the file; the skipped one is untouched.
    expect((await teacherRecordOf(A, existing)).branches).toEqual([B1.name, B2.name].sort());
    expect((await teacherRecordOf(A, certain)).branches).toEqual([B1.name, B2.name].sort());
    expect(await teacherRecordOf(A, fresh)).toMatchObject({ phone: freshPhone, email: freshEmail, branches: [B1.name] });
    expect((await teacherRecordOf(A, skipped)).branches).toEqual([B2.name]);

    // Undo (the history is on the same page): the new teacher goes, the links are taken back.
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import"));
    await openUndo(page, fileName);
    await expect(page.getByText("Hệ thống sẽ xóa 1 giáo viên do lần nhập này tạo ra")).toBeVisible();
    await page.getByRole("button", { name: "Hoàn tác lần nhập", exact: true }).click();
    await expect(page.getByText("Đã hoàn tác lần nhập.")).toBeVisible();
    expect((await teacherRecordOf(A, fresh)).count).toBe(0);
    expect((await teacherRecordOf(A, existing)).branches).toEqual([B2.name]);
    expect((await teacherRecordOf(A, certain)).branches).toEqual([B2.name]);
  } finally {
    await deleteTeachersNamed(A, names);
  }
});

// ----- HR -----

test("HR imports the teacher file only: the other kinds are not offered and their routes refuse it", async ({ page, baseURL }, info) => {
  const tag = tagOf(info, "HR");
  const fresh = `Giáo Viên Nhân Sự ${tag} (mẫu)`;
  const fileName = `giao-vien-${tag}.csv`;
  try {
    await signIn(page, baseURL, CENTER_A.label, "hr");
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import"));
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Nhập dữ liệu từ file");
    const step = page.getByRole("region", { name: "Bước 1: Tải file lên" });
    await expect(step.getByLabel("Loại dữ liệu")).toHaveText("Giáo viên");
    await expect(step.getByText("Bạn là nhân sự: bạn chỉ nhập được file giáo viên.")).toBeVisible();
    await step.getByLabel("Loại dữ liệu").click();
    await expect(page.getByRole("option")).toHaveText(["Giáo viên"]);
    await page.keyboard.press("Escape");
    await noOverflow(page);
    await shot(page, info, "import-upload-hr");

    // The other kinds: refused at the upload (403) for HR; sales may import classes but not rooms or teachers.
    const kinds = await page.evaluate(async (branch) => {
      const out: Record<string, number> = {};
      for (const kind of ["students", "enrolments", "rooms", "classes", "teachers"]) {
        const form = new FormData();
        form.set("branchId", branch);
        form.set("kind", kind);
        form.set("file", new File(["Họ và tên giáo viên\nA\n"], "a.csv", { type: "text/csv" }));
        out[kind] = (await fetch("/api/import/files", { method: "POST", body: form })).status;
      }
      return out;
    }, B1.id);
    expect(kinds).toMatchObject({ students: 403, enrolments: 403, rooms: 403, classes: 403 });
    expect(kinds.teachers).toBe(201);

    await toCheck(page, baseURL, "Giáo viên", csv(fileName, ["Họ và tên giáo viên", fresh]));
    await expect(row(page, 2)).toContainText("Sẽ tạo giáo viên mới");
    await expect(row(page, 2)).toContainText("Dòng này không có số điện thoại và email, nên chỉ so khớp theo họ và tên.");
    await page.getByRole("button", { name: "Nhập vào hệ thống" }).click();
    await page.getByRole("button", { name: "Xác nhận nhập" }).click();
    await expect(page.getByRole("heading", { name: "Bước 5: Kết quả" })).toBeVisible();
    expect((await teacherRecordOf(A, fresh)).branches).toEqual([B1.name]);

    // HR's history lists teacher files, and HR may undo them.
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import"));
    await openUndo(page, fileName);
    await page.getByRole("button", { name: "Hoàn tác lần nhập", exact: true }).click();
    await expect(page.getByText("Đã hoàn tác lần nhập.")).toBeVisible();
    expect((await teacherRecordOf(A, fresh)).count).toBe(0);
  } finally {
    await deleteTeachersNamed(A, [fresh]);
  }
});

test("sales may import class files only, not rooms or teachers", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import"));
  const step = page.getByRole("region", { name: "Bước 1: Tải file lên" });
  await step.getByLabel("Loại dữ liệu").click();
  const options = await page.getByRole("option").allTextContents();
  expect(options).toContain("Lớp học và danh sách lớp");
  expect(options).not.toContain("Phòng học");
  expect(options).not.toContain("Giáo viên");
});

// ----- classes -----

test("class file: type the weekly slots of an unreadable schedule, skip a room clash and check again, give a reason for a teacher clash, save and undo", async ({ page, baseURL }, info) => {
  test.setTimeout(120_000);
  const tag = tagOf(info, "LH");
  const codePrefix = `E2E-LH-${tag}`;
  const [c1, c2, c3, c4] = ["1", "2", "3", "4"].map((n) => `${codePrefix}-${n}`);
  const teacher1 = `Giáo Viên Một ${tag} (mẫu)`;
  const teacher2 = `Giáo Viên Hai ${tag} (mẫu)`;
  const [room1, room2, room3] = ["1", "2", "3"].map((n) => `E2E Phòng ${n} ${tag}`);
  const fileName = `lop-hoc-${tag}.csv`;
  const start = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Ho_Chi_Minh", day: "2-digit", month: "2-digit", year: "numeric" }).format(new Date(Date.now() + 7 * 86_400_000));
  const student: { f?: ScheduleFixture } = {};
  const code = `E2E-HV-${tag}`.slice(0, 40);
  try {
    await insertTeacher(A, { fullName: teacher1, homeBranchId: B1.id, branchIds: [B1.id] });
    await insertTeacher(A, { fullName: teacher2, homeBranchId: B1.id, branchIds: [B1.id] });
    for (const r of [room1, room2, room3]) await insertRoomFixture(A, { branchId: B1.id, name: r, capacity: 12 });
    student.f = await insertScheduleFixture(A, { code, fullName: `Học Viên Lớp ${tag} (mẫu)`, branchId: B1.id, courseId: course.id, startDate: "2026-12-01", priceVnd: 6_000_000 });
    await signIn(page, baseURL, CENTER_A.label);
    const line = (c: string, teacher: string, room: string, schedule: string, studentCode = "") => `${c},Lớp ${c},${course.name},${teacher},${room},${start},${schedule},,${studentCode}`;
    await toCheck(
      page,
      baseURL,
      "Lớp học và danh sách lớp",
      csv(fileName, [
        "Mã lớp,Tên lớp,Khóa học,Giáo viên,Phòng,Ngày khai giảng,Lịch học,Sĩ số tối đa,Mã học viên",
        line(c1, teacher1, room1, "T2 18:00-19:30", code),
        line(c2, teacher2, room2, "T2 đến T6 17:00-18:00"),
        line(c3, teacher1, room3, "T2 18:00-19:30"),
        line(c4, teacher2, room1, "T2 18:00-19:30"),
      ]),
    );
    await showAllRows(page);
    await noOverflow(page);

    // The days and times the system read are shown next to the text of the file.
    await expect(row(page, 2).locator("[data-slots]")).toContainText("Thứ Hai 18:00–19:30");
    await expect(row(page, 2)).toContainText("Học viên");
    // C2: the schedule cannot be read: the file's text, why, and a way to type the slots.
    await expect(row(page, 3)).toContainText("Không đọc được lịch học");
    await expect(row(page, 3).locator("[data-schedule-text]")).toHaveText("T2 đến T6 17:00-18:00");
    await expect(row(page, 3)).toContainText("ngày học viết dạng khoảng hoặc có dấu gạch như “T2-T4” hay “T2 đến T6” nên hệ thống không tự đoán, hãy nhập các ngày học trong tuần");
    await shot(page, info, "classes-schedule-fix");
    // C3: the teacher is booked in the same hour by the file's other class: a question. C4: the room is: an error.
    await expect(row(page, 4)).toContainText("Giáo viên trùng lịch với một lớp khác");
    await expect(row(page, 5)).toContainText("Phòng học đã có lớp khác vào giờ này");
    await expect(page.getByRole("button", { name: "Nhập vào hệ thống" })).toBeDisabled();

    // Bad times are refused on the screen; good ones are saved and the class is ready.
    const editor = row(page, 3).locator("[data-slot-editor]");
    await editor.getByLabel("Thứ 1").click();
    await page.getByRole("option", { name: "Ba", exact: true }).click();
    await editor.getByLabel("Bắt đầu 1").fill("19:00");
    await editor.getByLabel("Kết thúc 1").fill("18:00");
    await editor.getByRole("button", { name: "Dùng lịch này" }).click();
    await expect(editor.getByRole("alert")).toHaveText("Nhập giờ dạng 18:00 và giờ bắt đầu phải trước giờ kết thúc.");
    await editor.getByLabel("Bắt đầu 1").fill("17:00");
    await editor.getByLabel("Kết thúc 1").fill("18:00");
    await editor.getByRole("button", { name: "Dùng lịch này" }).click();
    await expect(row(page, 3).locator("[data-slots]")).toContainText("Thứ Ba 17:00–18:00");
    await expect(row(page, 3)).toContainText("Lịch bạn đã nhập");
    await expect(row(page, 3)).toContainText("Sẵn sàng");

    // Skipping a class: the clashes between the file's classes are stale until the check runs again.
    await row(page, 5).getByRole("button", { name: "Bỏ qua lớp này" }).click();
    await expect(page.locator("[data-recheck]")).toContainText("Bạn vừa bỏ qua một lớp");
    await page.locator("[data-recheck]").getByRole("button", { name: "Kiểm tra lại" }).click();
    await expect(page.locator("[data-recheck]")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "Bước 3: Kiểm tra dữ liệu" })).toBeVisible();
    await expect(summary(page, "errors")).toHaveText("1"); // only C3's question is left; C4 stays skipped, C2's slots are kept
    await showAllRows(page);
    await expect(row(page, 3).locator("[data-slots]")).toContainText("Thứ Ba 17:00–18:00");
    await expect(page.getByRole("combobox", { name: "Xử lý dòng 5" })).toHaveText("Bỏ qua");

    // The teacher clash: go on.
    await choose(page, 4, "Nhập");
    await expect(summary(page, "errors")).toHaveText("0");
    await expect(summary(page, "classesToCreate")).toHaveText("3");
    await expect(summary(page, "classesPlacements")).toHaveText("1");
    await page.getByRole("button", { name: "Nhập vào hệ thống" }).click();

    // Confirm: counts, the note on running classes, and one reason for the file's clash (the save waits for it).
    await expect(page.getByRole("heading", { name: "Bước 4: Xác nhận nhập" })).toBeVisible();
    await expect(page.getByText("3 lớp mới")).toBeVisible();
    await expect(page.getByText("1 học viên được xếp lớp")).toBeVisible();
    await expect(page.locator("[data-running-note]")).toContainText("Lớp đang chạy");
    const confirm = page.getByRole("button", { name: "Xác nhận nhập" });
    await expect(confirm).toBeDisabled();
    await noOverflow(page);
    await shot(page, info, "classes-confirm");
    await page.getByLabel("Lý do vẫn nhập các lớp trùng giáo viên hoặc học viên").click();
    await page.getByRole("option", { name: "Giáo viên đồng ý" }).click();
    await expect(confirm).toBeEnabled();
    await confirm.click();
    await expect(page.getByRole("heading", { name: "Bước 5: Kết quả" })).toBeVisible();
    await expect(result(page, "classesCreated")).toHaveText("3");
    await expect(result(page, "placedCount")).toHaveText("1");
    await expect(Number(await result(page, "lessonsPlanned").textContent())).toBeGreaterThan(0);

    // The classes exist, with their students; then undo removes them.
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/classes"));
    await expect(page.getByText(c1).locator("visible=true").first()).toBeVisible();
    await expect(page.getByText(c2).locator("visible=true").first()).toBeVisible();
    await expect(page.getByText(c3).locator("visible=true").first()).toBeVisible();
    await expect(page.getByText(c4)).toHaveCount(0);
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import"));
    await openUndo(page, fileName);
    await expect(page.getByText("Hệ thống sẽ xóa 3 lớp học do lần nhập này tạo ra")).toBeVisible();
    await page.getByRole("button", { name: "Hoàn tác lần nhập", exact: true }).click();
    await expect(page.getByText("Đã hoàn tác lần nhập.")).toBeVisible();
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/classes"));
    await expect(page.getByText(c1)).toHaveCount(0);
  } finally {
    await cleanUp(
      () => deleteClassesCodedLike(A, codePrefix),
      () => deleteScheduleFixture(A, student.f),
      () => deleteTeachersNamed(A, [teacher1, teacher2]),
      () => deleteRoomsNamed(A, [room1, room2, room3]),
    );
  }
});

// ----- rooms -----

test("room file: undo is refused, naming the room and why, once the room is booked", async ({ page, baseURL }, info) => {
  test.setTimeout(90_000);
  const tag = tagOf(info, "PH");
  const [room1, room2, existing] = ["1", "2", "3"].map((n) => `E2E Phòng ${n} ${tag}`);
  const fileName = `phong-hoc-${tag}.csv`;
  try {
    const existingId = await insertRoomFixture(A, { branchId: B1.id, name: existing, capacity: 8 });
    expect(existingId).toBeTruthy();
    await signIn(page, baseURL, CENTER_A.label);
    await toCheck(page, baseURL, "Phòng học", csv(fileName, ["Tên phòng,Sức chứa,Thiết bị", `${room1},10,Máy chiếu`, `${room2},0,`, `${existing},12,`]));
    await expect(row(page, 3)).toContainText("Sức chứa phòng phải là số nguyên từ 1 đến 500.");
    await expect(row(page, 4)).toContainText(`Phòng học “${existing}” đã có ở chi nhánh này nên không thay đổi`);
    await choose(page, 3, "Bỏ qua");
    await expect(summary(page, "roomsToCreate")).toHaveText("1");
    await page.getByRole("button", { name: "Nhập vào hệ thống" }).click();
    await page.getByRole("button", { name: "Xác nhận nhập" }).click();
    await expect(page.getByRole("heading", { name: "Bước 5: Kết quả" })).toBeVisible();
    await expect(result(page, "roomsCreated")).toHaveText("1");

    // Someone books the new room after the import: undo is refused and says which room and why.
    const bookingDay = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
    const roomId = await roomIdNamed(A, room1);
    await insertRoomBooking(A, { roomId, branchId: B1.id, startsAt: `${bookingDay}T03:00:00Z` });
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import"));
    await openUndo(page, fileName);
    const blocked = page.locator("[data-undo-blocked]");
    await expect(blocked).toContainText("Không thể hoàn tác: 1 hồ sơ đã được dùng sau khi nhập. Chưa có gì bị xóa.");
    await expect(blocked).toContainText(`Phòng học ${room1}: đã được đặt phòng`);
    await expect(page.getByRole("button", { name: "Hoàn tác lần nhập", exact: true })).toHaveCount(0);
    await noOverflow(page);
    await shot(page, info, "undo-blocked");

    // Once the booking is gone, the undo goes through.
    await deleteRoomBookings(A, [room1]);
    await page.getByRole("button", { name: "Đóng" }).first().click();
    await openUndo(page, fileName);
    await page.getByRole("button", { name: "Hoàn tác lần nhập", exact: true }).click();
    await expect(page.getByText("Đã hoàn tác lần nhập.")).toBeVisible();
  } finally {
    await deleteRoomBookings(A, [room1]);
    await deleteRoomsNamed(A, [room1, room2, existing]);
  }
});

// ----- teacher form -----

test("teacher form: the owner and HR see and edit the phone and email", async ({ page, baseURL, browser }, info) => {
  const tag = tagOf(info, "SD");
  const name = `Giáo Viên Liên Hệ ${tag} (mẫu)`;
  const phone = uniqueFakePhone();
  const email = `lien.he.${tag.toLowerCase()}@mau.example`;
  try {
    await insertTeacher(A, { fullName: name, homeBranchId: B1.id, branchIds: [B1.id] });
    await signIn(page, baseURL, CENTER_A.label, "owner");
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/teachers"));
    const edit = page.getByRole("button", { name: `Sửa hồ sơ giáo viên ${name}` }).first();
    await edit.click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByLabel("Số điện thoại (không bắt buộc)")).toHaveValue("");
    await dialog.getByLabel("Số điện thoại (không bắt buộc)").fill(phone);
    await dialog.getByLabel("Email (không bắt buộc)").fill(email);
    await shot(page, info, "teacher-form-contact");
    await dialog.getByRole("button", { name: "Lưu" }).click();
    await expect(page.getByText("Đã lưu hồ sơ giáo viên.")).toBeVisible();
    expect(await teacherRecordOf(A, name)).toMatchObject({ phone, email });
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.reload();
    await edit.click();
    await expect(page.getByRole("dialog").getByLabel("Số điện thoại (không bắt buộc)")).toHaveValue(phone);
    await expect(page.getByRole("dialog").getByLabel("Email (không bắt buộc)")).toHaveValue(email);
    await page.keyboard.press("Escape");

    // HR reads it too; a wrong phone is refused.
    const hr = await browser.newContext({ viewport: page.viewportSize() ?? undefined });
    const hrPage = await hr.newPage();
    await signIn(hrPage, baseURL, CENTER_A.label, "hr");
    await hrPage.goto(centerUrl(baseURL, CENTER_A.label, "/staff/teachers"));
    await hrPage.getByRole("button", { name: `Sửa hồ sơ giáo viên ${name}` }).first().click();
    const hrDialog = hrPage.getByRole("dialog");
    await expect(hrDialog.getByLabel("Số điện thoại (không bắt buộc)")).toHaveValue(phone);
    await hrDialog.getByLabel("Số điện thoại (không bắt buộc)").fill("123");
    await hrDialog.getByRole("button", { name: "Lưu" }).click();
    await expect(hrDialog.locator("#" + (await hrDialog.getByLabel("Số điện thoại (không bắt buộc)").getAttribute("id")) + "-error")).toBeVisible();
    expect((await teacherRecordOf(A, name)).phone).toBe(phone);
    await hr.close();
  } finally {
    await deleteTeachersNamed(A, [name]);
  }
});
