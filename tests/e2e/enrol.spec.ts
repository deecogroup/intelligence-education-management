import { expect, test } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { auditEntriesOf, auditEntriesTagged, auditMarker, SEED, seedUser } from "./db";
import { signIn, signInTagged } from "./sign-in";
import { uniqueFakePhone } from "./fake-phone";

// Issue #34: sales enrols a student in a course from the profile, at 375 px and 1280 px. The
// student is made here (fresh fake phone), so seed records stay as other specs expect them.
const A = SEED.A;
const COURSE = A.records.courses.find((c) => c.branchIds.length === 2)!;
const freshPhone = uniqueFakePhone;
const digits = (s: string) => s.replace(/\D/g, "");

test("sales enrols a new lead at the course fee; a second enrolment in the same course is warned", async ({ page, baseURL }) => {
  const since = new Date(Date.now() - 1000);
  await signIn(page, baseURL, CENTER_A.label, "sales");
  const name = `Học Viên Ghi Danh ${Date.now() % 100000} (Mẫu)`;
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/new"));
  await page.getByLabel("Họ tên học viên").fill(name);
  await page.getByLabel("Số điện thoại phụ huynh").fill(freshPhone());
  await page.getByLabel("Họ tên phụ huynh").fill("Phụ Huynh Ghi Danh (Mẫu)");
  await page.getByRole("button", { name: "Lưu" }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  await expect(page.getByTestId("profile-enrolments")).toContainText("Chưa");

  await page.locator("main").getByRole("link", { name: "Ghi danh", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Ghi danh khóa học" })).toBeVisible();
  await page.getByLabel("Khóa học").selectOption(COURSE.id);
  await expect(page.getByTestId("enrol-summary")).toContainText(`${COURSE.sessionCount} buổi`);
  expect(digits(await page.getByTestId("enrol-list-price").innerText())).toBe(String(COURSE.feeVnd));
  expect(digits(await page.getByTestId("enrol-agreed-price").innerText())).toBe(String(COURSE.feeVnd));
  // Sales cannot type another price (defaults row 21); the salesperson defaults to them.
  await expect(page.getByLabel("Học phí áp dụng")).toHaveCount(0);
  await expect(page.getByLabel("Tư vấn viên ghi nhận")).toHaveValue(seedUser(A, "sales").id);
  await page.getByRole("button", { name: "Lưu ghi danh" }).click();

  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  await expect(page.getByText("Đang học").first()).toBeVisible();
  await expect(page.getByTestId("profile-enrolments")).toContainText(COURSE.name);
  const entries = await auditEntriesOf(A, seedUser(A, "sales").id, "enrolment.created", since);
  expect(entries.length).toBeGreaterThanOrEqual(1);

  // AC5: the same course again is warned first, then saved on confirmation.
  await page.locator("main").getByRole("link", { name: "Ghi danh", exact: true }).click();
  await page.getByLabel("Khóa học").selectOption(COURSE.id);
  await expect(page.getByTestId("enrol-duplicate")).toBeVisible();
  await page.getByRole("button", { name: "Lưu ghi danh" }).click();
  await expect(page.getByRole("button", { name: "Vẫn ghi danh thêm" })).toBeVisible();
  await page.getByRole("button", { name: "Vẫn ghi danh thêm" }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  await expect(page.getByTestId("profile-enrolments").getByText(COURSE.name).filter({ visible: true })).toHaveCount(2);
});

test("the accountant sees no enrol button and is refused on the enrol page", async ({ page, baseURL }) => {
  const student = A.records.students.find((s) => s.branchId === A.branches[0].id)!;
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${student.id}`));
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.locator("main").getByRole("link", { name: "Ghi danh", exact: true })).toHaveCount(0);
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${student.id}/enrol`));
  await expect(page.getByText("Bạn không có quyền", { exact: false })).toBeVisible();
});

// Issue #473: saving an enrolment opens the profile by a server redirect (like a saved student, #348), so
// opening the profile writes exactly one student.viewed entry (a client push after the action made Next refresh twice).
test("enrolling lands on the profile with exactly one student.viewed entry (issue #473)", async ({ browser, baseURL }) => {
  const info = test.info();
  const ua = auditMarker();
  const since = new Date(Date.now() - 2000);
  const name = `Học Viên Ghi Danh Một Lần ${info.project.name === "phone" ? "P" : "D"}${Date.now() % 100000} (Mẫu)`;
  const { page, context } = await signInTagged(browser, baseURL, CENTER_A.label, "owner", ua, info.project.use.viewport ?? null);
  try {
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/new"));
    await page.getByLabel("Họ tên học viên").fill(name);
    await page.getByLabel("Số điện thoại phụ huynh").fill(freshPhone());
    await page.getByLabel("Họ tên phụ huynh").fill("Phụ Huynh Ghi Danh (Mẫu)");
    await page.getByRole("button", { name: "Lưu" }).click();
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    const studentId = page.url().split("/").pop()!;
    const count = async () => (await auditEntriesTagged(A, "student.viewed", ua, since)).filter((e) => e.entity_id === studentId).length;
    await expect.poll(count).toBeGreaterThanOrEqual(1);
    const afterCreate = await count();
    await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${studentId}/enrol`));
    await page.getByLabel("Khóa học").selectOption(COURSE.id);
    await expect(page.getByTestId("enrol-summary")).toBeVisible();
    await page.getByRole("button", { name: "Lưu ghi danh" }).click();
    await expect(page.getByTestId("profile-enrolments")).toContainText(COURSE.name);
    expect(new URL(page.url()).pathname).toBe(`/staff/students/${studentId}`);
    await page.waitForTimeout(1000);
    // The profile the redirect opened is one view; a second render would make it two.
    expect(await count()).toBe(afterCreate + 1);
  } finally {
    await context.close();
  }
});
