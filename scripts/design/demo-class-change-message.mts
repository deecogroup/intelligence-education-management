// Demo-only parent message for a class change (#378), in the throwaway demo database only. The clickable demo
// has no worker, so a message filed by a move would never be delivered. This script runs the real steps once:
//
//   0. the guardian of the student who moves gives the consent to messages that the shared seed gives to its
//      first three students only (staff-recorded; none is added where a decision is already recorded);
//   1. the student moves to a second class of the same course (TN1-C, added here: the seed has one class per
//      course and branch) through the real service `moveStudentToClass` with notifyFamily true, as the move dialog does with its tick box
//      "Gửi tin báo cho phụ huynh"; the service files one `class_change` message;
//   2. the delivery job `message.deliver` (deliverMessage) runs once with the fake channel, so the message
//      shows as "sent" with its rendered text ("Trung tâm xin thông báo học viên … đã được chuyển từ lớp …").
//
// Where to look: /staff/messages (type "Chuyển lớp"; the filtered view `?type=class_change` is saved as
// /staff/messages/type-class-change) and the text on /staff/messages/:id.
//
//   NODE_OPTIONS=--conditions=react-server pnpm exec tsx --env-file-if-exists=.env.local scripts/design/demo-class-change-message.mts
//
// (The service modules import `server-only`; the `react-server` condition makes that a no-op outside Next.js.)
// Run it after the other demo steps. Safe to run again: it does nothing once a class_change message
// exists. Refuses a database that is not on localhost. Needs FEATURE_STUDENT_MOVE=on. Generated seed data only.
import { sql } from "drizzle-orm";
import { createDb } from "../../src/db/client";
import { withTenant } from "../../src/db/tenant";
import { moveStudentToClass } from "../../src/features/classes/move";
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
if (!["localhost", "127.0.0.1", "[::1]", "::1"].includes(host)) throw new Error("demo-class-change-message: DATABASE_URL must be a localhost database");

type Row = Record<string, string>;
const { db, close } = createDb(dbUrl!, { max: 2 });
try {
  const tenant = SEED_TENANTS.find((t) => t.subdomain === CENTER)!;
  const owner = tenant.users.find((u) => u.role === "owner")!;
  const ctx = { tenantId: tenant.id, userId: owner.id, role: "owner" as const, branchIds: tenant.branches.map((b) => b.id) };
  const pending: { messageId: string; after: Date }[] = [];
  const jobs: JobSender = {
    async sendDeliver(_tx, payload, startAfter) {
      pending.push({ messageId: payload.messageId, after: startAfter ?? new Date(0) });
    },
  };

  const done = await withTenant(ctx, async (tx) => (await tx.execute(sql`select 1 from message where tenant_id = ${tenant.id}::uuid and message_type = 'class_change' limit 1`)) as unknown as unknown[], db);
  if (done.length > 0) {
    console.log("Class change message demo data: a class_change message exists already, nothing to do.");
  } else {
    // The seed has one class per course and branch, and the make-up step adds GT-C with the only student of GT-B1
    // already on it (a make-up place), so this adds TN1-C: a second class of the TN1-A course with its coming sessions
    // two hours later, the same teacher and room (demo database only).
    await withTenant(
      ctx,
      async (tx) => {
        const made = (await tx.execute(sql`
          insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, room_id, start_date, planned_end_date, max_students, min_students, status)
          select a.tenant_id, a.branch_id, a.course_id, 'TN1-C', 'Tiếng Anh Thiếu nhi 1 – TN1-C', a.teacher_id, a.room_id,
                 a.start_date, a.planned_end_date, a.max_students, a.min_students, 'open'
            from class a where a.tenant_id = ${tenant.id}::uuid and a.code = 'TN1-A'
             and not exists (select 1 from class x where x.tenant_id = a.tenant_id and x.code = 'TN1-C')
          returning id::text as id`)) as unknown as Row[];
        if (made.length === 0) return;
        await tx.execute(sql`
          insert into class_pattern (tenant_id, branch_id, class_id, weekday, start_time, end_time, time_zone)
          select p.tenant_id, p.branch_id, ${made[0].id}::uuid, p.weekday, p.start_time + interval '2 hours', p.end_time + interval '2 hours', p.time_zone
            from class_pattern p join class a on a.id = p.class_id
           where a.tenant_id = ${tenant.id}::uuid and a.code = 'TN1-A'`);
        await tx.execute(sql`
          insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id, teacher_id, syllabus_lesson_id, status)
          select s.tenant_id, s.branch_id, ${made[0].id}::uuid, s.sequence_no, s.starts_at + interval '2 hours', s.ends_at + interval '2 hours',
                 s.room_id, s.teacher_id, s.syllabus_lesson_id, 'scheduled'
            from class_session s join class a on a.id = s.class_id
           where a.tenant_id = ${tenant.id}::uuid and a.code = 'TN1-A' and s.status = 'scheduled' and s.starts_at > now()`);
      },
      db,
    );
    // The move: the demo student of TN1-A to TN1-C.
    const pick = await withTenant(
      ctx,
      async (tx) =>
        (await tx.execute(sql`
          select f.id::text as from_id, t.id::text as to_id, ce.id::text as place_id, ce.student_id::text as student_id
            from class f join class t on t.tenant_id = f.tenant_id and t.code = 'TN1-C'
            join class_enrolment ce on ce.tenant_id = f.tenant_id and ce.class_id = f.id and ce.left_on is null
           where f.tenant_id = ${tenant.id}::uuid and f.code = 'TN1-A'
           order by ce.created_at, ce.id limit 1`)) as unknown as Row[],
      db,
    );
    if (pick.length === 0) throw new Error("demo-class-change-message: no TN1-A student to move");
    const { from_id, to_id, place_id, student_id } = pick[0];

    let consented = 0;
    await withTenant(
      ctx,
      async (tx) => {
        for (const link of tenant.records.studentGuardians.filter((l) => l.studentId === student_id)) {
          const had = (await tx.execute(sql`select 1 from consent_record
            where tenant_id = ${tenant.id} and student_id = ${link.studentId} and guardian_id = ${link.guardianId} and scope = 'messages' limit 1`)) as unknown as unknown[];
          if (had.length > 0) continue;
          await tx.execute(sql`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source, wording_version, recorded_by_user_id)
            values (${tenant.id}, ${link.studentId}, ${link.guardianId}, 'messages', 'granted', 'staff', 'mau-1', ${owner.id})`);
          consented += 1;
        }
      },
      db,
    );

    // Tomorrow in the tenant's zone (UTC+7); the service checks the date against the class sessions.
    const movedOn = new Date(Date.now() + 7 * 3_600_000 + 86_400_000).toISOString().slice(0, 10);
    const moved = await withTenant(
      ctx,
      (tx) => moveStudentToClass({ tx, jobs }, ctx, { classId: from_id, classEnrolmentId: place_id, toClassId: to_id, movedOn, lessonGapConfirmed: true, notifyFamily: true }),
      db,
    );
    if (!moved.ok) throw new Error(`demo-class-change-message: move refused (${moved.error.code})`);

    const channels = [createFakeQueueChannel("zalo"), createFakeQueueChannel("sms")];
    const outcomes: Record<string, number> = {};
    let clock = new Date();
    for (let guard = 0; pending.length > 0 && guard < 50; guard += 1) {
      const job = pending.shift()!;
      if (job.after.getTime() > clock.getTime()) clock = job.after;
      const outcome = await deliverMessage(
        { tenantId: tenant.id, messageId: job.messageId },
        { channels, jobs, db, now: () => clock, onUnexpectedError: (name) => console.warn(`  unexpected error in a delivery (${name})`) },
      );
      outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
    }
    console.log(`Class change message demo data: ${consented} consent(s) recorded, move outcome ${moved.data.message}; delivery outcomes ${JSON.stringify(outcomes)}.`);
  }
} finally {
  await close();
}
