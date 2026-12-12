// Teacher leave requests (issue #104, migration 0106): part-day times on leave_request and
// app_leave_bounds(date, date, time, time); app_leave_request_sessions (the preview, AC1) and the
// six-argument app_leave_request_submit (AC2, AC3); in-app notifications (the notification table,
// written only by the definers: leave.requested to the managers of each part's branch, the owners
// when the branch has no manager, never the submitter; leave.withdrawn on a withdrawal, AC4); the
// leave.requested / leave.withdrawn audit actions; the rollback. Runs as the APP role (attacks
// included); the CHECK and rollback cases run as the owner role. Seed (scripts/db/seed-lib.mts):
// teacher 1 (home branch 1, the seed teacher login) teaches Monday and Wednesday 18:00-19:30 at
// branch 1 and Friday 17:30-19:00 at branch 2 (week of 18 January 2027); the seed branch manager
// holds branch 1 only, so branch 2 has no manager.
import postgres from "postgres";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { anonymousContext, type RequestContext, type UserContext } from "@/db/context";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { REAPPLY_0103, ROLLBACK_0103 } from "./rollback-0103";
import { REAPPLY_0105, ROLLBACK_0105 } from "./rollback-0105";
import { CLEAR_0106, DOWN_0106, REAPPLY_0106, ROLLBACK_0106, UP_0106 } from "./rollback-0106";
import { REAPPLY_0110, ROLLBACK_0110 } from "./rollback-0110";

const [A] = SEED_TENANTS;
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
const hr = () => ctx("hr");
const system = (): RequestContext => ({ actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] });

const [T1, T2] = A.records.schedule.teachers;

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
const fails = (c: RequestContext, q: ReturnType<typeof sql>) => pgError(inRolledBack(c, (tx) => tx.execute(q)));

type Part = { leave_request_id: string; leave_request_part_id: string; branch_id: string };
const submit = (teacherId: string, from: string, to: string, fromTime: string | null = null, toTime: string | null = null) =>
  sql`select leave_request_id::text, leave_request_part_id::text, branch_id::text
      from app_leave_request_submit(${teacherId}::uuid, ${from}::date, ${to}::date, ${fromTime}::time, ${toTime}::time, 'Việc riêng (mẫu)')`;
type Preview = { class_session_id: string; branch_id: string; starts_at: string };
const preview = (teacherId: string, from: string, to: string, fromTime: string | null = null, toTime: string | null = null) =>
  sql`select class_session_id::text, branch_id::text, to_char(starts_at at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI') as starts_at
      from app_leave_request_sessions(${teacherId}::uuid, ${from}::date, ${to}::date, ${fromTime}::time, ${toTime}::time)`;
type Note = { kind: string; entity_id: string; read_at: string | null };
/** The caller's own notifications about the given parts. */
const notes = (tx: Tx, partIds: string[]) =>
  rows<Note>(
    tx,
    sql`select kind, entity_id::text, read_at::text from notification
        where entity_type = 'leave_request_part' and entity_id = any(${`{${partIds.join(",")}}`}::uuid[])
        order by kind, entity_id`,
  );
const byBranch = (parts: Part[], b: string) => parts.find((p) => p.branch_id === b)!.leave_request_part_id;

describe("part days (0106, #104 AC1)", () => {
  it("app_leave_bounds with times covers only those hours; NULL times are whole days", async () => {
    const r = await inRolledBack(teacherCtx(), (tx) =>
      rows<{ s: string; e: string }>(
        tx,
        sql`select to_char(starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI') as s, to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI') as e
            from app_leave_bounds('2027-01-22'::date, '2027-01-22'::date, '17:00'::time, '18:00'::time)
            union all
            select to_char(starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI'), to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI')
            from app_leave_bounds('2027-01-20'::date, '2027-01-22'::date, '13:00'::time, null::time)
            union all
            select to_char(starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI'), to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI')
            from app_leave_bounds('2027-01-20'::date, '2027-01-22'::date, null::time, null::time)`,
      ),
    );
    // Ho Chi Minh City is UTC+7.
    expect(r).toEqual([
      { s: "2027-01-22T10:00", e: "2027-01-22T11:00" },
      { s: "2027-01-20T06:00", e: "2027-01-22T17:00" },
      { s: "2027-01-19T17:00", e: "2027-01-22T17:00" },
    ]);
  });

  it("the preview lists exactly the sessions whose branches get a part; part days count only overlapping sessions", async () => {
    const r = await inRolledBack(teacherCtx(), async (tx) => {
      const out: Record<string, { sessions: Preview[]; parts: string[]; times: unknown }> = {};
      const cases: [string, string, string, string | null, string | null][] = [
        ["wholeDays", "2027-01-20", "2027-01-22", null, null],
        ["fridayHour", "2027-01-22", "2027-01-22", "17:00", "18:00"],
        // Starts when Wednesday's session ends, ends when Friday's starts: back to back is not an overlap.
        ["between", "2027-01-20", "2027-01-22", "19:30", "17:30"],
        ["mondayMorning", "2027-01-18", "2027-01-18", "08:00", "12:00"],
      ];
      for (const [name, from, to, ft, tt] of cases) {
        const sessions = await rows<Preview>(tx, preview(T1.id, from, to, ft, tt));
        const parts = await rows<Part>(tx, submit(T1.id, from, to, ft, tt));
        const [times] = await rows<{ starts_time: string | null; ends_time: string | null }>(
          tx,
          sql`select starts_time::text, ends_time::text from leave_request where id = ${parts[0].leave_request_id}`,
        );
        out[name] = { sessions, parts: parts.map((p) => p.branch_id), times };
      }
      return out;
    });
    expect(r.wholeDays.sessions.map((s) => [s.branch_id, s.starts_at])).toEqual([
      [B1, "2027-01-20 18:00"],
      [B2, "2027-01-22 17:30"],
    ]);
    expect(r.wholeDays.parts).toEqual([B1, B2].sort());
    expect(r.wholeDays.times).toEqual({ starts_time: null, ends_time: null });
    expect(r.fridayHour.sessions.map((s) => [s.branch_id, s.starts_at])).toEqual([[B2, "2027-01-22 17:30"]]);
    expect(r.fridayHour.parts).toEqual([B2]);
    expect(r.fridayHour.times).toEqual({ starts_time: "17:00:00", ends_time: "18:00:00" });
    // No session: one part at the home branch, for the record (defaults row 54).
    expect(r.between).toMatchObject({ sessions: [], parts: [B1] });
    expect(r.mondayMorning).toMatchObject({ sessions: [], parts: [B1] });
  });

  it("an approved part day makes the teacher busy for those hours only", async () => {
    const r = await inRolledBack(teacherCtx(), async (tx) => {
      const [part] = await rows<Part>(tx, submit(T1.id, "2027-01-22", "2027-01-22", "17:00", "18:00"));
      await setRequestContext(tx, owner());
      await tx.execute(sql`update leave_request_part set status = 'approved' where id = ${part.leave_request_part_id}`);
      return rows<{ branch_id: string; s: string; e: string }>(
        tx,
        sql`select branch_id::text, to_char(starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI') as s,
                   to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI') as e
            from teacher_busy_slot where teacher_id = ${T1.id} and starts_at = '2027-01-22T10:00Z'`,
      );
    });
    expect(r).toEqual([{ branch_id: B2, s: "2027-01-22T10:00", e: "2027-01-22T11:00" }]);
  });

  it("refuses an end at 00:00 or an end not after the start on a one-day leave (22023 leave_submit_dates), in the preview too", async () => {
    for (const q of [
      submit(T1.id, "2027-01-22", "2027-01-23", null, "00:00"),
      submit(T1.id, "2027-01-22", "2027-01-22", "18:00", "18:00"),
      submit(T1.id, "2027-01-22", "2027-01-22", "18:00", "09:00"),
      preview(T1.id, "2027-01-22", "2027-01-22", "18:00", "09:00"),
      preview(T1.id, "2027-01-23", "2027-01-22"),
    ]) {
      expect(await fails(teacherCtx(), q)).toMatchObject({ code: "22023", constraint: "leave_submit_dates" });
    }
    // Over two days an end before the start time is fine (from 18:00 on day one to 09:00 on day two).
    expect(await inRolledBack(teacherCtx(), (tx) => rows(tx, submit(T1.id, "2027-01-22", "2027-01-23", "18:00", "09:00")))).toHaveLength(1);
  });

  it("leave_request_times_check holds for any writer (owner role)", async () => {
    const pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    const tryInsert = async (startsOn: string, endsOn: string, st: string | null, et: string | null) => {
      try {
        await pg.begin(async (tx) => {
          await tx`select set_config('app.tenant_id', ${A.id}, true)`;
          await tx`insert into leave_request (tenant_id, teacher_id, home_branch_id, starts_on, ends_on, starts_time, ends_time)
                   values (${A.id}, ${T1.id}, ${B1}, ${startsOn}, ${endsOn}, ${st}, ${et})`;
          throw new Rollback();
        });
      } catch (e) {
        if (e instanceof Rollback) return "ok";
        return (e as { constraint_name?: string }).constraint_name ?? (e as Error).message;
      }
      return "ok";
    };
    try {
      expect(await tryInsert("2027-02-01", "2027-02-01", "09:00", "12:00")).toBe("ok");
      expect(await tryInsert("2027-02-01", "2027-02-02", "13:00", "09:00")).toBe("ok");
      expect(await tryInsert("2027-02-01", "2027-02-01", "12:00", "09:00")).toBe("leave_request_times_check");
      expect(await tryInsert("2027-02-01", "2027-02-02", null, "00:00")).toBe("leave_request_times_check");
    } finally {
      await pg.end({ timeout: 5 });
    }
  });
});

describe("app_leave_request_sessions: who may preview (0106, #104 AC1; roles denied)", () => {
  it("the teacher, the owner, HR and the home-branch manager; not another teacher, sales, the accountant, the portal or a job", async () => {
    for (const c of [teacherCtx(), owner(), hr()]) {
      expect(await inRolledBack(c, (tx) => rows(tx, preview(T1.id, "2027-01-18", "2027-01-22"))), c.role).toHaveLength(3);
    }
    // 0137 (#353): someone other than the teacher sees only the sessions at their own branches
    // (the branch-1 manager: Monday and Wednesday at branch 1, not Friday at branch 2).
    const bm = await inRolledBack(bmB1(), (tx) => rows<Preview>(tx, preview(T1.id, "2027-01-18", "2027-01-22")));
    expect(bm.map((s) => s.branch_id)).toEqual([B1, B1]);
    const hrB1 = await inRolledBack(ctx("hr", { branchIds: [B1] }), (tx) => rows<Preview>(tx, preview(T1.id, "2027-01-18", "2027-01-22")));
    expect(hrB1.map((s) => s.branch_id)).toEqual([B1, B1]);
    // The teacher at a single branch context still sees every branch's sessions (their own leave).
    const own = await inRolledBack(ctx("teacher", { branchIds: [B1] }), (tx) => rows<Preview>(tx, preview(T1.id, "2027-01-18", "2027-01-22")));
    expect(own.map((s) => s.branch_id).sort()).toEqual([B1, B1, B2].sort());
    for (const c of [ctx("sales", { branchIds: [B1, B2] }), ctx("accountant"), ctx("branch_manager", { branchIds: [B2] })]) {
      expect(await fails(c, preview(T1.id, "2027-01-18", "2027-01-22")), c.role).toMatchObject({ code: "42501", constraint: "leave_submit_role" });
    }
    // The seed teacher login is teacher 1, not teacher 2.
    expect(await fails(teacherCtx(), preview(T2.id, "2027-01-18", "2027-01-22"))).toMatchObject({ constraint: "leave_submit_role" });
    for (const c of [system(), anonymousContext(A.id)]) {
      expect(await fails(c, preview(T1.id, "2027-01-18", "2027-01-22")), c.actorType).toMatchObject({ constraint: "leave_submit_role" });
    }
  });

  it("the old four-argument submit is gone", async () => {
    const e = await fails(teacherCtx(), sql`select * from app_leave_request_submit(${T1.id}::uuid, '2027-01-18'::date, '2027-01-22'::date, 'x')`);
    expect(e.message).toMatch(/does not exist/);
  });
});

describe("notifications (0106, #104 AC2-AC4)", () => {
  it("a teacher's request notifies the manager of each part's branch, the owners where there is none; nobody else sees them", async () => {
    const r = await inRolledBack(teacherCtx(), async (tx) => {
      const parts = await rows<Part>(tx, submit(T1.id, "2027-01-18", "2027-01-22"));
      const ids = parts.map((p) => p.leave_request_part_id);
      const seen: Record<string, Note[]> = {};
      for (const [name, c] of [
        ["teacher", teacherCtx()],
        ["bmB1", bmB1()],
        ["owner", owner()],
        ["hr", hr()],
        ["sales", ctx("sales", { branchIds: [B1, B2] })],
        ["accountant", ctx("accountant")],
      ] as const) {
        await setRequestContext(tx, c);
        seen[name] = await notes(tx, ids);
      }
      return { parts, seen };
    });
    expect(r.seen.bmB1).toEqual([{ kind: "leave.requested", entity_id: byBranch(r.parts, B1), read_at: null }]);
    // Branch 2 has no branch manager: the owner is told instead.
    expect(r.seen.owner).toEqual([{ kind: "leave.requested", entity_id: byBranch(r.parts, B2), read_at: null }]);
    for (const k of ["teacher", "hr", "sales", "accountant"]) expect(r.seen[k], k).toEqual([]);
  });

  it("the submitter is never notified of their own act, and there is no owner fallback when the only manager submitted", async () => {
    const r = await inRolledBack(owner(), async (tx) => {
      // The owner submits: branch 1's manager is told; branch 2 (no manager) would go to the owners, but the owner is the submitter.
      const byOwner = await rows<Part>(tx, submit(T1.id, "2027-01-18", "2027-01-22"));
      // Branch 1's manager submits a Monday-only leave (one part at branch 1, their own).
      await setRequestContext(tx, bmB1());
      const byManager = await rows<Part>(tx, submit(T1.id, "2027-01-18", "2027-01-18"));
      const all = [...byOwner, ...byManager].map((p) => p.leave_request_part_id);
      const managerSees = await notes(tx, all);
      await setRequestContext(tx, owner());
      const ownerSees = await notes(tx, all);
      return { byOwner, byManager, managerSees, ownerSees };
    });
    expect(r.byManager.map((p) => p.branch_id)).toEqual([B1]);
    expect(r.managerSees).toEqual([{ kind: "leave.requested", entity_id: byBranch(r.byOwner, B1), read_at: null }]);
    expect(r.ownerSees).toEqual([]);
  });

  it("the recipient marks their own as read; nothing else is writable by the app", async () => {
    const r = await inRolledBack(teacherCtx(), async (tx) => {
      const parts = await rows<Part>(tx, submit(T1.id, "2027-01-18", "2027-01-22"));
      const b1 = byBranch(parts, B1);
      await setRequestContext(tx, owner());
      // The owner cannot touch the manager's row (hidden by the recipient policy).
      const othersRow = await rows(tx, sql`update notification set read_at = now() where entity_id = ${b1} returning 1`);
      await setRequestContext(tx, bmB1());
      const mine = await rows(tx, sql`update notification set read_at = now() where entity_id = ${b1} returning 1`);
      const denied = {
        kind: (await failsTx(tx, sql`update notification set kind = 'leave.withdrawn' where entity_id = ${b1}`)).message,
        recipient: (await failsTx(tx, sql`update notification set recipient_user_id = ${user("owner").id} where entity_id = ${b1}`)).message,
        insert: (
          await failsTx(
            tx,
            sql`insert into notification (tenant_id, recipient_user_id, kind, entity_type, entity_id)
                values (${A.id}, ${user("owner").id}, 'leave.requested', 'leave_request_part', ${b1})`,
          )
        ).message,
        delete: (await failsTx(tx, sql`delete from notification where entity_id = ${b1}`)).message,
      };
      const after = await notes(tx, [b1]);
      return { othersRow: othersRow.length, mine: mine.length, denied, read: after[0].read_at !== null };
    });
    expect(r.othersRow).toBe(0);
    expect(r.mine).toBe(1);
    for (const [k, m] of Object.entries(r.denied)) expect(m, k).toMatch(/permission denied for table notification/);
    expect(r.read).toBe(true);
  });

  it("a withdrawal notifies the managers of every part not declined (leave.withdrawn); the parts keep their status", async () => {
    const r = await inRolledBack(teacherCtx(), async (tx) => {
      const parts = await rows<Part>(tx, submit(T1.id, "2027-01-18", "2027-01-22"));
      const ids = parts.map((p) => p.leave_request_part_id);
      await setRequestContext(tx, bmB1());
      await tx.execute(sql`update leave_request_part set status = 'declined' where id = ${byBranch(parts, B1)}`);
      await setRequestContext(tx, teacherCtx());
      await tx.execute(sql`update leave_request set status = 'withdrawn' where id = ${parts[0].leave_request_id}`);
      const statuses = await rows<{ branch_id: string; status: string }>(
        tx,
        sql`select branch_id::text, status from app_leave_request_parts(${parts[0].leave_request_id}::uuid) order by branch_id`,
      );
      await setRequestContext(tx, bmB1());
      const manager = await notes(tx, ids);
      await setRequestContext(tx, owner());
      const ownerSees = await notes(tx, ids);
      // A second request whose branch 1 part was approved: the manager hears of the withdrawal.
      await setRequestContext(tx, teacherCtx());
      const [monday] = await rows<Part>(tx, submit(T1.id, "2027-01-18", "2027-01-18"));
      await setRequestContext(tx, bmB1());
      await tx.execute(sql`update leave_request_part set status = 'approved' where id = ${monday.leave_request_part_id}`);
      await setRequestContext(tx, hr());
      await tx.execute(sql`update leave_request set status = 'withdrawn' where id = ${monday.leave_request_id}`);
      await setRequestContext(tx, bmB1());
      const approved = await notes(tx, [monday.leave_request_part_id]);
      return { parts, statuses, manager, ownerSees, approved, monday: monday.leave_request_part_id };
    });
    expect(r.statuses).toEqual(
      [
        { branch_id: B1, status: "declined" },
        { branch_id: B2, status: "pending" },
      ].sort((a, b) => a.branch_id.localeCompare(b.branch_id)),
    );
    // Branch 1 was declined: its manager got only the request, not the withdrawal.
    expect(r.manager.map((n) => n.kind)).toEqual(["leave.requested"]);
    expect(r.ownerSees.map((n) => [n.kind, n.entity_id])).toEqual([
      ["leave.requested", byBranch(r.parts, B2)],
      ["leave.withdrawn", byBranch(r.parts, B2)],
    ]);
    expect(r.approved.map((n) => [n.kind, n.entity_id])).toEqual([
      ["leave.requested", r.monday],
      ["leave.withdrawn", r.monday],
    ]);
  });
});

describe("leave.requested and leave.withdrawn audit actions (0106)", () => {
  it("are allowed by the database and not restricted", async () => {
    const got = await inRolledBack(bmB1(), async (tx) => {
      const out: Record<string, unknown> = {};
      for (const a of ["leave.requested", "leave.withdrawn"]) {
        const [cat] = await rows<{ c: string | null }>(tx, sql`select app_audit_action_category(${a}) as c`);
        const [def] = await rows<{ ok: boolean }>(
          tx,
          sql`select pg_get_constraintdef(oid) like ${`%'${a}'%`} as ok from pg_constraint where conname = 'audit_log_action_check'`,
        );
        out[a] = { category: cat.c, inCheck: def.ok };
      }
      return out;
    });
    expect(got).toEqual({
      "leave.requested": { category: null, inCheck: true },
      "leave.withdrawn": { category: null, inCheck: true },
    });
  });
});

describe("rollback of 0106 (drizzle/down/0106_leave_requests.sql)", () => {
  class Done extends Error {}
  it("refuses while leave.* entries or part-day requests exist; drops the table, columns, functions and actions; the up file restores them", async () => {
    const pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    const state = async (tx: postgres.TransactionSql) =>
      (
        await tx<{ table: boolean; cols: number; submit: string; preview: number; notify: number; action: boolean; older: boolean }[]>`
          select to_regclass('public.notification') is not null as table,
                 (select count(*)::int from information_schema.columns
                   where table_name = 'leave_request' and column_name in ('starts_time', 'ends_time')) as cols,
                 (select string_agg(pg_get_function_identity_arguments(oid), ' | ')
                    from pg_proc where proname = 'app_leave_request_submit') as submit,
                 (select count(*)::int from pg_proc where proname = 'app_leave_request_sessions') as preview,
                 (select count(*)::int from pg_trigger where tgname = 'leave_request_withdraw_notify') as notify,
                 (select pg_get_constraintdef(oid) like '%''leave.requested''%'
                    from pg_constraint where conname = 'audit_log_action_check') as action,
                 (select pg_get_constraintdef(oid) like '%''availability.saved''%'
                    from pg_constraint where conname = 'audit_log_action_check') as older`
      )[0];
    const refusal = (tx: postgres.TransactionSql) =>
      tx
        .savepoint((sp) => sp.unsafe(DOWN_0106))
        .then(() => "ran")
        .catch((e: Error) => (/remove them by hand before rolling back 0106/.test(e.message) ? "refused" : e.message));
    let out: Record<string, unknown> | undefined;
    try {
      await pg.begin(async (tx) => {
        const before = await state(tx);
        // 0110 (#180), 0112 (#178), 0113 (#105) and 0114 (#179) are newer: off first (ROLLBACK_0110
        // rolls back 0114, 0113, 0112, then 0110), back on before ROLLBACK_0106 (which rolls them back again).
        await tx.unsafe(ROLLBACK_0110);
        await tx`alter table audit_log no force row level security`;
        await tx`insert into audit_log (tenant_id, actor_type, action, entity_type, entity_id, branch_id)
                 values (${A.id}, 'system', 'leave.requested', 'leave_request', ${T1.id}, ${B1})`;
        await tx`alter table audit_log force row level security`;
        const refusedAudit = await refusal(tx);
        await tx`alter table audit_log no force row level security`;
        await tx`delete from audit_log where action = 'leave.requested'`;
        await tx`alter table audit_log force row level security`;
        // A part-day request blocks it too (it would silently become whole days).
        await tx`select set_config('app.tenant_id', ${A.id}, true)`;
        await tx`insert into leave_request (tenant_id, teacher_id, home_branch_id, starts_on, ends_on, starts_time)
                 values (${A.id}, ${T1.id}, ${B1}, '2027-02-01', '2027-02-01', '13:00')`;
        await tx`select set_config('app.tenant_id', '', true)`;
        const refusedPartDay = await refusal(tx);
        await tx.unsafe(CLEAR_0106);
        await tx.unsafe(DOWN_0106);
        const down = await state(tx);
        await tx.unsafe(UP_0106);
        const up = await state(tx);
        // 0110 (and 0112, 0113 and 0114 after it) back, so ROLLBACK_0106 rolls them back again.
        await tx.unsafe(REAPPLY_0110);
        await tx.unsafe(ROLLBACK_0106);
        await tx.unsafe(REAPPLY_0106);
        await tx.unsafe(ROLLBACK_0105);
        const at0104 = await state(tx);
        await tx.unsafe(REAPPLY_0105);
        await tx.unsafe(ROLLBACK_0103);
        await tx.unsafe(REAPPLY_0103);
        out = { before, refusedAudit, refusedPartDay, down, up, at0104, last: await state(tx) };
        throw new Done();
      });
    } catch (e) {
      if (!(e instanceof Done)) throw e;
    } finally {
      await pg.end({ timeout: 5 });
    }
    const on = {
      table: true,
      cols: 2,
      submit: "p_teacher_id uuid, p_starts_on date, p_ends_on date, p_starts_time time without time zone, p_ends_time time without time zone, p_reason text",
      preview: 1,
      notify: 1,
      action: true,
      older: true,
    };
    const off = {
      table: false,
      cols: 0,
      submit: "p_teacher_id uuid, p_starts_on date, p_ends_on date, p_reason text",
      preview: 0,
      notify: 0,
      action: false,
      older: true,
    };
    expect(out).toEqual({
      before: on,
      refusedAudit: "refused",
      refusedPartDay: "refused",
      down: off,
      up: on,
      at0104: { ...off, older: false },
      last: on,
    });
    expect(ROLLBACK_0105.startsWith(`${ROLLBACK_0106}\n`)).toBe(true);
    expect(REAPPLY_0105.endsWith(`\n${REAPPLY_0106}`)).toBe(true);
  });
});
