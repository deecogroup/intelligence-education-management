// Demo-only data for the review queue of parents' absence messages (#134), in the throwaway demo database only. The
// shared seed has no incoming message and the clickable demo has no worker, so /staff/absences/review would be
// empty. It adds four made-up families to a class of the first branch, links a fake Zalo sender, records the consents,
// stores messages with the real storing function and reads them with the real job and the fake AI:
//
//   1. still unclear and no question left, with a later picture beside it;
//   2. a question the parent did not answer (the real sweep, run two days ahead);
//   3. an ordinary question, not about an absence;
//   4. an unclear report for a class today, so the roster of that class shows the flag (lessons of today and
//      tomorrow are added when the class TN1-A has none).
//
//   NODE_OPTIONS=--conditions=react-server pnpm exec tsx --env-file-if-exists=.env.local scripts/design/demo-absence-review.mts
//
// Safe to run again (it does nothing once its first message exists). Refuses a database that is not on localhost.
// Generated seed data only. The center's settings are left as they were.
import { sql } from "drizzle-orm";
import { createDb, type Tx } from "../../src/db/client";
import { withSystemActor, withTenant } from "../../src/db/tenant";
import { processInboundMessages, sweepAbsenceConversations } from "../../src/features/absence-messages/service";
import { createFakeAbsenceAi } from "../../src/lib/ai/absence/fake";
import { storeInboundMessage } from "../../src/lib/messaging/inbound/store";
import type { IncomingContent } from "../../src/lib/messaging/inbound/zalo-event";
import { SEED_TENANTS } from "../db/seed-data.mts";
import { CENTER } from "./lib.mts";

const dbUrl = process.env.DATABASE_URL ?? "";
let host = "";
try {
  host = new URL(dbUrl).hostname;
} catch {
  // Falls through to the refusal below.
}
if (!["localhost", "127.0.0.1", "[::1]", "::1"].includes(host)) throw new Error("demo-absence-review: DATABASE_URL must be a localhost database");

const PREFIX = "demo134-";
const SETTINGS = ["absence.ai_enabled", "absence.max_follow_ups"] as const;
type Pick = { student_id: string; guardian_id: string };

const { db, close } = createDb(dbUrl, { max: 2 });
try {
  const tenant = SEED_TENANTS.find((t) => t.subdomain === CENTER)!;
  const [branch] = tenant.branches.map((b) => b.id);
  const owner = tenant.users.find((u) => u.role === "owner")!;
  const ctx = { tenantId: tenant.id, userId: owner.id, role: "owner" as const, branchIds: tenant.branches.map((b) => b.id) };
  const asOwner = <T,>(fn: (tx: Tx) => Promise<T>) => withTenant(ctx, fn, db);
  const query = <T,>(tx: Tx, q: ReturnType<typeof sql>) => tx.execute(q) as unknown as Promise<T[]>;

  const done = await asOwner((tx) => query(tx, sql`select 1 from inbound_message where external_id like ${`${PREFIX}%`} limit 1`));
  if (done.length > 0) {
    console.log("demo-absence-review: already done");
  } else {
    // Four made-up families of one child each, on a seed class of the first branch (the seed's own parents are few).
    const cls = tenant.records.schedule.classes.find((c) => c.code === "TN1-A")!;
    const names = ["Bông", "Mít", "Na", "Ổi"];
    const picks = await asOwner(async (tx) => {
      const made: Pick[] = [];
      for (const [i, name] of names.entries()) {
        const [s] = await query<{ id: string }>(
          tx,
          sql`insert into student (tenant_id, branch_id, student_code, status, full_name)
              values (${tenant.id}, ${branch}, ${`DEMO134-${i + 1}`}, 'enrolled', ${`Bé ${name} (Mẫu)`}) returning id`,
        );
        const [g] = await query<{ id: string }>(
          tx,
          sql`insert into guardian (tenant_id, full_name, phone) values (${tenant.id}, ${`Phụ huynh bé ${name} (Mẫu)`}, ${`010013400${i + 1}`}) returning id`,
        );
        await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship) values (${tenant.id}, ${s.id}, ${g.id}, 'mother')`);
        const [e] = await query<{ id: string }>(
          tx,
          sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
              select c.tenant_id, c.branch_id, ${s.id}, c.course_id, c.start_date from class c where c.id = ${cls.id} returning id`,
        );
        await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
                             select c.tenant_id, c.branch_id, c.id, ${e.id}, ${s.id}, c.start_date from class c where c.id = ${cls.id}`);
        made.push({ student_id: s.id, guardian_id: g.id });
      }
      // Lessons for "today" and "tomorrow" (the messages name these days), when the class has none.
      for (const offset of [0, 1]) {
        await tx.execute(sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, teacher_id, status)
                             select c.tenant_id, c.branch_id, c.id, 1 + coalesce((select max(sequence_no) from class_session where class_id = c.id), 0),
                                    x.at, x.at + interval '90 minutes', c.teacher_id, 'scheduled'
                               from class c join tenant t on t.id = c.tenant_id
                              cross join lateral (select (now() at time zone t.time_zone)::date + ${offset}::int as day) d
                              cross join lateral (select case when ${offset}::int = 0
                                                              then greatest((d.day + time '00:00') at time zone t.time_zone, now() - interval '1 minute')
                                                              else (d.day + time '18:00') at time zone t.time_zone end as at) x
                              where c.id = ${cls.id}
                                and not exists (select 1 from class_session o where o.class_id = c.id and o.status <> 'cancelled'
                                                   and (o.starts_at at time zone t.time_zone)::date = d.day)`);
      }
      return made;
    });
    const [today, followUps, unanswered, ordinary] = picks;

    const before = await asOwner((tx) =>
      query<{ key: string; value: unknown }>(tx, sql`select key, value from tenant_setting where key in (${sql.join(SETTINGS.map((k) => sql`${k}`), sql`, `)})`),
    );
    const set = (key: (typeof SETTINGS)[number], value: unknown) =>
      asOwner(async (tx) => {
        await tx.execute(sql`delete from tenant_setting where key = ${key}`);
        if (value !== undefined) await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${tenant.id}, ${key}, ${JSON.stringify(value)}::jsonb)`);
      });

    for (const p of picks) {
      await asOwner(async (tx) => {
        for (const scope of ["messages", "data_use"]) {
          await tx.execute(sql`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source, wording_version, recorded_by_user_id)
                               select ${tenant.id}, ${p.student_id}, ${p.guardian_id}, ${scope}, 'granted', 'staff', 'demo-134', ${owner.id}
                                where not exists (select 1 from consent_record c where c.student_id = ${p.student_id} and c.scope = ${scope})`);
        }
      });
      // A link is written by the system actor only.
      await withSystemActor(
        tenant.id,
        (tx) =>
          tx.execute(sql`insert into guardian_channel_link (tenant_id, guardian_id, channel, external_user_id, source)
                         values (${tenant.id}, ${p.guardian_id}, 'zalo', ${`${PREFIX}${p.guardian_id}`}, 'simulator')`),
        db,
      );
    }

    const jobs = { sendDeliver: async () => {}, sendInboundProcess: async () => {} };
    let n = 0;
    const receive = async (p: Pick, content: IncomingContent) => {
      await storeInboundMessage(tenant.id, { externalId: `${PREFIX}${++n}`, senderId: `${PREFIX}${p.guardian_id}`, sentAt: new Date(), content }, db, { enabled: false });
      if (content.type === "text") {
        const outcome = await processInboundMessages({ tenantId: tenant.id, guardianId: p.guardian_id }, { ai: createFakeAbsenceAi(), jobs, db });
        console.log(`  message ${n}: ${outcome}`);
      }
    };

    try {
      await set("absence.ai_enabled", true);
      // The unanswered question first: the sweep hands over every question that is due.
      await set("absence.max_follow_ups", 2);
      await receive(unanswered, { type: "text", text: "Mai con nghỉ nhé cô" });
      await sweepAbsenceConversations(tenant.id, { jobs, db, now: () => new Date(Date.now() + 2 * 86_400_000) });
      await set("absence.max_follow_ups", 0);
      await receive(followUps, { type: "text", text: "Mai con nghỉ nhé cô" });
      await receive(followUps, { type: "unsupported", event: "user_send_image", caption: null });
      await receive(today, { type: "text", text: "Hôm nay con nghỉ nhé cô" });
      await receive(ordinary, { type: "text", text: "Cho hỏi lịch học tuần sau ạ?" });
    } finally {
      for (const key of SETTINGS) await set(key, before.find((s) => s.key === key)?.value);
    }
    const [{ items }] = await asOwner((tx) =>
      query<{ items: number }>(tx, sql`select count(*)::int as items from absence_conversation where state = 'needs_review'`),
    );
    console.log(`demo-absence-review: ${items} unclear reports and one ordinary message wait for staff`);
  }
} finally {
  await close();
}
process.exit(0);
