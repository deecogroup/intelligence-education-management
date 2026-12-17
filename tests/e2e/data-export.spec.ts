import { expect, test, type Page } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { auditMarker, deniedEntriesTagged, SEED, seedUser } from "./db";
import { signIn, signInTagged } from "./sign-in";

// Settings → Data export (issue #181) on the seeded fake center A, at 375 px and 1280 px: the owner sees what
// the export holds, the request button and the list of past exports (the seed has one failed export, with its
// reason); the accountant is refused (403 page, permission.denied audited) and has no menu entry. The request
// itself is not clicked here: the worker is not part of this run, so an export would stay queued and block
// the center (the job, the audit entries and the in-progress rule are covered by tests/db/data-export-job.test.ts).
test.use({ deviceScaleFactor: 2 });
const A = SEED.A;
const FORBIDDEN = "Bạn không có quyền xem trang này";
const SHOTS = process.env.SHOTS_DIR;
const url = (baseURL: string | undefined) => centerUrl(baseURL, CENTER_A.label, "/staff/settings/data-export");
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

test("the owner sees what the export holds, the request button and the past exports", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  await expect(page.getByRole("heading", { level: 1, name: "Xuất dữ liệu" })).toBeVisible();
  await expect(page.getByText("Tệp tải về gồm những gì")).toBeVisible();
  await expect(page.getByText(/trong 24 giờ/)).toBeVisible();
  await expect(page.getByTestId("data-export-request")).toBeEnabled();

  // The seed's one export failed: it is listed with its status and the reason, and offers no download.
  const failed = info.project.name === "phone" ? page.getByTestId("data-export-card") : page.getByTestId("data-export-row");
  await expect(failed.first()).toHaveAttribute("data-status", "failed");
  await expect(failed.first().getByText("Không thành công")).toBeVisible();
  await expect(page.getByTestId("data-export-download")).toHaveCount(0);

  expect(await noOverflow(page)).toBe(true);
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/data-export-owner-${page.viewportSize()!.width}.png`, fullPage: true });
});

test("the settings menu lists Data export for the owner", async ({ page, baseURL }, info) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL));
  if (info.project.name === "phone") {
    await page.getByRole("button", { name: "Mở menu" }).click();
    await expect(page.getByRole("dialog").getByRole("link", { name: "Xuất dữ liệu" })).toHaveAttribute("href", /\/staff\/settings\/data-export$/);
  } else {
    await expect(page.getByTestId("staff-sidebar").getByRole("link", { name: "Xuất dữ liệu" })).toHaveAttribute("href", /\/staff\/settings\/data-export$/);
  }
});

test("an accountant is refused, sees no export and no menu entry, and the refusal is audited", async ({ browser, baseURL }, info) => {
  const agent = auditMarker();
  const { page, context } = await signInTagged(browser, baseURL, CENTER_A.label, "accountant", agent, info.project.use.viewport ?? null);
  await page.goto(url(baseURL));
  await expect(page.getByText(FORBIDDEN)).toBeVisible();
  await expect(page.getByTestId("data-export-request")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Xuất dữ liệu" })).toHaveCount(0);
  const denied = await deniedEntriesTagged(A, seedUser(A, "accountant").id, agent);
  expect(denied).toHaveLength(1);
  expect(denied[0]).toMatchObject({ data: { permission: "data_export.read", role: "accountant" } });
  expect(await noOverflow(page)).toBe(true);
  await context.close();
});
