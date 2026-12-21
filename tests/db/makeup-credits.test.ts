// Make-up credits from attendance (issue #125, drizzle/0082_makeup_credits.sql; architecture.md §4
// "Migrated: make-up credits from attendance (#125)"). Runs as the APP role (iem_app) against the
// seed (scripts/db/seed-data.mts: tenant A, the branch manager works at branch 1, sales at branch
// 2, accountant, HR and teacher at both; makeup.credit_valid_days = 90). Every case rolls back.
// Covers: app_makeup_credit_sync_marks (who, created / existing / withheld / cancelled, the limit,
// the expiry), a corrected mark cancelling its available credit and earning a new one, exceptions
// with the expiry helper, app_makeup_credit_expire_due (system only, available only, idempotent,
// counted as used), makeup_credit_withheld row security, the cancelled status, the audit
// category, and the rollback of 0082.
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { AUDIT_RESTRICTED_ACTIONS } from "@/lib/audit/actions";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { dropAuditRowsOutside } from "./audit-rollback";
import { DOWN_0077, REAPPLY_0077, ROLLBACK_0077 } from "./rollback-0077";
import { DOWN_0079, REAPPLY_0079, ROLLBACK_0079 } from "./rollback-0079";
import { CLEAR_0082, DOWN_0082, UP_0082 } from "./rollback-0082";
import { REAPPLY_0089, ROLLBACK_0089 } from "./rollback-0089";
import { SEED_TAUGHT_BEFORE } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const sc = A.records.schedule;
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, branchIds?: string[], t = A): RequestContext => ({
  actorType: "user",
  tenantId: t.id,
  userId: user(role, t).id,
  role,
  branchIds: branchIds ?? (role === "owner" ? t.branches.map((b) => b.id) : user(role, t).branchIds),
});
const SYSTEM: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] };
const TEACHER_PROFILE = sc.teachers.find((x) => x.appUserId === user("teacher").id)!;

let app: { db: Db; close: () => Promise<void> };
let owner: postgres.Sql;
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
  owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
});
afterAll(async () => {
  await app?.close();
  await owner?.end({ timeout: 5 });
});

class Rollback extends Error {}
async function inRollback<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(
    c,
    async (tx) => {
      out = await fn(tx);
      throw new Rollback();
    },
    app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);
const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
const one = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await rows<T>(tx, q))[0];
type Failure = { code?: string; constraint?: string; message?: string };
async function attempt(tx: Tx, q: ReturnType<typeof sql>): Promise<"ok" | Failure> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
    return "ok";
  } catch (e) {
    const c = (e as { cause?: { code?: string; constraint_name?: string; message?: string } }).cause ?? (e as Failure);
    return { code: c.code, constraint: (c as { constraint_name?: string }).constraint_name, message: c.message };
  }
}
const failed = (f: "ok" | Failure) => (f === "ok" ? "ok" : (f.constraint ?? f.code));
const count = async (tx: Tx, table: string, where = sql`true`) =>
  (await one<{ n: number }>(tx, sql`select count(*)::int as n from ${sql.identifier(table)} where ${where}`)).n;

type Mark = { id: string; enrolment_id: string; student_id: string; class_session_id: string };
/**
 * Present marks at branch 1 on recent sessions (not cancelled) of active enrolments at branch 1,
 * without any make-up credit, one per enrolment.
 */
async function freshMarks(tx: Tx, n: number): Promise<Mark[]> {
  return rows<Mark>(
    tx,
    sql`select distinct on (ce.enrolment_id) a.id, ce.enrolment_id, a.student_id, a.class_session_id
          from attendance a
          join class_enrolment ce on ce.tenant_id = a.tenant_id and ce.id = a.class_enrolment_id
          join enrolment e on e.tenant_id = ce.tenant_id and e.id = ce.enrolment_id
          join class_session cs on cs.tenant_id = a.tenant_id and cs.id = a.class_session_id
         where a.branch_id = ${B1} and e.branch_id = ${B1} and a.status = 'present' and e.status = 'active'
           and cs.status <> 'cancelled' and cs.starts_at > ${SEED_TAUGHT_BEFORE}::timestamptz - interval '25 days' and cs.starts_at < ${SEED_TAUGHT_BEFORE}::timestamptz
           and not exists (select 1 from makeup_credit m where m.missed_class_session_id = a.class_session_id and m.student_id = a.student_id)
         order by ce.enrolment_id, cs.starts_at desc limit ${n}`,
  );
}
type Outcome = {
  student_id: string;
  enrolment_id: string | null;
  attendance_id: string | null;
  credit_id: string | null;
  outcome: string;
  kind: string | null;
  valid_until: string | null;
  withheld_reason: string | null;
};
const syncMarks = (tx: Tx, sessionId: string, studentIds: string[]) =>
  rows<Outcome>(tx, sql`select * from app_makeup_credit_sync_marks(${sessionId}::uuid, ${`{${studentIds.join(",")}}`}::uuid[])`);
const mark = (tx: Tx, m: Mark, status: string) => tx.execute(sql`update attendance set status = ${status} where id = ${m.id}`);
const setting = (tx: Tx, key: string, value: unknown) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                 on conflict (tenant_id, key) do update set value = excluded.value`);
/**
 * The seed teacher becomes the session's substitute, inside a widened attendance window. The database
 * compares the session with the real clock (app_attendance_window), so the session is moved to
 * now() - 5 days (room cleared: no time-of-day clash), independent of the seed date. Call as the owner.
 */
async function teacherTakes(tx: Tx, sessionId: string) {
  await setting(tx, "attendance.teacher_edit_days_after", 31);
  await tx.execute(sql`update class_session set taught_at = case when taught_at is null then null else now() - interval '5 days' + (taught_at - starts_at) end, ends_at = now() - interval '5 days' + (ends_at - starts_at), starts_at = now() - interval '5 days', room_id = null
                       where id = ${sessionId}`);
  await tx.execute(sql`update class_session set substitute_teacher_id = ${TEACHER_PROFILE.id}
                       where id = ${sessionId} and coalesce(substitute_teacher_id, teacher_id) <> ${TEACHER_PROFILE.id}`);
}
const creditsOf = (tx: Tx, m: Mark) =>
  rows<{ id: string; status: string; kind: string; created_by: string | null; expires_at: Date | null; cancelled_at: Date | null }>(
    tx,
    sql`select id, status, kind, created_by, expires_at, cancelled_at from makeup_credit
         where enrolment_id = ${m.enrolment_id} and missed_class_session_id = ${m.class_session_id} order by (status = 'cancelled') desc, id`,
  );

// ===== Creating credits on save (AC1) ===============================================================
describe("app_makeup_credit_sync_marks: credits from saved attendance (#125 AC1)", () => {
  it("the session's teacher, the owner and a branch manager of the branch only; sales, accountant, HR, the system and another teacher are refused", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const [m] = await freshMarks(tx, 1);
      await mark(tx, m, "excused");
      const out: Record<string, unknown> = {};
      for (const role of ["sales", "accountant", "hr"] as const) {
        await as(tx, ctx(role, [B1, B2]));
        out[role] = failed(await attempt(tx, sql`select * from app_makeup_credit_sync_marks(${m.class_session_id}::uuid, array[${m.student_id}]::uuid[])`));
      }
      await as(tx, SYSTEM);
      out.system = failed(await attempt(tx, sql`select * from app_makeup_credit_sync_marks(${m.class_session_id}::uuid, array[${m.student_id}]::uuid[])`));
      // The teacher before they take the session (not theirs).
      await as(tx, ctx("teacher"));
      out.otherTeacher = failed(await attempt(tx, sql`select * from app_makeup_credit_sync_marks(${m.class_session_id}::uuid, array[${m.student_id}]::uuid[])`));
      // A branch manager of branch 2 only.
      await as(tx, ctx("branch_manager", [B2]));
      out.otherBranch = failed(await attempt(tx, sql`select * from app_makeup_credit_sync_marks(${m.class_session_id}::uuid, array[${m.student_id}]::uuid[])`));
      // The other tenant's owner.
      await as(tx, ctx("owner", undefined, B));
      out.otherTenant = failed(await attempt(tx, sql`select * from app_makeup_credit_sync_marks(${m.class_session_id}::uuid, array[${m.student_id}]::uuid[])`));
      await as(tx, ctx("owner"));
      await teacherTakes(tx, m.class_session_id);
      await as(tx, ctx("teacher"));
      const got = await syncMarks(tx, m.class_session_id, [m.student_id]);
      out.teacher = got.map((g) => g.outcome);
      // Context is back to the teacher's after the definer's system writes.
      out.after = await one(tx, sql`select app_current_actor_type() as actor, app_current_role() as role, app_current_user_id() = ${user("teacher").id}::uuid as me`);
      out.teacherReadsCredit = await count(tx, "makeup_credit", sql`id = ${got[0]?.credit_id ?? null}::uuid`);
      return out;
    });
    expect(r).toEqual({
      sales: "makeup_credit_sync_role",
      accountant: "makeup_credit_sync_role",
      hr: "makeup_credit_sync_role",
      system: "makeup_credit_sync_role",
      otherTeacher: "makeup_credit_sync_role",
      otherBranch: "makeup_credit_sync_role",
      otherTenant: "makeup_credit_sync_role",
      teacher: ["created"],
      after: { actor: "user", role: "teacher", me: true },
      teacherReadsCredit: 0,
    });
  });

  it("one available excused credit per mark, created by the system, expiring at the local midnight after session date + valid days; a repeat is `existing`; non-excused marks give nothing", async () => {
    const r = await inRollback(ctx("branch_manager"), async (tx) => {
      const [m, n] = await freshMarks(tx, 2);
      await mark(tx, m, "excused");
      // n has no mark on m's session, and a present mark on its own: neither gives anything.
      const first = await syncMarks(tx, m.class_session_id, [m.student_id, n.student_id]);
      const again = await syncMarks(tx, m.class_session_id, [m.student_id, n.student_id]);
      const present = await syncMarks(tx, n.class_session_id, [n.student_id]);
      const credits = await creditsOf(tx, m);
      const expected = await one<{ at: Date; valid_until: string }>(
        tx,
        sql`select (((s.starts_at at time zone t.time_zone)::date + 91)::timestamp at time zone t.time_zone) as at,
                   ((s.starts_at at time zone t.time_zone)::date + 90)::text as valid_until
              from class_session s join tenant t on t.id = s.tenant_id where s.id = ${m.class_session_id}`,
      );
      const shown = await one<{ d: string }>(
        tx,
        sql`select ((m.expires_at at time zone t.time_zone)::date - 1)::text as d from makeup_credit m join tenant t on t.id = m.tenant_id where m.id = ${credits[0].id}`,
      );
      return {
        first: first.map((x) => [x.student_id === m.student_id, x.outcome, x.kind, x.attendance_id === m.id, x.credit_id === credits[0]?.id]),
        firstUntil: first[0]?.valid_until,
        again: again.map((x) => [x.outcome, x.kind, x.valid_until]), credits, expected, shown: shown.d, present, n: await creditsOf(tx, n) };
    });
    expect(r.first).toEqual([[true, "created", "excused", true, true]]);
    expect(r.firstUntil).toBe(r.expected.valid_until);
    expect(r.again).toEqual([["existing", "excused", r.expected.valid_until]]);
    expect(r.credits).toHaveLength(1);
    expect(r.credits[0]).toMatchObject({ status: "available", kind: "excused", created_by: null, cancelled_at: null });
    expect(r.credits[0].expires_at).toEqual(r.expected.at);
    expect(r.shown).toBe(r.expected.valid_until);
    expect(r.present).toEqual([]);
    expect(r.n).toEqual([]);
  });

  it("no expiry when makeup.credit_valid_days is empty; nothing for a cancelled session", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const [m, n] = await freshMarks(tx, 2);
      await setting(tx, "makeup.credit_valid_days", null);
      await mark(tx, m, "excused");
      const a = await syncMarks(tx, m.class_session_id, [m.student_id]);
      await mark(tx, n, "excused");
      await tx.execute(sql`update class_session set status = 'cancelled' where id = ${n.class_session_id}`);
      const b = await syncMarks(tx, n.class_session_id, [n.student_id]);
      return { a: a.map((x) => x.outcome), expires: (await creditsOf(tx, m))[0]?.expires_at, b };
    });
    expect(r).toEqual({ a: ["created"], expires: null, b: [] });
  });
});

// ===== Withheld (AC2) ===============================================================================
describe("withheld credits: the setting off, or the limit held (#125 AC2)", () => {
  it("setting off: `withheld` (disabled), no credit; the limit counts available and scheduled credits of the enrolment; the latest decision replaces the row", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const [m] = await freshMarks(tx, 1);
      // Two more past sessions of the same enrolment with present marks.
      const others = await rows<Mark>(
        tx,
        sql`select a.id, ce.enrolment_id, a.student_id, a.class_session_id from attendance a
              join class_enrolment ce on ce.tenant_id = a.tenant_id and ce.id = a.class_enrolment_id
              join class_session cs on cs.tenant_id = a.tenant_id and cs.id = a.class_session_id
             where ce.enrolment_id = ${m.enrolment_id} and a.id <> ${m.id} and a.status = 'present' and cs.status <> 'cancelled'
             order by cs.starts_at desc limit 2`,
      );
      const out: Record<string, unknown> = { others: others.length };
      await setting(tx, "makeup.credit_for_excused", false);
      await mark(tx, m, "excused");
      out.off = (await syncMarks(tx, m.class_session_id, [m.student_id])).map((x) => [x.outcome, x.withheld_reason, x.credit_id]);
      out.offRow = await one(tx, sql`select reason, held_count, max_held from makeup_credit_withheld where enrolment_id = ${m.enrolment_id} and missed_class_session_id = ${m.class_session_id}`);
      await setting(tx, "makeup.credit_for_excused", true);
      await setting(tx, "makeup.max_credits_held", 1);
      const [o1, o2] = others;
      await mark(tx, o1, "excused");
      out.firstUnderLimit = (await syncMarks(tx, o1.class_session_id, [o1.student_id])).map((x) => x.outcome);
      await mark(tx, o2, "excused");
      out.atLimit = (await syncMarks(tx, o2.class_session_id, [o2.student_id])).map((x) => [x.outcome, x.withheld_reason]);
      out.limitRow = await one(tx, sql`select reason, held_count, max_held from makeup_credit_withheld where enrolment_id = ${o2.enrolment_id} and missed_class_session_id = ${o2.class_session_id}`);
      // Re-deciding m (corrected away and back): the limit now applies, the row is replaced.
      await mark(tx, m, "present");
      await mark(tx, m, "excused");
      out.redecided = (await syncMarks(tx, m.class_session_id, [m.student_id])).map((x) => x.outcome);
      out.mRow = await one(tx, sql`select reason, held_count, max_held, version from makeup_credit_withheld where enrolment_id = ${m.enrolment_id} and missed_class_session_id = ${m.class_session_id}`);
      out.credits = await count(tx, "makeup_credit", sql`enrolment_id = ${m.enrolment_id}`);
      return out;
    });
    expect(r).toEqual({
      others: 2,
      off: [["withheld", "disabled", null]],
      offRow: { reason: "disabled", held_count: null, max_held: null },
      firstUnderLimit: ["created"],
      atLimit: [["withheld", "limit_reached"]],
      limitRow: { reason: "limit_reached", held_count: 1, max_held: 1 },
      redecided: ["withheld"],
      mRow: { reason: "limit_reached", held_count: 1, max_held: 1, version: 2 },
      credits: 1,
    });
  });

  it("makeup_credit_withheld: read by the student-records roles of the branch and the system; HR, teachers and the other tenant read none; the app writes nothing", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const [m] = await freshMarks(tx, 1);
      await setting(tx, "makeup.credit_for_excused", false);
      await mark(tx, m, "excused");
      await syncMarks(tx, m.class_session_id, [m.student_id]);
      const out: Record<string, unknown> = {};
      const mine = sql`enrolment_id = ${m.enrolment_id} and missed_class_session_id = ${m.class_session_id}`;
      for (const role of ["owner", "branch_manager", "sales", "accountant", "hr", "teacher"] as const) {
        await as(tx, ctx(role));
        out[role] = await count(tx, "makeup_credit_withheld", mine);
      }
      await as(tx, SYSTEM);
      out.system = await count(tx, "makeup_credit_withheld", mine);
      out.systemInsert = failed(
        await attempt(
          tx,
          sql`insert into makeup_credit_withheld (tenant_id, branch_id, enrolment_id, student_id, missed_class_session_id, reason)
              values (${A.id}, ${B1}, ${m.enrolment_id}, ${m.student_id}, ${m.class_session_id}, 'disabled')`,
        ),
      );
      await as(tx, ctx("owner"));
      out.ownerUpdate = failed(await attempt(tx, sql`update makeup_credit_withheld set reason = 'disabled'`));
      out.ownerDelete = failed(await attempt(tx, sql`delete from makeup_credit_withheld`));
      await as(tx, ctx("owner", undefined, B));
      out.otherTenant = await count(tx, "makeup_credit_withheld", sql`tenant_id = ${A.id}`);
      return out;
    });
    // The branch manager works at branch 1 (the row's), sales at branch 2 only.
    expect(r).toEqual({
      owner: 1,
      branch_manager: 1,
      sales: 0,
      accountant: 1,
      hr: 0,
      teacher: 0,
      system: 1,
      systemInsert: "42501",
      ownerUpdate: "42501",
      ownerDelete: "42501",
      otherTenant: 0,
    });
  });
});

// ===== Corrections (defaults row 163 as revised) ====================================================
describe("a corrected mark cancels its available credit; the mark can earn a new one", () => {
  it("excused -> late by the teacher cancels the credit (reported as `cancelled`), excused again earns a new one; counted once throughout", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const [m] = await freshMarks(tx, 1);
      await teacherTakes(tx, m.class_session_id);
      await as(tx, ctx("teacher"));
      await mark(tx, m, "excused");
      const created = await syncMarks(tx, m.class_session_id, [m.student_id]);
      await mark(tx, m, "late");
      const corrected = await syncMarks(tx, m.class_session_id, [m.student_id]);
      await mark(tx, m, "excused");
      const again = await syncMarks(tx, m.class_session_id, [m.student_id]);
      await as(tx, ctx("owner"));
      const credits = await creditsOf(tx, m);
      return {
        created: created.map((x) => x.outcome),
        corrected: corrected.map((x) => [x.outcome, x.kind, x.credit_id === created[0].credit_id, x.attendance_id === m.id]),
        // In one transaction both cancellations share now(): the second call reports the first credit again.
        again: again.map((x) => x.outcome).sort(),
        credits: credits.map((c) => c.status),
      };
    });
    expect(r.created).toEqual(["created"]);
    expect(r.corrected).toEqual([["cancelled", "excused", true, true]]);
    expect(r.again).toEqual(["cancelled", "created"]);
    expect(r.credits).toEqual(["cancelled", "available"]);
  });

  it("an absent mark with an exception: corrected to excused cancels the exception and earns an excused credit", async () => {
    const r = await inRollback(ctx("branch_manager"), async (tx) => {
      const [m] = await freshMarks(tx, 1);
      await mark(tx, m, "absent");
      await tx.execute(sql`insert into makeup_credit (tenant_id, branch_id, enrolment_id, student_id, missed_class_session_id, kind, exception_reason, expires_at)
                           values (${A.id}, ${B1}, ${m.enrolment_id}, ${m.student_id}, ${m.class_session_id}, 'exception', 'Ngoại lệ (mẫu)',
                                   app_makeup_credit_expires_at(${m.class_session_id}::uuid))`);
      const dup = failed(
        await attempt(
          tx,
          sql`insert into makeup_credit (tenant_id, branch_id, enrolment_id, student_id, missed_class_session_id, kind, exception_reason)
              values (${A.id}, ${B1}, ${m.enrolment_id}, ${m.student_id}, ${m.class_session_id}, 'exception', 'Lần hai (mẫu)')`,
        ),
      );
      const exception = (await creditsOf(tx, m))[0];
      await mark(tx, m, "excused");
      const out = await syncMarks(tx, m.class_session_id, [m.student_id]);
      return { dup, exceptionExpires: exception.expires_at !== null, outcomes: out.map((x) => x.outcome).sort(), credits: (await creditsOf(tx, m)).map((c) => [c.kind, c.status]) };
    });
    expect(r).toEqual({
      dup: "makeup_credit_tenant_enrolment_session_live_key",
      exceptionExpires: true,
      outcomes: ["cancelled", "created"],
      credits: [
        ["exception", "cancelled"],
        ["excused", "available"],
      ],
    });
  });

  it("only the system inside a definer cancels: the owner, a manager and sales cannot; cancelled is final", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const [m] = await freshMarks(tx, 1);
      await mark(tx, m, "excused");
      const [c] = await syncMarks(tx, m.class_session_id, [m.student_id]);
      const out: Record<string, unknown> = {};
      for (const role of ["owner", "branch_manager"] as const) {
        await as(tx, ctx(role));
        out[role] = failed(await attempt(tx, sql`update makeup_credit set status = 'cancelled' where id = ${c.credit_id}`));
      }
      await as(tx, SYSTEM);
      out.systemDirect = failed(await attempt(tx, sql`update makeup_credit set status = 'cancelled' where id = ${c.credit_id}`));
      await as(tx, ctx("owner"));
      await mark(tx, m, "present");
      out.fromCancelled = failed(await attempt(tx, sql`update makeup_credit set status = 'available' where id = ${c.credit_id}`));
      out.toExpired = failed(await attempt(tx, sql`update makeup_credit set status = 'expired' where id = ${c.credit_id}`));
      out.transition = await one(tx, sql`select app_makeup_credit_transition_ok('available', 'cancelled') as a, app_makeup_credit_transition_ok('scheduled', 'cancelled') as s, app_makeup_credit_transition_ok('cancelled', 'available') as c`);
      return out;
    });
    expect(r).toEqual({
      owner: "makeup_credit_role",
      branch_manager: "makeup_credit_role",
      systemDirect: "makeup_credit_role",
      fromCancelled: "makeup_credit_final",
      toExpired: "makeup_credit_final",
      transition: { a: true, s: false, c: false },
    });
  });

  it("a cancelled credit counts nothing: sessions left after excused -> present is the same as a plain present mark", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const [m] = await freshMarks(tx, 1);
      const used = async () =>
        (await one<{ sessions_used: number }>(tx, sql`select sessions_used from app_enrolment_sessions_left(array[${m.enrolment_id}]::uuid[])`)).sessions_used;
      const present = await used();
      await mark(tx, m, "excused");
      await syncMarks(tx, m.class_session_id, [m.student_id]);
      const live = await used();
      await mark(tx, m, "present");
      return { present, live, corrected: await used() };
    });
    expect(r.live).toBe(r.present - 1); // an unused credit does not reduce sessions left (AC5)
    expect(r.corrected).toBe(r.present);
  });
});

// ===== Expiry (AC3) =================================================================================
describe("app_makeup_credit_expire_due: the daily job (#125 AC3)", () => {
  it("system only; expires available credits past their expiry, never scheduled ones; a second run expires nothing; an expired excused credit counts as used", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const [m, n] = await freshMarks(tx, 2);
      await mark(tx, m, "excused");
      await mark(tx, n, "excused");
      await syncMarks(tx, m.class_session_id, [m.student_id]);
      await syncMarks(tx, n.class_session_id, [n.student_id]);
      const [cm] = await creditsOf(tx, m);
      const [cn] = await creditsOf(tx, n);
      // Both past their expiry (just after their session); n is booked into a future session.
      for (const x of [m, n]) {
        await tx.execute(sql`update makeup_credit set expires_at = (select starts_at + interval '1 minute' from class_session where id = ${x.class_session_id})
                             where enrolment_id = ${x.enrolment_id} and missed_class_session_id = ${x.class_session_id}`);
      }
      const slot = await one<{ id: string }>(tx, sql`select id from class_session where branch_id = ${B1} and status = 'scheduled' and starts_at > now() order by starts_at limit 1`);
      await tx.execute(sql`update makeup_credit set status = 'scheduled', scheduled_class_session_id = ${slot.id} where id = ${cn.id}`);
      const usedBefore = (await one<{ sessions_used: number }>(tx, sql`select sessions_used from app_enrolment_sessions_left(array[${m.enrolment_id}]::uuid[])`)).sessions_used;
      const out: Record<string, unknown> = {};
      for (const role of ["owner", "branch_manager", "sales"] as const) {
        await as(tx, ctx(role));
        out[role] = failed(await attempt(tx, sql`select * from app_makeup_credit_expire_due()`));
      }
      await as(tx, SYSTEM);
      const first = await rows<{ credit_id: string; kind: string }>(tx, sql`select * from app_makeup_credit_expire_due()`);
      out.first = first.filter((x) => [cm.id, cn.id].includes(x.credit_id)).map((x) => [x.credit_id === cm.id, x.kind]);
      out.second = (await rows(tx, sql`select * from app_makeup_credit_expire_due()`)).length;
      await as(tx, ctx("owner"));
      out.statuses = [(await creditsOf(tx, m))[0].status, (await creditsOf(tx, n))[0].status];
      const usedAfter = (await one<{ sessions_used: number }>(tx, sql`select sessions_used from app_enrolment_sessions_left(array[${m.enrolment_id}]::uuid[])`)).sessions_used;
      out.usedDelta = usedAfter - usedBefore;
      return out;
    });
    expect(r).toEqual({
      owner: "makeup_credit_expire_role",
      branch_manager: "makeup_credit_expire_role",
      sales: "makeup_credit_expire_role",
      first: [[true, "excused"]],
      second: 0,
      statuses: ["expired", "scheduled"],
      usedDelta: 1,
    });
  });
});

// ===== Audit =========================================================================================
describe("makeup_credit.* audit actions (0082)", () => {
  const ACTIONS = ["makeup_credit.created", "makeup_credit.withheld", "makeup_credit.granted", "makeup_credit.expired", "makeup_credit.cancelled"];
  it("are in the tuition family in TypeScript and the database; HR and teachers read none, sales of another branch neither", async () => {
    expect(ACTIONS.map((a) => (AUDIT_RESTRICTED_ACTIONS as Record<string, string>)[a])).toEqual(ACTIONS.map(() => "tuition"));
    const r = await inRollback(SYSTEM, async (tx) => {
      const cats = await rows<{ c: string | null }>(tx, sql`select app_audit_action_category(a) as c from unnest(${`{${ACTIONS.join(",")}}`}::text[]) a`);
      await tx.execute(sql`insert into audit_log (tenant_id, branch_id, actor_type, action, entity_type, entity_id)
                           select ${A.id}, ${B1}, 'system', a, 'makeup_credit', gen_random_uuid()::text from unnest(${`{${ACTIONS.join(",")}}`}::text[]) a`);
      const seen: Record<string, number> = {};
      for (const role of ["owner", "branch_manager", "accountant", "sales", "hr", "teacher"] as const) {
        await as(tx, ctx(role));
        seen[role] = await count(tx, "audit_log", sql`action like 'makeup\\_credit.%' and branch_id = ${B1}`);
      }
      return { cats: cats.map((c) => c.c), seen };
    });
    expect(r.cats).toEqual(ACTIONS.map(() => "tuition"));
    // Sales work at branch 2 only; the accountant at both.
    expect(r.seen).toEqual({ owner: 5, branch_manager: 5, accountant: 5, sales: 0, hr: 0, teacher: 0 });
  });
});

// ===== Rollback ======================================================================================
describe("rollback of 0082 (drizzle/down/0082_makeup_credits.sql)", () => {
  async function ownerRolledBack<T>(fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T | Error> {
    let out: T | Error = new Error("not run");
    try {
      await owner.begin(async (tx) => {
        try {
          out = await fn(tx);
        } catch (e) {
          out = e as Error;
        }
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
    return out;
  }
  const state = async (tx: postgres.TransactionSql) =>
    (
      await tx<{ tbl: boolean; fns: number; col: number; live_key: number; old_key: number; cat: string | null; cat_promotion: string | null; status: string; actions: string; guard_cancels: boolean }[]>`
        select to_regclass('public.makeup_credit_withheld') is not null as tbl,
               (select count(*)::int from pg_proc where proname in ('app_makeup_credit_sync_marks', 'app_makeup_credit_expire_due', 'app_makeup_credit_expires_at',
                                                                     'app_makeup_credit_for_excused', 'app_makeup_credit_valid_days', 'app_makeup_max_credits_held')) as fns,
               (select count(*)::int from information_schema.columns where table_name = 'makeup_credit' and column_name = 'cancelled_at') as col,
               (select count(*)::int from pg_class where relname = 'makeup_credit_tenant_enrolment_session_live_key') as live_key,
               (select count(*)::int from pg_constraint where conname = 'makeup_credit_tenant_enrolment_session_key') as old_key,
               app_audit_action_category('makeup_credit.expired') as cat,
               app_audit_action_category('promotion.created') as cat_promotion,
               (select pg_get_constraintdef(oid) from pg_constraint where conname = 'makeup_credit_status_check') as status,
               (select pg_get_constraintdef(oid) from pg_constraint where conname = 'audit_log_action_check') as actions,
               (select position('cancelled' in prosrc) > 0 from pg_proc where proname = 'attendance_makeup_credit_guard') as guard_cancels`
    )[0];

  it("refuses while a make-up credit audit entry exists", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await tx`alter table audit_log no force row level security`;
      await tx`insert into audit_log (tenant_id, branch_id, actor_type, action, entity_type, entity_id)
               values (${A.id}, ${B1}, 'system', 'makeup_credit.expired', 'makeup_credit', gen_random_uuid()::text)`;
      await tx.unsafe(DOWN_0082);
      return "ran";
    });
    expect((err as Error).message).toMatch(/audit_log has make-up credit entries; remove them by hand before rolling back 0082/);
  });

  it("refuses while a cancelled credit exists; withheld decisions alone do not block", async () => {
    const out = await ownerRolledBack(async (tx) => {
      await dropAuditRowsOutside(tx, DOWN_0082);
      await tx.unsafe(`ALTER TABLE makeup_credit_withheld NO FORCE ROW LEVEL SECURITY`);
      const [{ n: withheld }] = await tx<{ n: number }[]>`select count(*)::int as n from makeup_credit_withheld`;
      await tx.unsafe(`ALTER TABLE makeup_credit_withheld FORCE ROW LEVEL SECURITY`);
      await tx.unsafe(`ALTER TABLE makeup_credit NO FORCE ROW LEVEL SECURITY; ALTER TABLE makeup_credit DISABLE TRIGGER makeup_credit_guard`);
      const [{ id }] = await tx<{ id: string }[]>`select id from makeup_credit where tenant_id = ${A.id} and status = 'available' limit 1`;
      await tx`update makeup_credit set status = 'cancelled', cancelled_at = now() where id = ${id}`;
      await tx.unsafe(`ALTER TABLE makeup_credit ENABLE TRIGGER makeup_credit_guard; ALTER TABLE makeup_credit FORCE ROW LEVEL SECURITY`);
      const refused = await tx.savepoint((sp) => sp.unsafe(DOWN_0082)).then(() => "ran", (e: Error) => e.message);
      await tx.unsafe(`ALTER TABLE makeup_credit NO FORCE ROW LEVEL SECURITY`);
      await tx`delete from makeup_credit where id = ${id}`;
      await tx.unsafe(`ALTER TABLE makeup_credit FORCE ROW LEVEL SECURITY`);
      await tx.unsafe(DOWN_0082);
      return { withheld, refused };
    });
    if (out instanceof Error) throw out;
    expect(out.withheld).toBeGreaterThan(0); // the seed's
    expect(out.refused).toMatch(/cancelled make-up credits exist; export and remove them by hand before rolling back 0082/);
  });

  it("restores 0063's functions and key and 0079's lists; the up file restores 0082; ROLLBACK_0079 and ROLLBACK_0077 roll 0082 back first and REAPPLY_0079 / REAPPLY_0077 re-apply it", async () => {
    const out = await ownerRolledBack(async (tx) => {
      await dropAuditRowsOutside(tx, DOWN_0082);
      const before = await state(tx);
      // 0089 (#141) and 0090 (#107) rebuild the audit list (0089 also the category) after 0082:
      // ROLLBACK_0089 rolls back 0090 then 0089 and REAPPLY_0089 re-applies both after UP_0082,
      // newest first as `pnpm db:rollback` would (they touch no other 0082 object).
      await tx.unsafe(ROLLBACK_0089);
      await tx.unsafe(CLEAR_0082);
      await tx.unsafe(DOWN_0082);
      const down = await state(tx);
      await tx.unsafe(UP_0082);
      await tx.unsafe(REAPPLY_0089);
      const up = await state(tx);
      await dropAuditRowsOutside(tx, [DOWN_0082, DOWN_0079]);
      await tx.unsafe(ROLLBACK_0079);
      const at0077 = await state(tx);
      await tx.unsafe(REAPPLY_0079);
      const again0079 = await state(tx);
      await dropAuditRowsOutside(tx, [DOWN_0082, DOWN_0079, DOWN_0077]);
      await tx.unsafe(ROLLBACK_0077);
      const at0075 = await state(tx);
      await tx.unsafe(REAPPLY_0077);
      const forced = await tx<{ relname: string; f: boolean }[]>`
        select relname, relforcerowsecurity as f from pg_class where relname in ('audit_log', 'makeup_credit', 'makeup_credit_withheld') order by 1`;
      return { before, down, up, at0077, again0079, at0075, again: await state(tx), forced };
    });
    if (out instanceof Error) throw out;
    expect(out.before).toMatchObject({ tbl: true, fns: 6, col: 1, live_key: 1, old_key: 0, cat: "tuition", guard_cancels: true });
    expect(out.before.status).toContain("'cancelled'");
    expect(out.before.actions).toContain("'makeup_credit.cancelled'");
    expect(out.down).toMatchObject({ tbl: false, fns: 0, col: 0, live_key: 0, old_key: 1, cat: null, guard_cancels: false });
    expect(out.down.status).not.toContain("cancelled");
    expect(out.down.actions).not.toContain("makeup_credit");
    expect(out.down.actions).toContain("'promotion.deleted'"); // 0079's list
    expect(out.down.cat_promotion).toBe("promotion"); // 0079's category function
    expect(out.at0077.tbl).toBe(false);
    expect(out.at0077.actions).not.toContain("promotion.");
    expect(out.at0077.actions).toContain("'student_report.exported'"); // 0077's list
    expect(out.again0079).toEqual(out.before);
    expect(out.up).toEqual(out.before);
    expect(out.at0075.actions).not.toContain("student_report");
    expect(out.at0075.tbl).toBe(false);
    expect(out.again).toEqual(out.before);
    expect(out.forced.every((r) => r.f)).toBe(true);
  });
});
