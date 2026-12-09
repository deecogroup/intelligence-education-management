import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { deleteSalesTargetsOf, holdFixtureLock, salesTargetAuditActions, SEED, seedUser, withTargetSettingLock } from "./db";
import { signIn } from "./sign-in";

// Monthly sales targets (issue #150) on the seeded fake center A, at 375 px and 1280 px.
// The seed has targets for 2026-12: branch 1's own (50.000.000 ₫, 10 enrolments) and the seeded salesperson's at
// branch 2 (30.000.000 ₫, 6). The stateful flow uses a month the seed leaves empty and runs once (desktop project):
// - AC1, AC2: the owner sets a salesperson's target and sees the branch total switch from the team total to the set
//   branch target and back.
// - AC3: a branch manager reads their branch and cannot edit (the setting is off by default).
// - AC4: sales see only "Chỉ tiêu của tôi"; HR and teachers get the refusal page and no menu entry.
const A = SEED.A;
const [A1, A2] = A.branches;
const SALES = seedUser(A, "sales");
const SEEDED = "2026-12";
const FREE = "2027-09";
const isDesktop = (info: TestInfo) => info.project.name === "desktop";
const FORBIDDEN = "Bạn không có quyền xem trang này";
const NAV = "Chỉ tiêu bán hàng";
const url = (baseURL: string | undefined, query = "") => centerUrl(baseURL, CENTER_A.label, `/staff/commission/targets${query}`);
const row = (page: Page, personId: string) => page.locator(`[data-testid="target-row"][data-person="${personId}"]`);

async function shot(page: Page, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${page.viewportSize()?.width}.png`, fullPage: true });
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

let releaseFixtures: (() => Promise<void>) | undefined;
test.beforeAll(async ({}, info) => {
  // FREE belongs to the desktop project (the phone project skips the stateful flow); --repeat-each copies take turns.
  if (!isDesktop(info)) return;
  test.setTimeout(300_000);
  releaseFixtures = await holdFixtureLock(150163);
});
test.afterAll(async ({}, info) => {
  if (!isDesktop(info)) return;
  try {
    await deleteSalesTargetsOf(A, FREE);
  } finally {
    await releaseFixtures?.();
  }
});

test("AC1-AC2: the owner sets a salesperson's target and the branch total switches between the team total and the branch target", async ({ page, baseURL }, info) => {
  test.skip(!isDesktop(info), "stateful flow: runs once (desktop project)");
  test.setTimeout(90_000);
  await deleteSalesTargetsOf(A, FREE);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL, `?month=${FREE}&branchId=${A2.id}`));
  await expect(page.getByRole("heading", { name: NAV, level: 1 })).toBeVisible();
  const person = row(page, SALES.id);
  await expect(person).toBeVisible();
  await expect(person.getByTestId("target-clear")).toHaveCount(0);

  // The salesperson's target: revenue and enrolments.
  await person.getByTestId("target-revenue-input").fill("20.000.000");
  await person.getByTestId("target-enrolment-input").fill("4");
  await person.getByTestId("target-save").click();
  await expect(page.getByText("Đã lưu chỉ tiêu.")).toBeVisible();
  await expect(person.getByTestId("target-clear")).toBeVisible();
  await expect(person.getByTestId("target-revenue-input")).toHaveValue("20.000.000");

  // No branch target yet: the total is the team's (shown as the hint) and the action sets the branch's own.
  const total = page.getByTestId("branch-total");
  await expect(total.getByTestId("target-note")).toContainText("Tổng nhân viên: 20.000.000");
  await expect(total.getByTestId("target-revenue-input")).toHaveValue("");
  await expect(total.getByTestId("target-revenue-input")).toHaveAttribute("placeholder", "20.000.000");
  await expect(total.getByRole("button", { name: "Đặt chỉ tiêu chi nhánh" })).toBeVisible();

  // A set branch target overrides it (AC2).
  await total.getByTestId("target-revenue-input").fill("50.000.000");
  await total.getByRole("button", { name: "Đặt chỉ tiêu chi nhánh" }).click();
  await expect(page.getByText("Đã lưu chỉ tiêu.")).toBeVisible();
  await expect(total.getByTestId("target-revenue-input")).toHaveValue("50.000.000");
  await expect(total.getByTestId("target-note")).toContainText("Tổng nhân viên: 20.000.000");
  await expect(total.getByRole("button", { name: "Dùng tổng nhân viên" })).toBeVisible();
  await shot(page, "sales-targets-owner");
  await noOverflow(page);

  // Clearing it returns to the team total.
  await total.getByRole("button", { name: "Dùng tổng nhân viên" }).click();
  await expect(page.getByText("Đã xóa chỉ tiêu.")).toBeVisible();
  await expect(total.getByTestId("target-revenue-input")).toHaveValue("");
  await expect(total.getByRole("button", { name: "Đặt chỉ tiêu chi nhánh" })).toBeVisible();

  // A figure that is not a whole number is refused on the screen; a person's target can be cleared.
  await person.getByTestId("target-revenue-input").fill("12,5");
  await expect(person.getByTestId("target-input-error")).toBeVisible();
  await expect(person.getByTestId("target-save")).toBeDisabled();
  await person.getByTestId("target-clear").click();
  await expect(page.getByText("Đã xóa chỉ tiêu.")).toBeVisible();
  await expect(person.getByTestId("target-clear")).toHaveCount(0);
  expect(await salesTargetAuditActions(A, A2.id, FREE)).toEqual(["sales_target.set", "sales_target.set", "sales_target.cleared", "sales_target.cleared"]);
});

test("AC3: a branch manager reads their branch's targets and cannot edit (setting off by default)", async ({ page, baseURL }) => {
  // Shared lock: waits while the edit-setting test has the setting on (sales-targets-access.spec.ts).
  await withTargetSettingLock("shared", async () => {
    await signIn(page, baseURL, CENTER_A.label, "branch_manager");
    await page.goto(url(baseURL, `?month=${SEEDED}`));
    await expect(page.getByRole("heading", { name: NAV, level: 1 })).toBeVisible();
    const total = page.getByTestId("branch-total");
    await expect(total).toContainText(/50\.000\.000/);
    await expect(total).toContainText(/10 ghi danh/);
    await expect(page.getByTestId("target-readonly-note")).toBeVisible();
    await expect(page.getByTestId("target-revenue-input")).toHaveCount(0);
    await expect(page.getByTestId("target-save")).toHaveCount(0);
    // Only their own branch is listed.
    await expect(page.getByTestId("targets-branch")).toHaveCount(1);
    await expect(page.getByTestId("targets-branch")).toHaveAttribute("data-branch", A1.id);
    await shot(page, "sales-targets-manager");
    await noOverflow(page);
  });
});

test("AC4: the salesperson sees 'Chỉ tiêu của tôi' with their own target only", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await page.goto(url(baseURL, `?month=${SEEDED}`));
  await expect(page.getByRole("heading", { name: "Chỉ tiêu của tôi", level: 1 })).toBeVisible();
  await expect(page.getByTestId("target-row")).toHaveCount(1);
  await expect(row(page, SALES.id)).toContainText(/30\.000\.000/);
  await expect(row(page, SALES.id)).toContainText(/6 ghi danh/);
  await expect(page.getByTestId("branch-total")).toHaveCount(0);
  await expect(page.getByTestId("target-revenue-input")).toHaveCount(0);
  await expect(page.getByTestId("target-readonly-note")).toHaveCount(0);
  await shot(page, "sales-targets-sales");
  // The branch of another branch's filter is refused, not shown.
  await page.goto(url(baseURL, `?month=${SEEDED}&branchId=${A1.id}`));
  await expect(page.getByText(FORBIDDEN)).toBeVisible();
});

test("the accountant reads every branch's targets, read-only", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "accountant");
  await page.goto(url(baseURL, `?month=${SEEDED}`));
  await expect(page.getByTestId("targets-branch")).toHaveCount(2);
  await expect(page.getByTestId("target-revenue-input")).toHaveCount(0);
  await expect(page.getByTestId("target-save")).toHaveCount(0);
  await noOverflow(page);
});

for (const role of ["hr", "teacher"]) {
  test(`AC4: ${role} gets the refusal page and no menu entry`, async ({ page, baseURL }) => {
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(url(baseURL, `?month=${SEEDED}`));
    await expect(page.getByText(FORBIDDEN)).toBeVisible();
    await expect(page.getByTestId("targets-branch")).toHaveCount(0);
    await expect(page.getByRole("link", { name: NAV })).toHaveCount(0);
  });
}

test("the menu shows the entry to the owner and the salesperson", async ({ page, baseURL }, info) => {
  test.skip(!isDesktop(info), "the phone menu is a drawer: the desktop project checks the entry");
  for (const role of ["owner", "sales"]) {
    await signIn(page, baseURL, CENTER_A.label, role);
    await expect(page.getByRole("link", { name: NAV })).toBeVisible();
    await page.context().clearCookies();
  }
});
