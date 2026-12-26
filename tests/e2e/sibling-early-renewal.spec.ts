import { mkdirSync } from "node:fs";
import { expect, test, type Browser, type Page, type TestInfo } from "@playwright/test";
import { formatDate, todayIn } from "../../src/lib/format/date";
import { CENTER_A, centerUrl } from "./center-url";
import {
  addEnrolmentTo,
  addSharedGuardian,
  deleteBareStudent,
  deleteCoursesNamed,
  deletePromotionsNamed,
  deleteScheduleFixture,
  detachPromotionCourses,
  discountConditionsOf,
  expirePromotion,
  insertBareStudent,
  insertPricedCourse,
  insertPromotionFixture,
  insertScheduleFixture,
  promotionKindOf,
  promotionUse,
  removeEnrolmentsWithRenewals,
  removeSharedGuardian,
  SEED,
  setPromotionsCombinable,
  seedUser,
  type ScheduleFixture,
} from "./db";
import { uniqueFakePhone } from "./fake-phone";
import { signIn } from "./sign-in";
import { contentLoaded } from "./loaded";

// Issue #112: sibling and early-renewal discounts (defaults rows 335-341), at 375 px and 1280 px.
// Every promotion and course here is made per run with the project's own tag, and the promotions are
// scoped to that run's own course, so the automatic selection never changes another spec's price.
// Promotions that were used are ended (a used one cannot be deleted: money rows), the rest deleted.
const A = SEED.A;
const TZ = "Asia/Ho_Chi_Minh";
const TODAY = todayIn(TZ);
const shiftDay = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const SALES = seedUser(A, "sales");
const HOME = SALES.branchIds[0];
const OTHER = A.branches.map((b) => b.id).find((b) => !SALES.branchIds.includes(b))!;
const HOME_COURSE = A.records.courses.find((c) => c.branchIds.includes(HOME) && c.feeVnd > 0)!;
const OTHER_COURSE = A.records.courses.find((c) => c.branchIds.includes(OTHER) && c.feeVnd > 0)!;
const FEE = 3_000_000;
const pct = (bp: number) => Math.floor((FEE * bp) / 10000 + 0.5);
const digits = (s: string) => Number(s.replace(/\D/g, ""));
const isPhone = (info: TestInfo) => info.project.name === "phone";
const FORBIDDEN = "Bạn không có quyền xem trang này";

async function shot(page: Page, info: TestInfo, name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: `${dir}/${name}-${isPhone(info) ? 375 : 1280}.png`, fullPage: true });
}
async function noOverflow(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
}

/** Everything a test made, undone in a safe order after it. */
type Run = {
  tag: string;
  courseName: string;
  courseId: string;
  promotionIds: string[];
  promotionNames: string[];
  fixtures: ScheduleFixture[];
  bareStudents: string[];
  guardians: string[];
};
let run: Run | undefined;

async function startRun(info: TestInfo): Promise<Run> {
  const tag = `${info.project.name}${Date.now().toString(36)}${Math.floor(Math.random() * 1000)}`;
  const courseName = `Khóa Ưu Đãi ${tag} (Mẫu)`;
  const courseId = await insertPricedCourse(A, { name: courseName, branchId: HOME, feeVnd: FEE });
  run = { tag, courseName, courseId, promotionIds: [], promotionNames: [], fixtures: [], bareStudents: [], guardians: [] };
  return run;
}
test.afterEach(async () => {
  const r = run;
  run = undefined;
  if (!r) return;
  // The renewal sync may have opened a renewal for a course ending soon; it points at the new enrolment.
  // The run's enrolments go in one transaction with their renewal rows, under the renewal sync lock (#588).
  await removeEnrolmentsWithRenewals(A, { courseId: r.courseId, studentIds: [...r.fixtures.map((f) => f.studentId), ...r.bareStudents] });
  for (const id of r.promotionIds) await expirePromotion(A, id).catch(() => undefined);
  await deletePromotionsNamed(A, r.promotionNames);
  await detachPromotionCourses(A, r.courseId);
  await deleteCoursesNamed(A, [r.courseName]);
  for (const g of r.guardians) await removeSharedGuardian(A, g);
  for (const s of r.bareStudents) await deleteBareStudent(A, s);
  for (const f of r.fixtures) await deleteScheduleFixture(A, f);
});

async function promo(r: Run, label: string, o: { kind: "sibling" | "early_renewal"; percentBp: number; combinable?: boolean; window?: number }) {
  const name = `${label} ${r.tag} (mẫu)`;
  const id = await insertPromotionFixture(A, {
    name,
    status: "active",
    branchIds: [HOME],
    validFrom: "2026-01-01",
    percentBp: o.percentBp,
    combinable: o.combinable ?? true,
    kind: o.kind,
    renewalWindowDays: o.window,
    courseIds: [r.courseId],
  });
  r.promotionIds.push(id);
  r.promotionNames.push(name);
  return { id, name };
}
/** The elder child (active enrolment since January, at `branchId`) and a younger one without enrolment at the sales user's branch, sharing a parent. */
async function family(r: Run, elderBranch: string) {
  const course = elderBranch === HOME ? HOME_COURSE : OTHER_COURSE;
  const elderName = `Anh Chị Mẫu ${r.tag}`;
  const elder = await insertScheduleFixture(A, { code: `E112-${r.tag}`.slice(0, 40), fullName: elderName, branchId: elderBranch, courseId: course.id, startDate: "2026-01-05", priceVnd: course.feeVnd });
  r.fixtures.push(elder);
  const youngerName = `Em Mẫu ${r.tag}`;
  const younger = await insertBareStudent(A, { code: `Y112-${r.tag}`.slice(0, 40), fullName: youngerName, branchId: HOME });
  r.bareStudents.push(younger);
  r.guardians.push(await addSharedGuardian(A, [elder.studentId, younger], { fullName: "Phụ Huynh Ưu Đãi (Mẫu)", phone: uniqueFakePhone() }));
  return { elder, elderName, younger, youngerName };
}
/** A student at the sales user's branch whose current course (another one) ends `inDays` from today. */
async function renewing(r: Run, label: string, inDays: number) {
  const f = await insertScheduleFixture(A, {
    code: `R112-${label}-${r.tag}`.slice(0, 40),
    fullName: `Học Viên Gia Hạn ${label} ${r.tag}`,
    branchId: HOME,
    courseId: HOME_COURSE.id,
    startDate: shiftDay(TODAY, -60),
    endDate: shiftDay(TODAY, inDays),
    priceVnd: HOME_COURSE.feeVnd,
  });
  r.fixtures.push(f);
  return { ...f, endsOn: shiftDay(TODAY, inDays) };
}

async function openEnrol(page: Page, baseURL: string | undefined, studentId: string, r: Run) {
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${studentId}/enrol`));
  await page.getByLabel("Khóa học").selectOption(r.courseId);
}
const offer = (page: Page, name: string) => page.getByTestId("enrol-promotion").filter({ hasText: name });
const finalPrice = async (page: Page) => digits(await page.getByTestId("enrol-final-amount").innerText());

test("AC1, AC5: the owner creates and activates a sibling and an early-renewal promotion; kind and window lock after activation", async ({ page, baseURL }, info) => {
  const r = await startRun(info);
  const sibName = `Anh chị em ${r.tag} (mẫu)`;
  const earlyName = `Gia hạn sớm ${r.tag} (mẫu)`;
  r.promotionNames.push(sibName, earlyName);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/promotions"));
  const branchName = A.branches.find((b) => b.id === HOME)!.name;
  const dialog = page.getByTestId("promotion-dialog");

  async function fillCommon(name: string, kind: string) {
    await page.getByTestId("promotion-add").click();
    await expect(dialog).toBeVisible();
    await dialog.getByTestId("promotion-name-input").fill(name);
    await dialog.getByTestId("promotion-kind").selectOption(kind);
    await dialog.getByTestId("promotion-percent").fill("10");
    await dialog.getByTestId("promotion-all-courses").uncheck();
    await dialog.getByTestId("promotion-courses").getByLabel(r.courseName).check();
    await dialog.getByTestId("promotion-branches").getByLabel(branchName).check();
  }

  // Sibling: no window field; saved active at once.
  await fillCommon(sibName, "sibling");
  await expect(dialog.getByTestId("promotion-window-days")).toHaveCount(0);
  await expect(dialog.getByTestId("promotion-kind-hint")).toContainText("anh/chị/em");
  await dialog.getByTestId("promotion-save-active").click();
  await expect(dialog).toBeHidden();
  const sibRow = page.getByTestId("promotion-row").filter({ hasText: sibName });
  await expect(sibRow.getByTestId("promotion-state")).toHaveText("Đang áp dụng");
  await expect(sibRow).toContainText("Ưu đãi anh chị em");
  expect(await promotionKindOf(A, sibName)).toMatchObject({ kind: "sibling", renewal_window_days: null, status: "active" });

  // Early renewal: the window is required (1-365), then saved as a draft, changed while a draft, activated.
  await fillCommon(earlyName, "early_renewal");
  await expect(dialog.getByTestId("promotion-window-days")).toBeVisible();
  await shot(page, info, "promotion-form-early-renewal");
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth), "no sideways scroll inside the dialog").toBeLessThanOrEqual(0);
  await dialog.getByTestId("promotion-save-draft").click();
  await expect(dialog.getByTestId("error-renewalWindowDays")).toBeVisible();
  await dialog.getByTestId("promotion-window-days").fill("400");
  await dialog.getByTestId("promotion-save-draft").click();
  await expect(dialog.getByTestId("error-renewalWindowDays")).toBeVisible();
  await dialog.getByTestId("promotion-window-days").fill("14");
  await dialog.getByTestId("promotion-save-draft").click();
  await expect(dialog).toBeHidden();
  const earlyRow = page.getByTestId("promotion-row").filter({ hasText: earlyName });
  await expect(earlyRow.getByTestId("promotion-state")).toHaveText("Bản nháp");
  await expect(earlyRow).toContainText("Ưu đãi gia hạn sớm");
  await expect(earlyRow.getByTestId("promotion-kind-label")).toContainText("14 ngày");
  expect(await promotionKindOf(A, earlyName)).toMatchObject({ kind: "early_renewal", renewal_window_days: 14, status: "draft" });

  // A draft's window can change.
  await earlyRow.getByTestId("promotion-edit").click();
  await expect(dialog.getByTestId("promotion-kind")).toBeEnabled();
  await dialog.getByTestId("promotion-window-days").fill("21");
  await dialog.getByTestId("promotion-save").click();
  await expect(dialog).toBeHidden();
  expect(await promotionKindOf(A, earlyName)).toMatchObject({ renewal_window_days: 21 });
  // The list shows the window once the page has refreshed (its version is then current for activation).
  await expect(earlyRow.getByTestId("promotion-kind-label")).toContainText("21 ngày");

  await earlyRow.getByTestId("promotion-activate").click();
  await page.getByTestId("promotion-act-confirm").click();
  await expect(earlyRow.getByTestId("promotion-state")).toHaveText("Đang áp dụng");

  // Active: kind and window are locked, with the reason.
  await earlyRow.getByTestId("promotion-edit").click();
  await expect(dialog.getByTestId("promotion-kind")).toBeDisabled();
  await expect(dialog.getByTestId("promotion-window-days")).toBeDisabled();
  await expect(dialog.getByTestId("promotion-kind-hint")).toContainText("bản nháp");
  await noOverflow(page);
});

test("AC1, AC3, AC5: sales enrolling the second child sees the sibling discount ticked with its reason; can untick; saving stores the condition", async ({ page, baseURL }, info) => {
  const r = await startRun(info);
  const f = await family(r, HOME);
  const sib = await promo(r, "Anh chị em", { kind: "sibling", percentBp: 1000 });
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await openEnrol(page, baseURL, f.younger, r);

  const o = offer(page, sib.name);
  await expect(o).toBeVisible();
  await expect(o.getByRole("checkbox")).toBeChecked();
  await expect(o.getByTestId("enrol-promotion-auto")).toHaveText("Tự động");
  await expect(o.getByTestId("enrol-promotion-condition")).toHaveText(`Anh/chị/em: ${f.elderName}`);
  expect(await finalPrice(page)).toBe(FEE - pct(1000));
  await noOverflow(page);
  await shot(page, info, "enrol-sibling-auto");

  // Staff may untick it; ticking it again restores it.
  await o.getByRole("checkbox").uncheck();
  expect(await finalPrice(page)).toBe(FEE);
  await o.getByRole("checkbox").check();
  expect(await finalPrice(page)).toBe(FEE - pct(1000));

  await page.getByRole("button", { name: "Lưu ghi danh" }).click();
  await expect(page.getByRole("heading", { level: 1, name: f.youngerName })).toBeVisible();
  const use = await promotionUse(A, sib.id);
  expect(use.timesUsed).toBe(1);
  expect(use.lines[0]).toMatchObject({ amountVnd: pct(1000), agreedPriceVnd: FEE - pct(1000) });
  const lines = await discountConditionsOf(A, use.lines[0].enrolmentId);
  expect(lines).toHaveLength(1);
  expect(lines[0]).toMatchObject({ condition_enrolment_id: f.elder.enrolmentId, pay_by: null });

  // The enrolment page tells staff why.
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${f.younger}/enrolments/${use.lines[0].enrolmentId}`));
  await expect(page.getByTestId("enrolment-discount").filter({ hasText: sib.name })).toBeVisible();
  await expect(page.getByTestId("enrolment-discount-reason")).toHaveText(`Anh/chị/em: ${f.elderName}`);
  await expect(page.getByTestId("enrolment-discount-late")).toHaveCount(0);
  await noOverflow(page);
  await shot(page, info, "enrolment-discount-reason");

  // The family's first child pays full: the discount is listed but not offered.
  await openEnrol(page, baseURL, f.elder.studentId, r);
  const first = offer(page, sib.name);
  await expect(first).toBeVisible();
  await expect(first.getByRole("checkbox")).not.toBeChecked();
  await expect(first.getByRole("checkbox")).toBeDisabled();
  await expect(first.getByTestId("enrol-promotion-reason")).toHaveText("Học viên chưa đủ điều kiện nhận ưu đãi này.");
  expect(await finalPrice(page)).toBe(FEE);
});

test("AC1: the sibling who enrolled first pays full price even though the course starts later; the other one gets the discount", async ({ page, baseURL }, info) => {
  const r = await startRun(info);
  // X enrolled first (May 1) for a course starting in September; Y enrolled later (May 10) for one starting in June.
  const xName = `Em Đăng Ký Trước ${r.tag}`;
  const yName = `Em Đăng Ký Sau ${r.tag}`;
  const x = await insertBareStudent(A, { code: `X629-${r.tag}`.slice(0, 40), fullName: xName, branchId: HOME });
  r.bareStudents.push(x);
  const y = await insertBareStudent(A, { code: `Y629-${r.tag}`.slice(0, 40), fullName: yName, branchId: HOME });
  r.bareStudents.push(y);
  r.guardians.push(await addSharedGuardian(A, [x, y], { fullName: "Phụ Huynh Ưu Đãi (Mẫu)", phone: uniqueFakePhone() }));
  await addEnrolmentTo(A, { studentId: x, branchId: HOME, courseId: HOME_COURSE.id, startDate: "2026-09-01", createdAt: "2026-05-01T03:00:00Z" });
  await addEnrolmentTo(A, { studentId: y, branchId: HOME, courseId: HOME_COURSE.id, startDate: "2026-06-01", createdAt: "2026-05-10T03:00:00Z" });
  const sib = await promo(r, "Anh chị em", { kind: "sibling", percentBp: 1000 });
  await signIn(page, baseURL, CENTER_A.label, "sales");

  await openEnrol(page, baseURL, x, r);
  const forX = offer(page, sib.name);
  await expect(forX).toBeVisible();
  await expect(forX.getByRole("checkbox")).not.toBeChecked();
  await expect(forX.getByRole("checkbox")).toBeDisabled();
  expect(await finalPrice(page)).toBe(FEE);
  await noOverflow(page);

  await openEnrol(page, baseURL, y, r);
  const forY = offer(page, sib.name);
  await expect(forY.getByRole("checkbox")).toBeChecked();
  expect(await finalPrice(page)).toBe(FEE - pct(1000));
  await noOverflow(page);
});

test("AC1: the first child pays full; an elder at another branch hides the name from sales but not from the owner", async ({ page, browser, baseURL }, info) => {
  const r = await startRun(info);
  const f = await family(r, OTHER);
  const sib = await promo(r, "Anh chị em", { kind: "sibling", percentBp: 1000 });
  await signIn(page, baseURL, CENTER_A.label, "sales");

  await openEnrol(page, baseURL, f.younger, r);
  const o = offer(page, sib.name);
  await expect(o.getByRole("checkbox")).toBeChecked();
  await expect(o.getByTestId("enrol-promotion-condition")).toHaveText("Có anh/chị/em đang học ở chi nhánh khác");
  await expect(page.getByText(f.elderName)).toHaveCount(0);
  expect(await finalPrice(page)).toBe(FEE - pct(1000));

  const owner = await newRoleContext(browser, info);
  await signIn(owner.page, baseURL, CENTER_A.label, "owner");
  await openEnrol(owner.page, baseURL, f.younger, r);
  await expect(offer(owner.page, sib.name).getByTestId("enrol-promotion-condition")).toHaveText(`Anh/chị/em: ${f.elderName}`);
  await owner.context.close();
});

test("AC2, AC3: a student whose course ends within the window sees early renewal with the pay-by date; outside the window it is not applied", async ({ page, baseURL }, info) => {
  const r = await startRun(info);
  const early = await promo(r, "Gia hạn sớm", { kind: "early_renewal", percentBp: 1500, window: 14 });
  const inside = await renewing(r, "trong", 5);
  const outside = await renewing(r, "ngoai", 40);
  await signIn(page, baseURL, CENTER_A.label, "sales");

  await openEnrol(page, baseURL, outside.studentId, r);
  const o2 = offer(page, early.name);
  await expect(o2).toBeVisible();
  await expect(o2.getByRole("checkbox")).not.toBeChecked();
  await expect(o2.getByRole("checkbox")).toBeDisabled();
  await expect(o2.getByTestId("enrol-promotion-condition")).toHaveText(`Khóa hiện tại kết thúc ${formatDate(outside.endsOn)}; ưu đãi áp dụng từ ${formatDate(shiftDay(outside.endsOn, -14))}`);
  expect(await finalPrice(page)).toBe(FEE);

  await openEnrol(page, baseURL, inside.studentId, r);
  const o = offer(page, early.name);
  await expect(o.getByRole("checkbox")).toBeChecked();
  await expect(o.getByTestId("enrol-promotion-auto")).toBeVisible();
  await expect(o.getByTestId("enrol-promotion-condition")).toHaveText(`Khóa hiện tại kết thúc ${formatDate(inside.endsOn)}; thanh toán đến hết ngày ${formatDate(inside.endsOn)}`);
  expect(await finalPrice(page)).toBe(FEE - pct(1500));
  await noOverflow(page);
  await shot(page, info, "enrol-early-renewal-auto");

  await page.getByRole("button", { name: "Lưu ghi danh" }).click();
  await expect(page.getByRole("heading", { level: 1, name: `Học Viên Gia Hạn trong ${r.tag}` })).toBeVisible();
  const use = await promotionUse(A, early.id);
  const lines = await discountConditionsOf(A, use.lines[0].enrolmentId);
  expect(lines[0]).toMatchObject({ condition_enrolment_id: inside.enrolmentId, pay_by: inside.endsOn });
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${inside.studentId}/enrolments/${use.lines[0].enrolmentId}`));
  await expect(page.getByTestId("enrolment-discount-reason")).toHaveText(`Gia hạn sớm, thanh toán đến hết ngày ${formatDate(inside.endsOn)}`);
  // Paid late is flagged only after the pay-by day has passed: not yet.
  await expect(page.getByTestId("enrolment-discount-late")).toHaveCount(0);
});

test("AC3: promotions that cannot be combined: the larger one is ticked; combinable ones are both ticked", async ({ page, baseURL }, info) => {
  const r = await startRun(info);
  const f = await family(r, HOME);
  // The younger child is also renewing: a current course ending in 5 days, and a sibling ahead.
  await addEnrolmentTo(A, { studentId: f.younger, branchId: HOME, courseId: HOME_COURSE.id, startDate: shiftDay(TODAY, -60), endDate: shiftDay(TODAY, 5) });
  const sib = await promo(r, "Anh chị em", { kind: "sibling", percentBp: 500, combinable: false });
  const early = await promo(r, "Gia hạn sớm", { kind: "early_renewal", percentBp: 1500, combinable: false, window: 14 });
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await openEnrol(page, baseURL, f.younger, r);
  await expect(offer(page, early.name).getByRole("checkbox")).toBeChecked();
  await expect(offer(page, sib.name).getByRole("checkbox")).not.toBeChecked();
  await expect(offer(page, sib.name).getByRole("checkbox")).toBeDisabled();
  await expect(offer(page, sib.name).getByTestId("enrol-promotion-reason")).toContainText("Không cộng dồn được");
  expect(await finalPrice(page)).toBe(FEE - pct(1500));
  await shot(page, info, "enrol-non-combinable-larger");

  // Untick the larger one: the other can be picked instead.
  await offer(page, early.name).getByRole("checkbox").uncheck();
  await offer(page, sib.name).getByRole("checkbox").check();
  expect(await finalPrice(page)).toBe(FEE - pct(500));

  // The same two promotions made combinable: both are ticked.
  await setPromotionsCombinable(A, [sib.id, early.id]);
  await page.reload();
  await page.getByLabel("Khóa học").selectOption(r.courseId);
  await expect(offer(page, early.name).getByRole("checkbox")).toBeChecked();
  await expect(offer(page, sib.name).getByRole("checkbox")).toBeChecked();
  expect(await finalPrice(page)).toBe(FEE - pct(1500) - pct(500));
});

test("AC5: HR and teachers see no discount lines", async ({ page, browser, baseURL }, info) => {
  const r = await startRun(info);
  const f = await family(r, HOME);
  const sib = await promo(r, "Anh chị em", { kind: "sibling", percentBp: 1000 });
  await signIn(page, baseURL, CENTER_A.label, "sales");
  await openEnrol(page, baseURL, f.younger, r);
  await expect(offer(page, sib.name).getByRole("checkbox")).toBeChecked();
  await page.getByRole("button", { name: "Lưu ghi danh" }).click();
  await expect(page.getByRole("heading", { level: 1, name: f.youngerName })).toBeVisible();
  const enrolmentId = (await promotionUse(A, sib.id)).lines[0].enrolmentId;

  for (const role of ["hr", "teacher"]) {
    const other = await newRoleContext(browser, info);
    await signIn(other.page, baseURL, CENTER_A.label, role);
    await other.page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${f.younger}/enrolments/${enrolmentId}`));
    await expect(other.page.getByText(FORBIDDEN), role).toBeVisible();
    await expect(other.page.getByTestId("enrolment-discounts"), role).toHaveCount(0);
    await expect(other.page.getByText(f.elderName), role).toHaveCount(0);
    await other.page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${f.younger}/enrol`));
    await contentLoaded(other.page);
    await expect(other.page.getByTestId("enrol-promotion"), role).toHaveCount(0);
    await expect(other.page.getByText(f.elderName), role).toHaveCount(0);
    await other.context.close();
  }
});

async function newRoleContext(browser: Browser, info: TestInfo) {
  const viewport = isPhone(info) ? { width: 375, height: 812 } : { width: 1280, height: 800 };
  const context = await browser.newContext({ viewport });
  return { context, page: await context.newPage() };
}
