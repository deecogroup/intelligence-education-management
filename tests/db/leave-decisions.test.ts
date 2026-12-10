// Leave decisions (issue #105, migration 0113): a branch's part is decided by the plain app UPDATE
// under leave_request_part_decide (the owner, or a manager of that branch; nobody else changes a
// row); the teacher's own login is told of each decision (leave.approved / leave.declined, trigger
// leave_request_part_decision_notify, never the decider, nothing for a teacher without a login);
// "needs substitute" is derived by app_leave_part_sessions and app_leave_needs_substitute (approved
// part of an active request, the leave's teacher still the effective teacher, not cancelled or
// taught); the leave.decided audit action; the rollback. Runs as the APP role; the rollback as the
// owner role. Seed (scripts/db/seed-lib.mts): teacher 1 (home branch 1, the seed teacher login)
// teaches Monday and Wednesday 18:00-19:30 at branch 1 and Friday 17:30-19:00 at branch 2 (week of
// 18 January 2027); teacher 2 (no login) teaches at branch 1 only; the seed branch manager holds
// branch 1 only.
import postgres from "postgres";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import type { RequestContext, UserContext } from "@/db/context";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { REAPPLY_0106, ROLLBACK_0106 } from "./rollback-0106";
import { REAPPLY_0110, ROLLBACK_0110 } from "./rollback-0110";
import { REAPPLY_0112, ROLLBACK_0112 } from "./rollback-0112";
import { CLEAR_0113, DOWN_0113, REAPPLY_0113, ROLLBACK_0113, UP_0113 } from "./rollback-0113";
import { REAPPLY_0114, ROLLBACK_0114 } from "./rollback-0114";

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
const bmB2 = () => ctx("branch_manager", { branchIds: [B2] }); // a manager of branch 2 only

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

type Part = { leave_request_id: string; leave_request_part_id: string; branch_id: string };
const submit = (teacherId: string, from: string, to: string) =>
  sql`select leave_request_id::text, leave_request_part_id::text, branch_id::text
      from app_leave_request_submit(${teacherId}::uuid, ${from}::date, ${to}::date, null::time, null::time, 'Việc riêng (mẫu)')`;
const byBranch = (parts: Part[], b: string) => parts.find((p) => p.branch_id === b)!.leave_request_part_id;
/** The decision as the service writes it: pending only, one row or none. */
const decide = (partId: string, status: "approved" | "declined", note: string | null = null) =>
  sql`update leave_request_part set status = ${status}, note = ${note}, version = version + 1
       where id = ${partId} and status = 'pending' returning id::text, decided_by::text`;
type Note = { kind: string; entity_id: string; note: string | null };
/** The caller's own decision notifications about the given parts, with the part's note under the caller's policies. */
const decisionNotes = (tx: Tx, partIds: string[]) =>
  rows<Note>(
    tx,
    sql`select n.kind, n.entity_id::text, p.note
          from notification n
          left join leave_request_part p on n.entity_type = 'leave_request_part' and p.id = n.entity_id
         where n.kind in ('leave.approved', 'leave.declined')
           and n.entity_id = any(${`{${partIds.join(",")}}`}::uuid[])
         order by n.kind, n.entity_id`,
  );
type PartSession = { class_session_id: string; starts_at: string; substitute_teacher_id: string | null; needs_substitute: boolean };
const partSessions = (tx: Tx, partId: string) =>
  rows<PartSession>(
    tx,
    sql`select class_session_id::text, to_char(starts_at at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI') as starts_at,
               substitute_teacher_id::text, needs_substitute
          from app_leave_part_sessions(${partId}::uuid)`,
  );
type Needed = { class_session_id: string; branch_id: string; leave_request_part_id: string; teacher_id: string; starts_at: string };
const needs = (tx: Tx, branchIds: string[], from = "2027-01-18T00:00Z", to = "2027-01-25T00:00Z") =>
  rows<Needed>(
    tx,
    sql`select class_session_id::text, branch_id::text, leave_request_part_id::text, teacher_id::text,
               to_char(starts_at at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM-DD HH24:MI') as starts_at
          from app_leave_needs_substitute(${`{${branchIds.join(",")}}`}::uuid[], ${from}::timestamptz, ${to}::timestamptz)`,
  );

describe("who decides a part (0086 policies, #105 AC1, AC4)", () => {
  it("the manager of the part's branch and the owner decide; HR, sales, accountants, the teacher and a manager of another branch change nothing", async () => {
    const r = await inRolledBack(teacherCtx(), async (tx) => {
      const parts = await rows<Part>(tx, submit(T1.id, "2027-01-20", "2027-01-22"));
      const p1 = byBranch(parts, B1);
      const p2 = byBranch(parts, B2);
      const tries: Record<string, number> = {};
      for (const [name, c, part] of [
        ["teacher", teacherCtx(), p1],
        ["hr", ctx("hr"), p1],
        ["sales", ctx("sales", { branchIds: [B1, B2] }), p2],
        ["accountant", ctx("accountant"), p1],
        ["bmB1OnB2", bmB1(), p2],
        ["bmB2OnB1", bmB2(), p1],
      ] as const) {
        await setRequestContext(tx, c);
        tries[name] = (await rows(tx, decide(part, "approved"))).length;
      }
      await setRequestContext(tx, bmB1());
      const [approved] = await rows<{ id: string; decided_by: string }>(tx, decide(p1, "approved"));
      const again = await rows(tx, decide(p1, "declined")); // decided once: the service's pending filter
      await setRequestContext(tx, owner());
      const [declined] = await rows<{ id: string; decided_by: string }>(tx, decide(p2, "declined", "Tuần này thiếu người (mẫu)"));
      const final = await rows<{ branch_id: string; status: string; note: string | null }>(
        tx,
        sql`select branch_id::text, status, note from app_leave_request_parts(${parts[0].leave_request_id}::uuid)`,
      );
      return { tries, approved, again: again.length, declined, final };
    });
    expect(r.tries).toEqual({ teacher: 0, hr: 0, sales: 0, accountant: 0, bmB1OnB2: 0, bmB2OnB1: 0 });
    expect(r.approved.decided_by).toBe(user("branch_manager").id);
    expect(r.again).toBe(0);
    expect(r.declined.decided_by).toBe(user("owner").id);
    expect(r.final).toEqual(
      [
        { branch_id: B1, status: "approved", note: null },
        { branch_id: B2, status: "declined", note: "Tuần này thiếu người (mẫu)" },
      ].sort((a, b) => a.branch_id.localeCompare(b.branch_id)),
    );
  });
});

describe("the teacher is told of each decision (0113, #105 AC3)", () => {
  it("one leave.approved / leave.declined notice per part to the teacher's login, with the note readable; nothing to the decider", async () => {
    const r = await inRolledBack(teacherCtx(), async (tx) => {
      const parts = await rows<Part>(tx, submit(T1.id, "2027-01-20", "2027-01-22"));
      const ids = parts.map((p) => p.leave_request_part_id);
      await setRequestContext(tx, bmB1());
      await rows(tx, decide(byBranch(parts, B1), "approved"));
      const manager = await decisionNotes(tx, ids);
      await setRequestContext(tx, owner());
      await rows(tx, decide(byBranch(parts, B2), "declined", "Không có giáo viên thay (mẫu)"));
      const ownerSees = await decisionNotes(tx, ids);
      await setRequestContext(tx, ctx("hr"));
      const hrSees = await decisionNotes(tx, ids);
      await setRequestContext(tx, teacherCtx());
      const teacher = await decisionNotes(tx, ids);
      return { parts, manager, ownerSees, hrSees, teacher };
    });
    expect(r.manager).toEqual([]);
    expect(r.ownerSees).toEqual([]);
    expect(r.hrSees).toEqual([]);
    expect(r.teacher).toEqual([
      { kind: "leave.approved", entity_id: byBranch(r.parts, B1), note: null },
      { kind: "leave.declined", entity_id: byBranch(r.parts, B2), note: "Không có giáo viên thay (mẫu)" },
    ]);
  });

  it("a teacher without a login gets no notice and nobody else is told instead", async () => {
    const r = await inRolledBack(owner(), async (tx) => {
      const parts = await rows<Part>(tx, submit(T2.id, "2027-01-19", "2027-01-19"));
      const ids = parts.map((p) => p.leave_request_part_id);
      await rows(tx, decide(ids[0], "declined"));
      const seen: Record<string, number> = {};
      for (const role of ["owner", "branch_manager", "hr", "teacher"] as const) {
        await setRequestContext(tx, ctx(role));
        seen[role] = (await decisionNotes(tx, ids)).length;
      }
      return { parts: parts.length, seen };
    });
    expect(r.parts).toBe(1);
    expect(r.seen).toEqual({ owner: 0, branch_manager: 0, hr: 0, teacher: 0 });
  });

  it("the app still cannot write a notification itself", async () => {
    const err = await inRolledBack(teacherCtx(), async (tx) => {
      try {
        await tx.transaction((sp) =>
          sp.execute(sql`insert into notification (tenant_id, recipient_user_id, kind, entity_type, entity_id)
                         values (${A.id}, ${user("teacher").id}, 'leave.approved', 'leave_request_part', ${T1.id})`),
        );
        return "inserted";
      } catch (e) {
        return (e as { cause?: { code?: string } }).cause?.code;
      }
    });
    expect(err).toBe("42501");
  });
});

describe("needs substitute, derived (0113, #105 AC1, AC2; #106)", () => {
  it("a pending part lists its sessions without the flag; approval flags them and puts them on the branch's list", async () => {
    const r = await inRolledBack(teacherCtx(), async (tx) => {
      const parts = await rows<Part>(tx, submit(T1.id, "2027-01-20", "2027-01-22"));
      const p1 = byBranch(parts, B1);
      const p2 = byBranch(parts, B2);
      await setRequestContext(tx, bmB1());
      const pending = await partSessions(tx, p1);
      const pendingList = await needs(tx, [B1, B2]);
      const otherBranch = await partSessions(tx, p2); // not readable by a branch-1 manager
      await rows(tx, decide(p1, "approved"));
      const approved = await partSessions(tx, p1);
      const bmList = await needs(tx, [B1, B2]);
      await setRequestContext(tx, owner());
      await rows(tx, decide(p2, "approved"));
      const ownerList = await needs(tx, [B1, B2]);
      const ownerB2 = await needs(tx, [B2]);
      const window = await needs(tx, [B1, B2], "2027-01-21T00:00Z", "2027-01-22T00:00Z");
      await setRequestContext(tx, ctx("sales", { branchIds: [B1, B2] }));
      const sales = await needs(tx, [B1, B2]);
      await setRequestContext(tx, ctx("accountant"));
      const accountant = await needs(tx, [B1, B2]);
      return { pending, pendingList, otherBranch, approved, bmList, ownerList, ownerB2, window, sales, accountant, p1, p2 };
    });
    expect(r.pending.map((s) => [s.starts_at, s.needs_substitute])).toEqual([["2027-01-20 18:00", false]]);
    expect(r.pendingList).toEqual([]);
    expect(r.otherBranch).toEqual([]);
    expect(r.approved.map((s) => [s.starts_at, s.substitute_teacher_id, s.needs_substitute])).toEqual([["2027-01-20 18:00", null, true]]);
    expect(r.bmList.map((s) => [s.branch_id, s.starts_at, s.leave_request_part_id, s.teacher_id])).toEqual([[B1, "2027-01-20 18:00", r.p1, T1.id]]);
    expect(r.ownerList.map((s) => [s.branch_id, s.starts_at])).toEqual([
      [B1, "2027-01-20 18:00"],
      [B2, "2027-01-22 17:30"],
    ]);
    expect(r.ownerB2.map((s) => s.leave_request_part_id)).toEqual([r.p2]);
    expect(r.window).toEqual([]);
    expect(r.sales).toEqual([]);
    expect(r.accountant).toEqual([]);
  });

  it("assigning a substitute takes a session off the list (shown as covered); withdrawing the request clears the rest; a declined part flags nothing", async () => {
    const r = await inRolledBack(teacherCtx(), async (tx) => {
      const parts = await rows<Part>(tx, submit(T1.id, "2027-01-18", "2027-01-22"));
      const p1 = byBranch(parts, B1);
      const p2 = byBranch(parts, B2);
      await setRequestContext(tx, owner());
      await rows(tx, decide(p1, "approved"));
      await rows(tx, decide(p2, "declined"));
      const before = await needs(tx, [B1, B2]);
      const declined = await partSessions(tx, p2);
      const [first] = await partSessions(tx, p1);
      await tx.execute(sql`update class_session set substitute_teacher_id = ${T2.id}, version = version + 1 where id = ${first.class_session_id}`);
      const afterCover = await needs(tx, [B1, B2]);
      const detail = await partSessions(tx, p1);
      await setRequestContext(tx, teacherCtx());
      await tx.execute(sql`update leave_request set status = 'withdrawn', version = version + 1 where id = ${parts[0].leave_request_id}`);
      await setRequestContext(tx, owner());
      const afterWithdraw = await needs(tx, [B1, B2]);
      const detailWithdrawn = await partSessions(tx, p1);
      return { before, declined, afterCover, detail, afterWithdraw, detailWithdrawn };
    });
    expect(r.before.map((s) => s.starts_at)).toEqual(["2027-01-18 18:00", "2027-01-20 18:00"]);
    expect(r.declined.map((s) => [s.starts_at, s.needs_substitute])).toEqual([["2027-01-22 17:30", false]]);
    expect(r.afterCover.map((s) => s.starts_at)).toEqual(["2027-01-20 18:00"]);
    expect(r.detail.map((s) => [s.starts_at, s.substitute_teacher_id, s.needs_substitute])).toEqual([
      ["2027-01-18 18:00", T2.id, false],
      ["2027-01-20 18:00", null, true],
    ]);
    expect(r.afterWithdraw).toEqual([]);
    expect(r.detailWithdrawn.every((s) => !s.needs_substitute)).toBe(true);
  });
});

describe("leave.decided audit action (0113, #105 AC6)", () => {
  it("is in the CHECK and not restricted", async () => {
    const got = await inRolledBack(owner(), async (tx) => {
      const [cat] = await rows<{ c: string | null }>(tx, sql`select app_audit_action_category('leave.decided') as c`);
      const [check] = await rows<{ ok: boolean }>(
        tx,
        sql`select pg_get_constraintdef(oid) like '%''leave.decided''%' as ok from pg_constraint where conname = 'audit_log_action_check'`,
      );
      return { category: cat.c, inCheck: check.ok };
    });
    expect(got).toEqual({ category: null, inCheck: true });
  });
});

describe("rollback of 0113 (drizzle/down/0113_leave_decisions.sql)", () => {
  class Done extends Error {}
  it("refuses while leave.decided entries exist; drops the trigger, readers, kinds and action; the up file restores them", async () => {
    const pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    const state = async (tx: postgres.TransactionSql) =>
      (
        await tx<{ trigger: number; readers: number; kinds: boolean; action: boolean; older: boolean; viewed: boolean }[]>`
          select (select count(*)::int from pg_trigger where tgname = 'leave_request_part_decision_notify') as trigger,
                 (select count(*)::int from pg_proc where proname in ('app_leave_part_sessions', 'app_leave_needs_substitute')) as readers,
                 (select pg_get_constraintdef(oid) like '%''leave.declined''%'
                    from pg_constraint where conname = 'notification_kind_check') as kinds,
                 (select pg_get_constraintdef(oid) like '%''leave.decided''%'
                    from pg_constraint where conname = 'audit_log_action_check') as action,
                 (select pg_get_constraintdef(oid) like '%''leave.withdrawn''%'
                    from pg_constraint where conname = 'audit_log_action_check') as older,
                 (select pg_get_constraintdef(oid) like '%''audit_log.viewed''%'
                    from pg_constraint where conname = 'audit_log_action_check') as viewed`
      )[0];
    let out: Record<string, unknown> | undefined;
    try {
      await pg.begin(async (tx) => {
        const before = await state(tx);
        await tx`alter table audit_log no force row level security`;
        await tx`insert into audit_log (tenant_id, actor_type, action, entity_type, entity_id, branch_id)
                 values (${A.id}, 'system', 'leave.decided', 'leave_request_part', ${T1.id}, ${B1})`;
        await tx`alter table audit_log force row level security`;
        const refused = await tx
          .savepoint((sp) => sp.unsafe(DOWN_0113))
          .then(() => "ran")
          .catch((e: Error) => (/remove them by hand before rolling back 0113/.test(e.message) ? "refused" : e.message));
        // A decision notice is deleted by the down script (the old kind list would refuse it).
        await tx`alter table notification no force row level security`;
        await tx`insert into notification (tenant_id, recipient_user_id, kind, entity_type, entity_id)
                 values (${A.id}, ${user("teacher").id}, 'leave.declined', 'leave_request_part', ${T1.id})`;
        await tx`alter table notification force row level security`;
        // 0114 (#179), 0115 (#106) and 0116 (#173) are newer: off first (ROLLBACK_0114 runs ROLLBACK_0115, so ROLLBACK_0116, first),
        // back on after UP_0113 (as ROLLBACK_0113 / REAPPLY_0113 do).
        await tx.unsafe(ROLLBACK_0114);
        await tx.unsafe(CLEAR_0113);
        await tx.unsafe(DOWN_0113);
        const down = await state(tx);
        await tx`alter table notification no force row level security`;
        const [{ left }] = await tx<{ left: number }[]>`select count(*)::int as left from notification where kind in ('leave.approved', 'leave.declined')`;
        await tx`alter table notification force row level security`;
        await tx.unsafe(UP_0113);
        await tx.unsafe(REAPPLY_0114);
        const up = await state(tx);
        await tx.unsafe(ROLLBACK_0113);
        await tx.unsafe(REAPPLY_0113);
        await tx.unsafe(ROLLBACK_0112);
        const at0110 = await state(tx);
        await tx.unsafe(REAPPLY_0112);
        await tx.unsafe(ROLLBACK_0110);
        const at0106 = await state(tx);
        await tx.unsafe(REAPPLY_0110);
        await tx.unsafe(ROLLBACK_0106);
        const at0105 = await state(tx);
        await tx.unsafe(REAPPLY_0106);
        out = { before, refused, down, left, up, at0110, at0106, at0105, last: await state(tx) };
        throw new Done();
      });
    } catch (e) {
      if (!(e instanceof Done)) throw e;
    } finally {
      await pg.end({ timeout: 5 });
    }
    const on = { trigger: 1, readers: 2, kinds: true, action: true, older: true, viewed: true };
    // The down restores 0110's audit action list (audit_log.viewed kept) and 0106's kinds.
    const off = { trigger: 0, readers: 0, kinds: false, action: false, older: true, viewed: true };
    expect(out).toEqual({
      before: on,
      refused: "refused",
      down: off,
      left: 0,
      up: on,
      // 0112 rolled back too (ROLLBACK_0112 runs ROLLBACK_0113 first): 0113 off, 0110's list kept.
      at0110: off,
      // 0110 rolled back too (ROLLBACK_0110 runs ROLLBACK_0112, so ROLLBACK_0113, first): 0106's audit action list.
      at0106: { ...off, viewed: false },
      // 0106 rolled back too: no notification table (kinds NULL) and no leave.* actions.
      at0105: { trigger: 0, readers: 0, kinds: null, action: false, older: false, viewed: false },
      last: on,
    });
    expect(ROLLBACK_0113.startsWith(`${ROLLBACK_0114}\n`)).toBe(true);
    expect(REAPPLY_0113.endsWith(`\n${REAPPLY_0114}`)).toBe(true);
    expect(ROLLBACK_0112.startsWith(`${ROLLBACK_0113}\n`)).toBe(true);
    expect(REAPPLY_0112.endsWith(`\n${REAPPLY_0113}`)).toBe(true);
    expect(ROLLBACK_0110.startsWith(`${ROLLBACK_0112}\n`)).toBe(true);
    expect(REAPPLY_0110.endsWith(`\n${REAPPLY_0112}`)).toBe(true);
    expect(ROLLBACK_0106.startsWith(`${ROLLBACK_0110}\n`)).toBe(true);
    expect(REAPPLY_0106.endsWith(`\n${REAPPLY_0110}`)).toBe(true);
  });
});
