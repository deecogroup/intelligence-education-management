import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { auditEntriesOf, auditEntriesTagged, auditMarker, deniedEntriesOf, SEED, seedUser } from "./db";
import { signIn, signInTagged } from "./sign-in";

// Issue #32: office staff find a student and open the profile. Table at 1280 px, cards at 375 px.
const A = SEED.A;
const BRANCH_2 = A.branches[1];
const isPhone = (info: TestInfo) => info.project.name === "phone";
const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/g, "d").replace(/Đ/g, "D");

/** The visible list: table rows on desktop, cards on phones. */
const listLinks = (page: Page, info: TestInfo) =>
  (isPhone(info) ? page.getByTestId("student-cards") : page.getByTestId("student-table")).getByRole("link");

const listItems = (page: Page, info: TestInfo) =>
  isPhone(info) ? page.getByTestId("student-cards") : page.getByTestId("student-table");

test("owner searches without accents and opens a profile, which is audited", async ({ page, baseURL }, info) => {
  const since = new Date(Date.now() - 1000);
  const target = A.records.students.find((s) => s.status === "enrolled")!;
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students"));
  await expect(page.getByRole("heading", { level: 1, name: "Học viên" })).toBeVisible();
  // Other e2e tests add students, which can push seeded ones off the first page: look each one up by name.
  for (const s of A.records.students.slice(0, 3)) {
    await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students?q=${encodeURIComponent(s.fullName)}`));
    await expect(listLinks(page, info).filter({ hasText: s.fullName })).toHaveCount(1);
  }
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students"));

  const words = target.fullName.split(" ");
  await page.getByLabel("Tìm học viên").fill(plain(words.slice(-3, -1).join(" ")).toLowerCase());
  await page.getByRole("button", { name: "Tìm", exact: true }).click();
  await expect(page).toHaveURL(/[?&]q=/);
  // The target's full name as a whole (not a longer name that contains it), and exactly one row: a second match is a failure, not a coin flip.
  // The name element itself (link on desktop, span inside the card link on phones), matched exactly.
  const targetLink = listItems(page, info).getByText(target.fullName, { exact: true });
  await expect(targetLink).toHaveCount(1);
  await targetLink.click();

  await expect(page.getByRole("heading", { level: 1, name: target.fullName })).toBeVisible();
  for (const section of ["Thông tin học viên", "Phụ huynh", "Xác nhận đồng ý", "Ghi danh", "Học phí", "Điểm danh", "Tin nhắn"]) {
    await expect(page.getByRole("heading", { level: 2, name: section })).toBeVisible();
  }
  await expect(page.getByTestId("profile-consent")).toContainText("Chưa có xác nhận đồng ý");
  await expect(page.getByTestId("profile-enrolments")).toContainText("₫");

  const owner = seedUser(A, "owner");
  await expect
    .poll(async () => (await auditEntriesOf(A, owner.id, "student.viewed", since)).map((e) => e.entity_id))
    .toContain(target.id);
  expect((await auditEntriesOf(A, owner.id, "student.list_viewed", since)).length).toBeGreaterThan(0);
});

test("filters are kept in the URL and on reload", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students?status=lead&branch=${BRANCH_2.id}`));
  await page.reload();
  await expect(page.getByLabel("Trạng thái")).toHaveValue("lead");
  // The filter, not the branch switcher of the shell, which has the same label.
  await expect(page.locator("form[role=search] select[name=branch]")).toHaveValue(BRANCH_2.id);
  const expected = A.records.students.filter((s) => s.status === "lead" && s.branchId === BRANCH_2.id);
  if (expected.length === 0) {
    await expect(page.getByText("Không tìm thấy học viên")).toBeVisible();
  } else {
    // Seed leads of branch 2 are listed; other seed students are not (imports may add leads).
    for (const s of expected) await expect(listLinks(page, info).filter({ hasText: s.fullName })).toHaveCount(1);
    for (const s of A.records.students.filter((x) => !expected.includes(x))) {
      await expect(listLinks(page, info).filter({ hasText: s.fullName })).toHaveCount(0);
    }
  }
});

test("a branch manager gets 404 for a student of another branch", async ({ page, baseURL }) => {
  const other = A.records.students.find((s) => s.branchId === BRANCH_2.id)!;
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${other.id}`));
  await expect(page.getByRole("heading", { name: "Không tìm thấy trang" })).toBeVisible();
  await expect(page.getByText(other.fullName)).toHaveCount(0);
  // A student of another center as well.
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${SEED.B.records.students[0].id}`));
  await expect(page.getByRole("heading", { name: "Không tìm thấy trang" })).toBeVisible();
});

for (const role of ["teacher", "hr"] as const) {
  test(`${role} is refused the list and the profile`, async ({ page, baseURL }) => {
    const since = new Date(Date.now() - 1000);
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students"));
    await expect(page.getByText("Bạn không có quyền xem trang này")).toBeVisible();
    await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${A.records.students[0].id}`));
    await expect(page.getByText("Bạn không có quyền xem trang này")).toBeVisible();
    await expect(page.getByText(A.records.students[0].fullName)).toHaveCount(0);
    const denied = await deniedEntriesOf(A, seedUser(A, role).id, since);
    expect(denied.filter((d) => d.data?.permission === "students.read").length).toBeGreaterThanOrEqual(2);
  });
}

test("each load of the student list writes exactly one student.list_viewed entry (issue #314)", async ({ browser, baseURL }) => {
  const ua = auditMarker();
  const since = new Date(Date.now() - 2000);
  const { page, context } = await signInTagged(browser, baseURL, CENTER_A.label, "owner", ua, test.info().project.use.viewport ?? null);
  const count = async () => (await auditEntriesTagged(A, "student.list_viewed", ua, since)).length;
  try {
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students"));
    await expect(page.getByRole("heading", { level: 1, name: "Học viên" })).toBeVisible();
    await page.waitForTimeout(700);
    expect(await count()).toBe(1);
    // The search form is a soft navigation: one more entry, and a reload one more.
    await page.getByLabel("Tìm học viên").fill("a");
    await page.getByRole("button", { name: "Tìm", exact: true }).click();
    await expect(page).toHaveURL(/[?&]q=/);
    await page.waitForTimeout(700);
    expect(await count()).toBe(2);
    await page.reload();
    await expect(page.getByRole("heading", { level: 1, name: "Học viên" })).toBeVisible();
    await page.waitForTimeout(700);
    expect(await count()).toBe(3);
  } finally {
    await context.close();
  }
});
