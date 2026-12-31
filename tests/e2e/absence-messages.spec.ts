import { expect, test, type Page } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  deleteAbsenceChat,
  deletePortalFamilyFixture,
  insertPortalFamilyFixture,
  prepareAbsenceChat,
  runAbsenceWorker,
  SEED,
  type PortalFamilyFixture,
} from "./db";
import { expectHydrated } from "./hydrated";
import { unknownFakePhone } from "./portal";
import { signIn } from "./sign-in";

// Issue #136, ADR 0030: a parent with two children writes on Zalo (the simulator), is asked which child, presses the
// button, gets one confirmation, and the absence is on the student's page; an ordinary message records nothing.
// The worker's part runs in this process with the fake AI and fake channels. Each project has its own family.
const A = SEED.A;
const B1 = A.branches[0].id;
const COURSE = A.records.courses.find((c) => c.branchIds.includes(B1))!;
const PATH = "/dev/zalo-inbound";

let fixture: PortalFamilyFixture | undefined;
let guardianId: string;

test.beforeEach(async ({}, info) => {
  const tag = `AM${info.project.name === "phone" ? "P" : "D"}${Date.now() % 1_000_000}${Math.floor(Math.random() * 100)}`;
  fixture = await insertPortalFamilyFixture(A, {
    tag,
    branchId: B1,
    courseId: COURSE.id,
    teacherDisplayName: `Cô Lan ${tag}`,
    phones: [unknownFakePhone(), unknownFakePhone(), unknownFakePhone()],
  });
  guardianId = await prepareAbsenceChat(A, fixture);
});

test.afterEach(async () => {
  if (!fixture) return;
  await deleteAbsenceChat(A, fixture, guardianId);
  await deletePortalFamilyFixture(A, fixture);
  fixture = undefined;
});

async function say(page: Page, baseURL: string | undefined, text: string) {
  await page.goto(centerUrl(baseURL, CENTER_A.label, `${PATH}?guardian=${guardianId}`));
  const send = page.getByRole("button", { name: "Gửi tin nhắn", exact: true });
  await expectHydrated(send);
  await page.getByLabel("Nội dung").fill(text);
  await send.click();
  await expect(page.getByTestId("sim-result")).toHaveAttribute("data-outcome", "stored");
}

test("which child, a button, one confirmation and the absence on the student page", async ({ page, baseURL }) => {
  const [child, sibling] = fixture!.children;
  const rootDomain = new URL(baseURL!).host;
  await signIn(page, baseURL, CENTER_A.label);
  await page.goto(centerUrl(baseURL, CENTER_A.label, `${PATH}?guardian=${guardianId}`));
  const link = page.getByRole("button", { name: "Liên kết", exact: true });
  await expectHydrated(link);
  await link.click();
  await expect(page.getByTestId("sim-link-state")).toHaveAttribute("data-linked", "true");

  await say(page, baseURL, "Mai con nghỉ nhé, bị sốt");
  expect(await runAbsenceWorker(A, guardianId, rootDomain)).toEqual({ outcome: "asked", delivered: ["sent"] });

  await page.goto(centerUrl(baseURL, CENTER_A.label, "/dev/outbox"));
  const question = page.locator(`[data-testid="queue-outbox-entry"][data-type="absence_follow_up"][data-phone="${fixture!.guardianPhone}"]`);
  await expect(question.getByTestId("queue-outbox-text")).toContainText("cần biết thêm: học viên.");
  const buttons = question.getByTestId("queue-outbox-button");
  await expect(buttons).toHaveCount(3);
  await expect(buttons.filter({ hasText: sibling.fullName })).toHaveCount(1);
  await expect(buttons.last()).toContainText("/portal/absence");
  // Zalo sends a pressed button's payload back as the follower's text.
  const payload = await buttons.filter({ hasText: child.fullName }).locator("code").innerText();
  // Nothing is wider than the screen (375 px on the phone project).
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  await say(page, baseURL, payload);
  expect(await runAbsenceWorker(A, guardianId, rootDomain)).toEqual({ outcome: "recorded", delivered: ["sent"] });

  await page.goto(centerUrl(baseURL, CENTER_A.label, "/dev/outbox"));
  await expect(
    page.locator(`[data-testid="queue-outbox-entry"][data-type="absence_confirmation"][data-phone="${fixture!.guardianPhone}"]`),
  ).toHaveCount(1);

  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${child.id}/absences`));
  await expect(page.getByTestId("absence-item")).toHaveCount(1);
  await expect(page.getByTestId("absence-item")).toContainText("Ốm");

  await say(page, baseURL, "Cho hỏi lịch học tuần sau ạ?");
  expect(await runAbsenceWorker(A, guardianId, rootDomain)).toEqual({ outcome: "to_staff", delivered: [] });
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${child.id}/absences`));
  await expect(page.getByTestId("absence-item")).toHaveCount(1);
  await page.goto(centerUrl(baseURL, CENTER_A.label, `/staff/students/${sibling.id}/absences`));
  await expect(page.getByTestId("absence-item")).toHaveCount(0);

  // The question can be switched off, not put on approval (#678).
  await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/settings/messages/absence_follow_up"));
  await expect(page.getByTestId("setting-enabled")).toBeVisible();
  await expect(page.getByTestId("setting-mode")).toHaveCount(0);
  // Never by SMS and no Zalo template id, so neither is offered.
  await expect(page.getByTestId("editor-zalo").getByTestId("editor-reply-only")).toBeVisible();
  await expect(page.getByTestId("editor-zalo-id")).toHaveCount(0);
  await expect(page.getByTestId("editor-sms")).toHaveCount(0);
});
