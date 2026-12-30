import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { SEED } from "./db";
import { signIn } from "./sign-in";

// Teacher pay rates from the menu (issue #306) on the seeded fake center A, at 375 and 1280 px. Read-only: no fixtures.
//  - AC1: the accountant (no access to the teacher list) finds "Đơn giá dạy" in the menu, sees the teachers of their
//    branches by name, and opens one teacher's rates; "back" returns to the pay list, not the refused teacher list.
//  - AC2: a branch manager on the teacher list gets the pay-rates button for teachers at their branch and no row (so no
//    button) for a teacher who teaches only at another branch.
//  - Sales and teachers are refused the pay list.
const [T1, , T3] = SEED.A.records.schedule.teachers;
const FORBIDDEN_TEXT = "Bạn không có quyền xem trang này";
const isDesktop = (info: TestInfo) => info.project.name === "desktop";

/** The "Đơn giá dạy" menu entry: in the sidebar on desktop, in the menu sheet on the phone (opened here). */
async function navLink(page: Page, info: TestInfo) {
  if (isDesktop(info)) return page.getByTestId("staff-sidebar").getByRole("link", { name: "Đơn giá dạy", exact: true });
  await page.getByRole("button", { name: "Mở menu" }).click();
  return page.getByRole("dialog").getByRole("link", { name: "Đơn giá dạy", exact: true });
}
const url = (baseURL: string | undefined, p: string) => centerUrl(baseURL, CENTER_A.label, p);
/** A teacher's row (desktop table) or card (phone), by full name. */
const entry = (page: Page, info: TestInfo, name: string) => (isDesktop(info) ? page.locator(`tr[data-teacher="${name}"]`) : page.locator(`li[data-teacher-card="${name}"]`));

test("the accountant reaches a teacher's pay rates from the menu", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  // The accountant has no menu entry for, and no access to, the teacher list.
  await page.goto(url(baseURL, "/staff/teachers"));
  await expect(page.getByText(FORBIDDEN_TEXT)).toBeVisible();
  await page.goto(url(baseURL, "/staff"));
  await (await navLink(page, info)).click();
  await expect(page).toHaveURL(/\/staff\/payroll\/rates$/);
  await expect(page.getByRole("heading", { level: 1, name: "Đơn giá dạy của giáo viên" })).toBeVisible();
  const row = entry(page, info, T1.fullName);
  await expect(row).toBeVisible();
  // Names and branches only: no pay figures on the list.
  await expect(page.getByText(/\d{1,3}(\.\d{3})+/)).toHaveCount(0);
  await row.getByRole("link", { name: `Xem đơn giá dạy của ${T1.fullName}` }).click();
  await expect(page).toHaveURL(new RegExp(`/staff/teachers/${T1.id}/pay-rates$`));
  await expect(page.getByTestId("pay-rates-teacher")).toHaveText(`Giáo viên: ${T1.fullName}`);
  await page.getByRole("link", { name: "Quay lại danh sách đơn giá dạy" }).click();
  await expect(page).toHaveURL(/\/staff\/payroll\/rates$/);
});

test("a branch manager sees the pay-rates button only for teachers at their branch", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(url(baseURL, "/staff/teachers"));
  const inScope = entry(page, info, T1.fullName);
  await expect(inScope).toBeVisible();
  await expect(inScope.getByRole("link", { name: `Xem đơn giá dạy của ${T1.fullName}` })).toBeVisible();
  // A teacher of another branch only is not listed, so there is no button for them either.
  await expect(entry(page, info, T3.fullName)).toHaveCount(0);
  await expect(page.getByRole("link", { name: `Xem đơn giá dạy của ${T3.fullName}` })).toHaveCount(0);
  // The pay list gives the same teachers.
  await page.goto(url(baseURL, "/staff/payroll/rates"));
  await expect(entry(page, info, T1.fullName)).toBeVisible();
  await expect(entry(page, info, T3.fullName)).toHaveCount(0);
});

for (const role of ["sales", "teacher"] as const) {
  test(`${role} is refused the pay list (sales also has no menu entry)`, async ({ page, baseURL }, info) => {
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(url(baseURL, "/staff/payroll/rates"));
    await expect(page.getByText(FORBIDDEN_TEXT)).toBeVisible();
    // A teacher has their own "Đơn giá dạy" entry (own rates, /teacher/pay-rates); the office entry is for the pay roles.
    if (role === "sales" && isDesktop(info)) await expect(page.getByTestId("staff-sidebar").getByRole("link", { name: "Đơn giá dạy", exact: true })).toHaveCount(0);
    // Issue #663: the teacher's staff menu has no office "Đơn giá dạy" entry either (their own page is under /teacher).
    if (role === "teacher") {
      if (!isDesktop(info)) await page.getByRole("button", { name: "Mở menu" }).click();
      const menu = isDesktop(info) ? page.getByTestId("staff-sidebar") : page.getByRole("dialog");
      await expect(menu.getByRole("link", { name: "Đơn giá dạy", exact: true })).toHaveCount(0);
    }
  });
}
