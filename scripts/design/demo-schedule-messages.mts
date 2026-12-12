// Demo-only parent messages for the schedule changes of demo-schedule-marks.mts (#139), in the throwaway
// demo database only. The clickable demo has no worker, so nothing would turn the changes into
// messages. This script runs the real steps once, synchronously, the way the worker's jobs do:
//
//   0. the demo children's guardians give the consent to messages that the shared seed gives to its first
//      three students only (staff-recorded, like the consent screen of a student does; none is added where a
//      decision, granted or withdrawn, is already recorded);
//   1. the job `schedule.notices` (scheduleNoticesTenant, src/jobs/schedule-notices.ts): the database
//      function app_schedule_notice_collect gathers the changes into a notice and the job files one
//      `schedule_change` message per affected student. It is run "later" than the combining window
//      (messaging.schedule_change_window_minutes) so the window of the demo changes has closed;
//   2. the delivery job `message.deliver` (deliverMessage, src/lib/messaging/queue/deliver.ts) for each
//      message it filed and for the per-guardian messages that fan-out files in turn: consent, the
//      sending mode, rates and the templates apply as in the app; the channel is the fake one, so
//      nothing leaves the database and each delivered message shows as "sent" with its rendered text.
//
// The messages are then read on /staff/messages (type "Thay đổi lịch học") and each one's text on
// /staff/messages/:id (see scripts/design/demo-routes.mts).
//
//   pnpm exec tsx --env-file-if-exists=.env.local scripts/design/demo-schedule-messages.mts
//
// Run it after demo-schedule-marks.mts. Safe to run again (the changes are in a notice already, so a
// second run files nothing). A message held by quiet hours (default 21:00-07:00, a tenant setting) is
// delivered at its release time, which is what the worker would do later. Refuses a database that is
// not on localhost. Needs FEATURE_SCHEDULE_MESSAGES=on. Generated seed data only.
import { sql } from "drizzle-orm";
import { createDb } from "../../src/db/client";
import { withTenant } from "../../src/db/tenant";
import { scheduleNoticesTenant } from "../../src/jobs/schedule-notices";
import { deliverMessage } from "../../src/lib/messaging/queue/deliver";
import { createFakeQueueChannel } from "../../src/lib/messaging/queue/channels";
import type { JobSender } from "../../src/lib/messaging/queue/jobs";
import { SEED_TENANTS } from "../db/seed-data.mts";
import { CENTER } from "./lib.mts";

const dbUrl = process.env.DATABASE_URL;
let host = "";
try {
  host = new URL(dbUrl ?? "").hostname;
} catch {
  // Falls through to the refusal below.
}
if (!["localhost", "127.0.0.1", "[::1]", "::1"].includes(host)) throw new Error("demo-schedule-messages: DATABASE_URL must be a localhost database");

const { db, close } = createDb(dbUrl!, { max: 2 });
try {
  const tenant = SEED_TENANTS.find((t) => t.subdomain === CENTER)!;
  // The delivery jobs the steps would send, kept here instead of pg-boss: [message id, earliest time].
  const pending: { messageId: string; after: Date }[] = [];
  const jobs: JobSender = {
    async sendDeliver(_tx, payload, startAfter) {
      pending.push({ messageId: payload.messageId, after: startAfter ?? new Date(0) });
    },
  };

  // 0. The same children as demo-schedule-marks.mts and the demo guardian preference in lib.mts.
  const owner = tenant.users.find((u) => u.role === "owner")!;
  const ctx = { tenantId: tenant.id, userId: owner.id, role: "owner" as const, branchIds: tenant.branches.map((b) => b.id) };
  const r = tenant.records;
  const children = tenant.branches.flatMap((b) => {
    const ce = r.schedule.classEnrolments.find((x) => x.branchId === b.id && r.students.find((s) => s.id === x.studentId)?.branchId === b.id);
    return ce ? [ce.studentId] : [];
  });
  let consented = 0;
  await withTenant(ctx, async (tx) => {
    for (const link of r.studentGuardians.filter((l) => children.includes(l.studentId))) {
      const done = (await tx.execute(sql`select 1 from consent_record
        where tenant_id = ${tenant.id} and student_id = ${link.studentId} and guardian_id = ${link.guardianId} and scope = 'messages' limit 1`)) as unknown as unknown[];
      if (done.length > 0) continue;
      await tx.execute(sql`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source, wording_version, recorded_by_user_id)
        values (${tenant.id}, ${link.studentId}, ${link.guardianId}, 'messages', 'granted', 'staff', 'mau-1', ${owner.id})`);
      consented += 1;
    }
  }, db);

  // 1. The notice job, run 2 hours after the real time: past the combining window (default 10 minutes).
  const at = new Date(Date.now() + 2 * 3_600_000);
  const totals = await scheduleNoticesTenant(tenant.id, { jobs, db, enabled: true, at });

  // 2. The delivery jobs, until none is left. A job with a later start (quiet hours, a retry) is run at that time.
  const channels = [createFakeQueueChannel("zalo"), createFakeQueueChannel("sms")];
  const outcomes: Record<string, number> = {};
  let clock = new Date();
  for (let guard = 0; pending.length > 0 && guard < 500; guard += 1) {
    const job = pending.shift()!;
    if (job.after.getTime() > clock.getTime()) clock = job.after;
    const outcome = await deliverMessage(
      { tenantId: tenant.id, messageId: job.messageId },
      { channels, jobs, db, now: () => clock, onUnexpectedError: (name) => console.warn(`  unexpected error in a delivery (${name})`) },
    );
    outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
  }
  console.log(
    `Schedule messages demo data: ${consented} consent(s) recorded, ${totals.notices} notice(s), ${totals.messages} message(s) filed; delivery outcomes ${JSON.stringify(outcomes)}.`,
  );
} finally {
  await close();
}
