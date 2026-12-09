import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { deniedEntriesOf, SEED, seedUser } from "./db";
import { signIn } from "./sign-in";
import { studentsAfterMoves } from "../../scripts/db/seed-data.mts";

// Issue #6: branch switcher in the staff shell, and role checks on staff sections.
// Seed center A: the accountant works at both branches, the branch manager at branch 1 only.
// At 375 px the switcher is inside the menu sheet; at 1280 px in the sidebar.
const [BRANCH_1, BRANCH_2] = SEED.A.branches;
const BRANCH_COOKIE = "__Host-iem_branch";
const isPhone = (info: TestInfo) => info.project.name === "phone";

/** The area that holds the switcher: the sidebar, or the opened menu sheet on phones. */
async function switcherArea(page: Page, info: TestInfo) {
  if (isPhone(info)) {
    await page.getByRole("button", { name: "Mở menu" }).click();
    return page.getByRole("dialog");
  }
  return page.getByTestId("staff-sidebar");
}

test("a user with several branches sees all of them plus “Tất cả chi nhánh”, and the choice is kept", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  let area = await switcherArea(page, info);
  const switcher = area.getByRole("combobox", { name: "Chi nhánh" });
  await expect(switcher).toHaveText("Tất cả chi nhánh");
  await switcher.click();
  await expect(page.getByRole("option")).toHaveText(["Tất cả chi nhánh", BRANCH_1.name, BRANCH_2.name]);
  await page.getByRole("option", { name: BRANCH_2.name }).click();
  await expect(area.getByRole("combobox", { name: "Chi nhánh" })).toHaveText(BRANCH_2.name);

  // Stored on the server side of the request: still chosen after a reload.
  await expect
    .poll(async () => (await page.context().cookies()).find((c) => c.name === BRANCH_COOKIE)?.value)
    .toBe(BRANCH_2.id);
  await page.reload();
  area = await switcherArea(page, info);
  await expect(area.getByRole("combobox", { name: "Chi nhánh" })).toHaveText(BRANCH_2.name);

  // Back to all branches.
  await area.getByRole("combobox", { name: "Chi nhánh" }).click();
  await page.getByRole("option", { name: "Tất cả chi nhánh" }).click();
  await expect(area.getByRole("combobox", { name: "Chi nhánh" })).toHaveText("Tất cả chi nhánh");
});

test("a user with one branch sees no switcher", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  const area = await switcherArea(page, info);
  await expect(area.getByRole("navigation")).toBeVisible();
  await expect(area.getByRole("combobox", { name: "Chi nhánh" })).toHaveCount(0);
  await expect(page.getByTestId("branch-switcher")).toHaveCount(0);
});

test("an edited branch cookie never selects a branch outside the user's list", async ({ page, baseURL, context }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  const host = new URL(centerUrl(baseURL, CENTER_A.label)).hostname;
  for (const value of [SEED.B.branches[0].id, "00000000-0000-4000-8000-00000000ffff", "rubbish"]) {
    await context.addCookies([{ name: BRANCH_COOKIE, value, domain: host, path: "/", secure: true, httpOnly: true, sameSite: "Lax" }]);
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff"));
    const area = await switcherArea(page, info);
    await expect(area.getByRole("combobox", { name: "Chi nhánh" })).toHaveText("Tất cả chi nhánh");
    if (isPhone(info)) await page.keyboard.press("Escape");
  }
});

// Issue #62 AC4: the cookie is a preference, never a grant. The branch manager of branch 1 holds a
// cookie naming branch 2, a branch of the same center they are not assigned to.
test("a branch cookie naming a same-center branch the user is not assigned to shows only their own branches", async ({ page, baseURL, context }, info) => {
  const A = SEED.A;
  const manager = seedUser(A, "branch_manager");
  expect(manager.branchIds).toEqual([BRANCH_1.id]);
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  const host = new URL(centerUrl(baseURL, CENTER_A.label)).hostname;
  await context.addCookies([{ name: BRANCH_COOKIE, value: BRANCH_2.id, domain: host, path: "/", secure: true, httpOnly: true, sameSite: "Lax" }]);

  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students"));
  await expect(page.getByRole("heading", { level: 1, name: "Học viên" })).toBeVisible();
  const list = isPhone(info) ? page.getByTestId("student-cards") : page.getByTestId("student-table");
  // Where each student is at the end of the seed (two moved by its branch transfers, #273).
  const now = studentsAfterMoves(A);
  const own = now.filter((x) => x.branchId === BRANCH_1.id).slice(0, 3);
  const other = now.filter((x) => x.branchId === BRANCH_2.id);
  expect(own.length).toBeGreaterThan(0);
  expect(other.length).toBeGreaterThan(0);
  for (const st of own) await expect(list.getByRole("link").filter({ hasText: st.fullName })).toHaveCount(1);
  for (const st of other) await expect(list.getByRole("link").filter({ hasText: st.fullName })).toHaveCount(0);
  // No switcher, and no branch 2 anywhere in the shell.
  await expect(page.getByTestId("branch-switcher")).toHaveCount(0);

  // The list and the shell never name branch 2.
  await expect(page.locator("body")).not.toContainText(BRANCH_2.name);

  // A page of a branch-2 student answers as if it did not exist: the not-found state (the page streams, so the status may be 200),
  // no name of the student, and no branch 2 anywhere in the shell.
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${other[0].id}`));
  await expect(page.getByRole("heading", { level: 1, name: "Không tìm thấy trang" })).toBeVisible();
  await expect(page.getByText(other[0].fullName)).toHaveCount(0);
  await expect(page.locator("body")).not.toContainText(BRANCH_2.name);
  await expect(page.getByTestId("branch-switcher")).toHaveCount(0);
});

test("sections with restricted data are refused for roles without access, and audited", async ({ page, baseURL }) => {
  const since = new Date(Date.now() - 1000);
  await signIn(page, baseURL, CENTER_A.label, "hr");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/tuition"));
  await expect(page.getByText("Bạn không có quyền xem trang này")).toBeVisible();
  const entries = await deniedEntriesOf(SEED.A, seedUser(SEED.A, "hr").id, since);
  expect(entries.map((e) => e.data?.permission)).toContain("tuition.read");

  // A section HR may open still works.
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/classes"));
  await expect(page.getByRole("heading", { level: 1, name: "Lớp học" })).toBeVisible();
  await expect(page.getByText("Bạn không có quyền xem trang này")).toHaveCount(0);
});
