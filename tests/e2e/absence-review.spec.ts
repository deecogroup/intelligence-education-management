import { expect, test, type Browser, type BrowserContext, type Page, type TestInfo } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  deleteAbsenceChat,
  deletePortalFamilyFixture,
  insertPortalFamilyFixture,
  insertSoonSession,
  prepareAbsenceChat,
  runAbsenceSweep,
  runAbsenceWorker,
  SEED,
  type PortalFamilyFixture,
} from "./db";
import { expectHydrated } from "./hydrated";
import { unknownFakePhone } from "./portal";
import { signIn } from "./sign-in";

// Issue #134: a parent's unclear message on Zalo (the simulator) flags the lesson for the teacher without saying why,
// sales records it from the review queue (flag gone, absence announced, one confirmation), dismisses an ordinary
// message with a note, and teachers, HR and accountants are refused. Branch 2 (the seed's sales branch); each
// project has its own family.
const A = SEED.A;
const B2 = A.branches[1].id;
const [T1] = A.records.schedule.teachers;
const COURSE_ID = A.records.schedule.classes.find((c) => c.code === "TN1-B")!.courseId;
const SIM = "/dev/zalo-inbound";
const QUEUE = "/staff/absences/review";
const FORBIDDEN = "Bạn không có quyền xem trang này";

let fixture: PortalFamilyFixture | undefined;
let guardianId: string;
let tag: string;
const contexts: BrowserContext[] = [];

test.beforeEach(async ({}, info) => {
  tag = `AR${info.project.name === "phone" ? "P" : "D"}${Date.now() % 1_000_000}${Math.floor(Math.random() * 100)}`;
  fixture = await insertPortalFamilyFixture(A, {
    tag,
    branchId: B2,
    courseId: COURSE_ID,
    teacherDisplayName: `Cô Lan ${tag}`,
    phones: [unknownFakePhone(), unknownFakePhone(), unknownFakePhone()],
  });
  guardianId = await prepareAbsenceChat(A, fixture);
});

test.afterEach(async () => {
  for (const c of contexts.splice(0)) await c.close();
  if (!fixture) return;
  await deleteAbsenceChat(A, fixture, guardianId);
  await deletePortalFamilyFixture(A, fixture);
  fixture = undefined;
});

/** A page of its own signed in as `role`, at the project's viewport. */
async function as(browser: Browser, baseURL: string | undefined, info: TestInfo, role: string): Promise<Page> {
  const context = await browser.newContext({ viewport: info.project.use.viewport });
  contexts.push(context);
  const page = await context.newPage();
  await signIn(page, baseURL, CENTER_A.label, role);
  return page;
}

async function say(page: Page, baseURL: string | undefined, text: string) {
  await page.goto(centerUrl(baseURL, CENTER_A.label, `${SIM}?guardian=${guardianId}`));
  const send = page.getByRole("button", { name: "Gửi tin nhắn", exact: true });
  await expectHydrated(send);
  await page.getByLabel("Nội dung").fill(text);
  await send.click();
  await expect(page.getByTestId("sim-result")).toHaveAttribute("data-outcome", "stored");
}

const noSideways = async (page: Page) => expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

test("flag on the roster, recorded from the queue, one confirmation; another dismissed; others refused", async ({ page, browser, baseURL }, info) => {
  test.slow();
  const [child, sibling] = fixture!.children;
  const rootDomain = new URL(baseURL!).host;
  const { sessionId, day } = await insertSoonSession(A, fixture!, { teacherId: T1.id, courseId: COURSE_ID, lessonNo: 1, minutesFromNow: 10 });

  await signIn(page, baseURL, CENTER_A.label);
  await page.goto(centerUrl(baseURL, CENTER_A.label, `${SIM}?guardian=${guardianId}`));
  const link = page.getByRole("button", { name: "Liên kết", exact: true });
  await expectHydrated(link);
  await link.click();
  await expect(page.getByTestId("sim-link-state")).toHaveAttribute("data-linked", "true");

  // Which child and why are missing; the class starts without an answer.
  await say(page, baseURL, "Hôm nay con nghỉ nhé");
  expect(await runAbsenceWorker(A, guardianId, rootDomain)).toEqual({ outcome: "asked", delivered: ["sent"] });
  await runAbsenceSweep(A, 20);

  const teacher = await as(browser, baseURL, info, "teacher");
  const sheet = centerUrl(baseURL, CENTER_A.label, `/teacher/sessions/${sessionId}/attendance`);
  await teacher.goto(sheet);
  const rowOf = (p: Page, id: string) => p.locator(`li[data-student-id="${id}"]`);
  await expect(rowOf(teacher, child.id).getByTestId("attendance-unclear")).toHaveText("Báo vắng chưa rõ");
  await expect(rowOf(teacher, sibling.id).getByTestId("attendance-unclear")).toBeVisible();
  // The flag only: no link to the queue, and nothing is marked.
  await expect(teacher.getByRole("link", { name: "Xem báo vắng cần xử lý" })).toHaveCount(0);
  await expect(rowOf(teacher, child.id)).toHaveAttribute("data-status", "unmarked");
  await noSideways(teacher);
  await teacher.goto(centerUrl(baseURL, CENTER_A.label, QUEUE));
  await expect(teacher.getByText(FORBIDDEN)).toBeVisible();

  const sales = await as(browser, baseURL, info, "sales");
  const entry = () => sales.getByTestId(info.project.name === "phone" ? "review-card" : "review-row").filter({ hasText: `Phụ Huynh ${tag} (Mẫu)` });
  await sales.goto(centerUrl(baseURL, CENTER_A.label, QUEUE));
  await expect(entry()).toHaveCount(1);
  await expect(entry()).toContainText("Phụ huynh chưa trả lời câu hỏi");
  await noSideways(sales);
  await entry().getByRole("link").first().click();
  await expect(sales.getByTestId("review-messages")).toContainText("Hôm nay con nghỉ nhé");
  await expect(sales.getByTestId("review-missing")).toHaveText("Học viên, Lý do");
  const form = sales.getByTestId("review-form");
  const submit = form.getByRole("button", { name: "Ghi nhận" });
  await expectHydrated(submit);
  // Nothing is lost on an incomplete form.
  await submit.click();
  await expect(form.getByRole("alert").first()).toBeVisible();
  await form.getByLabel("Học viên", { exact: true }).selectOption(child.id);
  await form.getByLabel("Lý do", { exact: true }).selectOption("sick");
  await expect(sales.getByTestId("review-sessions")).toContainText(fixture!.className);
  await noSideways(sales);
  await submit.click();
  await expect(sales.getByTestId("review-done")).toContainText("Đã ghi nhận báo vắng cho 1 buổi học.");
  await sales.goto(centerUrl(baseURL, CENTER_A.label, QUEUE));
  await expect(entry()).toHaveCount(0);

  await teacher.goto(sheet);
  await expect(rowOf(teacher, child.id).getByTestId("attendance-announced")).toBeVisible();
  await expect(teacher.getByTestId("attendance-unclear")).toHaveCount(0);

  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/messages?student=${child.id}&type=absence_confirmation`));
  await expect(page.getByTestId("message-totals")).toHaveAttribute("data-count", "1");

  // An ordinary question: no flag, dismissed with a note.
  await say(page, baseURL, `Cho hỏi lịch học tuần sau ạ? (${day})`);
  expect(await runAbsenceWorker(A, guardianId, rootDomain)).toEqual({ outcome: "to_staff", delivered: [] });
  await sales.goto(centerUrl(baseURL, CENTER_A.label, QUEUE));
  await expect(entry()).toContainText("Tin nhắn chờ nhân viên đọc");
  await entry().getByRole("link").first().click();
  const dismiss = sales.getByTestId("review-dismiss");
  await expectHydrated(dismiss);
  await dismiss.click();
  await sales.getByRole("dialog").getByLabel("Ghi chú (không bắt buộc)").fill("Đã gọi lại (mẫu)");
  await sales.getByTestId("review-dismiss-confirm").click();
  await expect(sales).toHaveURL(centerUrl(baseURL, CENTER_A.label, QUEUE));
  await expect(entry()).toHaveCount(0);

  for (const role of ["accountant", "hr"]) {
    const other = await as(browser, baseURL, info, role);
    await other.goto(centerUrl(baseURL, CENTER_A.label, QUEUE));
    await expect(other.getByText(FORBIDDEN), role).toBeVisible();
  }
});
