// Demo-only data for the approval queue (#130), in the throwaway demo database only. The shared seed
// sends every message type automatically, so /staff/messages/approval would be empty. This script
// sets one type ("Xin đồng ý nhận tin") to staff approval, the way Settings → Mẫu tin nhắn does,
// files consent requests for a few demo students of each branch through the real enqueue step, and
// runs the real delivery step once with the fake channel: the messages end up "Chờ duyệt" with their
// text. One of them is then discarded through the real approval service, so the message log also
// shows an "Đã bỏ (không gửi)" message.
//
//   NODE_OPTIONS=--conditions=react-server pnpm exec tsx --env-file-if-exists=.env.local scripts/design/demo-approval-queue.mts
//
// Safe to run again (the messages are filed once). Refuses a database that is not on localhost.
// Generated seed data only. The shared seed and the tests are untouched.
import { sql } from "drizzle-orm";
import { createDb } from "../../src/db/client";
import { withTenant } from "../../src/db/tenant";
import { discardMessages } from "../../src/features/message-approval/service";
import { createFakeQueueChannel } from "../../src/lib/messaging/queue/channels";
import { deliverMessage } from "../../src/lib/messaging/queue/deliver";
import { enqueueMessage } from "../../src/lib/messaging/queue/enqueue";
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
if (!["localhost", "127.0.0.1", "[::1]", "::1"].includes(host)) throw new Error("demo-approval-queue: DATABASE_URL must be a localhost database");

const TYPE = "consent_request";
const PER_BRANCH = 2;

const { db, close } = createDb(dbUrl!, { max: 2 });
try {
  const tenant = SEED_TENANTS.find((t) => t.subdomain === CENTER)!;
  const owner = tenant.users.find((u) => u.role === "owner")!;
  const ctx = { tenantId: tenant.id, userId: owner.id, role: "owner" as const, branchIds: tenant.branches.map((b) => b.id) };
  const r = tenant.records;

  const pending: { messageId: string; after: Date }[] = [];
  const jobs: JobSender = {
    async sendDeliver(_tx, payload, startAfter) {
      pending.push({ messageId: payload.messageId, after: startAfter ?? new Date(0) });
    },
  };

  const picks = tenant.branches.flatMap((b) =>
    r.students
      .filter((s) => s.branchId === b.id && r.studentGuardians.some((l) => l.studentId === s.id))
      .slice(0, PER_BRANCH)
      .map((s) => ({ branchId: b.id, studentId: s.id, guardianId: r.studentGuardians.find((l) => l.studentId === s.id)!.guardianId })),
  );

  await withTenant(
    ctx,
    async (tx) => {
      await tx.execute(sql`delete from message_setting where tenant_id = ${tenant.id} and message_type = ${TYPE}`);
      await tx.execute(
        sql`insert into message_setting (tenant_id, message_type, sending_mode, enabled, updated_by) values (${tenant.id}, ${TYPE}, 'staff_approval', true, ${owner.id})`,
      );
      for (const p of picks) {
        await enqueueMessage(
          tx,
          ctx,
          { type: TYPE, branchId: p.branchId, studentId: p.studentId, recipient: { kind: "guardian", guardianId: p.guardianId }, relatedId: p.studentId },
          jobs,
        );
      }
    },
    db,
  );

  // Also deliver any message of this type that still waits to be delivered (a run that stopped halfway).
  await withTenant(
    ctx,
    async (tx) => {
      const rows = (await tx.execute(sql`select id, send_after from message where tenant_id = ${tenant.id} and message_type = ${TYPE} and status in ('queued', 'held_quiet_hours')`)) as unknown as { id: string; send_after: Date }[];
      for (const row of rows) if (!pending.some((j) => j.messageId === row.id)) pending.push({ messageId: row.id, after: new Date(row.send_after) });
    },
    db,
  );

  const channels = [createFakeQueueChannel("zalo"), createFakeQueueChannel("sms")];
  const filed = pending.length; // staff get no id back from enqueueMessage; the delivery jobs name the new messages
  let clock = new Date();
  const delivered = new Set<string>();
  while (pending.length > 0 && delivered.size < 50) {
    const job = pending.shift()!;
    const messageId = job.messageId;
    if (job.after.getTime() > clock.getTime()) clock = job.after; // a message held by quiet hours is delivered at its release time, as the worker would
    if (delivered.has(messageId)) continue; // a later job for the same message (a retry, a hold) is left to the worker
    delivered.add(messageId);
    const outcome = await deliverMessage({ tenantId: tenant.id, messageId }, { channels, jobs, db, now: () => clock, onUnexpectedError: (name) => console.warn(`  unexpected error in a delivery (${name})`) });
    console.log(`  delivery: ${outcome}`);
  }

  // Discard one waiting message (only when none is discarded yet, so a second run changes nothing).
  let discarded = 0;
  await withTenant(
    ctx,
    async (tx) => {
      const done = (await tx.execute(sql`select 1 from message where tenant_id = ${tenant.id} and message_type = ${TYPE} and approval_decision = 'discarded' limit 1`)) as unknown as unknown[];
      if (done.length > 0) return;
      const waiting = (await tx.execute(
        sql`select id from message where tenant_id = ${tenant.id} and message_type = ${TYPE} and status = 'waiting_approval' order by created_at, id limit 1`,
      )) as unknown as { id: string }[];
      if (waiting.length === 0) return;
      const res = await discardMessages({ tx, jobs }, ctx, { ids: [waiting[0].id] });
      if (res.ok) discarded = res.data.done;
    },
    db,
  );
  console.log(`demo-approval-queue: ${TYPE} waits for staff approval; ${filed} message(s) filed, ${discarded} discarded`);
} finally {
  await close();
}
process.exit(0);
