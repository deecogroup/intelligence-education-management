import { mkdirSync } from "node:fs";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { deleteClassesCoded, SEED } from "./db";
import { signIn } from "./sign-in";

// Session generation and the class detail (issue #38) on the seeded fake center A, at 375 and
// 1280 px: a branch manager creates a class and sees its 24 sessions, the seed's center-wide
// closure on Wednesday 18/11/2026 skipped (AC1, AC3, AC6); the desktop calendar shows the week;
// on phones the list is shown and the calendar hidden; a teacher opens their own class but not
// another teacher's (404); the accountant reads it without edit hints (AC8). No tuition shown.
const [B1] = SEED.A.branches;
const { teachers, rooms, classes } = SEED.A.records.schedule;
const [starters] = SEED.A.records.courses;
const [T1, T2] = teachers;
const room102 = rooms.find((r) => r.branchId === B1.id && r.capacity === 16)!;
const tn1a = classes.find((c) => c.code === "TN1-A")!;
const gtb1 = classes.find((c) => c.code === "GT-B1")!;
const NOT_FOUND = "Không tìm thấy trang";

const created: string[] = [];
test.afterAll(async () => {
  await deleteClassesCoded(SEED.A, created);
});

/** Optional screenshots for the PR (SHOTS_DIR=/tmp/shots/38). */
async function shot(page: Page, info: TestInfo, name: string, part?: Locator) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const path = `${dir}/${name}-${info.project.name === "phone" ? 375 : 1280}.png`;
  await (part ? part.screenshot({ path }) : page.screenshot({ path, fullPage: true }));
}

const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const sessionRow = (page: Page, info: TestInfo, n: number) =>
  isDesktop(info) ? page.locator(`[data-session="${n}"]`) : page.locator(`[data-session-card="${n}"]`);

async function pick(page: Page, scope: ReturnType<Page["getByRole"]>, label: string, option: string) {
  await scope.getByRole("combobox", { name: label }).click();
  await page.getByRole("option", { name: option, exact: true }).click();
}

test("a branch manager creates a class and sees its sessions, the closed day skipped and pushed to the end", async ({ page, baseURL }, info) => {
  const code = `E2E-SG-${info.project.name}-${Date.now().toString(36)}`.slice(0, 30);
  created.push(code);
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/classes"));
  await page.getByRole("button", { name: "Thêm lớp học" }).first().click();
  const dialog = page.getByRole("dialog");
  await pick(page, dialog, "Khóa học", starters.name);
  await dialog.getByLabel("Mã lớp").fill(code);
  await dialog.getByLabel("Tên lớp").fill("Lớp Sinh Buổi E2E");
  // Monday 16/11/2026; the seed closes the whole center on Wednesday 18/11/2026.
  await dialog.getByLabel("Ngày khai giảng").fill("2026-11-16");
  const slot1 = dialog.getByRole("group", { name: "Khung giờ 1" });
  await pick(page, slot1, "Thứ", "Thứ Hai");
  await slot1.getByLabel("Giờ bắt đầu").fill("18:00");
  await slot1.getByLabel("Giờ kết thúc").fill("19:30");
  await dialog.getByRole("button", { name: "Thêm khung giờ" }).click();
  const slot2 = dialog.getByRole("group", { name: "Khung giờ 2" });
  await pick(page, slot2, "Thứ", "Thứ Tư");
  await slot2.getByLabel("Giờ bắt đầu").fill("18:00");
  await slot2.getByLabel("Giờ kết thúc").fill("19:30");
  await pick(page, dialog, "Giáo viên", T2.fullName);
  await pick(page, dialog, "Phòng học", `${room102.name} (16 chỗ)`);
  await dialog.getByLabel("Sĩ số tối đa").fill("12");
  await dialog.getByRole("button", { name: "Lưu" }).click();
  await expect(dialog).toBeHidden();

  await page.getByRole("link", { name: `Xem buổi học của lớp ${code}` }).click();
  await expect(page).toHaveURL(/\/staff\/classes\/[0-9a-f-]{36}$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(code);
  await expect(page.getByTestId("class-session-count")).toHaveText("24 buổi");
  // 24 Mondays and Wednesdays from 16/11/2026 without 18/11: the last is Monday 08/02/2027.
  await expect(page.getByTestId("class-planned-end")).toHaveText("08/02/2027");

  const first = sessionRow(page, info, 1);
  await expect(first).toContainText("16/11/2026");
  await expect(first).toContainText("Thứ Hai");
  await expect(first).toContainText("18:00–19:30");
  await expect(first).toContainText(room102.name);
  await expect(first).toContainText(T2.fullName);
  await expect(first).toContainText("Đã lên lịch");
  // AC3: Wednesday 18/11 is closed; session 2 is the next Monday.
  await expect(sessionRow(page, info, 2)).toContainText("23/11/2026");
  await expect(page.getByTestId("class-sessions").getByText("18/11/2026")).toHaveCount(0);
  await expect(sessionRow(page, info, 24)).toContainText("08/02/2027");
  await expect(page.getByText("₫")).toHaveCount(0);

  const calendar = page.getByTestId("class-calendar");
  if (isDesktop(info)) {
    await expect(calendar).toBeVisible();
    // Opens on today's week while the class runs; go back to the first week.
    const week = page.getByTestId("class-calendar-week");
    for (let i = 0; i < 20 && (await week.textContent()) !== "Tuần 16/11 – 22/11/2026"; i++) {
      await page.getByRole("button", { name: "Tuần trước" }).click();
    }
    await expect(week).toHaveText("Tuần 16/11 – 22/11/2026");
    await expect(page.getByRole("button", { name: "Tuần trước" })).toBeDisabled();
    await expect(calendar.locator('[data-calendar-day="2026-11-16"]')).toContainText("Buổi 1");
    await expect(calendar.locator('[data-calendar-day="2026-11-16"]')).toContainText("18:00–19:30");
    await expect(calendar.locator('[data-calendar-day="2026-11-18"] [data-calendar-session]')).toHaveCount(0);
    await page.getByRole("button", { name: "Tuần sau" }).click();
    await expect(week).toHaveText("Tuần 23/11 – 29/11/2026");
    await expect(calendar.locator('[data-calendar-day="2026-11-25"]')).toContainText("Buổi 3");
    await shot(page, info, "detail");
    await shot(page, info, "calendar", calendar);
  } else {
    // AC6: at 375 px the list is shown; the calendar is hidden.
    await expect(calendar).toBeHidden();
    await expect(first).toBeVisible();
    await shot(page, info, "detail");
  }
});

test("a teacher opens their own class's sessions read-only, and another teacher's class is not found", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "teacher");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/classes"));
  await page.getByRole("link", { name: "Xem buổi học của lớp TN1-A" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("TN1-A");
  await expect(page.getByTestId("class-detail-note")).toHaveText("Chỉ hiện các buổi học bạn dạy.");
  await expect(sessionRow(page, info, 1)).toContainText(T1.fullName);
  await expect(sessionRow(page, info, 1)).toContainText("Đã dạy");
  await expect(page.getByRole("button", { name: /^Sửa/ })).toHaveCount(0);
  await shot(page, info, "teacher");

  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/classes/${gtb1.id}`));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(NOT_FOUND);
});

test("the accountant reads a class's sessions; a branch-1 manager cannot open a branch-2 class (404)", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/classes/${tn1a.id}`));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("TN1-A");
  await expect(page.getByTestId("class-detail-note")).toHaveText(
    "Chỉ chủ trung tâm, quản lý chi nhánh và tư vấn viên sửa được lớp học. Lịch học được tạo tự động từ lịch học hằng tuần và bỏ qua các ngày nghỉ.",
  );
  await expect(sessionRow(page, info, 1)).toBeVisible();
  await expect(page.getByText("₫")).toHaveCount(0);

  await page.context().clearCookies();
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  const b2Class = classes.find((c) => c.branchId !== B1.id)!;
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/classes/${b2Class.id}`));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(NOT_FOUND);
});
