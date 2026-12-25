import { mkdirSync } from "node:fs";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { deleteLeadAssignmentFixtures, insertLeadFixture, SEED } from "./db";
import { signIn } from "./sign-in";

// Issue #626: native select boxes (one shared class, src/components/ui/native-select.ts) are at least
// 44 px high on a touch screen (pointer: coarse) at every width, and keep their desktop height with a
// mouse. Checked on the leads filters (a filter bar), the move-lead dialog and the new-lead form, with
// no sideways scroll. A touch device is emulated with hasTouch + isMobile (Chromium). Set SHOTS_DIR to
// save screenshots for the PR.
const A = SEED.A;
const leadName = `Bé Chọn Hộp ${Date.now() % 1000000} (Mẫu)`;

test.beforeAll(async () => {
  await insertLeadFixture(A, { name: leadName, branchId: A.branches[0].id, assignee: null });
});
test.afterAll(async () => {
  await deleteLeadAssignmentFixtures(A, { studentNames: [leadName], userIds: [] });
});

async function open(browser: Browser, baseURL: string | undefined, width: number, touch: boolean) {
  const context = await browser.newContext({ viewport: { width, height: 900 }, hasTouch: touch, isMobile: touch, deviceScaleFactor: 1 });
  const page = await context.newPage();
  await signIn(page, baseURL, CENTER_A.label, "owner");
  return { page, context };
}

async function selectHeights(page: Page, scope = "main") {
  return page.locator(`${scope} select:visible`).evaluateAll((els) => els.map((e) => ({ id: e.id || e.getAttribute("name"), h: e.getBoundingClientRect().height })));
}

async function noSidewaysScroll(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

async function shot(page: Page, name: string, width: number, touch: boolean) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${width}${touch ? "-touch" : ""}.png` });
}

for (const [width, touch] of [[375, true], [768, true], [1280, true], [768, false], [1280, false]] as const) {
  test(`native selects at ${width} px with ${touch ? "touch" : "a mouse"}`, async ({ browser, baseURL }, info) => {
    test.skip(info.project.name !== "desktop", "sets its own viewports");
    const { page, context } = await open(browser, baseURL, width, touch);
    try {
      const check = async (heights: { id: string | null; h: number }[], where: string) => {
        expect(heights.length, `${where}: has select boxes`).toBeGreaterThan(0);
        for (const s of heights) {
          if (touch) expect(s.h, `${where} ${width}px touch: ${s.id}`).toBeGreaterThanOrEqual(43.5);
          else if (width >= 768) expect(s.h, `${where} ${width}px mouse: ${s.id}`).toBeLessThanOrEqual(40.5);
        }
      };

      await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/leads?view=list"));
      await expect(page.getByTestId("lead-filters").getByLabel("Người phụ trách")).toBeVisible();
      await check(await selectHeights(page), "leads filters");
      await noSidewaysScroll(page);
      await shot(page, "leads-filters", width, touch);

      await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/leads"));
      if (width < 768) await page.getByTestId("lead-tab-enquiry").click();
      const card = page.getByTestId("lead-card").filter({ hasText: leadName });
      await expect(card).toHaveCount(1);
      await card.getByTestId("move-lead").click();
      const dialog = page.getByTestId("move-lead-dialog");
      await expect(dialog).toBeVisible();
      await check(await selectHeights(page, '[role="dialog"]'), "move-lead dialog");
      await noSidewaysScroll(page);
      await shot(page, "move-lead-dialog", width, touch);
      await page.keyboard.press("Escape");

      await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/leads/new"));
      await expect(page.getByLabel("Mục tiêu học")).toBeVisible();
      await check(await selectHeights(page), "new-lead form");
      await noSidewaysScroll(page);
      await shot(page, "new-lead-form", width, touch);
    } finally {
      await context.close();
    }
  });
}
