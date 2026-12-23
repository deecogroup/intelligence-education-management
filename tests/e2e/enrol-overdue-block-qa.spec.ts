import { expect, test, type TestInfo } from "@playwright/test";
import { CENTER_A, CENTER_B, centerUrl } from "./center-url";
import { clearSettings, deleteEnrolmentsOf, deleteScheduleFixture, insertScheduleFixture, putSetting, SEED, seedUser, type ScheduleFixture, type SeedCenter } from "./db";
import { signIn } from "./sign-in";
import { contentLoaded } from "./loaded";
import { isoToDmy } from "./date-fields";

// Issue #120, QA additions: roles that cannot enrol are refused on the enrol page even for an
// overdue student; with the tenant setting off nothing is blocked in the UI flow. Text is not
// asserted beyond what other specs already rely on. Fake students, removed after each test.
const NEW_START = "2026-12-15";
const KEY = "payments.overdue_blocks_enrolment";
let fixture: { t: SeedCenter; f: ScheduleFixture } | undefined;

test.afterEach(async () => {
  if (!fixture) return;
  await deleteEnrolmentsOf(fixture.t, fixture.f.studentId, NEW_START);
  await deleteScheduleFixture(fixture.t, fixture.f);
  fixture = undefined;
});

async function overdueStudent(t: SeedCenter, info: TestInfo, role: string) {
  const branchId = seedUser(t, role).branchIds[0];
  const course = t.records.courses.find((c) => c.branchIds.includes(branchId) && c.feeVnd > 0)!;
  const other = t.records.courses.find((c) => c.branchIds.includes(branchId) && c.id !== course.id && c.feeVnd > 0) ?? course;
  const tag = `${info.project.name[0].toUpperCase()}${Date.now().toString(36)}`;
  const f = await insertScheduleFixture(t, {
    code: `E2E-EQ-${tag}`.slice(0, 40),
    fullName: `Học Viên Quá Hạn QA ${tag} (mẫu)`,
    branchId,
    courseId: course.id,
    startDate: "2026-09-01",
    priceVnd: 3_000_000,
    instalments: [{ dueDate: "2026-10-01", amountVnd: 3_000_000 }],
  });
  fixture = { t, f };
  return { f, courseId: other.id };
}

for (const role of ["hr", "teacher", "accountant"] as const) {
  test(`${role} is refused on the enrol page of an overdue student (no form, no override)`, async ({ page, baseURL }, info) => {
    // An accountant reads tuition at both branches; use a student at the branch of the role.
    const { f } = await overdueStudent(SEED.A, info, "sales");
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${f.studentId}/enrol`));
    await expect(page.getByText("Bạn không có quyền", { exact: false })).toBeVisible();
    await expect(page.getByTestId("enrol-overdue-dialog")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Cho phép ghi danh" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Lưu ghi danh" })).toHaveCount(0);
    await expect(page.getByLabel("Khóa học")).toHaveCount(0);
  });
}

test("with the setting off, sales enrols an overdue student without a block", async ({ page, baseURL }, info) => {
  // The setting is tenant-wide: turned off in center B only, on desktop only, so the other
  // overdue tests (center A, both widths) never see it.
  test.skip(info.project.name !== "desktop", "tenant-wide setting; desktop only to avoid racing the phone project");
  const { f, courseId } = await overdueStudent(SEED.B, info, "sales");
  await clearSettings(SEED.B, [KEY]);
  try {
    await putSetting(SEED.B, KEY, false);
    await signIn(page, baseURL, CENTER_B.label, "sales");
    await page.goto(centerUrl(baseURL, CENTER_B.label, `/staff/students/${f.studentId}/enrol`));
    await contentLoaded(page);
    await expect(page.getByTestId("enrol-overdue")).toHaveCount(0);
    await page.getByLabel("Khóa học").selectOption(courseId);
    await page.getByLabel("Ngày bắt đầu").fill(isoToDmy(NEW_START));
    await page.getByRole("button", { name: "Lưu ghi danh" }).click();
    await expect(page.getByRole("heading", { level: 1, name: /Học Viên Quá Hạn QA/ })).toBeVisible();
    await expect(page.getByTestId("profile-enrolments")).toContainText(/\S/);
  } finally {
    await clearSettings(SEED.B, [KEY]);
  }
});
