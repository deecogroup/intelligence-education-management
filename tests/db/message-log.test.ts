// The message log (issue #131, migration 0096, ADR 0011 §3e) against the database, as the APP
// role: who reads `message` (owner and branch managers of the branch only), the retry by hand
// (once, failed rows only, not send_unknown, owner or branch manager of the branch, nothing else
// changes), the new columns' checks, the audit actions, and the rollback. Every case runs in one
// transaction that is rolled back, so nothing is kept (a retried row would block ROLLBACK_0096's
// down script in other files if it were committed).
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { MESSAGE_ERRORS, MESSAGE_RETRYABLE_ERRORS, type StaffRole } from "@/db/schema";
import { setRequestContext } from "@/db/tenant";
import { contextSettings, type RequestContext } from "@/db/context";
import { writeAudit } from "@/lib/audit/write";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { sentMessageSeedId } from "../../scripts/db/seed-lib.mts";
import { actionsRestoredBy } from "./audit-rollback";
import { UP_0094 } from "./rollback-0094";
import { CLEAR_0096, DOWN_0096, REAPPLY_0096, ROLLBACK_0096, UP_0096 } from "./rollback-0096";

const [A, B] = SEED_TENANTS;
type SeedTenant = (typeof SEED_TENANTS)[number];
const [B1, B2] = A.branches.map((b) => b.id);

const userOf = (role: StaffRole, t: SeedTenant = A) => t.users.find((x) => x.role === role)!;
function staff(role: StaffRole, t: SeedTenant = A): RequestContext {
  const u = userOf(role, t);
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
}
const system = (t: SeedTenant = A): RequestContext => ({
  actorType: "system",
  tenantId: t.id,
  userId: null,
  role: null,
  branchIds: t.branches.map((b) => b.id),
});

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

async function rows<T>(db: Db | Tx, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}

class Rollback extends Error {}
async function scenario<T>(fn: (tx: Tx, as: (c: RequestContext) => Promise<void>) => Promise<T>): Promise<T> {
  let result: T | undefined;
  try {
    await app.db.transaction(async (tx) => {
      result = await fn(tx, (c) => setRequestContext(tx, c));
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result as T;
}

/** The Postgres error code (and message) of a statement run in a savepoint, or null when it passed. */
async function attempt(tx: Tx, fn: (sp: Tx) => Promise<unknown>): Promise<{ code: string; message: string } | null> {
  try {
    await tx.transaction(async (sp) => {
      await fn(sp);
    });
    return null;
  } catch (e) {
    const c = (e as { cause?: { code?: string; message?: string } }).cause ?? (e as { code?: string; message?: string });
    return { code: String(c.code), message: String(c.message) };
  }
}

/**
 * As the owner then the system actor: a consent request to a linked guardian of a student whose
 * home branch is `branchId`, recorded `failed` with `code`. Returns the message id.
 */
async function failedMessage(
  tx: Tx,
  as: (c: RequestContext) => Promise<void>,
  branchId: string,
  code: (typeof MESSAGE_ERRORS)[number] = "send_failed",
  t: SeedTenant = A,
  skip = 0,
): Promise<string> {
  await as(staff("owner", t));
  const [p] = await rows<{ student_id: string; guardian_id: string }>(
    tx,
    sql`select s.id as student_id, sg.guardian_id
          from student s join student_guardian sg on sg.student_id = s.id
         where s.branch_id = ${branchId}
           and not exists (select 1 from message m where m.student_id = s.id and m.message_type = 'consent_request')
         order by s.id, sg.guardian_id offset ${skip} limit 1`,
  );
  expect(p, "a seeded student with a linked guardian").toBeTruthy();
  await as(system(t));
  const [m] = await rows<{ id: string }>(
    tx,
    sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id)
        values (${t.id}, ${branchId}, 'consent_request', 'guardian', ${p.student_id}, ${p.guardian_id}, 'student', ${p.student_id})
        returning id`,
  );
  await tx.execute(
    code === "send_unknown"
      ? sql`update message set status = 'sending', attempts = 1, last_attempt_at = now(), channel = 'fake' where id = ${m.id}`
      : sql`update message set attempts = 1, last_attempt_at = now(), channel = 'fake',
                               rendered_text = 'Văn bản mẫu (giả)' where id = ${m.id}`,
  );
  await tx.execute(sql`update message set status = 'failed', last_error_code = ${code} where id = ${m.id}`);
  return m.id;
}

type Row = {
  status: string;
  last_error_code: string | null;
  retried_at: string | null;
  retried_by: string | null;
  retry_error_code: string | null;
  rendered_text: string | null;
  attempts: number;
  send_after_is_now: boolean;
};
async function readAsSystem(tx: Tx, as: (c: RequestContext) => Promise<void>, id: string, t: SeedTenant = A): Promise<Row> {
  await as(system(t));
  const [r] = await rows<Row>(
    tx,
    sql`select status, last_error_code, retried_at::text, retried_by, retry_error_code, rendered_text, attempts,
               send_after = now() as send_after_is_now
          from message where id = ${id}`,
  );
  return r;
}

/** The retry a service runs (ADR 0011 §3e): one UPDATE, the row count says whether it happened. */
const retrySql = (id: string) =>
  sql`update message
         set status = 'queued', send_after = now(), last_error_code = null,
             retried_at = now(), retried_by = app_current_user_id(), retry_error_code = last_error_code
       where id = ${id} and status = 'failed' and retried_at is null and last_error_code <> 'send_unknown'
       returning id`;

describe("message log reads (#131 AC1, AC6)", () => {
  it("owner reads every branch, a branch manager only theirs; accountant, HR, sales and teacher read nothing; no other tenant", async () => {
    const seen = await scenario(async (tx, as) => {
      const m1 = await failedMessage(tx, as, B1);
      const m2 = await failedMessage(tx, as, B2);
      const out: Record<string, string[]> = {};
      const ctxs: [string, RequestContext][] = [
        ["owner", staff("owner")],
        ["branch_manager", staff("branch_manager")],
        ["accountant", staff("accountant")],
        ["hr", staff("hr")],
        ["sales", staff("sales")],
        ["teacher", staff("teacher")],
        ["ownerB", staff("owner", B)],
        ["system", system()],
      ];
      for (const [name, ctx] of ctxs) {
        await as(ctx);
        const r = await rows<{ id: string }>(tx, sql`select id from message where id in (${m1}, ${m2}) order by branch_id = ${B1} desc`);
        out[name] = r.map((x) => (x.id === m1 ? "b1" : "b2"));
      }
      return out;
    });
    expect(seen).toEqual({
      owner: ["b1", "b2"],
      branch_manager: ["b1"],
      accountant: [],
      hr: [],
      sales: [],
      teacher: [],
      ownerB: [],
      system: ["b1", "b2"],
    });
  });

  it("the log's keyset indexes exist (tenant, [branch|student], created_at DESC, id DESC)", async () => {
    const idx = await scenario(async (tx) =>
      rows<{ indexname: string; indexdef: string }>(
        tx,
        sql`select indexname, indexdef from pg_indexes
             where tablename = 'message'
               and indexname in ('message_tenant_created_idx', 'message_tenant_branch_created_idx', 'message_tenant_student_created_idx',
                                 'message_tenant_retried_by_idx')
             order by indexname`,
      ),
    );
    expect(idx.map((i) => i.indexname)).toEqual([
      "message_tenant_branch_created_idx",
      "message_tenant_created_idx",
      "message_tenant_retried_by_idx",
      "message_tenant_student_created_idx",
    ]);
    for (const i of idx.filter((x) => x.indexname !== "message_tenant_retried_by_idx")) {
      expect(i.indexdef).toMatch(/created_at DESC NULLS LAST, id DESC NULLS LAST\)$/);
    }
  });
});

describe("retry by hand (#131 AC4)", () => {
  it("the owner retries a failed message once: queued now, last error kept as retry_error_code, text and attempts unchanged", async () => {
    const out = await scenario(async (tx, as) => {
      const id = await failedMessage(tx, as, B1, "invalid_phone");
      await as(staff("owner"));
      const first = await rows<{ id: string }>(tx, retrySql(id));
      const second = await rows<{ id: string }>(tx, retrySql(id));
      const row = await readAsSystem(tx, as, id);
      return { first: first.length, second: second.length, row };
    });
    expect(out.first).toBe(1);
    expect(out.second).toBe(0);
    expect(out.row).toMatchObject({
      status: "queued",
      last_error_code: null,
      retried_by: userOf("owner").id,
      retry_error_code: "invalid_phone",
      rendered_text: "Văn bản mẫu (giả)",
      attempts: 1,
      send_after_is_now: true,
    });
    expect(out.row.retried_at).not.toBeNull();
  });

  it("a branch manager retries in their branch only; accountant, HR, sales, teacher and another tenant's owner change nothing", async () => {
    const out = await scenario(async (tx, as) => {
      const m1 = await failedMessage(tx, as, B1);
      const m2 = await failedMessage(tx, as, B2);
      const counts: Record<string, number> = {};
      for (const role of ["accountant", "hr", "sales", "teacher"] as const) {
        await as(staff(role));
        counts[role] = (await rows(tx, retrySql(m1))).length + (await rows(tx, retrySql(m2))).length;
      }
      await as(staff("owner", B));
      counts.ownerB = (await rows(tx, retrySql(m1))).length + (await rows(tx, retrySql(m2))).length;
      await as(staff("branch_manager"));
      counts.bmOtherBranch = (await rows(tx, retrySql(m2))).length;
      counts.bmOwnBranch = (await rows(tx, retrySql(m1))).length;
      const r1 = await readAsSystem(tx, as, m1);
      const r2 = await readAsSystem(tx, as, m2);
      return { counts, s1: r1.status, by1: r1.retried_by, s2: r2.status };
    });
    expect(out.counts).toEqual({ accountant: 0, hr: 0, sales: 0, teacher: 0, ownerB: 0, bmOtherBranch: 0, bmOwnBranch: 1 });
    expect(out).toMatchObject({ s1: "queued", by1: userOf("branch_manager").id, s2: "failed" });
  });

  it("refuses a send_unknown message, a message not failed, and a second retry after the worker failed it again", async () => {
    const out = await scenario(async (tx, as) => {
      const unknown = await failedMessage(tx, as, B1, "send_unknown");
      const other = await failedMessage(tx, as, B1, "send_failed", A, 1);
      await as(system());
      const [queued] = await rows<{ id: string }>(
        tx,
        sql`select id from message where id <> ${unknown} and id <> ${other} and status = 'queued' limit 1`,
      );
      await as(staff("owner"));
      const unknownCount = (await rows(tx, retrySql(unknown))).length;
      // Without the service's WHERE, the policy alone: still nothing for send_unknown.
      const unknownRaw = (
        await rows(
          tx,
          sql`update message set status = 'queued', send_after = now(), last_error_code = null, retried_at = now(),
                                 retried_by = app_current_user_id(), retry_error_code = 'send_failed'
               where id = ${unknown} returning id`,
        )
      ).length;
      const otherFirst = (await rows(tx, retrySql(other))).length;
      // The worker fails it again; a second retry matches nothing (policy: retried_at is set).
      await as(system());
      await tx.execute(sql`update message set status = 'failed', last_error_code = 'send_failed' where id = ${other}`);
      await as(staff("owner"));
      const again = (
        await rows(
          tx,
          sql`update message set status = 'queued', send_after = now(), last_error_code = null
               where id = ${other} returning id`,
        )
      ).length;
      const queuedCount = queued ? (await rows(tx, sql`update message set send_after = now() where id = ${queued.id} returning id`)).length : 0;
      return { unknownCount, unknownRaw, otherFirst, again, queuedCount };
    });
    expect(out).toEqual({ unknownCount: 0, unknownRaw: 0, otherFirst: 1, again: 0, queuedCount: 0 });
  });

  it("the guard admits only the exact retry: no other column, no backdating, no other user, no other target status", async () => {
    const errs = await scenario(async (tx, as) => {
      const id = await failedMessage(tx, as, B1);
      await as(staff("owner"));
      const base = sql`status = 'queued', send_after = now(), last_error_code = null, retried_at = now(), retry_error_code = 'send_failed'`;
      const out: Record<string, string | null> = {};
      const run = async (name: string, q: ReturnType<typeof sql>) => {
        const e = await attempt(tx, (sp) => sp.execute(q));
        out[name] = e ? e.code : null;
      };
      await run("text", sql`update message set ${base}, retried_by = app_current_user_id(), rendered_text = 'Khác (giả)' where id = ${id}`);
      await run("cost", sql`update message set ${base}, retried_by = app_current_user_id(), cost_vnd = 0 where id = ${id}`);
      await run("backdated", sql`update message set status = 'queued', send_after = now(), last_error_code = null,
                                    retried_at = now() - interval '1 day', retried_by = app_current_user_id(),
                                    retry_error_code = 'send_failed' where id = ${id}`);
      await run("later", sql`update message set status = 'queued', send_after = now() + interval '1 day', last_error_code = null,
                                retried_at = now(), retried_by = app_current_user_id(), retry_error_code = 'send_failed' where id = ${id}`);
      await run("wrongCode", sql`update message set ${sql.raw("status = 'queued', send_after = now(), last_error_code = null, retried_at = now(), retry_error_code = 'rejected'")},
                                    retried_by = app_current_user_id() where id = ${id}`);
      await run("keepsError", sql`update message set status = 'queued', send_after = now(), retried_at = now(),
                                     retried_by = app_current_user_id(), retry_error_code = 'send_failed' where id = ${id}`);
      await run("otherUser", sql`update message set ${base}, retried_by = ${userOf("branch_manager").id} where id = ${id}`);
      await run("toSent", sql`update message set status = 'sent', sent_at = now(), cost_vnd = 0, retried_at = now(),
                                retried_by = app_current_user_id(), retry_error_code = 'send_failed' where id = ${id}`);
      await run("noRetryColumns", sql`update message set status = 'queued', send_after = now(), last_error_code = null where id = ${id}`);
      // And then the exact retry still works (nothing above was kept).
      await run("exact", sql`update message set ${base}, retried_by = app_current_user_id() where id = ${id}`);
      return out;
    });
    expect(errs).toEqual({
      text: "23514",
      cost: "23514",
      backdated: "23514",
      later: "23514",
      wrongCode: "23514",
      keepsError: "23514",
      // The BEFORE trigger runs before the policy's WITH CHECK, so the guard answers first; the
      // policy refuses the same rows (retried_by = the caller, status queued) as a second layer.
      otherUser: "23514",
      toSent: "23514",
      noRetryColumns: "23514",
      exact: null,
    });
  });

  it("the system actor cannot retry or touch the retry columns; it may set the masked phone, a masked number only", async () => {
    const errs = await scenario(async (tx, as) => {
      const id = await failedMessage(tx, as, B1);
      const retried = await failedMessage(tx, as, B1, "send_failed", A, 1);
      await as(staff("owner"));
      await rows(tx, retrySql(retried));
      await as(system());
      const out: Record<string, string | null> = {};
      const run = async (name: string, q: ReturnType<typeof sql>) => {
        const e = await attempt(tx, (sp) => sp.execute(q));
        out[name] = e ? e.code : null;
      };
      await run("systemRetry", sql`update message set status = 'queued', send_after = now(), last_error_code = null, retried_at = now(),
                                      retried_by = ${userOf("owner").id}, retry_error_code = 'send_failed' where id = ${id}`);
      await run("clearRetry", sql`update message set retried_at = null, retried_by = null, retry_error_code = null where id = ${retried}`);
      await run("fullPhone", sql`update message set recipient_phone_masked = '0901234567' where id = ${retried}`);
      await run("maskedPhone", sql`update message set status = 'sending', last_attempt_at = now(), attempts = 2,
                                     recipient_phone_masked = '*******567' where id = ${retried}`);
      await run("sentAfterRetry", sql`update message set status = 'sent', sent_at = now(), cost_vnd = 0 where id = ${retried}`);
      const [r] = await rows<{ status: string; retried_by: string; retry_error_code: string; recipient_phone_masked: string }>(
        tx,
        sql`select status, retried_by, retry_error_code, recipient_phone_masked from message where id = ${retried}`,
      );
      return { out, r };
    });
    expect(errs.out).toEqual({ systemRetry: "23514", clearRetry: "23514", fullPhone: "23514", maskedPhone: null, sentAfterRetry: null });
    expect(errs.r).toEqual({ status: "sent", retried_by: userOf("owner").id, retry_error_code: "send_failed", recipient_phone_masked: "*******567" });
  });

  it("MESSAGE_RETRYABLE_ERRORS is every error but send_unknown, and message_retry_check lists exactly them", async () => {
    expect([...MESSAGE_RETRYABLE_ERRORS].sort()).toEqual(MESSAGE_ERRORS.filter((e) => e !== "send_unknown").sort());
    const [c] = await scenario(async (tx) =>
      rows<{ def: string }>(tx, sql`select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'message_retry_check'`),
    );
    const listed = [...c.def.matchAll(/'([a-z_]+)'::text/g)].map((m) => m[1]).sort();
    expect(listed).toEqual([...MESSAGE_RETRYABLE_ERRORS].sort());
  });
});

describe("audit actions (#131 AC3, AC4)", () => {
  it("message.viewed and message.retried are stored for the owner's request, unrestricted, with their metadata", async () => {
    const out = await scenario(async (tx, as) => {
      const id = await failedMessage(tx, as, B1);
      await as(staff("branch_manager"));
      await writeAudit(tx, { action: "message.viewed", entityType: "message", entityId: id, branchId: B1, metadata: { source: "log" } });
      await writeAudit(tx, { action: "message.retried", entityType: "message", entityId: id, branchId: B1, metadata: { errorCode: "send_failed" } });
      const own = await rows<{ action: string; metadata: unknown; actor_user_id: string }>(
        tx,
        sql`select action, data as metadata, actor_user_id from audit_log where entity_id = ${id} order by action`,
      );
      const [cat] = await rows<{ v: string | null; r: string | null }>(
        tx,
        sql`select app_audit_action_category('message.viewed') as v, app_audit_action_category('message.retried') as r`,
      );
      return { own, cat };
    });
    expect(out.own).toEqual([
      { action: "message.retried", metadata: { errorCode: "send_failed" }, actor_user_id: userOf("branch_manager").id },
      { action: "message.viewed", metadata: { source: "log" }, actor_user_id: userOf("branch_manager").id },
    ]);
    expect(out.cat).toEqual({ v: null, r: null });
  });
});

describe("rollback of 0096 (drizzle/down/0096_message_log.sql)", () => {
  const state = async (tx: postgres.TransactionSql) =>
    (
      await tx`select (select string_agg(attname, ',' order by attname) from pg_attribute
                        where attrelid = 'message'::regclass and attnum > 0 and not attisdropped
                          and attname in ('recipient_phone_masked', 'retried_at', 'retried_by', 'retry_error_code')) as cols,
                      (select string_agg(indexname || ':' || indexdef, ' ' order by indexname) from pg_indexes
                        where tablename = 'message') as idx,
                      (select string_agg(conname || ':' || pg_get_constraintdef(oid), ' ' order by conname)
                         from pg_constraint where conrelid in ('message'::regclass, 'audit_log'::regclass)) as cons,
                      (select string_agg(policyname || ':' || coalesce(qual, '') || ':' || coalesce(with_check, ''), ' ' order by policyname)
                         from pg_policies where tablename = 'message') as pols,
                      (select md5(prosrc) from pg_proc where proname = 'message_guard') as guard,
                      (select string_agg(column_name, ',' order by column_name) from information_schema.column_privileges
                        where table_name = 'message' and grantee = 'iem_app' and privilege_type = 'UPDATE') as grants,
                      (select bool_and(relforcerowsecurity) from pg_class where oid in ('message'::regclass, 'audit_log'::regclass)) as forced`
    )[0] as { cols: string | null; idx: string; cons: string; pols: string; guard: string; grants: string; forced: boolean };
  let pg: postgres.Sql;
  beforeAll(() => {
    pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
  });
  afterAll(async () => {
    await pg?.end();
  });

  it("runs down and up again cleanly (inside one rolled-back transaction)", async () => {
    const seen: Awaited<ReturnType<typeof state>>[] = [];
    try {
      await pg.begin(async (tx) => {
        seen.push(await state(tx));
        // ROLLBACK_0096 runs ROLLBACK_0097 (#143, newer) first; REAPPLY_0096 = UP_0096 + REAPPLY_0097.
        await tx.unsafe(ROLLBACK_0096);
        seen.push(await state(tx));
        await tx.unsafe(REAPPLY_0096);
        seen.push(await state(tx));
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
    expect(seen[0].cols).toBe("recipient_phone_masked,retried_at,retried_by,retry_error_code");
    expect(seen[1].cols).toBeNull();
    expect(seen[1].idx).not.toContain("message_tenant_created_idx");
    expect(seen[1].idx).toContain(
      "message_tenant_branch_created_idx:CREATE INDEX message_tenant_branch_created_idx ON public.message USING btree (tenant_id, branch_id, created_at DESC NULLS LAST)",
    );
    expect(seen[1].cons).not.toContain("message.viewed");
    expect(seen[1].cons).not.toContain("message_retry_check");
    expect(seen[1].cons).toContain("makeup_credit.cancelled");
    expect(seen[1].cons).toContain("trial.booked"); // 0094's list
    expect(seen[1].pols).toContain("message_update:COALESCE((app_current_actor_type() = 'system'::text), false):COALESCE((app_current_actor_type() = 'system'::text), false)");
    expect(seen[1].guard).not.toBe(seen[0].guard);
    expect(seen[1].grants).not.toContain("retried");
    expect(seen.map((s) => s.forced)).toEqual([true, true, true]);
    expect(seen[2]).toEqual(seen[0]);
  });

  it("restores 0094_trial_booking's audit action list verbatim and adds exactly message.viewed and message.retried on top of it", () => {
    const listOf = (text: string) =>
      /ADD CONSTRAINT "audit_log_action_check" CHECK \("audit_log"\."action" in \([^;]*\)\);/.exec(text)?.[0];
    expect(listOf(DOWN_0096)).toBeDefined();
    expect(listOf(DOWN_0096)).toBe(listOf(UP_0094));
    const up = actionsRestoredBy(UP_0096);
    const before = actionsRestoredBy(DOWN_0096);
    expect(up.filter((a) => !before.includes(a))).toEqual(["message.viewed", "message.retried"]);
    expect(before.filter((a) => !up.includes(a))).toEqual([]);
  });

  it("refuses while audit_log holds message.viewed or a message was retried, on the real rollback path (owner role, no app context)", async () => {
    const errs: string[] = [];
    const set = async (tx: postgres.TransactionSql, ctx: RequestContext | null) => {
      const keys = contextSettings(system());
      const vals = ctx ? contextSettings(ctx) : null;
      for (const k of Object.keys(keys)) await tx`select set_config(${k}, ${vals ? vals[k] : ""}, true)`;
    };
    for (const kind of ["audit", "retried"] as const) {
      try {
        await pg.begin(async (tx) => {
          await tx.unsafe(CLEAR_0096);
          if (kind === "audit") {
            await set(tx, staff("owner"));
            await tx`insert into audit_log (tenant_id, action, entity_type, actor_type, actor_user_id, data)
                     values (${A.id}, 'message.viewed', 'message', 'user', ${userOf("owner").id}, '{"source":"log"}')`;
          } else {
            // A copy of the seeded sent message under the system context, failed, then retried by the owner.
            await set(tx, system());
            const [m] = await tx<{ id: string }[]>`
              insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type,
                                   related_id, occasion)
              select tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id, 'test0096'
                from message where id = ${sentMessageSeedId(A)}
              returning id`;
            await tx`update message set status = 'failed', last_error_code = 'send_failed' where id = ${m.id}`;
            await set(tx, staff("owner"));
            const r = await tx`update message set status = 'queued', send_after = now(), last_error_code = null, retried_at = now(),
                                         retried_by = app_current_user_id(), retry_error_code = last_error_code
                                where id = ${m.id} returning id`;
            expect(r.length).toBe(1);
          }
          await set(tx, null);
          try {
            await tx.unsafe(DOWN_0096);
            errs.push("passed");
          } catch (e) {
            errs.push((e as Error).message);
          }
          throw new Rollback();
        });
      } catch (e) {
        if (!(e instanceof Rollback)) throw e;
      }
    }
    expect(errs[0]).toMatch(/message\.viewed or message\.retried/);
    expect(errs[1]).toMatch(/retried by hand/);
  });
});
