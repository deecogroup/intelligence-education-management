import { expect, test } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import { deletePortalFamilyFixture, insertPortalFamilyFixture, SEED, type PortalFamilyFixture } from "./db";
import { unknownFakePhone, readCodeFromOutbox, requestPortalCode, submitPortalCode } from "./portal";
import { randomTestIp } from "./sign-in";

// Issue #46 AC4, at 375 px on the seeded fake center A: a parent with a fresh fake phone signs in
// to the portal with the code from the fake outbox, confirms consent (FEATURE_PORTAL_CONSENT=on),
// and lands on the child's next sessions. One test; each step is covered in detail by
// portal-sign-in, portal-consent and portal-timetable specs. The family and its class are made by the
// database helper (the portal fixture) and removed afterwards.
const B1 = SEED.A.branches[0].id;
const COURSE = SEED.A.records.courses.find((c) => c.branchIds.includes(B1))!;

let fixture: PortalFamilyFixture | undefined;
test.afterEach(async () => {
  await deletePortalFamilyFixture(SEED.A, fixture);
  fixture = undefined;
});

test("a parent signs in with a phone and the outbox code, confirms consent and sees the child's next sessions", async ({ page, baseURL }, info) => {
  test.skip(info.project.name !== "phone", "AC4 is checked at 375 px (issue #46)");
  await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
  const tag = `W2P${Date.now() % 1_000_000}${Math.floor(Math.random() * 100)}`;
  const f = (fixture = await insertPortalFamilyFixture(SEED.A, {
    tag,
    branchId: B1,
    courseId: COURSE.id,
    teacherDisplayName: `Cô Lan ${tag}`,
    phones: [unknownFakePhone(), unknownFakePhone(), unknownFakePhone()],
  }));
  const [child] = f.children;
  expect(page.viewportSize()!.width).toBe(375);

  await page.goto(centerUrl(baseURL, CENTER_A.label, "/portal/sign-in"));
  await requestPortalCode(page, f.guardianPhone);
  await submitPortalCode(page, await readCodeFromOutbox(page, baseURL, CENTER_A.label, f.guardianPhone));

  // No consent yet: the consent step comes before any child data.
  await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/portal/consent"));
  await expect(page.getByRole("heading", { level: 1, name: "Xác nhận đồng ý" })).toBeVisible();
  await expect(page.getByTestId("consent-child")).toHaveCount(2);
  for (const radio of await page.getByRole("radio", { name: "Đồng ý", exact: true }).all()) await radio.check();
  await page.getByRole("button", { name: "Xác nhận" }).click();
  await expect(page).not.toHaveURL(/\/portal\/consent$/);

  // Landing: the home page names the child's next session; the timetable (nav link) lists the next ones.
  await expect(page.getByTestId("portal-home-title")).toHaveText("Trang chủ");
  await expect(page.getByTestId("home-card-next")).toContainText(f.className);
  await page.locator('[data-shell="portal"] nav').getByRole("link", { name: "Lịch học" }).click();
  // The child's timetable: the class and the next sessions (the second is cancelled), no money, no other family.
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Lịch học");
  await expect(page.getByRole("combobox", { name: "Đang xem lịch học của" })).toHaveText(child.fullName);
  await expect(page.getByTestId("portal-class")).toContainText(f.className);
  await expect(page.getByTestId("portal-session")).toHaveCount(10);
  await expect(page.getByTestId("portal-session").nth(f.cancelledIndex)).toHaveAttribute("data-cancelled", "true");
  await expect(page.locator("main")).not.toContainText(f.classmate.fullName);
  await expect(page.locator("main")).not.toContainText("₫");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});
