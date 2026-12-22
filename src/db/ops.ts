// Operational reads for health checks, metrics and queue alerts (issue #183, ADR 0016). Counts
// and ages only: no names, phone numbers, message text or payloads leave this module. The app
// role reads the pg-boss tables (ADR 0011 §7); `message` is read per tenant through
// withSystemActor, so row-level security applies and no cross-tenant data is ever mixed.
import { sql } from "drizzle-orm";
import { getDb, type Db } from "./client";
import { withSystemActor } from "./tenant";
import { DELIVER_QUEUE, PGBOSS_SCHEMA, SWEEP_QUEUE } from "@/lib/messaging/queue/queues";

const JOB = sql.raw(`"${PGBOSS_SCHEMA}".job`);

/** `select 1`: can the app reach its database. */
export async function pingDatabase(db: Db = getDb()): Promise<boolean> {
  try {
    await db.execute(sql`select 1`);
    return true;
  } catch {
    return false;
  }
}

/**
 * Seconds since the worker last completed a `message.sweep` job (scheduled every minute), or null
 * when there is none. The sweep doubles as the worker's heartbeat: no schema change, and a dead
 * worker stops completing it.
 */
export async function workerHeartbeatAgeSeconds(db: Db = getDb()): Promise<number | null> {
  const rows = (await db.execute(
    sql`select extract(epoch from (now() - max(completed_on)))::float8 as age
          from ${JOB} where name = ${SWEEP_QUEUE} and state = 'completed'`,
  )) as unknown as { age: number | null }[];
  const age = rows[0]?.age;
  return age === null || age === undefined ? null : Math.max(0, Number(age));
}

/**
 * `ANALYZE` each table (planner statistics), one statement per table outside any transaction, so
 * one refusal (the app role must own the table or hold MAINTAIN) does not stop the others.
 * Never throws: returns the tables it could not analyze. Names are checked (lower-case snake
 * case) because ANALYZE takes an identifier, not a parameter.
 */
export async function analyzeTables(tables: readonly string[], db: Db = getDb()): Promise<string[]> {
  const failed: string[] = [];
  for (const table of tables) {
    try {
      if (!/^[a-z][a-z0-9_]*$/.test(table)) throw new Error("bad table name");
      await db.execute(sql.raw(`analyze "${table}"`));
    } catch {
      failed.push(table);
    }
  }
  return failed;
}

export type QueueSnapshot = {
  /** Jobs per queue and state (all states pg-boss keeps, so the table is small and bounded). */
  jobs: { queue: string; state: string; count: number }[];
  /** Age in seconds of the oldest delivery job that is due and not yet taken; null when none. */
  oldestPendingSeconds: number | null;
};

export async function queueSnapshot(db: Db = getDb()): Promise<QueueSnapshot> {
  const jobs = (await db.execute(
    sql`select name as queue, state::text as state, count(*)::int as count
          from ${JOB} where state in ('created', 'retry', 'active', 'failed')
         group by name, state order by name, state`,
  )) as unknown as { queue: string; state: string; count: number }[];
  const oldest = (await db.execute(
    sql`select extract(epoch from (now() - min(start_after)))::float8 as age
          from ${JOB}
         where name = ${DELIVER_QUEUE} and state in ('created', 'retry') and start_after <= now()`,
  )) as unknown as { age: number | null }[];
  const age = oldest[0]?.age;
  return {
    jobs: jobs.map((j) => ({ queue: j.queue, state: j.state, count: Number(j.count) })),
    oldestPendingSeconds: age === null || age === undefined ? null : Math.max(0, Number(age)),
  };
}

/** Messages of one tenant that ended `failed` within the last `windowMinutes`. A count, nothing else. */
export async function failedMessageCount(tenantId: string, windowMinutes: number, db?: Db): Promise<number> {
  return withSystemActor(
    tenantId,
    async (tx) => {
      const rows = (await tx.execute(
        sql`select count(*)::int as n from message
             where status = 'failed' and updated_at > now() - make_interval(mins => ${windowMinutes})`,
      )) as unknown as { n: number }[];
      return Number(rows[0]?.n ?? 0);
    },
    db,
  );
}
