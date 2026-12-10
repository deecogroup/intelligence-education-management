// Closure re-plan (issue #102, migration 0117; defaults rows 20, 28, 253, 254): the schema the
// re-plan service writes through. class_session_tenant_class_starts_key leaves cancelled sessions
// out, so a session can be put back at the time of one cancelled for a closure (AC4) and never next
// to a live one; class_session.clash_flagged_at, the "needs fixing" flag of AC3, is written by
// planners only (a teacher's update may change only the status); the schedule_change reason
// `closure_removed`; the three audit actions; the rollback. Runs as the APP role; the rollback as
// the owner role. The service rules (which sessions, replacement dates, clash checks, batches) are
// TypeScript and tested with the #102 service (tests/db/closure-replan-service.test.ts, builder).
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import type { RequestContext, UserContext } from "@/db/context";
import { writeAudit } from "@/lib/audit";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { dropAuditRowsOutside } from "./audit-rollback";
import { REAPPLY_0114, ROLLBACK_0114 } from "./rollback-0114";
import { REAPPLY_0115, ROLLBACK_0115 } from "./rollback-0115";
import { REAPPLY_0116, ROLLBACK_0116 } from "./rollback-0116";
import { CLEAR_0117, DOWN_0117, REAPPLY_0117, ROLLBACK_0117, UP_0117 } from "./rollback-0117";
import { REAPPLY_0118, ROLLBACK_0118 } from "./rollback-0118";

const [A] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!;
function ctx(role: StaffRole, branchIds?: string[], t = A): UserContext {
  const u = user(role, t);
  return { tenantId: t.id, userId: u.id, role, branchIds: branchIds ?? (role === "owner" ? t.branches.map((b) => b.id) : u.branchIds) };
}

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
type PgErr = { code?: string; constraint?: string; message: string };
async function pgError(p: Promise<unknown>): Promise<PgErr> {
  try {
    await p;
  } catch (e) {
    const err = e as { message: string; cause?: { message?: string; code?: string; constraint_name?: string } };
    return { code: err.cause?.code, constraint: err.cause?.constraint_name, message: err.cause?.message ?? err.message };
  }
  throw new Error("expected the query to fail");
}
class Rollback extends Error {}
/** Run `fn` inside withTenant and roll back, so tests leave the seed intact. */
async function inRolledBack<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let result: T | undefined;
  try {
    await withTenant(
      c,
      async (tx) => {
        result = await fn(tx);
        throw new Rollback();
      },
      app.db,
    );
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result as T;
}
const failsTx = (tx: Tx, q: ReturnType<typeof sql>) => pgError(tx.transaction((sp) => sp.execute(q)));
const switchTo = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);

const sc = A.records.schedule;
const C1 = sc.classes.find((c) => c.code === "TN1-A")!; // branch 1, teacher T1 (the teacher login)

type Sess = { id: string; class_id: string; branch_id: string; starts_at: string; ends_at: string; room_id: string | null; teacher_id: string | null };
const cols = sql`id::text, class_id::text, branch_id::text, starts_at::text, ends_at::text, room_id::text, teacher_id::text`;
/** The class's last scheduled session (the seed's sessions run into 2027). */
async function lastOpenSession(tx: Tx, classId: string): Promise<Sess> {
  const [s] = await rows<Sess>(tx, sql`select ${cols} from class_session where class_id = ${classId} and status = 'scheduled' order by starts_at desc limit 1`);
  if (!s) throw new Error(`no open session in ${classId}`);
  return s;
}
/** Cancels `s` for a closure and logs it (as #101's cancel with reason center_closed). */
async function cancelForClosure(tx: Tx, s: Sess): Promise<string> {
  await tx.execute(sql`update class_session set status = 'cancelled', version = version + 1 where id = ${s.id}`);
  const [r] = await rows<{ id: string }>(
    tx,
    sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind,
          previous_starts_at, previous_ends_at, previous_room_id, previous_teacher_id, reason_code)
        values (${A.id}, ${s.branch_id}, ${s.class_id}, ${s.id}, 'cancelled',
          ${s.starts_at}::timestamptz, ${s.ends_at}::timestamptz, ${s.room_id}::uuid, ${s.teacher_id}::uuid, 'center_closed')
        returning id::text`,
  );
  return r.id;
}
/** A replacement one week after `s` (the class's teacher, no room), logged as `replacement`. */
async function replacementAfter(tx: Tx, s: Sess, cancelChangeId: string): Promise<Sess> {
  const [n] = await rows<Sess>(
    tx,
    sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, teacher_id)
        select ${A.id}, ${s.branch_id}, ${s.class_id}, max(sequence_no) + 1,
               ${s.starts_at}::timestamptz + interval '7 days', ${s.ends_at}::timestamptz + interval '7 days', ${s.teacher_id}::uuid
          from class_session where class_id = ${s.class_id}
        returning ${cols}`,
  );
  await tx.execute(
    sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind, starts_at, ends_at, room_id, teacher_id, replaces_change_id)
        values (${A.id}, ${n.branch_id}, ${n.class_id}, ${n.id}, 'replacement', ${n.starts_at}::timestamptz, ${n.ends_at}::timestamptz,
                NULL, ${n.teacher_id}::uuid, ${cancelChangeId}::uuid)`,
  );
  return n;
}

describe("one live session per class and start; cancelled ones left out (#102 AC4)", () => {
  it("a replacement moved back to its cancelled original's time is allowed and logged with reason closure_removed", async () => {
    const out = await inRolledBack(ctx("branch_manager"), async (tx) => {
      const s = await lastOpenSession(tx, C1.id);
      const cancelId = await cancelForClosure(tx, s);
      const r = await replacementAfter(tx, s, cancelId);
      // The restore: the replacement goes back to the original day, room and teacher.
      await tx.execute(
        sql`update class_session set status = 'moved', starts_at = ${s.starts_at}::timestamptz, ends_at = ${s.ends_at}::timestamptz,
                   room_id = ${s.room_id}::uuid, teacher_id = ${s.teacher_id}::uuid, version = version + 1
             where id = ${r.id}`,
      );
      const log = (reason: string) =>
        sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind,
              previous_starts_at, previous_ends_at, previous_room_id, previous_teacher_id,
              starts_at, ends_at, room_id, teacher_id, reason_code)
            values (${A.id}, ${r.branch_id}, ${r.class_id}, ${r.id}, 'moved',
              ${r.starts_at}::timestamptz, ${r.ends_at}::timestamptz, NULL, ${r.teacher_id}::uuid,
              ${s.starts_at}::timestamptz, ${s.ends_at}::timestamptz, ${s.room_id}::uuid, ${s.teacher_id}::uuid, ${reason})`;
      const badReason = await failsTx(tx, log("closure_gone"));
      await tx.execute(log("closure_removed"));
      const atStart = await rows<{ status: string }>(
        tx,
        sql`select status from class_session where class_id = ${s.class_id} and starts_at = ${s.starts_at}::timestamptz order by status`,
      );
      return { badReason, atStart: atStart.map((x) => x.status) };
    });
    expect(out.badReason.code).toBe("23514");
    expect(out.badReason.constraint).toBe("schedule_change_reason_code_check");
    expect(out.atStart).toEqual(["cancelled", "moved"]);
  });

  it("refuses a second live session at that start, and un-cancelling the original next to its put-back", async () => {
    const out = await inRolledBack(ctx("owner"), async (tx) => {
      const s = await lastOpenSession(tx, C1.id);
      const second = sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, teacher_id)
          select ${A.id}, ${s.branch_id}, ${s.class_id}, max(sequence_no) + 1, ${s.starts_at}::timestamptz, ${s.ends_at}::timestamptz, ${s.teacher_id}::uuid
            from class_session where class_id = ${s.class_id}`;
      const live = await failsTx(tx, second);
      await tx.execute(sql`update class_session set status = 'cancelled', version = version + 1 where id = ${s.id}`);
      await tx.execute(second); // next to a cancelled one: fine (no room, so no room check either)
      const uncancel = await failsTx(tx, sql`update class_session set status = 'scheduled' where id = ${s.id}`);
      return { live, uncancel };
    });
    for (const e of [out.live, out.uncancel]) {
      expect(e.code).toBe("23505");
      expect(e.constraint).toBe("class_session_tenant_class_starts_key");
    }
  });
});

describe("class_session.clash_flagged_at: the needs-fixing flag (#102 AC3)", () => {
  const flag = (id: string) => sql`update class_session set clash_flagged_at = now() where id = ${id} returning id`;
  const unflag = (id: string) => sql`update class_session set clash_flagged_at = null where id = ${id} returning id`;

  it("planners of the branch set and clear it; a teacher of the session cannot; HR, accountants and another branch's manager change nothing", async () => {
    const out = await inRolledBack(ctx("owner"), async (tx) => {
      const s = await lastOpenSession(tx, C1.id);
      const n = async (q: ReturnType<typeof sql>) => (await rows<{ id: string }>(tx, q)).length;
      const res: Record<string, unknown> = {};
      res.owner = await n(flag(s.id));
      await switchTo(tx, ctx("branch_manager"));
      res.managerClear = await n(unflag(s.id));
      res.managerSet = await n(flag(s.id));
      await switchTo(tx, ctx("teacher"));
      res.teacher = (await failsTx(tx, unflag(s.id))).code;
      for (const role of ["hr", "accountant"] as const) {
        await switchTo(tx, ctx(role));
        res[role] = await n(unflag(s.id));
      }
      await switchTo(tx, ctx("branch_manager", [A.branches[1].id]));
      res.otherBranch = await n(unflag(s.id));
      await switchTo(tx, ctx("owner"));
      const [still] = await rows<{ flagged: boolean }>(tx, sql`select clash_flagged_at is not null as flagged from class_session where id = ${s.id}`);
      res.stillFlagged = still.flagged;
      return res;
    });
    expect(out).toEqual({ owner: 1, managerClear: 1, managerSet: 1, teacher: "42501", hr: 0, accountant: 0, otherBranch: 0, stillFlagged: true });
  });

  it("the teacher still marks a flagged session taught (the flag is untouched)", async () => {
    const out = await inRolledBack(ctx("owner"), async (tx) => {
      // A session of the teacher login that is open for attendance now.
      const [s] = await rows<{ id: string }>(
        tx,
        sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, teacher_id, clash_flagged_at)
            select ${A.id}, ${B1}, ${C1.id}, max(sequence_no) + 1, now() - interval '10 minutes', now() + interval '80 minutes', ${C1.teacherId}::uuid, now()
              from class_session where class_id = ${C1.id}
            returning id::text`,
      );
      await switchTo(tx, ctx("teacher"));
      const done = await rows<{ id: string }>(tx, sql`update class_session set status = 'taught' where id = ${s.id} returning id`);
      await switchTo(tx, ctx("owner"));
      const [r] = await rows<{ status: string; flagged: boolean }>(
        tx,
        sql`select status, clash_flagged_at is not null as flagged from class_session where id = ${s.id}`,
      );
      return { updated: done.length, ...r };
    });
    expect(out).toEqual({ updated: 1, status: "taught", flagged: true });
  });

  it("has a partial index led by tenant_id for the class list count", async () => {
    const [ix] = await rows<{ def: string }>(app.db, sql`select indexdef as def from pg_indexes where indexname = 'class_session_tenant_flagged_idx'`);
    expect(ix.def).toMatch(/\(tenant_id, class_id\) WHERE \(clash_flagged_at IS NOT NULL\)/);
  });
});

describe("audit actions of the re-plan (#102 AC5)", () => {
  it("are general entries with dates, scope, counts and codes only", async () => {
    const r = await inRolledBack(ctx("branch_manager"), async (tx) => {
      const holidayId = crypto.randomUUID();
      const s = await lastOpenSession(tx, C1.id);
      await writeAudit(tx, {
        action: "holiday.sessions_replanned",
        entityType: "holiday",
        entityId: holidayId,
        branchId: B1,
        metadata: {
          startDate: "2027-02-08",
          endDate: "2027-02-14",
          scope: "branch",
          classCount: 2,
          cancelledCount: 3,
          replacementCount: 3,
          flaggedCount: 1,
          noSlotCount: 0,
          skippedCount: 0,
        },
      });
      await writeAudit(tx, {
        action: "holiday.sessions_restored",
        entityType: "holiday",
        entityId: holidayId,
        branchId: B1,
        metadata: { startDate: "2027-02-08", endDate: "2027-02-14", scope: "branch", classCount: 1, movedBackCount: 2, addedCount: 1, flaggedCount: 0, skippedCount: 0 },
      });
      await writeAudit(tx, {
        action: "class_session.flag_cleared",
        entityType: "class_session",
        entityId: s.id,
        branchId: B1,
        metadata: { classId: C1.id, startsAt: "2027-02-15T11:00:00.000Z", flaggedAt: "2026-12-10T02:00:00.000Z", problems: ["teacher", "no_room"] },
      });
      const bad = await writeAudit(tx, {
        action: "holiday.sessions_replanned",
        entityType: "holiday",
        entityId: holidayId,
        branchId: B1,
        metadata: { startDate: "2027-02-08", endDate: "2027-02-14", scope: "branch", name: "Tết" },
      }).then(
        () => null,
        (e: Error) => e.message,
      );
      return {
        bad,
        entries: await rows<{ action: string; category: string | null }>(
          tx,
          sql`select action, app_audit_action_category(action) as category from audit_log
               where entity_id in (${holidayId}, ${s.id}) order by action`,
        ),
      };
    });
    expect(r.entries).toEqual([
      { action: "class_session.flag_cleared", category: null },
      { action: "holiday.sessions_replanned", category: null },
      { action: "holiday.sessions_restored", category: null },
    ]);
    expect(r.bad).toMatch(/not allowed: name/);
  });
});

// ===== Rollback ====================================================================================

describe("rollback of 0117 (drizzle/down/0117_closure_replan.sql)", () => {
  async function ownerRolledBack<T>(fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T | Error> {
    const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    let out: T | Error = new Error("not run");
    try {
      await s.begin(async (tx) => {
        try {
          out = await fn(tx);
        } catch (e) {
          out = e as Error;
        }
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    } finally {
      await s.end({ timeout: 5 });
    }
    return out;
  }
  const state = async (tx: postgres.TransactionSql) =>
    (
      await tx<{ column: boolean; partial: boolean; reason: boolean; action: boolean; older: boolean; oldest: boolean }[]>`
        select exists (select 1 from information_schema.columns
                        where table_name = 'class_session' and column_name = 'clash_flagged_at') as column,
               exists (select 1 from pg_indexes where indexname = 'class_session_tenant_class_starts_key'
                          and indexdef like '%WHERE%cancelled%') as partial,
               (select pg_get_constraintdef(oid) like '%closure_removed%' from pg_constraint where conname = 'schedule_change_reason_code_check') as reason,
               (select pg_get_constraintdef(oid) like '%holiday.sessions_replanned%' from pg_constraint where conname = 'audit_log_action_check') as action,
               (select pg_get_constraintdef(oid) like '%class_assessment.results_saved%' from pg_constraint where conname = 'audit_log_action_check') as older,
               (select pg_get_constraintdef(oid) like '%substitute.removed%' from pg_constraint where conname = 'audit_log_action_check') as oldest`
    )[0];
  const asOwnerOf = (tx: postgres.TransactionSql, table: string, q: string) =>
    tx.unsafe(`ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY; ${q}; ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;`);
  const refusal = (tx: postgres.TransactionSql) =>
    tx
      .savepoint((sp) => sp.unsafe(DOWN_0117))
      .then(() => "ran")
      .catch((e: Error) => (/by hand before rolling back 0117/.test(e.message) ? "refused" : e.message));
  /** The seed's last scheduled session of C1 (owner role: RLS lifted for this read). */
  const lastOf = async (tx: postgres.TransactionSql) => {
    await tx.unsafe(`ALTER TABLE class_session NO FORCE ROW LEVEL SECURITY`);
    const [s] = await tx<{ id: string; starts_at: Date; ends_at: Date }[]>`
      select id, starts_at, ends_at from class_session where class_id = ${C1.id} and status = 'scheduled' order by starts_at desc limit 1`;
    await tx.unsafe(`ALTER TABLE class_session FORCE ROW LEVEL SECURITY`);
    return s;
  };

  it("refuses while an entry, a closure_removed row, a flagged session or a doubled start exists", async () => {
    const out = await ownerRolledBack(async (tx) => {
      // 0118 (#77) is newer: off first, as ROLLBACK_0117 does.
      await tx.unsafe(ROLLBACK_0118);
      const res: Record<string, string> = {};
      await asOwnerOf(
        tx,
        "audit_log",
        `insert into audit_log (tenant_id, branch_id, actor_type, action, entity_type, entity_id)
         values ('${A.id}', '${B1}', 'system', 'class_session.flag_cleared', 'class_session', '${crypto.randomUUID()}')`,
      );
      res.entry = await refusal(tx);
      await tx.unsafe(CLEAR_0117);
      const s = await lastOf(tx);
      await asOwnerOf(tx, "class_session", `update class_session set clash_flagged_at = now() where id = '${s.id}'`);
      res.flag = await refusal(tx);
      await tx.unsafe(CLEAR_0117);
      await asOwnerOf(
        tx,
        "class_session",
        `update class_session set status = 'cancelled' where id = '${s.id}';
         insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at)
         select '${A.id}', '${B1}', '${C1.id}', max(sequence_no) + 1, '${s.starts_at.toISOString()}', '${s.ends_at.toISOString()}'
           from class_session where class_id = '${C1.id}'`,
      );
      res.doubled = await refusal(tx);
      await tx.unsafe(CLEAR_0117);
      // A closure_removed row alone, for the put-back session (CLEAR_0117 removed its cancelled
      // original); written straight as the owner with row security lifted (the guard reads the
      // session as it now is).
      const put = await lastOf(tx);
      await tx.unsafe(
        `ALTER TABLE class_session NO FORCE ROW LEVEL SECURITY; ALTER TABLE schedule_change NO FORCE ROW LEVEL SECURITY;
         insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind, starts_at, ends_at, room_id, teacher_id, reason_code)
         select tenant_id, branch_id, class_id, id, 'added', starts_at, ends_at, room_id, teacher_id, 'closure_removed'
           from class_session where id = '${put.id}';
         ALTER TABLE schedule_change FORCE ROW LEVEL SECURITY; ALTER TABLE class_session FORCE ROW LEVEL SECURITY;`,
      );
      res.reason = await refusal(tx);
      return res;
    });
    if (out instanceof Error) throw out;
    expect(out).toEqual({ entry: "refused", flag: "refused", doubled: "refused", reason: "refused" });
  });

  it("restores 0015's constraint, 0104's reason list and 0116's action list and drops the column; the up file brings them back", async () => {
    const out = await ownerRolledBack(async (tx) => {
      const before = await state(tx);
      // 0118 (#77) is newer: off first and back on last, as ROLLBACK_0117 / REAPPLY_0117 do.
      await tx.unsafe(ROLLBACK_0118);
      await tx.unsafe(CLEAR_0117);
      await dropAuditRowsOutside(tx, DOWN_0117);
      await tx.unsafe(DOWN_0117);
      const down = await state(tx);
      const [uniq] = await tx<{ type: string }[]>`select contype::text as type from pg_constraint where conname = 'class_session_tenant_class_starts_key'`;
      await tx.unsafe(UP_0117);
      await tx.unsafe(REAPPLY_0118);
      return { before, down, uniq: uniq?.type ?? null, up: await state(tx) };
    });
    if (out instanceof Error) throw out;
    const on = { column: true, partial: true, reason: true, action: true, older: true, oldest: true };
    expect(out.before).toEqual(on);
    expect(out.down).toEqual({ column: false, partial: false, reason: false, action: false, older: true, oldest: true });
    expect(out.uniq).toBe("u"); // the full UNIQUE constraint of 0015 again
    expect(out.up).toEqual(on);
  });

  it("ROLLBACK_0116 / ROLLBACK_0115 / ROLLBACK_0114 roll 0117 back first and the REAPPLY chains re-apply it last", async () => {
    const out = await ownerRolledBack(async (tx) => {
      const before = await state(tx);
      await tx.unsafe(ROLLBACK_0116);
      const at0115 = await state(tx);
      await tx.unsafe(REAPPLY_0116);
      const back = await state(tx);
      await tx.unsafe(ROLLBACK_0115);
      const at0114 = await state(tx);
      await tx.unsafe(REAPPLY_0115);
      const again = await state(tx);
      await tx.unsafe(ROLLBACK_0114);
      const at0113 = await state(tx);
      await tx.unsafe(REAPPLY_0114);
      return { before, at0115, back, at0114, again, at0113, last: await state(tx) };
    });
    if (out instanceof Error) throw out;
    const on = { column: true, partial: true, reason: true, action: true, older: true, oldest: true };
    expect(out.before).toEqual(on);
    expect(out.at0115).toEqual({ column: false, partial: false, reason: false, action: false, older: false, oldest: true });
    expect(out.back).toEqual(on);
    expect(out.at0114).toEqual({ column: false, partial: false, reason: false, action: false, older: false, oldest: false });
    expect(out.again).toEqual(on);
    expect(out.at0113).toEqual({ column: false, partial: false, reason: false, action: false, older: false, oldest: false });
    expect(out.last).toEqual(on);
  });

  it("is chained newest first", () => {
    // 0118 (#77) is newer: ROLLBACK_0117 rolls it back first and REAPPLY_0117 re-applies it last.
    expect(ROLLBACK_0117).toBe(`${ROLLBACK_0118}\n${CLEAR_0117}\n${DOWN_0117}`);
    expect(REAPPLY_0117).toBe(`${UP_0117}\n${REAPPLY_0118}`);
    expect(ROLLBACK_0116.startsWith(`${ROLLBACK_0117}\n`)).toBe(true);
    expect(REAPPLY_0116.endsWith(`\n${REAPPLY_0117}`)).toBe(true);
    expect(ROLLBACK_0115.startsWith(`${ROLLBACK_0117}\n`)).toBe(true);
    expect(REAPPLY_0115.endsWith(`\n${REAPPLY_0117}`)).toBe(true);
    expect(ROLLBACK_0114.startsWith(`${ROLLBACK_0117}\n`)).toBe(true);
    expect(REAPPLY_0114.endsWith(`\n${REAPPLY_0117}`)).toBe(true);
  });
});
