import { expect, type Page } from "@playwright/test";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { centerUrl } from "./center-url";

// Portal sign-in helpers (issue #43). Phones come from the generated seed (`pnpm db:seed`,
// default seed): all fake 0100… numbers.

export const PORTAL_COOKIE = "__Host-iem_portal_session";

/**
 * Phones of seeded guardians who may sign in (linked to a lead or enrolled student), for one
 * center. Tests take different ones so they never share a per-phone send limit.
 */
export function eligibleGuardianPhones(center: "mau-a" | "mau-b"): string[] {
  const tenant = SEED_TENANTS[center === "mau-a" ? 0 : 1];
  const r = tenant.records;
  const active = new Set(r.students.filter((s) => s.status === "lead" || s.status === "enrolled").map((s) => s.id));
  const ok = new Set(r.studentGuardians.filter((l) => active.has(l.studentId)).map((l) => l.guardianId));
  return r.guardians.filter((g) => ok.has(g.id)).map((g) => g.phone);
}

/**
 * A phone for one test: `index` (0–4) picks the test and the Playwright project (phone or
 * desktop) the half, so parallel projects never share a number's send limit (3 per 15
 * minutes; a test and its one retry request at most 3 codes). The database tests use the
 * other center's guardians (tests/db/portal-flow.test.ts).
 */
export function guardianPhone(center: "mau-a" | "mau-b", index: number, project: string): string {
  const phones = eligibleGuardianPhones(center);
  const slot = index * 2 + (project === "phone" ? 0 : 1);
  if (slot >= phones.length) throw new Error(`not enough seeded guardians for slot ${slot}`);
  return phones[slot];
}

/** A random fake number that no seeded record has. */
export function unknownFakePhone(): string {
  return `0100${String(900_000 + Math.floor(Math.random() * 100_000)).padStart(6, "0")}`;
}

/** Step 1 on the portal sign-in page. */
export async function requestPortalCode(page: Page, phone: string) {
  await page.getByLabel("Số điện thoại").fill(phone);
  await page.getByRole("button", { name: "Nhận mã xác nhận" }).click();
  await expect(page.getByTestId("portal-code-sent")).toBeVisible();
}

/** Reads the newest code sent to `phone` from the dev outbox, in a second tab. */
export async function readCodeFromOutbox(page: Page, baseURL: string | undefined, center: string, phone: string): Promise<string> {
  const outbox = await page.context().newPage();
  try {
    let code: string | null = null;
    // The code is sent after the response (next/server after()): poll briefly.
    await expect(async () => {
      await outbox.goto(centerUrl(baseURL, center, "/dev/outbox"));
      const entry = outbox.locator(`[data-testid="outbox-entry"][data-phone="${phone}"]`).first();
      await expect(entry).toBeVisible({ timeout: 1000 });
      code = (await entry.getByTestId("outbox-code").textContent())!.trim();
    }).toPass({ timeout: 10_000 });
    return code!;
  } finally {
    await outbox.close();
  }
}

/** How many messages the dev outbox holds for `phone`. */
export async function outboxCount(page: Page, baseURL: string | undefined, center: string, phone: string): Promise<number> {
  const outbox = await page.context().newPage();
  try {
    await outbox.goto(centerUrl(baseURL, center, "/dev/outbox"));
    return await outbox.locator(`[data-testid="outbox-entry"][data-phone="${phone}"]`).count();
  } finally {
    await outbox.close();
  }
}

/** Step 2: types the code and submits. */
export async function submitPortalCode(page: Page, code: string) {
  await page.getByLabel("Mã xác nhận").fill(code);
  await page.getByRole("button", { name: "Đăng nhập", exact: true }).click();
}

/** Full sign-in through the page; ends on the portal home. */
export async function portalSignIn(page: Page, baseURL: string | undefined, center: string, phone: string) {
  await page.goto(centerUrl(baseURL, center, "/portal/sign-in"));
  await requestPortalCode(page, phone);
  const code = await readCodeFromOutbox(page, baseURL, center, phone);
  await submitPortalCode(page, code);
  // With FEATURE_PORTAL_CONSENT on, a parent whose child has no granted portal consent lands on
  // the consent screen first (#45).
  const home = centerUrl(baseURL, center, "/portal");
  await expect(page).toHaveURL(new RegExp(`^${home.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(/consent)?$`));
}

/**
 * With FEATURE_PORTAL_CONSENT on (#45), a seeded parent may be sent to the consent screen first:
 * agree to everything for every child so tests about other portal screens can go on. The
 * redirect happens while the page streams, so open the consent page itself: it sends a parent
 * with nothing to confirm on to the portal home.
 */
export async function grantPortalConsentIfAsked(page: Page) {
  const consent = new URL("/portal/consent", page.url()).toString();
  await page.goto(consent);
  const form = page.getByRole("button", { name: "Xác nhận" });
  const home = page.locator('[data-shell="portal"] nav a[aria-current="page"]');
  await expect(form.or(home).first()).toBeVisible();
  if (!(await form.isVisible())) return;
  for (const radio of await page.getByRole("radio", { name: "Đồng ý", exact: true }).all()) await radio.check();
  await form.click();
  await expect(page).not.toHaveURL(/\/portal\/consent$/);
}
