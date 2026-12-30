// Two jobs for one parent at once (issue #136, ADR 0030 §2) on separate connections: one records, the other writes
// nothing and queues the job again. The case COMMITS a made-up family, so the owner removes it afterwards with
// forced row security lifted inside that transaction.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { setRequestContext } from "@/db/tenant";
import { processInboundMessages } from "@/features/absence-messages/service";
import type { ProcessDeps } from "@/features/absence-messages/types";
import { createFakeAbsenceAi } from "@/lib/ai/absence/fake";
import { A, family, rows, staff, system, type Family } from "./absence-family";

let app: { db: Db; close: () => Promise<void> };
let owner: { db: Db; close: () => Promise<void> };
let f: Family | undefined;
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
  owner = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
});

const TABLES = [
  "audit_log", "message", "inbound_message", "absence_conversation", "absence_report", "consent_record", "tenant_setting",
  "class_session", "class_enrolment", "enrolment", "student_guardian", "class", "student", "guardian",
];

async function cleanUp(tx: Tx, x: Family): Promise<void> {
  await setRequestContext(tx, staff("owner"));
  for (const t of TABLES) await tx.execute(sql.raw(`alter table ${t} no force row level security`));
  const students = sql`(${x.an}, ${x.left}, ${x.stranger})`;
  const parents = sql`(${x.guardian}, ${x.other})`;
  await tx.execute(sql`delete from message where student_id in ${students}`);
  await tx.execute(sql`delete from inbound_message where matched_guardian_id in ${parents}`);
  await tx.execute(sql`delete from absence_conversation where guardian_id in ${parents}`);
  await tx.execute(sql`delete from audit_log where action = 'absence.recorded' and data->>'studentId' = ${x.an}`);
  await tx.execute(sql`delete from absence_report where student_id in ${students}`);
  await tx.execute(sql`delete from consent_record where student_id in ${students}`);
  await tx.execute(sql`delete from tenant_setting where key = 'absence.ai_enabled'`);
  await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'absence.ai_enabled', 'true'::jsonb)`);
  await tx.execute(sql`delete from class_enrolment where class_id = ${x.classId}`);
  await tx.execute(sql`delete from enrolment where student_id in ${students}`);
  await tx.execute(sql`delete from class_session where class_id = ${x.classId}`);
  await tx.execute(sql`delete from class where id = ${x.classId}`);
  await tx.execute(sql`delete from student_guardian where student_id in ${students}`);
  await tx.execute(sql`delete from student where id in ${students}`);
  await tx.execute(sql`delete from guardian where id in ${parents}`);
  for (const t of TABLES) await tx.execute(sql.raw(`alter table ${t} force row level security`));
}

afterAll(async () => {
  if (f) await owner.db.transaction((tx) => cleanUp(tx, f!));
  await app?.close();
  await owner?.close();
});

describe("two jobs at once", () => {
  it("record the absence once and file one confirmation", async () => {
    f = await app.db.transaction(async (tx) => {
      const made = await family(tx);
      await setRequestContext(tx, staff("owner"));
      for (const scope of ["messages", "data_use"]) {
        await tx.execute(sql`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source, wording_version, recorded_by_user_id)
                             values (${A.id}, ${made.an}, ${made.guardian}, ${scope}, 'granted', 'staff', 'test', ${staff("owner").userId})`);
      }
      await setRequestContext(tx, system());
      await tx.execute(sql`insert into inbound_message (tenant_id, channel, external_id, sender_zalo_user_id, matched_guardian_id, body, received_at, status)
                           values (${A.id}, 'zalo', ${`test136-${randomUUID()}`}, 'fake-zalo-test', ${made.guardian}, 'Mai con nghỉ vì ốm', now(), 'received')`);
      return made;
    });

    // Both have read the message before either writes: the AI answers only once both have asked.
    let release!: () => void;
    const both = new Promise<void>((r) => (release = r));
    let calls = 0;
    const fake = createFakeAbsenceAi();
    const requeued: string[] = [];
    const deps: ProcessDeps = {
      ai: {
        name: "fake",
        async extract(input, signal) {
          if (++calls === 2) release();
          await both;
          return fake.extract(input, signal);
        },
      },
      jobs: { sendDeliver: async () => {}, sendInboundProcess: async (_tx, p) => void requeued.push(p.guardianId) },
      db: app.db,
    };
    const job = { tenantId: A.id, guardianId: f.guardian };
    const outcomes = await Promise.all([processInboundMessages(job, deps), processInboundMessages(job, deps)]);
    expect(outcomes.sort()).toEqual(["nothing_to_do", "recorded"]);
    expect(requeued).toEqual([f.guardian]);

    await app.db.transaction(async (tx) => {
      await setRequestContext(tx, system());
      expect(await rows(tx, sql`select 1 from message where guardian_id = ${f!.guardian} and message_type = 'absence_confirmation'`)).toHaveLength(1);
      expect(await rows(tx, sql`select state from absence_conversation where guardian_id = ${f!.guardian}`)).toEqual([{ state: "completed" }]);
      await setRequestContext(tx, staff("owner"));
      expect(await rows(tx, sql`select 1 from absence_report where student_id = ${f!.an}`)).toHaveLength(1);
    });
  });
});
