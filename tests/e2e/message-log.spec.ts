import { expect, test, type Page } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  addGuardiansTo,
  auditEntriesOf,
  auditEntriesTagged,
  auditMarker,
  deleteMessageLogRows,
  deleteScheduleFixture,
  findScheduleFixtures,
  insertMessageLogRows,
  insertScheduleFixture,
  messageStateOf,
  removeGuardiansOf,
  SEED,
  seedUser,
  type ScheduleFixture,
} from "./db";
import { uniqueFakePhone } from "./fake-phone";
import { signIn, signInTagged } from "./sign-in";
import { contentLoaded } from "./loaded";
import { isoToDmy } from "./date-fields";

// Message log (issue #131) on the seeded fake center A, at 375 px and 1280 px. Each project (phone, desktop) builds its
// own fake students and messages (the projects run in parallel), cleans them up, and removes the message.* audit entries
// and the retried rows (they would block the migration rollback tests).
//   S1 (branch 1): sent 300 (today), failed send_failed (today), skipped_no_consent (5 days ago).
//   S2 (branch 2): sent 500. S3 (branch 1): one failed message, the retry target.
// Screenshots (not committed) go to SHOTS_DIR when set.
test.use({ deviceScaleFactor: 2 });
const A = SEED.A;
const OWNER = seedUser(A, "owner");
const COURSE = A.records.courses.find((c) => c.branchIds.length === 2)!;
const FORBIDDEN = "Bạn không có quyền xem trang này";
const SHOTS = process.env.SHOTS_DIR;

const localToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
const url = (baseURL: string | undefined, path: string) => centerUrl(baseURL, CENTER_A.label, path);
const visibleRows = (page: Page) => page.locator('[data-testid="message-row"]:visible, [data-testid="message-card"]:visible');
const noOverflow = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);
async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-${page.viewportSize()!.width}.png`, fullPage: true });
}

type Fix = { sf: ScheduleFixture; phone: string };
let s1: Fix, s2: Fix, s3: Fix;
let m: { sent: string; failed: string; skipped: string; other: string; retry: string };
let tag = "";

async function build(code: string, name: string, branchId: string): Promise<Fix> {
  const sf = await insertScheduleFixture(A, { code, fullName: name, branchId, courseId: COURSE.id, startDate: localToday(), priceVnd: 1_000_000 });
  const phone = uniqueFakePhone();
  await addGuardiansTo(A, sf.studentId, [{ fullName: `Phụ Huynh ${name}`, phone, relationship: "mother", isPrimary: true }]);
  return { sf, phone };
}
async function teardown(f: Fix | undefined) {
  if (!f) return;
  await deleteMessageLogRows(A, [f.sf.studentId]);
  await removeGuardiansOf(A, f.sf.studentId);
  await deleteScheduleFixture(A, f.sf);
}

test.beforeAll(async ({}, info) => {
  test.setTimeout(120_000);
  tag = info.project.name === "phone" ? "P" : "D";
  for (const old of await findScheduleFixtures(A, `ML131-${tag}-%`)) {
    await teardown({ sf: old.main, phone: "" });
  }
  s1 = await build(`ML131-${tag}-1`, `Học Viên Tin Một ${tag} (Mẫu)`, CENTER_A.branch1);
  s2 = await build(`ML131-${tag}-2`, `Học Viên Tin Hai ${tag} (Mẫu)`, CENTER_A.branch2);
  s3 = await build(`ML131-${tag}-3`, `Học Viên Tin Ba ${tag} (Mẫu)`, CENTER_A.branch1);
  const row = (f: Fix, branchId: string) => ({ branchId, studentId: f.sf.studentId, enrolmentId: f.sf.enrolmentId, phone: f.phone });
  const [sent, failed, skipped, other, retry] = await insertMessageLogRows(A, [
    { ...row(s1, CENTER_A.branch1), messageType: "payment_reminder", status: "sent", costVnd: 300, text: `Nhắc học phí của ${tag} Mẫu: vui lòng thanh toán đúng hạn.` },
    { ...row(s1, CENTER_A.branch1), messageType: "overdue_reminder", status: "failed", lastErrorCode: "send_failed" },
    { ...row(s1, CENTER_A.branch1), messageType: "renewal_reminder", status: "skipped_no_consent", daysAgo: 5 },
    { ...row(s2, CENTER_A.branch2), messageType: "payment_reminder", status: "sent", costVnd: 500, text: "Tin của chi nhánh khác (Mẫu)." },
    { ...row(s3, CENTER_A.branch1), messageType: "overdue_reminder", status: "failed", lastErrorCode: "rejected", text: "Tin gửi lỗi để thử lại (Mẫu)." },
  ]);
  m = { sent, failed, skipped, other, retry };
});

test.afterAll(async () => {
  test.setTimeout(120_000);
  await teardown(s1);
  await teardown(s2);
  await teardown(s3);
});

test("owner filters by status, type and date and sees totals; the list shows a masked phone only", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  const list = (q = "") => url(baseURL, `/staff/messages?student=${s1.sf.studentId}${q}`);
  await page.goto(list());
  await expect(page.getByRole("heading", { level: 1, name: "Lịch sử gửi tin" })).toBeVisible();
  const totals = page.getByTestId("message-totals");
  await expect(totals).toHaveAttribute("data-count", "3");
  await expect(totals).toHaveAttribute("data-cost", "300");
  await expect(visibleRows(page)).toHaveCount(3);
  await expect(totals).toContainText("3 tin nhắn");
  await shot(page, "list");

  // Masked number only: never the guardian's number, only its last three digits.
  const body = await page.locator("main").innerText();
  expect(body).toContain(`*******${s1.phone.slice(-3)}`);
  expect(body).not.toContain(s1.phone);
  expect(body).not.toContain("Nhắc học phí của"); // the text opens only on the detail page
  expect(await noOverflow(page)).toBe(true);

  // Status filter through the form.
  await page.locator("details", { hasText: "Trạng thái" }).locator("summary").click();
  await page.getByLabel("Gửi lỗi", { exact: true }).check();
  await page.getByRole("button", { name: "Lọc" }).click();
  await expect(totals).toHaveAttribute("data-count", "1");
  await expect(totals).toHaveAttribute("data-cost", "0");
  await expect(visibleRows(page)).toHaveCount(1);
  await expect(visibleRows(page).first().getByTestId("message-status").first()).toHaveText("Gửi lỗi");

  // Type filter.
  await page.goto(list("&type=payment_reminder"));
  await expect(totals).toHaveAttribute("data-count", "1");
  await expect(totals).toHaveAttribute("data-cost", "300");
  await expect(visibleRows(page).first()).toContainText("Nhắc đóng học phí");

  // Date filter (tenant-local days): today only leaves out the message of 5 days ago.
  await page.goto(list());
  const today = localToday();
  await page.getByLabel("Từ ngày").fill(isoToDmy(today));
  await page.getByLabel("Đến ngày").fill(isoToDmy(today));
  await page.getByRole("button", { name: "Lọc" }).click();
  await expect(totals).toHaveAttribute("data-count", "2");
  await expect(totals).toHaveAttribute("data-cost", "300");
  expect(await noOverflow(page)).toBe(true);

  // A student filter that matches nothing shows the empty state, with zero totals.
  await page.goto(url(baseURL, `/staff/messages?student=${s1.sf.studentId}&status=cancelled`));
  await expect(totals).toHaveAttribute("data-count", "0");
  await expect(page.getByText("Không có tin nhắn phù hợp")).toBeVisible();
});

test("owner opens a message: text, related record, and a message.viewed audit entry", async ({ page, baseURL }) => {
  const since = new Date(Date.now() - 2000);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL, `/staff/messages?student=${s1.sf.studentId}&type=payment_reminder`));
  await visibleRows(page).first().getByRole("link").first().click();
  await expect(page).toHaveURL(new RegExp(`/staff/messages/${m.sent}$`));
  await expect(page.getByRole("heading", { level: 1 })).toContainText("Tin nhắn");
  await expect(page.getByTestId("message-text")).toContainText("vui lòng thanh toán đúng hạn");
  const link = page.getByTestId("message-related-link");
  await expect(link).toBeVisible();
  expect(await link.getAttribute("href")).toBe(`/staff/students/${s1.sf.studentId}/enrolments/${s1.sf.enrolmentId}`);
  await expect(page.getByTestId("message-retry")).toHaveCount(0); // a sent message is not retried
  expect(await noOverflow(page)).toBe(true);
  await shot(page, "detail");

  const viewed = (await auditEntriesOf(A, OWNER.id, "message.viewed", since)).filter((e) => e.entity_id === m.sent);
  // Exactly one entry per view (issue #314): the page body rendered twice in the production build before.
  expect(viewed).toHaveLength(1);
  expect(viewed[0].entity_type).toBe("message");
  expect(viewed[0].branch_id).toBe(CENTER_A.branch1);
  expect(JSON.stringify(viewed[0].data)).toContain("log");
  expect(JSON.stringify(viewed[0].data)).not.toContain("vui lòng"); // no text in the audit entry
});

test("owner retries a failed message once; the button goes and a second retry is refused", async ({ page, baseURL, context }) => {
  const since = new Date(Date.now() - 2000);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  const path = `/staff/messages/${m.retry}`;
  await page.goto(url(baseURL, path));
  await expect(page.getByTestId("message-reason")).toContainText("Nhà cung cấp từ chối tin nhắn");
  await expect(page.getByTestId("message-retry")).toBeVisible();
  // A second copy of the screen, still showing the button (a double click or another person).
  const stale = await context.newPage();
  await stale.goto(url(baseURL, path));
  await expect(stale.getByTestId("message-retry")).toBeVisible();

  await page.getByTestId("message-retry").click();
  await page.getByTestId("message-retry-confirm").click();
  await expect(page.getByTestId("message-retried")).toContainText("Đã gửi lại lúc");
  await expect(page.getByTestId("message-retried")).toContainText("Nhà cung cấp từ chối tin nhắn");
  await expect(page.getByTestId("message-retry")).toHaveCount(0);
  const state = await messageStateOf(A, m.retry);
  expect(state.retried_at).not.toBeNull();
  expect(state.retry_error_code).toBe("rejected");
  expect(state.status).not.toBe("failed");
  expect((await auditEntriesOf(A, OWNER.id, "message.retried", since)).filter((e) => e.entity_id === m.retry)).toHaveLength(1);

  await stale.getByTestId("message-retry").click();
  await stale.getByTestId("message-retry-confirm").click();
  await expect(stale.getByTestId("message-retry-problem")).toContainText("đã được gửi lại rồi");
  expect((await auditEntriesOf(A, OWNER.id, "message.retried", since)).filter((e) => e.entity_id === m.retry)).toHaveLength(1);
  await page.reload();
  await contentLoaded(page);
  await expect(page.getByTestId("message-retry")).toHaveCount(0);
  expect(await noOverflow(page)).toBe(true);
  // Views: the first open, the stale copy, the reload. The refresh after the retry is not a view (issue #314).
  expect((await auditEntriesOf(A, OWNER.id, "message.viewed", since)).filter((e) => e.entity_id === m.retry)).toHaveLength(3);
});

const tagOf = (info: { project: { name: string } }) => (info.project.name === "phone" ? "P" : "D");

test("opening a student profile writes exactly one student.viewed entry, by direct navigation and by link click", async ({ browser, baseURL }, info) => {
  const ua = auditMarker();
  const since = new Date(Date.now() - 2000);
  const { page, context } = await signInTagged(browser, baseURL, CENTER_A.label, "owner", ua, info.project.use.viewport ?? null);
  const count = async () => (await auditEntriesTagged(A, "student.viewed", ua, since)).filter((e) => e.entity_id === s2.sf.studentId).length;
  try {
    await page.goto(url(baseURL, `/staff/students/${s2.sf.studentId}`));
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    expect(await count()).toBe(1);
    // From the list: a link click (soft navigation, after the list's prefetching).
    await page.goto(url(baseURL, `/staff/students?q=${encodeURIComponent(`Tin Hai ${tagOf(info)}`)}`));
    await page.getByRole("link", { name: /Học Viên Tin Hai/ }).first().click();
    await expect(page).toHaveURL(new RegExp(`/staff/students/${s2.sf.studentId}$`));
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.waitForTimeout(500);
    expect(await count()).toBe(2); // the direct visit and the click: one entry each
  } finally {
    await context.close();
  }
});

test("a GET with a forged next-action header still writes the student.viewed entry (issue #314)", async ({ browser, baseURL }, info) => {
  const ua = auditMarker();
  const since = new Date(Date.now() - 2000);
  const { page, context } = await signInTagged(browser, baseURL, CENTER_A.label, "owner", ua, info.project.use.viewport ?? null);
  try {
    // The browser resolves the center's host name (the request API does not): add the header to the document request.
    await page.route("**/staff/students/*", (route) => route.continue({ headers: { ...route.request().headers(), "next-action": "forged" } }));
    const res = await page.goto(url(baseURL, `/staff/students/${s2.sf.studentId}`));
    expect(res?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await page.waitForTimeout(500);
    const entries = (await auditEntriesTagged(A, "student.viewed", ua, since)).filter((e) => e.entity_id === s2.sf.studentId);
    expect(entries).toHaveLength(1);
  } finally {
    await context.close();
  }
});

test("a branch manager sees only the own branch's messages; another branch's message is not found", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  await page.goto(url(baseURL, `/staff/messages?student=${s1.sf.studentId}`));
  await expect(page.getByTestId("message-totals")).toHaveAttribute("data-count", "3");
  await expect(visibleRows(page)).toHaveCount(3);
  await page.goto(url(baseURL, `/staff/messages?student=${s2.sf.studentId}`));
  await expect(page.getByTestId("message-totals")).toHaveAttribute("data-count", "0");
  await expect(visibleRows(page)).toHaveCount(0);

  const own = await page.goto(url(baseURL, `/staff/messages/${m.sent}`));
  expect(own?.status()).toBe(200);
  await expect(page.getByTestId("message-text")).toBeVisible();
  // Streamed not-found page (HTTP 200 once streaming began, as the other detail pages): the page, not the text.
  await page.goto(url(baseURL, `/staff/messages/${m.other}`));
  await expect(page.getByRole("heading", { name: "Không tìm thấy trang" })).toBeVisible();
  await expect(page.getByTestId("message-text")).toHaveCount(0);
  // A branch outside the manager's own is refused, not an empty page.
  await page.goto(url(baseURL, `/staff/messages?branch=${CENTER_A.branch2}`));
  await expect(page.getByText(FORBIDDEN)).toBeVisible();
  await expect(page.getByTestId("message-totals")).toHaveCount(0);
});

test("the owner sees both branches' messages", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL, `/staff/messages?student=${s2.sf.studentId}`));
  await expect(page.getByTestId("message-totals")).toHaveAttribute("data-count", "1");
  await expect(page.getByTestId("message-totals")).toHaveAttribute("data-cost", "500");
  const res = await page.goto(url(baseURL, `/staff/messages/${m.other}`));
  expect(res?.status()).toBe(200);
});

for (const role of ["sales", "accountant", "hr", "teacher"] as const) {
  test(`${role} gets 403 on the message log and no Messages section on the student profile`, async ({ page, baseURL }) => {
    await signIn(page, baseURL, CENTER_A.label, role);
    await page.goto(url(baseURL, "/staff/messages"));
    await expect(page.getByText(FORBIDDEN)).toBeVisible();
    await expect(page.getByTestId("message-totals")).toHaveCount(0);
    await page.goto(url(baseURL, `/staff/messages/${m.other}`));
    await expect(page.getByText(FORBIDDEN)).toBeVisible();
    await expect(page.getByTestId("message-text")).toHaveCount(0);
    await expect(page.getByTestId("message-retry")).toHaveCount(0);
    // The profile (sales: own branch 2; the others: branch 1) has no Messages section, and no message text.
    const student = role === "sales" ? s2 : s1;
    await page.goto(url(baseURL, `/staff/students/${student.sf.studentId}`));
    await contentLoaded(page);
    await expect(page.getByTestId("profile-messages")).toHaveCount(0);
    await expect(page.getByTestId("student-messages")).toHaveCount(0);
    expect(await page.locator("body").innerText()).not.toContain("Tin của chi nhánh khác");
    // The navigation has no Messages entry either.
    await expect(page.getByRole("link", { name: "Tin nhắn", exact: true })).toHaveCount(0);
  });
}

test("the student profile lists the student's messages and links to the detail", async ({ page, baseURL }) => {
  const since = new Date(Date.now() - 2000);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  await page.goto(url(baseURL, `/staff/students/${s1.sf.studentId}`));
  const section = page.getByTestId("profile-messages");
  await expect(section).toBeVisible();
  await expect(section.getByRole("heading", { name: "Tin nhắn" })).toBeVisible();
  await expect(visibleRows(page)).toHaveCount(3);
  await expect(page.getByTestId("student-messages-all")).toBeVisible();
  expect(await noOverflow(page)).toBe(true);
  await shot(page, "profile-messages");

  const href = await visibleRows(page).first().getByRole("link").first().getAttribute("href");
  expect(href).toMatch(/^\/staff\/messages\/[0-9a-f-]{36}\?from=student$/);
  await page.goto(url(baseURL, `/staff/messages/${m.sent}?from=student`));
  await expect(page.getByTestId("message-text")).toBeVisible();
  await expect(page.getByTestId("message-back")).toHaveAttribute("href", `/staff/students/${s1.sf.studentId}`);
  const viewed = (await auditEntriesOf(A, OWNER.id, "message.viewed", since)).filter((e) => e.entity_id === m.sent);
  expect(JSON.stringify(viewed.map((e) => e.data))).toContain("student_profile");

  // Another branch's student: a branch manager sees the section only for their own branch.
  const bm = await page.context().newPage();
  await bm.context().clearCookies();
  await signIn(bm, baseURL, CENTER_A.label, "branch_manager");
  await bm.goto(url(baseURL, `/staff/students/${s1.sf.studentId}`));
  await expect(bm.getByTestId("profile-messages")).toBeVisible();
});

test("the log and its detail do not overflow the screen", async ({ page, baseURL }) => {
  await signIn(page, baseURL, CENTER_A.label, "owner");
  for (const path of ["/staff/messages", `/staff/messages/${m.failed}`, `/staff/messages/${m.skipped}`]) {
    await page.goto(url(baseURL, path));
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    expect(await noOverflow(page), path).toBe(true);
  }
  await shot(page, "detail-skipped");
});
