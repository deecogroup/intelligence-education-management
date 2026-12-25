import { expect, test, type Page } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { auditEntriesOf, auditEntriesTagged, auditMarker, SEED, seedUser } from "./db";
import { signIn, signInTagged } from "./sign-in";
import { uniqueFakePhone } from "./fake-phone";
import { isoToDmy } from "./date-fields";

// Issue #33: office staff add and edit a student, their parents and consent, at 375 px and
// 1280 px. Students made here use fresh fake phones (0100 1-9xx xxx), so seed records stay as
// other specs expect them.
const A = SEED.A;
const [BRANCH_1] = A.branches;

const freshPhone = uniqueFakePhone;
const spaced = (p: string) => `${p.slice(0, 4)} ${p.slice(4, 7)} ${p.slice(7)}`;

async function addStudent(page: Page, baseURL: string | undefined, name: string, parentPhone: string) {
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/new"));
  await page.getByLabel("Họ tên học viên").fill(name);
  await page.getByLabel("Ngày sinh").fill(isoToDmy("2016-05-04"));
  await page.getByLabel("Nguồn").fill("Facebook");
  await page.getByLabel("Số điện thoại phụ huynh").fill(spaced(parentPhone));
  await page.getByLabel("Họ tên phụ huynh").fill("Phụ Huynh E2E (Mẫu)");
}

test("sales adds a student with a new parent; errors are shown in Vietnamese next to the fields", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students"));
  await page.getByRole("link", { name: "Thêm học viên" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Thêm học viên" })).toBeVisible();

  // Nothing filled, and a bad parent phone.
  await page.getByLabel("Số điện thoại phụ huynh").fill("12345");
  await page.getByRole("button", { name: "Lưu" }).click();
  await expect(page.getByText("Vui lòng nhập thông tin này.").first()).toBeVisible();
  await expect(page.getByText("Số điện thoại không hợp lệ.", { exact: false })).toBeVisible();
  await expect(page.getByLabel("Họ tên học viên")).toHaveAttribute("aria-invalid", "true");

  const name = `Học Viên Mới ${Date.now() % 100000} (Mẫu)`;
  await addStudent(page, baseURL, name, freshPhone());
  await page.getByRole("button", { name: "Lưu" }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  await expect(page.getByTestId("profile-guardians")).toContainText("Phụ Huynh E2E (Mẫu)");
  await expect(page.getByTestId("profile-guardians")).toContainText("Liên hệ chính");
  await expect(page.getByTestId("profile-details")).toContainText("Facebook");
  await expect(page.getByTestId("profile-consent")).toContainText("Chưa có xác nhận đồng ý");
});

test("an existing parent phone links the sibling, and a same-name student is warned before saving", async ({ page, baseURL }) => {
  const since = new Date(Date.now() - 1000);
  const phone = freshPhone();
  const first = `Anh Cả ${Date.now() % 100000} (Mẫu)`;
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await addStudent(page, baseURL, first, phone);
  await page.getByRole("button", { name: "Lưu" }).click();
  await expect(page.getByRole("heading", { level: 1, name: first })).toBeVisible();
  const firstUrl = page.url();

  // Same phone written another way: the form offers the existing parent and the sibling.
  await addStudent(page, baseURL, first.toUpperCase().normalize("NFD").replace(/\p{M}/gu, ""), `+84 ${phone.slice(1)}`);
  await expect(page.getByTestId("existing-parent")).toContainText("Phụ Huynh E2E (Mẫu)");
  await expect(page.getByTestId("existing-parent")).toContainText(first);
  await page.getByRole("button", { name: "Lưu" }).click();
  const warning = page.getByTestId("duplicate-warning");
  await expect(warning).toBeVisible();
  await expect(warning.getByRole("link")).toHaveAttribute("href", new URL(firstUrl).pathname);
  await warning.getByLabel("Đây là học viên khác, vẫn lưu hồ sơ mới").check();
  await page.getByRole("button", { name: "Lưu" }).click();
  await expect(page.getByTestId("profile-guardians")).toContainText(first);

  const bm = seedUser(A, "branch_manager");
  const created = await auditEntriesOf(A, bm.id, "student.created", since);
  expect(created.map((e) => e.data)).toEqual(
    expect.arrayContaining([
      { familyReused: false, duplicateOverridden: false },
      { familyReused: true, duplicateOverridden: true },
    ]),
  );
});

test("owner edits details, adds a parent and records consent; history is kept", async ({ page, baseURL }) => {
  const name = `Học Viên Sửa ${Date.now() % 100000} (Mẫu)`;
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await addStudent(page, baseURL, name, freshPhone());
  await page.getByRole("button", { name: "Lưu" }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();

  await page.getByRole("link", { name: "Sửa hồ sơ" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Sửa hồ sơ học viên" })).toBeVisible();
  await page.locator("input[name=school]").filter({ visible: true }).fill("Trường Tiểu học Mẫu");
  await page.getByRole("button", { name: "Lưu", exact: true }).filter({ visible: true }).first().click();
  await expect(page.getByTestId("profile-details")).toContainText("Trường Tiểu học Mẫu");

  await page.getByRole("link", { name: "Sửa hồ sơ" }).click();
  const guardians = page.getByTestId("guardians-panel");
  await guardians.getByRole("button", { name: "Thêm phụ huynh" }).click();
  const add = page.getByTestId("add-guardian");
  await add.getByLabel("Số điện thoại phụ huynh").fill(spaced(freshPhone()));
  await add.getByLabel("Họ tên phụ huynh").fill("Bố E2E (Mẫu)");
  await add.getByRole("button", { name: "Lưu" }).click();
  await expect(guardians.getByTestId("guardian-row")).toHaveCount(2);

  const consent = page.getByTestId("consent-panel");
  // Nothing is pre-ticked: staff tick what the parent agreed to and choose the decision.
  await consent.getByRole("button", { name: "Ghi nhận xác nhận" }).click();
  await expect(consent.getByTestId("consent-history").getByRole("listitem")).toHaveCount(0);
  for (const scope of ["Nhận tin nhắn", "Cổng thông tin", "Sử dụng dữ liệu"]) await consent.getByLabel(scope).check();
  await consent.getByLabel("Đồng ý", { exact: true }).check();
  await consent.getByRole("button", { name: "Ghi nhận xác nhận" }).click();
  await expect(consent.getByTestId("consent-history").getByRole("listitem")).toHaveCount(3);
  await consent.getByLabel("Cổng thông tin").check();
  await consent.getByLabel("Rút lại đồng ý").check();
  // A withdrawal needs a note (ADR 0010 §5): without it the form shows the field error.
  await consent.getByRole("button", { name: "Ghi nhận xác nhận" }).click();
  await expect(consent).toContainText("Vui lòng nhập ghi chú");
  await consent.getByLabel("Ghi chú").fill("Phụ huynh gọi điện đề nghị rút lại.");
  await consent.getByRole("button", { name: "Ghi nhận xác nhận" }).click();
  await expect(consent.getByTestId("consent-history").getByRole("listitem")).toHaveCount(4);
  await expect(consent.getByTestId("consent-history").getByRole("listitem").first()).toContainText("Đã rút lại");

  await page.goto(page.url().replace(/\/edit$/, ""));
  await expect(page.getByTestId("profile-consent")).toContainText("Đã rút lại");
  await expect(page.getByTestId("profile-consent")).toContainText("Đã đồng ý");
});

test("the edit form preselects the stored message recipient, so a save never changes it", async ({ page, baseURL }) => {
  const name = `Học Viên Nhận Tin ${Date.now() % 100000} (Mẫu)`;
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await addStudent(page, baseURL, name, freshPhone());
  await page.getByRole("button", { name: "Lưu" }).click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  const profileUrl = page.url();
  const select = () => page.locator("select[name=messageRecipient]").filter({ visible: true });
  for (const [value, label] of [
    ["both", "Phụ huynh và học viên"],
    ["student", "Học viên"],
    ["parent", "Phụ huynh"],
  ] as const) {
    await page.getByRole("link", { name: "Sửa hồ sơ" }).click();
    await select().selectOption(value);
    await page.getByRole("button", { name: "Lưu", exact: true }).filter({ visible: true }).first().click();
    await expect(page.getByTestId("profile-details")).toContainText(label);
    await page.goto(`${profileUrl}/edit`);
    await expect(select()).toHaveValue(value);
    await expect(select()).toHaveAccessibleDescription(/Mặc định là phụ huynh/);
    await page.goto(profileUrl);
  }
});

test("the accountant reads profiles but cannot add or edit", async ({ page, baseURL }) => {
  const s = A.records.students.find((x) => x.branchId === BRANCH_1.id)!;
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students"));
  await expect(page.getByRole("heading", { level: 1, name: "Học viên" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Thêm học viên" })).toHaveCount(0);
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${s.id}`));
  await expect(page.getByRole("heading", { level: 1, name: s.fullName })).toBeVisible();
  await expect(page.getByRole("link", { name: "Sửa hồ sơ" })).toHaveCount(0);
  for (const path of ["/staff/students/new", `/staff/students/${s.id}/edit`]) {
    await page.goto(centerUrl(baseURL, CENTER_A.label, path));
    await expect(page.getByText("Bạn không có quyền xem trang này")).toBeVisible();
  }
});

test("opening the edit page writes exactly one student.viewed entry per load (issue #314)", async ({ browser, baseURL }) => {
  const info = test.info();
  const ua = auditMarker();
  const since = new Date(Date.now() - 2000);
  const name = `Học Viên Nhật Ký ${info.project.name === "phone" ? "P" : "D"}${Date.now() % 100000} (Mẫu)`;
  const { page, context } = await signInTagged(browser, baseURL, CENTER_A.label, "owner", ua, info.project.use.viewport ?? null);
  try {
    await addStudent(page, baseURL, name, freshPhone());
    await page.getByRole("button", { name: "Lưu" }).click();
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    const studentId = page.url().split("/").pop()!;
    const count = async () => (await auditEntriesTagged(A, "student.viewed", ua, since)).filter((e) => e.entity_id === studentId).length;
    await page.waitForTimeout(700);
    // The profile the save redirected to; its count is its own test below (router.refresh() after router.push()).
    const afterCreate = await count();
    await page.goto(`${page.url()}/edit`);
    await expect(page.locator("select[name=messageRecipient]").filter({ visible: true })).toBeVisible();
    await page.waitForTimeout(700);
    expect(await count()).toBe(afterCreate + 1);
    await page.reload();
    await expect(page.locator("select[name=messageRecipient]").filter({ visible: true })).toBeVisible();
    await page.waitForTimeout(700);
    expect(await count()).toBe(afterCreate + 2);
  } finally {
    await context.close();
  }
});

// Issue #314: a save writes one student.viewed entry. The action redirects to the profile itself: a client
// router.push() after a revalidating action made Next refresh the new URL as well (about one save in three).
test("saving a new student lands on the profile with exactly one student.viewed entry (issue #314)", async ({ browser, baseURL }) => {
  const info = test.info();
  const ua = auditMarker();
  const since = new Date(Date.now() - 2000);
  const name = `Học Viên Lưu Một Lần ${info.project.name === "phone" ? "P" : "D"}${Date.now() % 100000} (Mẫu)`;
  const { page, context } = await signInTagged(browser, baseURL, CENTER_A.label, "owner", ua, info.project.use.viewport ?? null);
  try {
    await addStudent(page, baseURL, name, freshPhone());
    await page.getByRole("button", { name: "Lưu" }).click();
    await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
    const studentId = page.url().split("/").pop()!;
    await page.waitForTimeout(1000);
    expect((await auditEntriesTagged(A, "student.viewed", ua, since)).filter((e) => e.entity_id === studentId)).toHaveLength(1);
  } finally {
    await context.close();
  }
});
