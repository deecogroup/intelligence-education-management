// Schedule change log (issue #101, migration 0104; spec 03, defaults row 41): the schedule_change
// table's row security (tenant, branch, planners write, teachers read only rows naming them),
// append-only grants, the guard that ties each row to its session as it now is (moved, cancelled,
// added, replacement; never a taught session), the kept history when a session is deleted, the
// class_session.* audit actions and the rollback. Runs as the APP role (attacks included); the
// rollback cases run as the owner role. The service rules (clash checks, sequence numbers, lesson
// links, the replacement's date) are TypeScript and tested with the #101 service.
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
import { REAPPLY_0099, ROLLBACK_0099 } from "./rollback-0099";
import { REAPPLY_0103, ROLLBACK_0103 } from "./rollback-0103";
import { CLEAR_0104, DOWN_0104, REAPPLY_0104, ROLLBACK_0104, UP_0104 } from "./rollback-0104";
import { REAPPLY_0105, ROLLBACK_0105 } from "./rollback-0105";
import { REAPPLY_0131, ROLLBACK_0131 } from "./rollback-0131";

const [A, B] = SEED_TENANTS;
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
/** Runs `q` in a savepoint and reports the error, so the transaction can go on. */
const failsTx = (tx: Tx, q: ReturnType<typeof sql>) => pgError(tx.transaction((sp) => sp.execute(q)));
const switchTo = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);

const sc = A.records.schedule;
const [T1, T2] = sc.teachers;
const C1 = sc.classes.find((c) => c.code === "TN1-A")!; // branch 1, teacher T1
const C2 = sc.classes.find((c) => c.code === "GT-B1")!; // branch 1, teacher T2
const C4 = sc.classes.find((c) => c.code === "TN1-B")!; // branch 2, teacher T1

type Sess = { id: string; class_id: string; branch_id: string; starts_at: string; ends_at: string; room_id: string | null; teacher_id: string | null; sequence_no: number };
/** The class's last session that is not taught (the seed's sessions run into 2027). */
async function lastOpenSession(tx: Tx, classId: string): Promise<Sess> {
  const [s] = await rows<Sess>(
    tx,
    sql`select id::text, class_id::text, branch_id::text, starts_at::text, ends_at::text, room_id::text, teacher_id::text, sequence_no
          from class_session where class_id = ${classId} and status = 'scheduled' order by starts_at desc limit 1`,
  );
  if (!s) throw new Error(`no open session in ${classId}`);
  return s;
}
async function taughtSession(tx: Tx, classId: string): Promise<Sess> {
  const [s] = await rows<Sess>(
    tx,
    sql`select id::text, class_id::text, branch_id::text, starts_at::text, ends_at::text, room_id::text, teacher_id::text, sequence_no
          from class_session where class_id = ${classId} and status = 'taught' order by starts_at limit 1`,
  );
  if (!s) throw new Error(`no taught session in ${classId}`);
  return s;
}
/** Moves the session two hours later (same day, far from the plan's slots) and logs it. */
async function moveAndLog(tx: Tx, s: Sess, reason: string | null = "teacher_unavailable") {
  const [m] = await rows<{ starts_at: string; ends_at: string }>(
    tx,
    sql`update class_session set status = 'moved', starts_at = starts_at + interval '2 hours', ends_at = ends_at + interval '2 hours',
               version = version + 1
         where id = ${s.id} returning starts_at::text, ends_at::text`,
  );
  const [r] = await rows<{ id: string; changed_by: string; changed_at_now: boolean }>(
    tx,
    sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind,
          previous_starts_at, previous_ends_at, previous_room_id, previous_teacher_id,
          starts_at, ends_at, room_id, teacher_id, reason_code, changed_by, changed_at)
        values (${A.id}, ${s.branch_id}, ${s.class_id}, ${s.id}, 'moved',
          ${s.starts_at}::timestamptz, ${s.ends_at}::timestamptz, ${s.room_id}::uuid, ${s.teacher_id}::uuid,
          ${m.starts_at}::timestamptz, ${m.ends_at}::timestamptz, ${s.room_id}::uuid, ${s.teacher_id}::uuid, ${reason},
          ${user("owner").id}, '2020-01-01T00:00:00Z')
        returning id::text, changed_by::text, changed_at = now() as changed_at_now`,
  );
  return r;
}
async function cancelAndLog(tx: Tx, s: Sess) {
  await tx.execute(sql`update class_session set status = 'cancelled', version = version + 1 where id = ${s.id}`);
  const [r] = await rows<{ id: string }>(
    tx,
    sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind,
          previous_starts_at, previous_ends_at, previous_room_id, previous_teacher_id, reason_code)
        values (${A.id}, ${s.branch_id}, ${s.class_id}, ${s.id}, 'cancelled',
          ${s.starts_at}::timestamptz, ${s.ends_at}::timestamptz, ${s.room_id}::uuid, ${s.teacher_id}::uuid, 'center_closed')
        returning id::text`,
  );
  return r;
}
/** Adds a session one week after `after` (same times, room and teacher) and logs it as `kind`. */
async function addAndLog(tx: Tx, after: Sess, kind: "added" | "replacement", replaces: string | null = null) {
  const [n] = await rows<Sess>(
    tx,
    sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id, teacher_id)
        select ${A.id}, ${after.branch_id}, ${after.class_id}, max(sequence_no) + 1,
               ${after.starts_at}::timestamptz + interval '7 days', ${after.ends_at}::timestamptz + interval '7 days',
               ${after.room_id}::uuid, ${after.teacher_id}::uuid
          from class_session where class_id = ${after.class_id}
        returning id::text, class_id::text, branch_id::text, starts_at::text, ends_at::text, room_id::text, teacher_id::text, sequence_no`,
  );
  const [r] = await rows<{ id: string }>(
    tx,
    sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind, starts_at, ends_at, room_id, teacher_id, replaces_change_id)
        values (${A.id}, ${n.branch_id}, ${n.class_id}, ${n.id}, ${kind}, ${n.starts_at}::timestamptz, ${n.ends_at}::timestamptz,
                ${n.room_id}::uuid, ${n.teacher_id}::uuid, ${replaces}::uuid)
        returning id::text`,
  );
  return { session: n, change: r };
}

describe("schedule_change: planners write the log of a session as it now is (#101 AC1-AC3, AC5)", () => {
  it("a branch manager's move is logged; changed_by and changed_at are stamped by the database", async () => {
    const out = await inRolledBack(ctx("branch_manager"), async (tx) => {
      const s = await lastOpenSession(tx, C1.id);
      return moveAndLog(tx, s);
    });
    expect(out.changed_by).toBe(user("branch_manager").id);
    expect(out.changed_at_now).toBe(true);
  });

  it("cancel, then a replacement after the last session; a second replacement of the same cancel is refused", async () => {
    const out = await inRolledBack(ctx("owner"), async (tx) => {
      const s = await lastOpenSession(tx, C1.id);
      const cancel = await cancelAndLog(tx, s);
      const rep = await addAndLog(tx, s, "replacement", cancel.id);
      const again = await failsTx(
        tx,
        sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind, starts_at, ends_at, room_id, teacher_id, replaces_change_id)
            values (${A.id}, ${B1}, ${C1.id}, ${rep.session.id}, 'replacement', ${rep.session.starts_at}::timestamptz,
                    ${rep.session.ends_at}::timestamptz, ${rep.session.room_id}::uuid, ${rep.session.teacher_id}::uuid, ${cancel.id})`,
      );
      const added = await addAndLog(tx, rep.session, "added");
      const log = await rows<{ kind: string }>(tx, sql`select kind from schedule_change where class_id = ${C1.id} order by changed_at, kind`);
      return { s, rep, again, added, log };
    });
    expect(out.rep.session.sequence_no).toBeGreaterThan(out.s.sequence_no);
    expect(out.again).toMatchObject({ code: "23505", constraint: "schedule_change_tenant_replaces_key" });
    expect(out.added.session.sequence_no).toBe(out.rep.session.sequence_no + 1);
    expect(out.log.map((l) => l.kind).sort()).toEqual(["added", "cancelled", "replacement"]);
  });

  it("sales of the branch may log changes (defaults row 41)", async () => {
    const out = await inRolledBack(ctx("sales"), async (tx) => {
      const s = await lastOpenSession(tx, C4.id); // branch 2, the sales user's branch
      return moveAndLog(tx, s, null);
    });
    expect(out.changed_by).toBe(user("sales").id);
  });

  it("refuses a row that does not match its session: not moved, other times, a taught session, no session, another class", async () => {
    const out = await inRolledBack(ctx("owner"), async (tx) => {
      const s = await lastOpenSession(tx, C1.id);
      const t = await taughtSession(tx, C1.id);
      const insertMoved = (x: Sess, classId = x.class_id, sessionId: string | null = x.id) =>
        failsTx(
          tx,
          sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind,
                previous_starts_at, previous_ends_at, starts_at, ends_at, room_id, teacher_id)
              values (${A.id}, ${x.branch_id}, ${classId}, ${sessionId}::uuid, 'moved',
                ${x.starts_at}::timestamptz - interval '1 day', ${x.ends_at}::timestamptz - interval '1 day',
                ${x.starts_at}::timestamptz, ${x.ends_at}::timestamptz, ${x.room_id}::uuid, ${x.teacher_id}::uuid)`,
        );
      const notMoved = await insertMoved(s); // still scheduled
      const taught = await insertMoved(t); // AC4: the log never describes a taught session
      const noSession = await insertMoved(s, s.class_id, null);
      const otherClass = await insertMoved(s, C2.id); // composite key: session of another class
      const cancelNotCancelled = await failsTx(
        tx,
        sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind, previous_starts_at, previous_ends_at, reason_code)
            values (${A.id}, ${B1}, ${C1.id}, ${s.id}, 'cancelled', ${s.starts_at}::timestamptz, ${s.ends_at}::timestamptz, 'other')`,
      );
      await tx.execute(sql`update class_session set status = 'moved' where id = ${s.id}`);
      const sameValues = await failsTx(
        tx,
        sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind,
              previous_starts_at, previous_ends_at, previous_room_id, previous_teacher_id, starts_at, ends_at, room_id, teacher_id)
            values (${A.id}, ${B1}, ${C1.id}, ${s.id}, 'moved', ${s.starts_at}::timestamptz, ${s.ends_at}::timestamptz,
              ${s.room_id}::uuid, ${s.teacher_id}::uuid, ${s.starts_at}::timestamptz, ${s.ends_at}::timestamptz, ${s.room_id}::uuid, ${s.teacher_id}::uuid)`,
      );
      const otherTimes = await failsTx(
        tx,
        sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind,
              previous_starts_at, previous_ends_at, starts_at, ends_at, room_id, teacher_id)
            values (${A.id}, ${B1}, ${C1.id}, ${s.id}, 'moved', ${s.starts_at}::timestamptz, ${s.ends_at}::timestamptz,
              ${s.starts_at}::timestamptz + interval '1 hour', ${s.ends_at}::timestamptz + interval '1 hour', ${s.room_id}::uuid, ${s.teacher_id}::uuid)`,
      );
      return { notMoved, taught, noSession, otherClass, cancelNotCancelled, sameValues, otherTimes };
    });
    for (const k of ["notMoved", "taught", "noSession", "cancelNotCancelled", "sameValues", "otherTimes"] as const) {
      expect(out[k], k).toMatchObject({ code: "23514", constraint: "schedule_change_session_check" });
    }
    // A session of another class: the composite key (the guard would refuse it too).
    expect(out.otherClass).toMatchObject({ code: "23503", constraint: "schedule_change_session_fk" });
  });

  it("checks the shape: a cancel needs a reason; a replacement names a cancelled row of the same class", async () => {
    const out = await inRolledBack(ctx("owner"), async (tx) => {
      const s = await lastOpenSession(tx, C1.id);
      await tx.execute(sql`update class_session set status = 'cancelled' where id = ${s.id}`);
      const noReason = await failsTx(
        tx,
        sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind, previous_starts_at, previous_ends_at)
            values (${A.id}, ${B1}, ${C1.id}, ${s.id}, 'cancelled', ${s.starts_at}::timestamptz, ${s.ends_at}::timestamptz)`,
      );
      const badReason = await failsTx(
        tx,
        sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind, previous_starts_at, previous_ends_at, reason_code)
            values (${A.id}, ${B1}, ${C1.id}, ${s.id}, 'cancelled', ${s.starts_at}::timestamptz, ${s.ends_at}::timestamptz, 'weather')`,
      );
      // A replacement of a move (not a cancel), and of another class's cancel.
      const s2 = await lastOpenSession(tx, C2.id);
      const move = await moveAndLog(tx, s2);
      const ofMove = await pgError(tx.transaction((sp) => addAndLog(sp as unknown as Tx, s, "replacement", move.id)));
      const otherCancel = await cancelAndLog(tx, await lastOpenSession(tx, C2.id));
      const ofOtherClass = await pgError(tx.transaction((sp) => addAndLog(sp as unknown as Tx, s, "replacement", otherCancel.id)));
      const open = await lastOpenSession(tx, C1.id); // scheduled, so only the shape is wrong
      const noLink = await failsTx(
        tx,
        sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind, starts_at, ends_at, room_id, teacher_id)
            values (${A.id}, ${B1}, ${C1.id}, ${open.id}, 'replacement', ${open.starts_at}::timestamptz, ${open.ends_at}::timestamptz,
                    ${open.room_id}::uuid, ${open.teacher_id}::uuid)`,
      );
      return { noReason, badReason, ofMove, ofOtherClass, noLink };
    });
    expect(out.noReason).toMatchObject({ code: "23514", constraint: "schedule_change_shape_check" });
    expect(out.badReason).toMatchObject({ code: "23514", constraint: "schedule_change_reason_code_check" });
    expect(out.ofMove).toMatchObject({ code: "23514", constraint: "schedule_change_replaces_check" });
    expect(out.ofOtherClass).toMatchObject({ code: "23514", constraint: "schedule_change_replaces_check" });
    expect(out.noLink).toMatchObject({ code: "23514", constraint: "schedule_change_shape_check" });
  });
});

describe("schedule_change: who may write and read (#101 AC6, tenancy)", () => {
  /** An `added` row for an existing scheduled session passes the guard; only the policies decide. */
  const addedRow = (s: Sess) =>
    sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind, starts_at, ends_at, room_id, teacher_id)
        values (${A.id}, ${s.branch_id}, ${s.class_id}, ${s.id}, 'added', ${s.starts_at}::timestamptz, ${s.ends_at}::timestamptz,
                ${s.room_id}::uuid, ${s.teacher_id}::uuid)`;

  it("HR, accountant and teacher cannot write a row; a branch manager cannot write at another branch", async () => {
    const out = await inRolledBack(ctx("owner"), async (tx) => {
      const s1 = await lastOpenSession(tx, C1.id);
      const s4 = await lastOpenSession(tx, C4.id);
      const res: Record<string, PgErr> = {};
      for (const role of ["hr", "accountant", "teacher"] as const) {
        await switchTo(tx, ctx(role));
        res[role] = await failsTx(tx, addedRow(s1));
      }
      await switchTo(tx, ctx("branch_manager")); // branch 1 only
      res.otherBranch = await failsTx(tx, addedRow(s4));
      await switchTo(tx, ctx("sales")); // branch 2 only
      res.salesOtherBranch = await failsTx(tx, addedRow(s1));
      return res;
    });
    // Row security refuses before the guard runs (AFTER INSERT): the roles by the insert policy
    // (app_can_plan_schedule), another branch by tenant_branch_isolation.
    for (const [k, e] of Object.entries(out)) {
      expect(e.code, k).toBe("42501");
      expect(e.message, k).toMatch(/row-level security/);
    }
  });

  it("the app never updates or deletes a row (append-only)", async () => {
    const out = await inRolledBack(ctx("owner"), async (tx) => {
      const s = await lastOpenSession(tx, C1.id);
      const m = await moveAndLog(tx, s);
      return {
        update: await failsTx(tx, sql`update schedule_change set reason_code = 'other' where id = ${m.id}`),
        del: await failsTx(tx, sql`delete from schedule_change where id = ${m.id}`),
      };
    });
    expect(out.update.code).toBe("42501");
    expect(out.del.code).toBe("42501");
  });

  it("reads: staff of the branch; a teacher only rows naming them; another branch or tenant nothing", async () => {
    const out = await inRolledBack(ctx("owner"), async (tx) => {
      const m1 = await moveAndLog(tx, await lastOpenSession(tx, C1.id)); // T1, branch 1
      const m2 = await moveAndLog(tx, await lastOpenSession(tx, C2.id)); // T2, branch 1
      const m4 = await moveAndLog(tx, await lastOpenSession(tx, C4.id)); // T1, branch 2
      const ids = [m1.id, m2.id, m4.id];
      const seen = async (c: RequestContext) => {
        await switchTo(tx, c);
        const r = await rows<{ id: string }>(tx, sql`select id::text from schedule_change where id in (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)}) order by id`);
        return r.map((x) => x.id);
      };
      return {
        ids,
        bm: await seen(ctx("branch_manager")),
        hr: await seen(ctx("hr")),
        accountant: await seen(ctx("accountant")),
        sales: await seen(ctx("sales")),
        teacher: await seen(ctx("teacher")),
        otherTenant: await seen(ctx("owner", undefined, B)),
      };
    });
    const [m1, m2, m4] = out.ids;
    const sorted = (xs: string[]) => [...xs].sort();
    expect(out.bm).toEqual(sorted([m1, m2]));
    expect(out.hr).toEqual(sorted([m1, m2, m4]));
    expect(out.accountant).toEqual(sorted([m1, m2, m4]));
    expect(out.sales).toEqual([m4]);
    expect(out.teacher).toEqual(sorted([m1, m4])); // T1's sessions only, not T2's
    expect(out.otherTenant).toEqual([]);
    expect(T1.appUserId).toBe(user("teacher").id);
    expect(T2.appUserId).toBeNull();
  });

  it("keeps the history when the session is deleted (regeneration): class_session_id becomes NULL", async () => {
    const out = await inRolledBack(ctx("owner"), async (tx) => {
      const s = await lastOpenSession(tx, C1.id);
      const m = await moveAndLog(tx, s);
      await tx.execute(sql`delete from class_session where id = ${s.id}`);
      return rows<{ class_session_id: string | null; kind: string }>(tx, sql`select class_session_id::text, kind from schedule_change where id = ${m.id}`);
    });
    expect(out).toEqual([{ class_session_id: null, kind: "moved" }]);
  });
});

describe("class_session.* audit actions (#101 AC5)", () => {
  it("are general entries at the class's branch with ids, instants and codes only", async () => {
    const r = await inRolledBack(ctx("branch_manager"), async (tx) => {
      const s = await lastOpenSession(tx, C1.id);
      const m = await moveAndLog(tx, s);
      await writeAudit(tx, {
        action: "class_session.moved",
        entityType: "class_session",
        entityId: s.id,
        branchId: B1,
        metadata: {
          classId: C1.id,
          changeId: m.id,
          fields: ["startsAt", "endsAt"],
          startsAt: "2027-03-02T13:00:00.000Z",
          endsAt: "2027-03-02T14:30:00.000Z",
          roomId: s.room_id,
          teacherId: s.teacher_id,
          previousStartsAt: "2027-03-02T11:00:00.000Z",
          previousEndsAt: "2027-03-02T12:30:00.000Z",
          previousRoomId: s.room_id,
          previousTeacherId: s.teacher_id,
          reasonCode: "teacher_unavailable",
        },
      });
      const bad = await writeAudit(tx, {
        action: "class_session.cancelled",
        entityType: "class_session",
        entityId: s.id,
        branchId: B1,
        metadata: {
          classId: C1.id,
          changeId: m.id,
          startsAt: "2027-03-02T13:00:00.000Z",
          endsAt: "2027-03-02T14:30:00.000Z",
          reasonCode: "other",
          replacementId: null,
          reasonNote: "Giáo viên ốm",
        },
      }).then(
        () => null,
        (e: Error) => e.message,
      );
      const entries = await rows<{ branch: string; data: Record<string, unknown>; category: string | null }>(
        tx,
        sql`select branch_id::text as branch, data, app_audit_action_category(action) as category from audit_log
             where action like 'class_session.%' and entity_id = ${s.id}`,
      );
      return { entries, bad };
    });
    expect(r.entries).toHaveLength(1);
    expect(r.entries[0].branch).toBe(B1);
    expect(r.entries[0].category).toBeNull();
    expect(r.entries[0].data).toMatchObject({ classId: C1.id, fields: ["startsAt", "endsAt"], reasonCode: "teacher_unavailable" });
    expect(r.bad).toMatch(/not allowed: reasonNote/);
  });
});

// ===== Rollback ====================================================================================

describe("rollback of 0104 (drizzle/down/0104_schedule_change.sql)", () => {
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
      await tx<{ table: boolean; action: boolean; older: boolean }[]>`
        select to_regclass('public.schedule_change') is not null as table,
               (select pg_get_constraintdef(oid) like '%class_session.moved%' from pg_constraint where conname = 'audit_log_action_check') as action,
               (select pg_get_constraintdef(oid) like '%commission_report.exported%' from pg_constraint where conname = 'audit_log_action_check') as older`
    )[0];
  const entry = (tx: postgres.TransactionSql) => tx`
    insert into audit_log (tenant_id, branch_id, actor_type, action, entity_type, entity_id)
    values (${A.id}, ${B1}, 'system', 'class_session.cancelled', 'class_session', ${crypto.randomUUID()})`;

  it("refuses while a one-off session change entry exists", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await tx`alter table audit_log no force row level security`;
      await entry(tx);
      await tx`alter table audit_log force row level security`;
      await tx.unsafe(DOWN_0104);
      return "ran";
    });
    expect((err as Error).message).toMatch(/remove them by hand before rolling back 0104/);
  });

  it("drops the table and restores 0099's action list; the up file restores both", async () => {
    const out = await ownerRolledBack(async (tx) => {
      const before = await state(tx);
      // 0131 (#139) holds a foreign key and a policy on schedule_change: rolled back first.
      await tx.unsafe(ROLLBACK_0131);
      await tx.unsafe(CLEAR_0104);
      await dropAuditRowsOutside(tx, DOWN_0104);
      await tx.unsafe(DOWN_0104);
      const down = await state(tx);
      await tx.unsafe(UP_0104);
      await tx.unsafe(REAPPLY_0131);
      return { before, down, up: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.before).toEqual({ table: true, action: true, older: true });
    expect(out.down).toEqual({ table: false, action: false, older: true });
    expect(out.up).toEqual(out.before);
  });

  it("ROLLBACK_0103 / ROLLBACK_0099 roll 0104 back first and the REAPPLY chains re-apply it last", async () => {
    const out = await ownerRolledBack(async (tx) => {
      await tx`alter table audit_log no force row level security`;
      await entry(tx);
      await tx`alter table audit_log force row level security`;
      const before = await state(tx);
      await tx.unsafe(ROLLBACK_0103);
      const at0099 = await state(tx);
      await tx.unsafe(REAPPLY_0103);
      const again = await state(tx);
      await tx.unsafe(ROLLBACK_0099);
      const at0097 = await state(tx);
      await tx.unsafe(REAPPLY_0099);
      return { before, at0099, again, at0097, up: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.before).toEqual({ table: true, action: true, older: true });
    expect(out.at0099).toEqual({ table: false, action: false, older: true });
    expect(out.again).toEqual(out.before);
    expect(out.at0097).toEqual({ table: false, action: false, older: false });
    expect(out.up).toEqual(out.before);
  });

  it("is chained newest first", () => {
    // 0105 (#103) is newer: rolled back before 0104 and re-applied after it.
    expect(ROLLBACK_0104).toBe(`${ROLLBACK_0105}\n${CLEAR_0104}\n${DOWN_0104}`);
    expect(REAPPLY_0104).toBe(`${UP_0104}\n${REAPPLY_0105}`);
    expect(ROLLBACK_0103.startsWith(`${ROLLBACK_0104}\n`)).toBe(true);
    expect(REAPPLY_0103.endsWith(`\n${REAPPLY_0104}`)).toBe(true);
    expect(ROLLBACK_0099.startsWith(`${ROLLBACK_0104}\n`)).toBe(true);
    expect(REAPPLY_0099.endsWith(`\n${REAPPLY_0104}`)).toBe(true);
  });
});
