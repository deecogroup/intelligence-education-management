// Substitutes (issue #106, migration 0115): the schedule_change kind `substitute` (shape CHECK and
// schedule_change_guard: the session as it is, teacher_id = its substitute now); the definer
// app_substitute_availability (the candidates' availability rows at any branch, valid on the
// session's day, with "at the session's branch" instead of the branch; owner and branch managers of
// the session's branch only); what an assignment already gives and takes away through the existing
// policies (AC2, AC3, AC4); the two audit actions; the rollback. Runs as the APP role; the rollback
// as the owner role. Seed (scripts/db/seed-lib.mts): teacher 1 (the teacher login) teaches at
// branches 1 and 2, teacher 2 at branch 1 only, teacher 3 (home branch 2) at branch 2 only; every
// teacher is available Tuesdays 08:00-12:00 from 2026-11-01 at each branch they teach at; teacher 1
// has a Sunday day off at branch 1; the seed branch manager holds branch 1 only.
import postgres from "postgres";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { anonymousContext, contextSettings, type RequestContext, type UserContext } from "@/db/context";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { REAPPLY_0106, ROLLBACK_0106 } from "./rollback-0106";
import { REAPPLY_0113, ROLLBACK_0113 } from "./rollback-0113";
import { REAPPLY_0114, ROLLBACK_0114 } from "./rollback-0114";
import { CLEAR_0115, DOWN_0115, REAPPLY_0115, ROLLBACK_0115, UP_0115 } from "./rollback-0115";
import { REAPPLY_0117, ROLLBACK_0117 } from "./rollback-0117";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!;
function ctx(role: StaffRole, overrides: Partial<UserContext> = {}, t = A): UserContext {
  const u = user(role, t);
  return {
    tenantId: t.id,
    userId: u.id,
    role,
    branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds,
    ...overrides,
  };
}
const owner = () => ctx("owner");
const teacherCtx = () => ctx("teacher"); // teacher 1's login, branches 1 and 2
const bmB1 = () => ctx("branch_manager"); // branch 1 only
const bmB2 = () => ctx("branch_manager", { branchIds: [B2] }); // a manager of branch 2 only
const system = (): RequestContext => ({ actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] });

const sc = A.records.schedule;
const [T1, T2, T3] = sc.teachers;
const latest = (pred: (s: (typeof sc.sessions)[number]) => boolean) =>
  sc.sessions.filter((s) => pred(s) && s.status === "scheduled" && !s.substituteTeacherId).reduce((a, b) => (b.startsAt > a.startsAt ? b : a));
/** Teacher 3's last scheduled session at branch 2 (the seed's own cover of it was undone). */
const S3 = latest((s) => s.branchId === B2 && s.teacherId === T3.id);
/** Teacher 1's last scheduled session at branch 1. */
const S1 = latest((s) => s.branchId === B1 && s.teacherId === T1.id);
const TAUGHT = sc.sessions.find((s) => s.branchId === B2 && s.status === "taught" && !s.substituteTeacherId)!;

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
function asPgErr(e: unknown): PgErr {
  const err = e as { message: string; cause?: { message?: string; code?: string; constraint_name?: string } };
  return { code: err.cause?.code, constraint: err.cause?.constraint_name, message: err.cause?.message ?? err.message };
}
/** Runs one statement in a savepoint: "ok", or the refusal's SQLSTATE and constraint. */
async function attempt(tx: Tx, q: ReturnType<typeof sql>): Promise<"ok" | { code?: string; constraint?: string }> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
    return "ok";
  } catch (e) {
    const { code, constraint } = asPgErr(e);
    return { code, constraint };
  }
}
class Rollback extends Error {}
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

const setSubstitute = (sessionId: string, teacherId: string | null) =>
  sql`update class_session set substitute_teacher_id = ${teacherId}::uuid, version = version + 1 where id = ${sessionId}`;
/** The log row as the #106 service writes it: the session as it is, the substitute before and after. */
const logSubstitute = (
  s: { id: string; classId: string; branchId: string },
  previous: string | null,
  next: string | null,
  over: { startsAt?: string; previousStartsAt?: string } = {},
) =>
  sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind, previous_starts_at, previous_ends_at,
                                   previous_teacher_id, starts_at, ends_at, room_id, teacher_id)
      select cs.tenant_id, cs.branch_id, cs.class_id, cs.id, 'substitute',
             ${over.previousStartsAt ?? null}::timestamptz,
             case when ${over.previousStartsAt ?? null}::timestamptz is null then null else cs.ends_at end,
             ${previous}::uuid, coalesce(${over.startsAt ?? null}::timestamptz, cs.starts_at), cs.ends_at, cs.room_id, ${next}::uuid
        from class_session cs where cs.id = ${s.id}`;

describe("schedule_change kind `substitute` (0115, #106 AC5)", () => {
  it("describes an assignment, a change and a removal of the session as it now is", async () => {
    const got = await inRolledBack(owner(), async (tx) => {
      await tx.execute(setSubstitute(S3.id, T1.id));
      const assigned = await attempt(tx, logSubstitute(S3, null, T1.id));
      // The row must name the substitute the session has now.
      const wrongNext = await attempt(tx, logSubstitute(S3, null, T3.id));
      // Before and after must differ, and something must be there.
      const same = await attempt(tx, logSubstitute(S3, T1.id, T1.id));
      const nothing = await attempt(tx, logSubstitute(S3, null, null));
      // No "before" times for this kind, and the times are the session's.
      const withBefore = await attempt(tx, logSubstitute(S3, null, T1.id, { previousStartsAt: S3.startsAt }));
      const otherTime = await attempt(tx, logSubstitute(S3, null, T1.id, { startsAt: new Date(new Date(S3.startsAt).getTime() - 60_000).toISOString() }));
      await tx.execute(setSubstitute(S3.id, null));
      const removed = await attempt(tx, logSubstitute(S3, T1.id, null));
      // A taught session is never described (it has no substitute; the status refuses it).
      const taught = await attempt(tx, logSubstitute(TAUGHT, T1.id, null));
      const log = await rows<{ previous: string | null; next: string | null; by: string | null }>(
        tx,
        sql`select previous_teacher_id::text as previous, teacher_id::text as next, changed_by::text as by
              from schedule_change where class_session_id = ${S3.id} and kind = 'substitute' order by previous_teacher_id nulls first`,
      );
      return { assigned, wrongNext, same, nothing, withBefore, otherTime, removed, taught, log };
    });
    const guard = { code: "23514", constraint: "schedule_change_session_check" };
    const shape = { code: "23514", constraint: "schedule_change_shape_check" };
    expect(got.assigned).toBe("ok");
    expect(got.wrongNext).toEqual(guard);
    expect(got.same).toEqual(shape);
    expect(got.nothing).toEqual(shape);
    expect(got.withBefore).toEqual(shape);
    expect(got.otherTime).toEqual(guard);
    expect(got.removed).toBe("ok");
    expect(got.taught).toEqual(guard);
    expect(got.log).toEqual([
      { previous: null, next: T1.id, by: user("owner").id },
      { previous: T1.id, next: null, by: user("owner").id },
    ]);
  });

  it("is written by the branch's manager; HR, accountants and a teacher cannot write the log, a manager of another branch does not see the session", async () => {
    const got = await inRolledBack(owner(), async (tx) => {
      await tx.execute(setSubstitute(S1.id, T2.id));
      const out: Record<string, unknown> = {};
      for (const [name, c] of [
        ["hr", ctx("hr", { branchIds: [B1] })],
        ["accountant", ctx("accountant", { branchIds: [B1] })],
        ["teacher", teacherCtx()],
        ["bmB2", bmB2()],
        ["bmB1", bmB1()],
      ] as const) {
        await setRequestContext(tx, c);
        out[name] = await attempt(tx, logSubstitute(S1, null, T2.id));
      }
      return out;
    });
    const rls = { code: "42501", constraint: undefined };
    expect(got).toEqual({
      hr: rls,
      accountant: rls,
      teacher: rls,
      // Branch 2's manager cannot see the branch-1 session at all: the insert selects nothing.
      bmB2: "ok",
      bmB1: "ok",
    });
  });
});

describe("what an assignment gives and takes away (existing policies, #106 AC2, AC3, AC4)", () => {
  type Seen = { session: number; roster: number; report: boolean; mayMark: boolean };
  const seen = async (tx: Tx, sessionId: string): Promise<Seen> => {
    const [s] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from class_session where id = ${sessionId}`);
    const [r] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from app_session_roster(${sessionId}::uuid)`);
    const [p] = await rows<{ read: boolean; mark: boolean }>(
      tx,
      sql`select app_can_read_lesson_report(${sessionId}::uuid) as read,
                 coalesce(exists (select 1 from class_session s where s.id = ${sessionId}
                                    and coalesce(s.substitute_teacher_id, s.teacher_id) = app_current_teacher_id()), false) as mark`,
    );
    return { session: s.n, roster: r.n, report: p.read, mayMark: p.mark };
  };

  it("the substitute sees the session, its roster and its report; the previous one loses them; the class teacher keeps read access", async () => {
    const got = await inRolledBack(owner(), async (tx) => {
      const [{ n: rosterSize }] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from app_session_roster(${S3.id}::uuid)`);
      await tx.execute(setSubstitute(S3.id, T1.id));
      await setRequestContext(tx, teacherCtx());
      const covering = await seen(tx, S3.id);
      const [lesson] = await rows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from syllabus_lesson sl join class_session s on s.syllabus_lesson_id = sl.id where s.id = ${S3.id}`,
      );
      await setRequestContext(tx, owner());
      await tx.execute(setSubstitute(S3.id, null));
      await setRequestContext(tx, teacherCtx());
      const removed = await seen(tx, S3.id);
      // Teacher 1's own class at branch 1 covered by teacher 2: teacher 1 keeps read access only.
      await setRequestContext(tx, owner());
      await tx.execute(setSubstitute(S1.id, T2.id));
      await setRequestContext(tx, teacherCtx());
      const classTeacher = await seen(tx, S1.id);
      return { rosterSize, covering, lesson: lesson.n, removed, classTeacher };
    });
    expect(got.rosterSize).toBeGreaterThan(0);
    expect(got.covering).toEqual({ session: 1, roster: got.rosterSize, report: true, mayMark: true });
    expect(got.lesson).toBe(S3.syllabusLessonId ? 1 : 0);
    expect(got.removed).toEqual({ session: 0, roster: 0, report: false, mayMark: false });
    expect(got.classTeacher).toEqual({ session: 1, roster: expect.any(Number), report: true, mayMark: false });
  });

  it("the substitute's own branch manager sees the covered session only as busy, and not the log", async () => {
    const got = await inRolledBack(owner(), async (tx) => {
      // Teacher 3 (home branch 2) is added to branch 1 and covers teacher 1's branch-1 session.
      await tx.execute(sql`insert into teacher_branch (tenant_id, teacher_id, branch_id) values (${A.id}, ${T3.id}, ${B1})`);
      await tx.execute(setSubstitute(S1.id, T3.id));
      await tx.execute(logSubstitute(S1, null, T3.id));
      await setRequestContext(tx, bmB2());
      const timetable = await rows<{ kind: string; class_id: string | null; class_session_id: string | null; branch_id: string }>(
        tx,
        sql`select kind, class_id::text, class_session_id::text, branch_id::text
              from app_teacher_timetable(${T3.id}::uuid, ${S1.startsAt}::timestamptz, ${S1.endsAt}::timestamptz)`,
      );
      const [{ n: logRows }] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from schedule_change where class_session_id = ${S1.id}`);
      const [{ n: subRows }] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from substitution where class_session_id = ${S1.id}`);
      return { timetable, logRows, subRows };
    });
    expect(got.timetable).toEqual([{ kind: "busy", class_id: null, class_session_id: null, branch_id: B1 }]);
    expect(got.logRows).toBe(0);
    expect(got.subRows).toBe(0);
  });
});

type Avail = {
  teacher_id: string;
  at_session_branch: boolean;
  weekday: number;
  kind: string;
  start_time: string | null;
  end_time: string | null;
  valid_from: string;
  valid_to: string | null;
};
const availability = (sessionId: string, teacherIds: string[] | null) =>
  sql`select teacher_id::text, at_session_branch, weekday, kind, start_time::text, end_time::text, valid_from::text, valid_to::text
        from app_substitute_availability(${sessionId}::uuid,
             ${teacherIds === null ? null : `{${teacherIds.join(",")}}`}::uuid[])`;
const failsAs = async (c: RequestContext, q: ReturnType<typeof sql>) => {
  try {
    await inRolledBack(c, (tx) => tx.execute(q));
  } catch (e) {
    const { code, constraint } = asPgErr(e);
    return { code, constraint };
  }
  return "ok";
};

describe("app_substitute_availability (0115, #106 AC1)", () => {
  it("returns the candidates' rows at any branch valid on the session's day, flagged by branch, without the branch", async () => {
    const pick = (rs: Avail[]) => rs.map((r) => [r.teacher_id, r.at_session_branch, r.weekday, r.kind, r.start_time]).sort();
    const got = {
      // Branch 2's manager, for a branch-2 session: teacher 2's branch-1 rows come back too.
      bmB2: pick(await inRolledBack(bmB2(), (tx) => rows<Avail>(tx, availability(S3.id, [T1.id, T2.id, T3.id])))),
      owner: pick(await inRolledBack(owner(), (tx) => rows<Avail>(tx, availability(S3.id, [T2.id])))),
      none: await inRolledBack(owner(), (tx) => rows<Avail>(tx, availability(S3.id, []))),
      // A row that ended before the session's day is left out.
      ended: pick(
        await inRolledBack(owner(), async (tx) => {
          await tx.execute(sql`insert into teacher_availability (tenant_id, teacher_id, branch_id, weekday, kind, start_time, end_time, valid_from, valid_to)
            values (${A.id}, ${T2.id}, ${B1}, 3, 'available', '14:00', '16:00', '2026-01-01', '2026-11-30')`);
          return rows<Avail>(tx, availability(S3.id, [T2.id]));
        }),
      ),
      // The app role itself still reads nothing of branch 1 as branch 2's manager.
      direct: await inRolledBack(bmB2(), (tx) =>
        rows<{ n: number }>(tx, sql`select count(*)::int as n from teacher_availability where teacher_id = ${T2.id}`),
      ),
    };
    expect(got.bmB2).toEqual(
      [
        [T1.id, false, 2, "available", "08:00:00"],
        [T1.id, false, 7, "day_off", null],
        [T1.id, true, 2, "available", "08:00:00"],
        [T2.id, false, 2, "available", "08:00:00"],
        [T3.id, true, 2, "available", "08:00:00"],
      ].sort(),
    );
    expect(got.owner).toEqual([[T2.id, false, 2, "available", "08:00:00"]]);
    expect(got.none).toEqual([]);
    expect(got.ended).toEqual([[T2.id, false, 2, "available", "08:00:00"]]);
    expect(got.direct).toEqual([{ n: 0 }]);
  });

  it("refuses everyone but the owner and the managers of the session's branch, and bad teacher lists", async () => {
    const ids = [T1.id];
    const outcomes = {
      bmOtherBranch: await failsAs(bmB1(), availability(S3.id, ids)),
      hr: await failsAs(ctx("hr", { branchIds: [B1, B2] }), availability(S3.id, ids)),
      accountant: await failsAs(ctx("accountant", { branchIds: [B1, B2] }), availability(S3.id, ids)),
      sales: await failsAs(ctx("sales", { branchIds: [B1, B2] }), availability(S3.id, ids)),
      teacher: await failsAs(teacherCtx(), availability(S3.id, ids)),
      portal: await failsAs(anonymousContext(A.id), availability(S3.id, ids)),
      job: await failsAs(system(), availability(S3.id, ids)),
      otherTenant: await failsAs(ctx("owner", {}, B), availability(S3.id, ids)),
      unknownSession: await failsAs(owner(), availability(T1.id, ids)),
    };
    for (const [k, e] of Object.entries(outcomes)) {
      expect({ k, e }).toEqual({ k, e: { code: "42501", constraint: "substitute_availability_role" } });
    }
    const bad = { code: "22023", constraint: "substitute_availability_teachers" };
    expect(await failsAs(owner(), availability(S3.id, null))).toEqual(bad);
    const many = Array.from({ length: 501 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    expect(await failsAs(owner(), availability(S3.id, many))).toEqual(bad);
  });

  it("puts the caller's marker back and is a pinned-search_path definer only the app role may execute", async () => {
    const after = await inRolledBack(owner(), async (tx) => {
      await tx.execute(sql`select set_config('app.availability_reader', 'mine', true)`);
      await tx.execute(availability(S3.id, [T1.id]));
      return (await rows<{ v: string }>(tx, sql`select current_setting('app.availability_reader', true) as v`))[0].v;
    });
    expect(after).toBe("mine");
    const [f] = await withTenant(
      owner(),
      (tx) =>
        rows<{ secdef: boolean; config: string[]; app: boolean; pub: boolean }>(
          tx,
          sql`select p.prosecdef as secdef, p.proconfig as config,
                     has_function_privilege('iem_app', p.oid, 'execute') as app,
                     coalesce(p.proacl::text ~ '(^[{]|,)=X/', false) as pub
                from pg_proc p where p.proname = 'app_substitute_availability'`,
        ),
      app.db,
    );
    expect(f).toEqual({ secdef: true, config: ["search_path=pg_catalog, public, pg_temp"], app: true, pub: false });
  });
});

describe("substitute.* audit actions (0115, #106 AC5)", () => {
  it("are in the CHECK and not restricted", async () => {
    const got = await inRolledBack(owner(), async (tx) => {
      const out: Record<string, unknown> = {};
      for (const a of ["substitute.assigned", "substitute.removed"]) {
        const [cat] = await rows<{ c: string | null }>(tx, sql`select app_audit_action_category(${a}) as c`);
        const [check] = await rows<{ ok: boolean }>(
          tx,
          sql`select pg_get_constraintdef(oid) like ${`%'${a}'%`} as ok from pg_constraint where conname = 'audit_log_action_check'`,
        );
        out[a] = { category: cat.c, inCheck: check.ok };
      }
      return out;
    });
    expect(got).toEqual({
      "substitute.assigned": { category: null, inCheck: true },
      "substitute.removed": { category: null, inCheck: true },
    });
  });
});

describe("rollback of 0115 (drizzle/down/0115_substitutes.sql)", () => {
  class Done extends Error {}
  it("refuses while substitute entries or log rows exist; restores 0104's log rules and 0114's actions; the up file restores 0115", async () => {
    const pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    const state = async (tx: postgres.TransactionSql) =>
      (
        await tx<{ fn: number; kind: boolean; guard: boolean; action: boolean; older: boolean; oldest: boolean }[]>`
          select (select count(*)::int from pg_proc where proname = 'app_substitute_availability') as fn,
                 (select pg_get_constraintdef(oid) like '%''substitute''%'
                    from pg_constraint where conname = 'schedule_change_kind_check') as kind,
                 (select prosrc like '%WHEN ''substitute''%' from pg_proc where proname = 'schedule_change_guard') as guard,
                 (select pg_get_constraintdef(oid) like '%''substitute.assigned''%'
                    from pg_constraint where conname = 'audit_log_action_check') as action,
                 (select pg_get_constraintdef(oid) like '%''auth.password_reset''%'
                    from pg_constraint where conname = 'audit_log_action_check') as older,
                 (select pg_get_constraintdef(oid) like '%''leave.decided''%'
                    from pg_constraint where conname = 'audit_log_action_check') as oldest`
      )[0];
    const refusal = (tx: postgres.TransactionSql) =>
      tx
        .savepoint((sp) => sp.unsafe(DOWN_0115))
        .then(() => "ran")
        .catch((e: Error) => (/remove them by hand before rolling back 0115/.test(e.message) ? "refused" : e.message));
    let out: Record<string, unknown> | undefined;
    try {
      await pg.begin(async (tx) => {
        const before = await state(tx);
        // 0117 (#102) is newer: off first, back on after UP_0115 (as ROLLBACK_0115 / REAPPLY_0115 do).
        await tx.unsafe(ROLLBACK_0117);
        await tx`alter table audit_log no force row level security`;
        await tx`insert into audit_log (tenant_id, actor_type, action, entity_type, entity_id, branch_id)
                 values (${A.id}, 'system', 'substitute.assigned', 'class_session', ${S3.id}, ${B2})`;
        await tx`alter table audit_log force row level security`;
        const refusedEntry = await refusal(tx);
        await tx.unsafe(CLEAR_0115);
        // A `substitute` log row alone refuses too (written in the owner's request context; the
        // context ends with the transaction, which is rolled back).
        const c = contextSettings(owner());
        await tx`select set_config('app.tenant_id', ${c["app.tenant_id"]}, true), set_config('app.actor_type', ${c["app.actor_type"]}, true),
                        set_config('app.user_id', ${c["app.user_id"]}, true), set_config('app.role', ${c["app.role"]}, true),
                        set_config('app.branch_ids', ${c["app.branch_ids"]}, true)`;
        await tx`update class_session set substitute_teacher_id = ${T1.id} where id = ${S3.id}`;
        await tx`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind, starts_at, ends_at, room_id, teacher_id)
                 select tenant_id, branch_id, class_id, id, 'substitute', starts_at, ends_at, room_id, substitute_teacher_id
                   from class_session where id = ${S3.id}`;
        const refusedRow = await refusal(tx);
        await tx.unsafe(CLEAR_0115);
        await tx.unsafe(DOWN_0115);
        const down = await state(tx);
        await tx.unsafe(UP_0115);
        await tx.unsafe(REAPPLY_0117);
        const up = await state(tx);
        await tx.unsafe(ROLLBACK_0115);
        await tx.unsafe(REAPPLY_0115);
        await tx.unsafe(ROLLBACK_0114);
        const at0113 = await state(tx);
        await tx.unsafe(REAPPLY_0114);
        await tx.unsafe(ROLLBACK_0113);
        const at0112 = await state(tx);
        await tx.unsafe(REAPPLY_0113);
        await tx.unsafe(ROLLBACK_0106);
        const at0105 = await state(tx);
        await tx.unsafe(REAPPLY_0106);
        out = { before, refusedEntry, refusedRow, down, up, at0113, at0112, at0105, last: await state(tx) };
        throw new Done();
      });
    } catch (e) {
      if (!(e instanceof Done)) throw e;
    } finally {
      await pg.end({ timeout: 5 });
    }
    const on = { fn: 1, kind: true, guard: true, action: true, older: true, oldest: true };
    const off = { fn: 0, kind: false, guard: false, action: false, older: true, oldest: true };
    expect(out).toEqual({
      before: on,
      refusedEntry: "refused",
      refusedRow: "refused",
      down: off,
      up: on,
      // ROLLBACK_0114 runs ROLLBACK_0115 first: 0115 off, and 0114's password reset actions gone too.
      at0113: { ...off, older: false },
      // ROLLBACK_0113 goes through ROLLBACK_0114, so 0115 first; 0113's leave.decided gone too.
      at0112: { ...off, older: false, oldest: false },
      // ROLLBACK_0106 goes through ROLLBACK_0110, ROLLBACK_0112, ROLLBACK_0113 and ROLLBACK_0114, so 0115 first.
      at0105: { ...off, older: false, oldest: false },
      last: on,
    });
    // 0117 (#102) sits after 0115: ROLLBACK_0115 rolls it back first.
    expect(ROLLBACK_0115.startsWith(`${ROLLBACK_0117}\n`)).toBe(true);
    expect(REAPPLY_0115.endsWith(`\n${REAPPLY_0117}`)).toBe(true);
    expect(ROLLBACK_0114.startsWith(`${ROLLBACK_0115}\n`)).toBe(true);
    expect(REAPPLY_0114.endsWith(`\n${REAPPLY_0115}`)).toBe(true);
    expect(ROLLBACK_0113.startsWith(`${ROLLBACK_0115}\n`)).toBe(true);
    expect(REAPPLY_0113.endsWith(`\n${REAPPLY_0115}`)).toBe(true);
  });
});
