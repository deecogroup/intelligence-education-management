import { expect, test } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { deleteTeacherLoginFixture, insertTeacherLoginFixture, SEED } from "./db";
import { fillSignIn, randomTestIp, SEED_PASSWORD, signIn } from "./sign-in";

// Issue #206: dates and times follow the glossary (dd/MM/yyyy, 24-hour HH:mm) whatever the browser
// locale is. The browser here is en-US (a native date input would show MM/dd/yyyy and a native
// time input AM/PM), on a phone width. No data is saved, so no fixtures are created.
test.use({ locale: "en-US", viewport: { width: 375, height: 800 } });

test("student form: the date of birth shows dd/mm/yyyy, helps typing and refuses impossible dates", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/new"));
  const dob = page.getByLabel("Ngày sinh");
  await expect(dob).toHaveAttribute("placeholder", "dd/mm/yyyy");
  expect(await dob.evaluate((el) => (el as HTMLInputElement).type)).toBe("text");
  await expect(dob).toBeVisible();
  expect((await dob.boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(44);

  // Digits only on a numeric keypad: the slashes are inserted.
  await dob.pressSequentially("04052016");
  await expect(dob).toHaveValue("04/05/2016");
  // The hidden field carries the ISO value for the server.
  await expect(page.locator('input[type=hidden][name="dateOfBirth"]')).toHaveValue("2016-05-04");

  await dob.fill("31/02/2016");
  await dob.blur();
  await expect(page.getByRole("alert").filter({ hasText: "Ngày không hợp lệ" })).toBeVisible();
  await expect(dob).toHaveAttribute("aria-invalid", "true");
  // Not an empty value: the garbage reaches the server field as typed, so it cannot be saved silently.
  await expect(page.locator('input[type=hidden][name="dateOfBirth"]')).toHaveValue("31/02/2016");
});

test("class form: times are 24-hour HH:mm and the dialog buttons are at least 44 px tall", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/classes"));
  await page.getByRole("button", { name: "Thêm lớp học" }).first().click();
  const dialog = page.getByRole("dialog");
  const start = dialog.getByLabel("Ngày khai giảng");
  await start.fill("04/01/2027");
  await expect(start).toHaveValue("04/01/2027");

  const slot = dialog.getByRole("group", { name: "Khung giờ 1" });
  const from = slot.getByLabel("Giờ bắt đầu");
  const to = slot.getByLabel("Giờ kết thúc");
  await from.pressSequentially("1830");
  await to.fill("19:45");
  await expect(from).toHaveValue("18:30");
  await expect(to).toHaveValue("19:45");
  await expect(from).not.toHaveValue(/AM|PM/i);

  await to.fill("25:00");
  await to.blur();
  await expect(dialog.getByRole("alert").filter({ hasText: "Giờ không hợp lệ" })).toBeVisible();

  for (const name of ["Lưu", "Hủy"]) {
    const box = await dialog.getByRole("button", { name, exact: true }).last().boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
  }
});

test("leave form: typing the start date digit by digit (day 21-31) moves the end date to a valid day and the preview works", async ({ page, baseURL }) => {
  const key = `dt-${Date.now().toString(36)}`;
  const f = await insertTeacherLoginFixture(SEED.A, {
    email: `gv.nhap.ngay.${key}@mau-a.example`,
    fullName: `Giáo Viên Nhập Ngày ${key} (Mẫu)`,
    branchId: SEED.A.branches[0].id,
    password: SEED_PASSWORD,
    isActive: true,
  });
  try {
    await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/login"));
    await fillSignIn(page, f.email, SEED_PASSWORD);
    await expect(page).not.toHaveURL(/\/login/);
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/teacher/leave/new"));
    const form = page.getByTestId("leave-form");
    const from = form.getByLabel("Từ ngày");
    const to = form.getByLabel("Đến ngày");
    await from.click();
    await from.press("Control+a");
    // Every keystroke is an input event: "2", "29", "29/" ... while the end date holds today.
    await from.pressSequentially("29122031");
    await expect(from).toHaveValue("29/12/2031");
    await expect(to).toHaveValue("29/12/2031");
    await expect(form.getByRole("alert")).toHaveCount(0);
    await form.getByTestId("leave-preview-button").click();
    await expect(page.getByTestId("leave-preview")).toBeVisible();
    await expect(form.getByTestId("leave-date-error")).toHaveCount(0);
  } finally {
    await deleteTeacherLoginFixture(SEED.A, f);
  }
});
