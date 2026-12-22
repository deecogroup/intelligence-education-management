import { mkdirSync } from "node:fs";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { formatDate, todayIn } from "../../src/lib/format/date";
import { CENTER_A, centerUrl } from "./center-url";
import { deleteRosterFixture, insertRosterFixture, SEED, type RosterFixture } from "./db";
import { signIn } from "./sign-in";
import { isoToDmy } from "./date-fields";

// Class roster (issue #39) on the seeded fake center A, at 375 and 1280 px: a branch manager
// finds a student by a name typed without accents, adds them from today (AC1, AC2), passes the
// class maximum only with a reason and never the room capacity (AC3), and sets a left date
// (AC4); sales is blocked at the class maximum (AC3); the roster shows names, codes and dates,
// no tuition (AC5); the class teacher sees names and codes only, and another teacher's class
// is not found (AC7). Each project builds its own classes and fake students and removes them.
const [B1, B2] = SEED.A.branches;
const { teachers, classes, classEnrolments } = SEED.A.records.schedule;
const [starters] = SEED.A.records.courses;
const [T1] = teachers;
const tn1a = classes.find((c) => c.code === "TN1-A")!;
const gtb1 = classes.find((c) => c.code === "GT-B1")!;
const NOT_FOUND = "Không tìm thấy trang";
const TODAY = todayIn("Asia/Ho_Chi_Minh");

const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const tag = (info: TestInfo) => (isDesktop(info) ? "D" : "P");

/** Optional screenshots for the PR (SHOTS_DIR=/tmp/shots/39). */
async function shot(page: Page, info: TestInfo, name: string, part?: Locator) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  const path = `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png`;
  await (part ? part.screenshot({ path }) : page.screenshot({ path, fullPage: true }));
}

/** A roster row: table row on desktop, card on phones. */
const rosterRow = (page: Page, info: TestInfo, code: string) =>
  isDesktop(info) ? page.locator(`[data-roster-row="${code}"]`) : page.locator(`[data-roster-card="${code}"]`);

const fixtures: RosterFixture[] = [];
test.afterAll(async () => {
  for (const f of fixtures.splice(0)) await deleteRosterFixture(SEED.A, f);
});

async function fixture(info: TestInfo, name: string, input: { branchId: string; max: number; roomCapacity: number; names: string[]; placed?: number }) {
  const code = `E2E-R-${name}-${tag(info)}-${Date.now().toString(36)}`.slice(0, 30);
  const f = await insertRosterFixture(SEED.A, { code, courseId: starters.id, teacherId: T1.id, startDate: "2026-11-02", ...input });
  fixtures.push(f);
  return { ...f, code };
}

async function openRoster(page: Page, baseURL: string | undefined, classId: string) {
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/classes/${classId}`));
  // Retried: a click on the tab link before the page has hydrated does not navigate (#539).
  // Clicking again is harmless, so retry the click until the URL has changed.
  await expect(async () => {
    if (!/\?tab=roster$/.test(page.url())) await page.getByTestId("class-tabs").getByRole("link", { name: "Danh sách lớp" }).click();
    await expect(page).toHaveURL(/\?tab=roster$/, { timeout: 1500 });
  }).toPass({ timeout: 15_000 });
  await expect(page.getByTestId("class-roster")).toBeVisible();
}

test("a branch manager adds a student found without accents, from today, then sets a left date", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "BM", {
    branchId: B1.id,
    max: 10,
    roomCapacity: 12,
    names: [`Đỗ Thị Hồng Nhung ${tag(info)} (Mẫu)`, `Trần Văn Bình ${tag(info)} (Mẫu)`],
  });
  const [nhung, binh] = f.students;
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await openRoster(page, baseURL, f.classId);
  await expect(page.getByText("Lớp chưa có học viên nào")).toBeVisible();
  await expect(page.getByTestId("roster-count")).toHaveText("Sĩ số 0/10");

  await page.getByRole("button", { name: "Thêm học viên" }).click();
  const dialog = page.getByRole("dialog");
  const list = dialog.getByTestId("roster-candidates");
  await expect(list.getByText(nhung.fullName)).toBeVisible();
  await expect(list.getByText(binh.fullName)).toBeVisible();
  await dialog.getByLabel("Tìm học viên").fill("hong nhung");
  await expect(list.getByText(binh.fullName)).toHaveCount(0);
  await dialog.getByRole("checkbox", { name: new RegExp(nhung.code) }).check();
  await expect(dialog.getByTestId("roster-selected")).toHaveText("Đã chọn 1 học viên");
  // AC2: the class started on 02/11/2026, so the default joined date is today.
  await expect(dialog.getByLabel("Ngày vào lớp")).toHaveValue(isoToDmy(TODAY));
  await shot(page, info, "add-dialog");
  await dialog.getByRole("button", { name: "Thêm 1 học viên" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Đã thêm 1 học viên vào lớp.")).toBeVisible();

  const row = rosterRow(page, info, nhung.code);
  await expect(row).toContainText(nhung.fullName);
  await expect(row).toContainText(formatDate(TODAY));
  await expect(page.getByTestId("roster-count")).toHaveText("Sĩ số 1/10");
  await expect(page.getByText("₫")).toHaveCount(0);
  await shot(page, info, "roster-tab");

  // AC4: a left date (default today, the last day on the roster).
  await row.getByRole("button", { name: `Cho ${nhung.fullName} rời lớp` }).click();
  const remove = page.getByRole("dialog");
  await expect(remove.getByRole("heading", { name: `Cho ${nhung.fullName} rời lớp?` })).toBeVisible();
  await expect(remove.getByLabel("Ngày rời lớp")).toHaveValue(isoToDmy(TODAY));
  await remove.getByLabel("Ngày rời lớp").fill(isoToDmy("2026-11-01"));
  await remove.getByRole("button", { name: "Cho rời lớp" }).click();
  await expect(remove.getByText(`Ngày rời lớp không được trước ngày vào lớp (${formatDate(TODAY)}). Vui lòng chọn ngày khác.`)).toBeVisible();
  await remove.getByLabel("Ngày rời lớp").fill(isoToDmy(TODAY));
  await shot(page, info, "remove-dialog");
  await remove.getByRole("button", { name: "Cho rời lớp" }).click();
  await expect(remove).toBeHidden();
  await expect(page.getByText(`Đã cập nhật ngày rời lớp của ${nhung.fullName}.`)).toBeVisible();
  // Still on today's roster (left date inclusive), with the left date shown.
  if (isDesktop(info)) await expect(row).toContainText(formatDate(TODAY));
  else await expect(row).toContainText(`Rời lớp ${formatDate(TODAY)}`);
});

test("past the class maximum: a branch manager needs a reason, and nobody passes the room capacity", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "OV", {
    branchId: B1.id,
    max: 1,
    roomCapacity: 2,
    names: [`Lê Thị An ${tag(info)} (Mẫu)`, `Phạm Văn Cường ${tag(info)} (Mẫu)`, `Võ Thị Dung ${tag(info)} (Mẫu)`],
    placed: 1,
  });
  const [, cuong, dung] = f.students;
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await openRoster(page, baseURL, f.classId);
  await expect(page.getByTestId("roster-count")).toHaveText("Sĩ số 1/1");
  await page.getByRole("button", { name: "Thêm học viên" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("checkbox", { name: new RegExp(cuong.code) }).check();
  await dialog.getByRole("checkbox", { name: new RegExp(dung.code) }).check();
  // Two more would pass the room's 2 places: blocked for everyone.
  await expect(dialog.getByTestId("roster-capacity")).toHaveText("Thêm 2 học viên sẽ vượt sức chứa phòng (2 chỗ). Vui lòng bỏ bớt học viên hoặc đổi sang phòng lớn hơn.");
  await expect(dialog.getByRole("button", { name: "Thêm 2 học viên" })).toBeDisabled();
  await dialog.getByRole("checkbox", { name: new RegExp(dung.code) }).uncheck();
  await expect(dialog.getByTestId("roster-capacity")).toContainText("Thêm 1 học viên sẽ vượt sĩ số tối đa (1).");
  await dialog.getByRole("button", { name: "Thêm 1 học viên" }).click();
  await expect(dialog.getByText("Vui lòng chọn lý do.")).toBeVisible();
  await dialog.getByRole("combobox", { name: "Lý do xếp vượt sĩ số" }).click();
  await page.getByRole("option", { name: "Theo yêu cầu của gia đình" }).click();
  await shot(page, info, "capacity-override");
  await dialog.getByRole("button", { name: "Thêm 1 học viên" }).click();
  await expect(dialog).toBeHidden();
  await expect(rosterRow(page, info, cuong.code)).toBeVisible();
  await expect(page.getByTestId("roster-count")).toHaveText("Sĩ số 2/1");
});

test("sales is blocked at the class maximum", async ({ page, baseURL }, info) => {
  const f = await fixture(info, "SA", {
    branchId: B2.id,
    max: 1,
    roomCapacity: 10,
    names: [`Hoàng Thị Giang ${tag(info)} (Mẫu)`, `Ngô Văn Hải ${tag(info)} (Mẫu)`],
    placed: 1,
  });
  const [, hai] = f.students;
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await openRoster(page, baseURL, f.classId);
  await page.getByRole("button", { name: "Thêm học viên" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("checkbox", { name: new RegExp(hai.code) }).check();
  await expect(dialog.getByTestId("roster-capacity")).toHaveText(
    "Thêm 1 học viên sẽ vượt sĩ số tối đa (1). Vui lòng bỏ bớt học viên hoặc nhờ quản lý chi nhánh xếp thêm.",
  );
  await expect(dialog.getByRole("combobox", { name: "Lý do xếp vượt sĩ số" })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Thêm 1 học viên" })).toBeDisabled();
  await shot(page, info, "capacity-blocked");
});

test("the class teacher sees names and codes only; another teacher's class is not found", async ({ page, baseURL }, info) => {
  const seeded = classEnrolments.filter((ce) => ce.classId === tn1a.id && ce.leftOn === null);
  const names = SEED.A.records.students.filter((s) => seeded.some((ce) => ce.studentId === s.id));
  await signIn(page, baseURL, CENTER_A.label, "teacher");
  await openRoster(page, baseURL, tn1a.id);
  const roster = page.getByTestId("class-roster");
  await expect(page.getByTestId("roster-note")).toHaveText("Giáo viên chỉ xem được họ tên và mã học viên.");
  for (const s of names) {
    await expect(rosterRow(page, info, s.studentCode)).toContainText(s.fullName);
    await expect(rosterRow(page, info, s.studentCode)).not.toContainText("02/11/2026");
  }
  await expect(roster.getByRole("button")).toHaveCount(0);
  await expect(page.getByTestId("roster-count")).toHaveCount(0);
  await expect(page.getByText("₫")).toHaveCount(0);
  await shot(page, info, "teacher-roster");

  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/classes/${gtb1.id}?tab=roster`));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(NOT_FOUND);
});

test("HR has no roster tab; the accountant reads the roster without changing it", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "hr");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/classes/${tn1a.id}?tab=roster`));
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("TN1-A");
  await expect(page.getByTestId("class-tabs")).toHaveCount(0);
  await expect(page.getByTestId("class-roster")).toHaveCount(0);

  await page.context().clearCookies();
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await openRoster(page, baseURL, tn1a.id);
  await expect(page.getByTestId("roster-note")).toHaveText(
    "Chỉ chủ trung tâm, quản lý chi nhánh và tư vấn viên được thêm học viên hoặc cho học viên rời lớp.",
  );
  await expect(page.getByRole("button", { name: "Thêm học viên" })).toHaveCount(0);
  await expect(page.getByText("₫")).toHaveCount(0);
});
