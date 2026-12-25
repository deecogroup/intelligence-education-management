import { mkdirSync } from "node:fs";
import { expect, test, type Locator, type Page, type TestInfo } from "@playwright/test";
import { addDays } from "../../src/features/classes/plan";
import { todayIn } from "../../src/lib/format/date";
import { CENTER_A, centerUrl } from "./center-url";
import { auditEntriesOf, deleteRosterFixture, insertRosterClashFixture, insertRosterFixture, SEED, seedUser, type RosterFixture } from "./db";
import { signIn } from "./sign-in";

// Clash check when adding students to a class (issue #604) on the seeded fake center A, at 375 and
// 1280 px. The class has two sessions; the student also attends another class that meets at an
// overlapping time on the first day. Sales sees the clash and is told to ask a manager (the add is
// off); a branch manager picks one of the five reasons and adds the student, and the override is
// audited (`class.clash_overridden`, via roster_added). A student without a clash is added with no
// panel reason. Each project builds its own classes and fake students and removes them.
const [B1, B2] = SEED.A.branches;
const { teachers } = SEED.A.records.schedule;
const [starters, b1Course, b2Course] = SEED.A.records.courses;
const [T1] = teachers;
const TODAY = todayIn("Asia/Ho_Chi_Minh");

const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const tag = (info: TestInfo) => (isDesktop(info) ? "D" : "P");

/** Optional screenshots for the PR (SHOTS_DIR=/tmp/shots604): the viewport, with `focus` scrolled to the bottom edge of the dialog. */
async function shot(page: Page, info: TestInfo, name: string, focus?: Locator) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  if (focus) await focus.evaluate((el) => el.scrollIntoView({ block: "end" }));
  await page.screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png` });
}

const fixtures: RosterFixture[] = [];
test.afterAll(async () => {
  // The other class first (it holds the student's second enrolment), then the target.
  for (const f of fixtures.splice(0).reverse()) await deleteRosterFixture(SEED.A, f);
});

async function world(info: TestInfo, who: string, branchId: string, opts: { overlap: boolean }) {
  // A second course offered at the same branch, for the class the student already attends.
  const otherCourse = branchId === B1.id ? b1Course : b2Course;
  const run = `${who}-${tag(info)}-${Date.now().toString(36)}`;
  const target = await insertRosterFixture(SEED.A, {
    code: `E2E-RC-${run}`.slice(0, 30),
    branchId,
    courseId: starters.id,
    teacherId: T1.id,
    startDate: "2026-11-02",
    max: 10,
    roomCapacity: 12,
    names: [`Lê Văn Khánh ${tag(info)} (Mẫu)`],
  });
  const other = await insertRosterFixture(SEED.A, {
    code: `E2E-RO-${run}`.slice(0, 30),
    branchId,
    courseId: otherCourse.id,
    teacherId: T1.id,
    startDate: "2026-11-02",
    max: 10,
    roomCapacity: 12,
    names: [],
  });
  const day = addDays(TODAY, 20);
  const pseudo = await insertRosterClashFixture(SEED.A, {
    target,
    other,
    student: target.students[0],
    otherCourseId: otherCourse.id,
    day,
    ...(opts.overlap ? {} : { otherFrom: "20:00", otherTo: "21:00" }),
  });
  fixtures.push(target, pseudo);
  return { target, student: target.students[0], code: `E2E-RC-${run}`.slice(0, 30) };
}

async function openAddDialog(page: Page, baseURL: string | undefined, classId: string, studentCode: string) {
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/classes/${classId}`));
  await page.getByTestId("class-tabs").getByRole("link", { name: "Danh sách lớp" }).click();
  await expect(page.getByTestId("class-roster")).toBeVisible();
  await page.getByRole("button", { name: "Thêm học viên" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("checkbox", { name: new RegExp(studentCode) }).check();
  return dialog;
}

test("sales sees the student's clash and is told to ask a manager; the add stays off", async ({ page, baseURL }, info) => {
  const w = await world(info, "SA", B2.id, { overlap: true });
  await signIn(page, baseURL, CENTER_A.label, "sales");
  const dialog = await openAddDialog(page, baseURL, w.target.classId, w.student.code);
  const panel = dialog.getByTestId("clash-panel");
  await expect(panel.getByTestId("clash-item")).toHaveCount(1);
  await expect(panel).toContainText("Cần quản lý xác nhận");
  await expect(panel).toContainText(w.student.fullName);
  await expect(panel).toContainText("Học viên bị trùng lịch học. Vui lòng nhờ quản lý chi nhánh hoặc chủ trung tâm xếp lớp này.");
  await expect(dialog.getByRole("combobox", { name: "Lý do vẫn xếp lớp" })).toHaveCount(0);
  await expect(dialog.getByRole("button", { name: "Thêm 1 học viên" })).toBeDisabled();
  await shot(page, info, "after-sales", dialog.getByRole("button", { name: "Thêm 1 học viên" }));
});

test("a branch manager picks a reason and adds the student despite the clash; audited", async ({ page, baseURL }, info) => {
  const since = new Date(Date.now() - 1000);
  const w = await world(info, "BM", B1.id, { overlap: true });
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  const dialog = await openAddDialog(page, baseURL, w.target.classId, w.student.code);
  const panel = dialog.getByTestId("clash-panel");
  await expect(panel.getByTestId("clash-item")).toHaveCount(1);
  await expect(panel).toContainText("Quản lý chi nhánh hoặc chủ trung tâm chọn lý do để vẫn xếp lớp.");
  await dialog.getByRole("button", { name: "Thêm 1 học viên" }).click();
  await expect(dialog.getByText("Vui lòng chọn lý do để xếp lớp.")).toBeVisible();
  await dialog.getByRole("combobox", { name: "Lý do vẫn xếp lớp" }).click();
  await expect(page.getByRole("option")).toHaveCount(5);
  await page.getByRole("option", { name: "Phụ huynh đồng ý", exact: true }).click();
  await shot(page, info, "after-manager", dialog.getByRole("button", { name: "Thêm 1 học viên" }));
  await dialog.getByRole("button", { name: "Thêm 1 học viên" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Đã thêm 1 học viên vào lớp.")).toBeVisible();
  const entries = (await auditEntriesOf(SEED.A, seedUser(SEED.A, "branch_manager").id, "class.clash_overridden", since)).filter((e) => e.entity_id === w.target.classId);
  expect(entries).toHaveLength(1);
  expect(entries[0].data).toMatchObject({ via: "roster_added", reasonCode: "family_agreed", kinds: ["student"] });
});

test("no clash: sales adds the student, and the panel says nothing is in the way", async ({ page, baseURL }, info) => {
  const w = await world(info, "NC", B2.id, { overlap: false });
  await signIn(page, baseURL, CENTER_A.label, "sales");
  const dialog = await openAddDialog(page, baseURL, w.target.classId, w.student.code);
  await expect(dialog.getByTestId("clash-none")).toBeVisible();
  await expect(dialog.getByRole("combobox", { name: "Lý do vẫn xếp lớp" })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Thêm 1 học viên" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Đã thêm 1 học viên vào lớp.")).toBeVisible();
});
