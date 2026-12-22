// What a pause does (issue #123, migration 0054), against the seeded database as the APP role
// (iem_app) unless stated otherwise. Every test runs in a rolled-back transaction.
// * Rosters: a paused student is off the session roster and cannot be marked, stays on the class
//   list with the pause dates, and is back as soon as the pause ends, is shortened or cancelled.
// * pause_guard: a pause never covers attendance already taken; the shared/exclusive lock.
// * Absences and messages: app_session_absences, app_message_related_holds (owner role).
// * Who reads pauses: owner, branch manager, accountant; not sales, HR, teachers, the portal
//   context or another branch or tenant; app_enrolment_pause_periods gives dates only.
// * app_pause_returns (AC3): returns / class_ended / no_class, roles and filters.
// * Rollback of 0054: down and up again inside one transaction.
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { addDays } from "@/features/classes/plan";
import { todayIn } from "@/lib/format/date";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { REAPPLY_0085, ROLLBACK_0085 } from "./rollback-0085";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const sc = A.records.schedule;
const C1 = sc.classes.find((c) => c.code === "TN1-A")!; // branch 1, taught by the teacher login, sessions to 2027-01-25
const P1 = sc.classEnrolments.find((ce) => ce.classId === C1.id && ce.leftOn === null)!;
const C4 = sc.classes.find((c) => c.code === "TN1-B")!; // branch 2
const P4 = sc.classEnrolments.find((ce) => ce.classId === C4.id && ce.leftOn === null)!;

const seeded = (role: StaffRole, t = A): RequestContext => {
  const u = t.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
};
const system = (): RequestContext => ({ actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] });

let app: { db: Db; close: () => Promise<void> };
let own: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 3 });
  own = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
  await own?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>, db: Db = app.db): Promise<T> {
  let out: T | undefined;
  await withTenant(
    c,
    async (tx) => {
      out = await fn(tx);
      throw new Rollback();
    },
    db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}
type Q = ReturnType<typeof sql>;
async function rows<T>(tx: Tx, q: Q): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
async function one<T>(tx: Tx, q: Q): Promise<T> {
  return (await rows<T>(tx, q))[0];
}
type PgFailure = { code?: string; constraint?: string; detail?: string; message: string };
async function fails(tx: Tx, q: Q): Promise<PgFailure> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
  } catch (e) {
    const err = e as { message: string; cause?: { message: string; code?: string; constraint_name?: string; detail?: string } };
    const c = (err.cause ?? err) as { message: string; code?: string; constraint_name?: string; detail?: string };
    return { code: c.code, constraint: c.constraint_name, detail: c.detail, message: c.message };
  }
  throw new Error("expected the statement to fail");
}
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);
/** A Postgres array literal (drizzle would expand a JS array into a list of parameters). */
const pgArray = (ids: string[] | null) => (ids === null ? null : `{${ids.join(",")}}`);

const insertPause = (enrolmentId: string, branchId: string, from: string, to: string) =>
  sql`insert into pause (tenant_id, branch_id, enrolment_id, starts_on, ends_on, reason)
      values (${A.id}, ${branchId}, ${enrolmentId}, ${from}, ${to}, 'Gia đình đi xa (mẫu)') returning id`;
/** Sessions of a class (not cancelled) on local days in [from, to], by start. */
const sessionsBetween = (tx: Tx, classId: string, from: string, to: string) =>
  rows<{ id: string; day: string }>(
    tx,
    sql`select s.id, (s.starts_at at time zone 'Asia/Ho_Chi_Minh')::date::text as day from class_session s
         where s.class_id = ${classId} and s.status <> 'cancelled'
           and (s.starts_at at time zone 'Asia/Ho_Chi_Minh')::date between ${from}::date and ${to}::date
         order by s.starts_at`,
  );
const onRoster = async (tx: Tx, sessionId: string, studentId: string) =>
  (await rows<{ student_id: string }>(tx, sql`select student_id from app_session_roster(${sessionId}::uuid)`)).some(
    (r) => r.student_id === studentId,
  );
const mark = (sessionId: string, place = P1) =>
  sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status)
      values (${A.id}, ${place.branchId}, ${sessionId}, ${place.classId}, ${place.id}, ${place.studentId}, 'present')`;

// ===== Rosters ====================================================================================
describe("rosters during a pause (#123 AC1, AC3)", () => {
  it("a paused student is off the session roster (manager, teacher, HR) and back when the pause ends", async () => {
    const r = await inRollback(seeded("branch_manager"), async (tx) => {
      const [inside] = await sessionsBetween(tx, C1.id, "2027-01-04", "2027-01-10");
      const [after] = await sessionsBetween(tx, C1.id, "2027-01-11", "2027-01-20");
      const before = await onRoster(tx, inside.id, P1.studentId);
      const { id } = await one<{ id: string }>(tx, insertPause(P1.enrolmentId, B1, "2027-01-02", "2027-01-10"));
      const manager = { inside: await onRoster(tx, inside.id, P1.studentId), after: await onRoster(tx, after.id, P1.studentId) };
      await as(tx, seeded("teacher"));
      const teacher = { inside: await onRoster(tx, inside.id, P1.studentId), after: await onRoster(tx, after.id, P1.studentId) };
      await as(tx, seeded("hr"));
      const hr = await onRoster(tx, inside.id, P1.studentId);
      await as(tx, seeded("branch_manager"));
      await tx.execute(sql`update pause set ends_on = ${inside.day}::date - 1 where id = ${id}`); // shortened before the session
      const shortened = await onRoster(tx, inside.id, P1.studentId);
      await tx.execute(sql`update pause set ends_on = '2027-01-10' where id = ${id}`);
      await tx.execute(sql`update pause set status = 'cancelled' where id = ${id}`);
      const cancelled = await onRoster(tx, inside.id, P1.studentId);
      return { before, manager, teacher, hr, shortened, cancelled };
    });
    expect(r.before).toBe(true);
    expect(r.manager).toEqual({ inside: false, after: true });
    expect(r.teacher).toEqual({ inside: false, after: true });
    expect(r.hr).toBe(false);
    expect(r.shortened).toBe(true);
    expect(r.cancelled).toBe(true);
  });

  // Relative to today: the list shows the pause as of today (null) too, so a seeded January date would drift into the past.
  const FROM = addDays(todayIn("Asia/Ho_Chi_Minh"), 3);
  const TO = addDays(FROM, 6);
  it("the class list keeps the seat and shows the current or next pause, to the teacher too", async () => {
    const r = await inRollback(seeded("branch_manager"), async (tx) => {
      await tx.execute(insertPause(P1.enrolmentId, B1, FROM, TO));
      type Row = { student_id: string; paused_from: string | null; paused_to: string | null };
      const list = (on: string | null) =>
        rows<Row>(tx, sql`select student_id, paused_from::text, paused_to::text from app_class_roster(${C1.id}::uuid, ${on}::date)`);
      const during = (await list(addDays(FROM, 1))).find((x) => x.student_id === P1.studentId);
      const now = (await list(null)).find((x) => x.student_id === P1.studentId);
      const later = (await list(addDays(TO, 1))).find((x) => x.student_id === P1.studentId);
      await as(tx, seeded("teacher"));
      const teacher = (await list(addDays(FROM, 1))).find((x) => x.student_id === P1.studentId);
      return { during, now, later, teacher };
    });
    const paused = { student_id: P1.studentId, paused_from: FROM, paused_to: TO };
    expect(r.during).toEqual(paused);
    expect(r.now).toEqual(paused); // the next pause, as of today
    expect(r.later).toEqual({ student_id: P1.studentId, paused_from: null, paused_to: null });
    expect(r.teacher).toEqual(paused);
  });

  it("attendance cannot be taken on a paused day (23514 attendance_enrolment_paused)", async () => {
    const r = await inRollback(seeded("branch_manager"), async (tx) => {
      const [inside] = await sessionsBetween(tx, C1.id, "2027-01-04", "2027-01-10");
      await tx.execute(insertPause(P1.enrolmentId, B1, "2027-01-04", "2027-01-10"));
      return fails(tx, mark(inside.id));
    });
    expect(r).toMatchObject({ code: "23514", constraint: "attendance_enrolment_paused" });
  });
});

// ===== pause_guard ================================================================================
describe("a pause never covers attendance already taken (#123)", () => {
  it("refuses a new pause over marked days, and lengthening into a marked day; shortening is fine", async () => {
    const r = await inRollback(seeded("branch_manager"), async (tx) => {
      const { first } = await one<{ first: string }>(
        tx,
        sql`select min((s.starts_at at time zone 'Asia/Ho_Chi_Minh')::date)::text as first
              from attendance a join class_session s on s.id = a.class_session_id
             where a.class_enrolment_id = ${P1.id} and (s.starts_at at time zone 'Asia/Ho_Chi_Minh')::date >= '2026-11-10'`,
      );
      const over = await fails(tx, insertPause(P1.enrolmentId, B1, "2026-11-10", "2026-11-30"));
      // A later session without attendance, marked now; a pause just before it may not grow over it.
      const [s1, s2] = await sessionsBetween(tx, C1.id, "2026-12-15", "2027-01-03");
      await tx.execute(mark(s2.id));
      const { id } = await one<{ id: string }>(tx, insertPause(P1.enrolmentId, B1, s1.day, s1.day));
      const longer = await fails(tx, sql`update pause set ends_on = ${s2.day} where id = ${id}`);
      await tx.execute(sql`update pause set status = 'cancelled' where id = ${id}`);
      return { first, over, longer, s2: s2.day };
    });
    expect(r.over).toMatchObject({ code: "23514", constraint: "pause_attendance_taken", detail: `first_day=${r.first}` });
    expect(r.longer).toMatchObject({ code: "23514", constraint: "pause_attendance_taken", detail: `first_day=${r.s2}` });
  });

  it("a pause being saved holds the enrolment's lock: a mark for that enrolment waits for it", async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let inserted!: () => void;
    const ready = new Promise<void>((resolve) => (inserted = resolve));
    const pausing = inRollback(seeded("branch_manager"), async (tx) => {
      await tx.execute(insertPause(P1.enrolmentId, B1, "2027-01-04", "2027-01-10"));
      inserted();
      await held;
    });
    await ready;
    const marking = await inRollback(seeded("branch_manager"), async (tx) => {
      const [s] = await sessionsBetween(tx, C1.id, "2027-01-11", "2027-01-20"); // outside the pause
      await tx.execute(sql`set local lock_timeout = '300ms'`);
      return fails(tx, mark(s.id));
    });
    release();
    await pausing;
    expect(marking).toMatchObject({ code: "55P03" }); // lock_not_available: it waited on the pause
  });
});

// ===== Absences and messages ======================================================================
describe("absences and messages skip paused days", () => {
  it("app_session_absences leaves a paused student out", async () => {
    const r = await inRollback(seeded("branch_manager"), async (tx) => {
      const [inside] = await sessionsBetween(tx, C1.id, "2027-01-04", "2027-01-10");
      await tx.execute(sql`insert into absence_report (tenant_id, branch_id, student_id, from_date, to_date, reason, source, status)
                           values (${A.id}, ${B1}, ${P1.studentId}, ${inside.day}, ${inside.day}, 'Ốm (mẫu)', 'staff', 'recorded')`);
      const listed = async () =>
        (await rows<{ student_id: string }>(tx, sql`select student_id from app_session_absences(${inside.id}::uuid)`)).some(
          (x) => x.student_id === P1.studentId,
        );
      const before = await listed();
      await tx.execute(insertPause(P1.enrolmentId, B1, "2027-01-04", "2027-01-10"));
      return { before, after: await listed() };
    });
    expect(r).toEqual({ before: true, after: false });
  });

  it("a session message for a paused day no longer holds (owner role, system actor)", async () => {
    const r = await inRollback(
      seeded("branch_manager"),
      async (tx) => {
        const [inside] = await sessionsBetween(tx, C1.id, "2027-01-04", "2027-01-10");
        const holds = async () => {
          await as(tx, system());
          const x = await one<{ h: boolean }>(
            tx,
            sql`select app_message_related_holds('absent_notice', 'class_session', ${inside.id}::uuid, ${P1.studentId}::uuid, ${B1}::uuid) as h`,
          );
          await as(tx, seeded("branch_manager"));
          return x.h;
        };
        const before = await holds();
        await tx.execute(insertPause(P1.enrolmentId, B1, "2027-01-04", "2027-01-10"));
        return { before, after: await holds() };
      },
      own.db,
    );
    expect(r).toEqual({ before: true, after: false });
  });
});

// ===== Who reads pauses ===========================================================================
describe("who reads and writes pauses (#123 AC5)", () => {
  const count = async (c: RequestContext, db: Db = app.db) =>
    inRollback(c, async (tx) => (await one<{ n: number }>(tx, sql`select count(*)::int as n from pause`)).n, db);

  it("owner and accountant read both branches, the branch manager theirs; sales, HR, teachers, portal and tenant B none", async () => {
    expect(await count(seeded("owner"))).toBe(2);
    expect(await count(seeded("accountant"))).toBe(2);
    expect(await count(seeded("branch_manager"))).toBe(1);
    for (const role of ["sales", "hr", "teacher"] as const) expect(await count(seeded(role)), role).toBe(0);
    expect(await count(anonymousContext(A.id))).toBe(0);
    expect(await count(seeded("owner", B))).toBe(2); // B's own two, none of A's
    const bIds = await inRollback(seeded("owner", B), async (tx) => rows<{ tenant_id: string }>(tx, sql`select tenant_id from pause`));
    expect(bIds.every((x) => x.tenant_id === B.id)).toBe(true);
  });

  it("the portal definers (owner role, anonymous context) see pauses of the tenant; the app role does not", async () => {
    expect(await count(anonymousContext(A.id), own.db)).toBe(2);
    expect(await count(anonymousContext(A.id), app.db)).toBe(0);
  });

  it("only the owner and branch managers of the branch write: accountant, sales, HR, teacher and another branch get 42501", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      const out: Record<string, string | undefined> = {};
      for (const role of ["accountant", "sales", "hr", "teacher"] as const) {
        await as(tx, seeded(role));
        out[role] = (await fails(tx, insertPause(P4.enrolmentId, B2, "2027-01-04", "2027-01-10"))).code;
      }
      await as(tx, seeded("branch_manager")); // branch 1 only
      out.otherBranch = (await fails(tx, insertPause(P4.enrolmentId, B2, "2027-01-04", "2027-01-10"))).code;
      await as(tx, seeded("owner"));
      const { id } = await one<{ id: string }>(tx, insertPause(P4.enrolmentId, B2, "2027-01-04", "2027-01-10"));
      const changed: Record<string, number> = {};
      for (const role of ["accountant", "sales", "branch_manager"] as const) {
        await as(tx, seeded(role));
        changed[role] = (await rows(tx, sql`update pause set status = 'cancelled' where id = ${id} returning id`)).length;
      }
      await as(tx, seeded("owner"));
      const still = await one<{ status: string }>(tx, sql`select status from pause where id = ${id}`);
      return { out, changed, still: still.status };
    });
    expect(r.out).toEqual({ accountant: "42501", sales: "42501", hr: "42501", teacher: "42501", otherBranch: "42501" });
    // Not visible to update (sales, the other branch's manager) or filtered by pause_update (accountant).
    expect(r.changed).toEqual({ accountant: 0, sales: 0, branch_manager: 0 });
    expect(r.still).toBe("active");
  });

  it("app_enrolment_pause_periods: dates for any signed-in role of the branch, nothing elsewhere", async () => {
    const ids = await inRollback(seeded("owner"), async (tx) =>
      rows<{ enrolment_id: string; branch_id: string }>(tx, sql`select enrolment_id, branch_id from pause order by branch_id`),
    );
    const all = ids.map((x) => x.enrolment_id);
    const call = (c: RequestContext) =>
      inRollback(c, async (tx) =>
        rows<{ enrolment_id: string; starts_on: string; ends_on: string }>(
          tx,
          sql`select enrolment_id, starts_on::text, ends_on::text from app_enrolment_pause_periods(${pgArray(all)}::uuid[])`,
        ),
      );
    const inB2 = ids.find((x) => x.branch_id === B2)!.enrolment_id;
    const sales = await call(seeded("sales")); // branch 2
    expect(sales).toEqual([{ enrolment_id: inB2, starts_on: "2027-01-04", ends_on: "2027-01-24" }]);
    expect(await call(seeded("teacher"))).toHaveLength(2);
    expect(await call(seeded("branch_manager"))).toHaveLength(1);
    expect(await call(anonymousContext(A.id))).toEqual([]);
    expect(await call(seeded("owner", B))).toEqual([]);
    const tooMany = await inRollback(seeded("owner"), async (tx) =>
      fails(tx, sql`select * from app_enrolment_pause_periods(array_fill(${all[0]}::uuid, array[1001]))`),
    );
    expect(tooMany.code).toBe("54000");
  });
});

// ===== Returns (AC3) ==============================================================================
describe("app_pause_returns (#123 AC3)", () => {
  type Ret = { enrolment_id: string; return_on: string; return_state: string; class_id: string | null; next_day: string | null };
  const returns = (tx: Tx, branches: string[] | null, from: string, to: string) =>
    rows<Ret>(
      tx,
      sql`select enrolment_id, return_on::text, return_state, class_id,
                 (next_session_at at time zone 'Asia/Ho_Chi_Minh')::date::text as next_day
            from app_pause_returns(${pgArray(branches)}::uuid[], ${from}::date, ${to}::date)`,
    );

  it("returns to the class, class ended, or no class", async () => {
    const r = await inRollback(seeded("owner"), async (tx) => {
      await tx.execute(insertPause(P1.enrolmentId, B1, "2027-01-04", "2027-01-10"));
      const [next] = await sessionsBetween(tx, C1.id, "2027-01-11", "2027-12-31");
      const backToClass = (await returns(tx, [B1], "2027-01-10", "2027-01-10")).find((x) => x.enrolment_id === P1.enrolmentId);
      await tx.execute(sql`update pause set ends_on = '2027-02-10' where enrolment_id = ${P1.enrolmentId} and status = 'active'`);
      const ended = (await returns(tx, null, "2027-02-10", "2027-02-10")).find((x) => x.enrolment_id === P1.enrolmentId);
      const seededNoClass = await returns(tx, null, "2027-01-24", "2027-01-24"); // the seed's pauses: enrolments waiting for a class
      return { backToClass, ended, next: next.day, seededNoClass };
    });
    expect(r.backToClass).toEqual({ enrolment_id: P1.enrolmentId, return_on: "2027-01-11", return_state: "returns", class_id: C1.id, next_day: r.next });
    expect(r.ended).toEqual({ enrolment_id: P1.enrolmentId, return_on: "2027-02-11", return_state: "class_ended", class_id: C1.id, next_day: null });
    expect(r.seededNoClass.map((x) => x.return_state)).toEqual(["no_class", "no_class"]);
  });

  it("a branch manager gets their branch only; sales, HR and teachers 42501; bad windows 22023", async () => {
    const r = await inRollback(seeded("branch_manager"), async (tx) => {
      const mine = await returns(tx, null, "2027-01-24", "2027-01-24");
      const named = await returns(tx, [B2], "2027-01-24", "2027-01-24");
      const errs: Record<string, PgFailure> = {};
      for (const role of ["sales", "hr", "teacher"] as const) {
        await as(tx, seeded(role));
        errs[role] = await fails(tx, sql`select * from app_pause_returns(null, '2027-01-01', '2027-01-31')`);
      }
      await as(tx, seeded("accountant"));
      const accountant = await returns(tx, null, "2027-01-24", "2027-01-24");
      errs.order = await fails(tx, sql`select * from app_pause_returns(null, '2027-02-01', '2027-01-31')`);
      errs.long = await fails(tx, sql`select * from app_pause_returns(null, '2027-01-01', '2028-01-03')`);
      errs.nullBranch = await fails(tx, sql`select * from app_pause_returns(array[null]::uuid[], '2027-01-01', '2027-01-31')`);
      return { mine: mine.length, named: named.length, accountant: accountant.length, errs };
    });
    expect(r).toMatchObject({ mine: 1, named: 0, accountant: 2 });
    for (const role of ["sales", "hr", "teacher"]) expect(r.errs[role], role).toMatchObject({ code: "42501", constraint: "pause_returns_role" });
    for (const k of ["order", "long", "nullBranch"]) expect(r.errs[k], k).toMatchObject({ code: "22023", constraint: "pause_returns_filter" });
  });
});

// ===== Rollback of 0054 ===========================================================================
describe("rollback of 0054 (owner role, rolled back)", () => {
  const DIR = path.resolve(import.meta.dirname, "../../drizzle");
  const upSql = readFileSync(path.join(DIR, "0054_pause_rosters.sql"), "utf8").split("--> statement-breakpoint").join("\n");
  const downSql = readFileSync(path.join(DIR, "down", "0054_pause_rosters.sql"), "utf8");
  let pg: postgres.Sql;
  beforeAll(() => {
    pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
  });
  afterAll(async () => {
    await pg?.end({ timeout: 5 });
  });
  const FNS = [
    "app_session_roster", "app_class_roster", "attendance_guard", "pause_guard", "app_session_absences",
    "app_absence_sessions", "app_portal_student_sessions", "app_message_related_holds",
  ];
  const state = async (tx: postgres.TransactionSql) =>
    (
      await tx`select (select md5(string_agg(pg_get_functiondef(p.oid) || coalesce(p.proacl::text, ''), '' order by p.proname))
                         from pg_proc p where p.proname = any(${FNS})) as src,
                      (select string_agg(policyname || ':' || qual, ' ' order by policyname) from pg_policies
                        where tablename = 'pause' and cmd = 'SELECT') as policies,
                      (select count(*)::int from pg_proc where proname in ('app_pause_returns', 'app_enrolment_pause_periods')) as fns,
                      (select count(*)::int from pg_indexes where indexname = 'pause_tenant_branch_ends_on_idx') as idx,
                      (select pronargs || ':' || array_length(proallargtypes, 1) from pg_proc where proname = 'app_class_roster') as roster`
    )[0] as { src: string; policies: string; fns: number; idx: number; roster: string };

  it("down restores the 0053 objects; up again restores 0054 exactly", async () => {
    class Done extends Error {}
    let out: { before: Awaited<ReturnType<typeof state>>; down: Awaited<ReturnType<typeof state>>; up: Awaited<ReturnType<typeof state>> } | undefined;
    await pg
      .begin(async (tx) => {
        const before = await state(tx);
        // 0085 (#133) and 0086 (#76) replaced app_portal_student_sessions after 0054: rolled back first (with 0087, #116, newer), re-applied last.
        await tx.unsafe(ROLLBACK_0085);
        await tx.unsafe(downSql);
        const down = await state(tx);
        await tx.unsafe(upSql);
        await tx.unsafe(REAPPLY_0085);
        out = { before, down, up: await state(tx) };
        throw new Done();
      })
      .catch((e) => {
        if (!(e instanceof Done)) throw e;
      });
    expect(out!.down).toMatchObject({ fns: 0, idx: 0, roster: "2:9", policies: "pause_select:app_can_see_student_records()" });
    expect(out!.down.src).not.toBe(out!.before.src);
    expect(out!.before).toMatchObject({ fns: 2, idx: 1, roster: "2:11" });
    expect(out!.up).toEqual(out!.before);
  });
});
