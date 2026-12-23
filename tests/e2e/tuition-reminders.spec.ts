import { expect, test, type Page } from "@playwright/test";
import { CENTER_A, centerUrl } from "./center-url";
import {
  addDays,
  deleteFollowUpTasksOf,
  deleteMessageConsentOf,
  deleteMessagesOf,
  deletePortalFamilyFixture,
  deliverMessagesOf,
  deleteTuitionNotificationsOf,
  enrolmentOfStudents,
  escalateOverdueAsOf,
  fileTuitionRemindersFor,
  grantMessageConsent,
  insertPortalFamilyFixture,
  openOverdueTasksFor,
  overdueTaskOf,
  replacePaymentScheduleFixture,
  resetTuitionReminderSwitch,
  SEED,
  setPaymentScheduleFixture,
  tuitionDay,
  tuitionReminderRows,
  tuitionSwitchAuditSince,
  withTuitionRemindersLock,
  type PortalFamilyFixture,
} from "./db";
import { unknownFakePhone } from "./portal";
import { signIn } from "./sign-in";
import { contentLoaded } from "./loaded";

// Issue #119 (and #155 AC1): payment reminders, the overdue reminder and the escalation after 7 days,
// and the owner's "Nhắc học phí" switch. Dates are faked: the database functions take the day, so no
// test waits for a schedule. The first child's instalment is due in 7 days (the 7-day reminder), the
// second child's became overdue yesterday (an overdue task and the one overdue reminder: only a debt
// that became overdue in the last three days gets one, defaults row 332), and is then moved to a due
// date long ago (a new overdue episode, its task escalated to the branch manager's bell 7 days after
// its overdue_since). The delivery job runs with a faked
// clock outside quiet hours and the messages land in the center's fake outbox (/dev/outbox).
// Tests that change tenant-wide state (the escalation date, the switch) hold one lock, because the
// phone and desktop projects run in parallel against one database.
const A = SEED.A;
const B1 = A.branches[0].id;
const COURSE = A.records.courses.find((c) => c.branchIds.includes(B1))!;

let fixture: PortalFamilyFixture | undefined;
let taskIds: string[] = [];
let switchSince: Date | undefined;
test.afterEach(async () => {
  const f = fixture;
  const tasks = taskIds;
  fixture = undefined;
  taskIds = [];
  if (switchSince) {
    await resetTuitionReminderSwitch(A, switchSince);
    switchSince = undefined;
  }
  if (!f) return;
  await deleteMessagesOf(A, f.studentIds);
  await deleteTuitionNotificationsOf(A, tasks);
  await deleteFollowUpTasksOf(A, f.enrolmentIds);
  await deleteMessageConsentOf(A, f.studentIds);
  await deletePortalFamilyFixture(A, f);
});

/** 10:00 local tomorrow: outside quiet hours (21:00-07:00), after every reminder is filed. */
function morning() {
  const day = tuitionDay(1);
  return new Date(`${day}T03:00:00Z`);
}

test("a payment reminder 7 days before the due date and the overdue reminder reach the fake outbox; the manager hears of the case after 7 days", async ({ page, baseURL, browser }) => {
  test.setTimeout(240_000);
  await withTuitionRemindersLock(async () => {
    const tag = `R${Date.now() % 1_000_000}${Math.floor(Math.random() * 100)}`;
    const f = (fixture = await insertPortalFamilyFixture(A, {
      tag,
      branchId: B1,
      courseId: COURSE.id,
      teacherDisplayName: `Cô Lan ${tag}`,
      phones: [unknownFakePhone(), unknownFakePhone(), unknownFakePhone()],
    }));
    const [upcoming, late] = f.children;
    const enrolments = await enrolmentOfStudents(A, [upcoming.id, late.id]);
    const eUpcoming = enrolments.get(upcoming.id)!;
    const eLate = enrolments.get(late.id)!;
    for (const c of [upcoming, late]) await grantMessageConsent(A, c.id);

    const today = tuitionDay(0);
    const dueSoon = tuitionDay(7);
    // Overdue since yesterday (due 5 days ago; payments.overdue_grace_days defaults to 3).
    const dueRecent = tuitionDay(-5);
    // Long before any other test's overdue task, so the faked-date escalation below reaches only this one.
    const dueLong = tuitionDay(-(500 + (Date.now() % 100)));
    await setPaymentScheduleFixture(A, eUpcoming, 1_500_000, [{ dueDate: dueSoon, amountVnd: 1_500_000 }]);
    await setPaymentScheduleFixture(A, eLate, 2_000_000, [{ dueDate: dueRecent, amountVnd: 2_000_000 }]);

    // The overdue job opens the task of the late enrolment (not the upcoming one).
    const opened = await openOverdueTasksFor(A, [eUpcoming, eLate]);
    taskIds = opened;
    expect(opened).toHaveLength(1);
    const task = (await overdueTaskOf(A, eLate))!;
    expect(task.escalated).toBe(false);

    // The reminder job (today): the 7-day payment reminder and the overdue reminder, once each.
    const ids = f.studentIds;
    const filed = await fileTuitionRemindersFor(A, ids, today);
    const payment = filed.filter((r) => r.type === "payment_reminder" && r.enrolmentId === eUpcoming);
    expect(payment.map((r) => r.occasion)).toEqual([`d7_${dueSoon.replaceAll("-", "")}`]);
    const overdue = filed.filter((r) => r.type === "overdue_reminder" && r.enrolmentId === eLate);
    expect(overdue.map((r) => r.occasion)).toEqual([`od_${task.overdue_since.replaceAll("-", "")}`]);
    expect(filed.every((r) => r.filed)).toBe(true);
    // A second run the same day files nothing new.
    expect((await fileTuitionRemindersFor(A, ids, today)).every((r) => !r.filed)).toBe(true);

    // The worker's turn, outside quiet hours: both go out through the fake channel (Zalo, with the portal link).
    const sent = await deliverMessagesOf(A, ids, morning());
    expect(sent).toContain("sent");
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/dev/outbox"));
    const pay = page.locator(`[data-testid="queue-outbox-entry"][data-type="payment_reminder"][data-phone="${f.guardianPhone}"]`);
    await expect(pay).toHaveCount(1);
    await expect(pay.getByTestId("queue-outbox-text")).toContainText(upcoming.fullName.slice(0, 18));
    await expect(pay.getByTestId("queue-outbox-text")).toContainText("1.500.000");
    await expect(pay.getByTestId("queue-outbox-text")).toContainText("Xem chi tiết học phí:");
    const od = page.locator(`[data-testid="queue-outbox-entry"][data-type="overdue_reminder"][data-phone="${f.guardianPhone}"]`);
    await expect(od).toHaveCount(1);
    // Names are cut to 30 characters in the text: the first words tell the two children apart.
    await expect(od.getByTestId("queue-outbox-text")).toContainText(late.fullName.slice(0, 18));
    await expect(od.getByTestId("queue-outbox-text")).toContainText("2.000.000");

    // No further automatic overdue message the next day or the day after (#119 AC2).
    expect((await fileTuitionRemindersFor(A, ids, addDays(today, 1))).filter((r) => r.type === "overdue_reminder")).toEqual([]);

    // The owner sees the task in the overdue list.
    await signIn(page, baseURL, CENTER_A.label, "owner");
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/tuition/overdue"));
    // A table row on desktop, a card on the phone: the visible link to the enrolment either way.
    await expect(page.getByRole("link", { name: new RegExp(late.fullName.replace(/[()]/g, "\\$&")) }).first()).toBeVisible();

    // The escalation needs a task long overdue (see dueLong): the instalment moves to a date long
    // ago. The overdue job closes the first task (nothing overdue for a moment) and opens one for the
    // old date, which (opened today but overdue for long) files no overdue reminder.
    await replacePaymentScheduleFixture(A, eLate, [{ dueDate: dueSoon, amountVnd: 2_000_000 }]);
    await openOverdueTasksFor(A, [eLate]);
    await replacePaymentScheduleFixture(A, eLate, [{ dueDate: dueLong, amountVnd: 2_000_000 }]);
    const reopened = await openOverdueTasksFor(A, [eLate]);
    taskIds = [...opened, ...reopened];
    expect(reopened).toHaveLength(1);
    const oldTask = (await overdueTaskOf(A, eLate))!;
    expect(oldTask.overdue_since).toBe(dueLong);
    expect((await fileTuitionRemindersFor(A, ids, today)).filter((r) => r.type === "overdue_reminder")).toEqual([]);

    // 6 days after the task's overdue date: nothing. 7 days: the task goes to the branch manager, who has a bell item.
    const since = oldTask.overdue_since;
    expect((await escalateOverdueAsOf(A, addDays(since, 6))).map((r) => r.taskId)).not.toContain(oldTask.id);
    expect((await overdueTaskOf(A, eLate))!.escalated).toBe(false);
    const escalated = await escalateOverdueAsOf(A, addDays(since, 7));
    expect(escalated.map((r) => r.taskId)).toEqual([oldTask.id]);
    expect((await overdueTaskOf(A, eLate))!.escalated).toBe(true);
    expect((await escalateOverdueAsOf(A, addDays(since, 8))).map((r) => r.taskId)).not.toContain(oldTask.id);

    const ctx = await browser.newContext({ viewport: page.viewportSize() ?? undefined });
    try {
      const mp = await ctx.newPage();
      await signIn(mp, baseURL, CENTER_A.label, "branch_manager");
      await mp.goto(centerUrl(baseURL, CENTER_A.label, "/staff"));
      await expect(mp.getByTestId("notification-bell-count")).toBeVisible();
      await mp.getByTestId("notification-bell").click();
      const item = mp.locator('[data-testid="notification"][data-kind="tuition.overdue_escalated"]').filter({ hasText: late.fullName });
      await expect(item).toHaveCount(1);
      await expect(item.getByTestId("notification-text")).not.toContainText("2.000.000");
      await item.getByTestId("notification-open").click();
      await expect(mp).toHaveURL(new RegExp(`/staff/students/${late.id}/enrolments/${eLate}$`));
    } finally {
      await ctx.close();
    }
  });
});

const ruleSwitch = (page: Page) => page.getByTestId("tuition-reminders-switch");

test("the owner turns the tuition reminders off and on (audited per type); a branch manager only reads the state", async ({ page, baseURL, browser }) => {
  await withTuitionRemindersLock(async () => {
    switchSince = new Date(Date.now() - 1000);
    await signIn(page, baseURL, CENTER_A.label, "owner");
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/settings/rules"));
    const card = page.getByTestId("tuition-reminders");
    await expect(card.getByRole("heading", { name: "Nhắc học phí" })).toBeVisible();
    await expect(ruleSwitch(page)).toBeChecked();

    await ruleSwitch(page).click();
    await expect(page.getByText("Đã tắt nhắc học phí.").first()).toBeVisible();
    await expect(ruleSwitch(page)).not.toBeChecked();
    expect(await tuitionReminderRows(A)).toEqual([
      { type: "overdue_reminder", enabled: false },
      { type: "payment_reminder", enabled: false },
    ]);
    const audit = await tuitionSwitchAuditSince(A, switchSince);
    expect(audit.map((a) => a.entity_id)).toEqual(["overdue_reminder", "payment_reminder"]);
    expect(audit.every((a) => a.data.oldEnabled === true && a.data.newEnabled === false)).toBe(true);

    // A branch manager reads the state without the control.
    const ctx = await browser.newContext({ viewport: page.viewportSize() ?? undefined });
    try {
      const mp = await ctx.newPage();
      await signIn(mp, baseURL, CENTER_A.label, "branch_manager");
      await mp.goto(centerUrl(baseURL, CENTER_A.label, "/staff/settings/rules"));
      await expect(mp.getByTestId("tuition-reminders-state")).toHaveText("Tắt");
      await expect(mp.getByTestId("tuition-reminders-switch")).toHaveCount(0);
    } finally {
      await ctx.close();
    }

    await page.reload();
    await contentLoaded(page);
    await expect(ruleSwitch(page)).not.toBeChecked();
    await ruleSwitch(page).click();
    await expect(page.getByText("Đã bật nhắc học phí.").first()).toBeVisible();
    await expect(ruleSwitch(page)).toBeChecked();
    expect((await tuitionReminderRows(A)).every((r) => r.enabled)).toBe(true);
    expect((await tuitionSwitchAuditSince(A, switchSince)).length).toBe(4);
  });
});
