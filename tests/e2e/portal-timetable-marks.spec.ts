import { mkdirSync } from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  deletePortalFamilyFixture,
  deleteScheduleMarksFixture,
  insertPortalFamilyFixture,
  insertScheduleMarksFixture,
  SEED,
  type PortalFamilyFixture,
  type ScheduleMarksFixture,
} from "./db";
import { grantPortalConsentIfAsked, portalSignIn, unknownFakePhone } from "./portal";
import { randomTestIp } from "./sign-in";

// Issue #139 AC4: the portal timetable marks the sessions that differ from the plan (moved, added,
// make-up replacement, room, substitute); a cancelled session keeps its badge. FEATURE_SCHEDULE_MESSAGES=on
// (playwright.config.ts). Dates are the center's local days from the fixture (tomorrow onward).

const TZ = "Asia/Ho_Chi_Minh";
const B1 = SEED.A.branches[0].id;
const COURSE = SEED.A.records.courses.find((c) => c.branchIds.includes(B1))!;

const isDesktop = (info: TestInfo) => info.project.name === "desktop";

/** Optional screenshots for the PR (SHOTS_DIR=/tmp/shots/139): the sessions list without the sticky header. */
async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.addStyleTag({ content: "header, nav, [data-sonner-toaster], [role=status] { visibility: hidden !important; }" });
  await page.locator("main").first().screenshot({ path: `${dir}/${name}-${isDesktop(info) ? 1280 : 375}.png` });
}

const local = (d: Date, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone: TZ, ...o }).format(d);

let fixture: PortalFamilyFixture | undefined;
let marks: ScheduleMarksFixture | undefined;

test.beforeEach(async ({ page }, info) => {
  await page.setExtraHTTPHeaders({ "x-forwarded-for": randomTestIp() });
  const tag = `PM${isDesktop(info) ? "D" : "P"}${Date.now() % 1_000_000}${Math.floor(Math.random() * 100)}`;
  fixture = await insertPortalFamilyFixture(SEED.A, {
    tag,
    branchId: B1,
    courseId: COURSE.id,
    teacherDisplayName: `Cô Lan ${tag}`,
    phones: [unknownFakePhone(), unknownFakePhone(), unknownFakePhone()],
  });
  marks = await insertScheduleMarksFixture(SEED.A, fixture, { tag, branchId: B1 });
});

test.afterEach(async () => {
  await deletePortalFamilyFixture(SEED.A, fixture);
  await deleteScheduleMarksFixture(SEED.A, marks);
  fixture = undefined;
  marks = undefined;
});

test("the timetable marks moved, cancelled, added, replacement, room and substitute sessions", async ({ page, baseURL }, info) => {
  const f = fixture!;
  const m = marks!;
  await portalSignIn(page, baseURL, CENTER_A.label, f.guardianPhone);
  await grantPortalConsentIfAsked(page);
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/portal/schedule?child=${f.children[0].id}`));

  const items = page.getByTestId("portal-session");
  await expect(items).toHaveCount(10);
  const at = (i: number) => items.nth(i);

  // Moved: "Dời từ HH:mm dd/MM/yyyy" with the planned start in the center's time zone; no separate "Đổi lịch" badge.
  const date = local(m.moved.originalStartsAt, { day: "2-digit", month: "2-digit", year: "numeric" });
  const time = local(m.moved.originalStartsAt, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  await expect(at(m.moved.index).getByRole("list", { name: "Thay đổi so với lịch ban đầu" })).toContainText(`Dời từ ${time} ${date}`);
  await expect(at(m.moved.index)).toContainText("20:00–21:30");
  await expect(at(m.moved.index).getByText("Đổi lịch", { exact: true })).toHaveCount(0);

  // Cancelled: its badge, no change mark (the plan time is unchanged).
  await expect(at(m.cancelled)).toHaveAttribute("data-cancelled", "true");
  await expect(at(m.cancelled).getByText("Đã hủy")).toBeVisible();
  await expect(at(m.cancelled).getByTestId("portal-session-changes")).toHaveCount(0);

  await expect(at(m.added).getByTestId("portal-session-changes")).toHaveText("Buổi học thêm");
  await expect(at(m.replacement).getByTestId("portal-session-changes")).toHaveText("Buổi học thêm vào cuối lịch");
  await expect(at(m.roomChanged).getByTestId("portal-session-changes")).toHaveText("Đổi phòng");
  await expect(at(m.roomChanged).getByText("Đổi lịch", { exact: true })).toBeVisible();
  await expect(at(m.substitute).getByTestId("portal-session-changes")).toHaveText("Giáo viên dạy thay");
  // An unchanged session carries no marks.
  await expect(at(6).getByTestId("portal-session-changes")).toHaveCount(0);
  await expect(page.getByTestId("portal-session-changes")).toHaveCount(5);

  // 375 and 1280 px: no sideways scroll.
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(page.viewportSize()!.width);
  await page.locator("section[aria-labelledby=portal-sessions]").scrollIntoViewIfNeeded();
  await shot(page, info, "portal-timetable-marks");
});
