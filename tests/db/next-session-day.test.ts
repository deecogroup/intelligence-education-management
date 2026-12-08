// Migration 0028_next_session_day (issue #93 AC2): app_next_session_day(), the local date of the
// class's next non-cancelled session (walk order starts_at, sequence_no, id), the default due date
// of the report's exercises, also when another teacher teaches that next session. Roles: the
// session's teacher, its substitute, the class teacher whose next session is covered, another
// teacher, HR, sales, accountant, branch managers in and outside the branch, the owner, another
// tenant, the system actor. Also the "exercises" name in the lesson report audit fields and the
// rollback. Runs as the APP role; every fixture is written inside a rolled-back transaction.
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import type { RequestContext, UserContext } from "@/db/context";
import { validateAuditMetadata } from "@/lib/audit/metadata";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const sc = A.records.schedule;

function ctx(role: StaffRole, over: Partial<UserContext> = {}, t = A): UserContext {
  const u = t.users.find((x) => x.role === role)!;
  return {
    tenantId: t.id,
    userId: u.id,
    role,
    branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds,
    ...over,
  };
}
const teacherCtx = () => ctx("teacher"); // the teacher login (teacher 1), branches 1 and 2
const COURSE = A.records.courses.find((c) => c.branchIds.length === 2)!;
const ME = sc.teachers.find((t) => t.appUserId === A.users.find((u) => u.role === "teacher")!.id)!;
const OTHER = sc.classes.find((c) => c.code === "GT-B1")!.teacherId; // branch 1, teacher 2

let app: { db: Db; close: () => Promise<void> };
let owner: postgres.Sql;
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
  owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
});
afterAll(async () => {
  await app?.close();
  await owner?.end({ timeout: 5 });
});

async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
class Rollback extends Error {}
async function inRolledBack(fn: (tx: Tx) => Promise<void>, c: RequestContext = ctx("owner")): Promise<void> {
  try {
    await withTenant(
      c,
      async (tx) => {
        await fn(tx);
        throw new Rollback();
      },
      app.db,
    );
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}

type Spec = {
  status: "scheduled" | "cancelled" | "taught";
  /** Start as a UTC timestamp literal. */
  at: string;
  teacher?: string;
  substitute?: string | null;
  /** sequence_no; defaults to the list position + 1. */
  seq?: number;
};
let fixtureNo = 0;
/** A class of COURSE at branch 1 taught by ME (as the owner), one session per spec; restores `back`. */
async function makeClass(tx: Tx, specs: Spec[], back: RequestContext = teacherCtx()): Promise<string[]> {
  await setRequestContext(tx, ctx("owner"));
  const code = `NS-${++fixtureNo}-${Date.now().toString(36)}`;
  const [c] = await rows<{ id: string }>(
    tx,
    sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, start_date, max_students, status)
        values (${A.id}, ${B1}, ${COURSE.id}, ${code}, ${`Lớp ${code} (Mẫu)`}, ${ME.id}, '2020-01-01', 12, 'open') returning id`,
  );
  const ids: string[] = [];
  for (const [i, s] of specs.entries()) {
    const [row] = await rows<{ id: string }>(
      tx,
      sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, teacher_id,
                                     substitute_teacher_id, status)
          values (${A.id}, ${B1}, ${c.id}, ${s.seq ?? i + 1}, ${s.at}::timestamptz, ${s.at}::timestamptz + interval '90 minutes',
                  ${s.teacher ?? ME.id}, ${s.substitute ?? null}, ${s.status}) returning id`,
    );
    ids.push(row.id);
  }
  await setRequestContext(tx, back);
  return ids;
}
const nextDay = async (tx: Tx, sessionId: string) =>
  (await rows<{ d: string | null }>(tx, sql`select app_next_session_day(${sessionId})::text as d`))[0].d;
const settings = (tx: Tx) =>
  rows<{ actor: string; role: string; branches: string; user_id: string }>(
    tx,
    sql`select current_setting('app.actor_type', true) as actor, current_setting('app.role', true) as role,
               current_setting('app.branch_ids', true) as branches, current_setting('app.user_id', true) as user_id`,
  ).then((r) => r[0]);

describe("app_next_session_day (#93 AC2)", () => {
  it("is the next session's local date in the tenant's time zone; cancelled sessions are skipped; NULL after the last", async () => {
    await inRolledBack(async (tx) => {
      const [{ tz }] = await rows<{ tz: string }>(tx, sql`select time_zone as tz from tenant where id = ${A.id}`);
      expect(tz).toBe("Asia/Ho_Chi_Minh");
      const ids = await makeClass(tx, [
        { status: "taught", at: "2020-01-01 03:00Z" },
        { status: "cancelled", at: "2020-01-03 03:00Z" },
        // 17:30 UTC on the 4th is 00:30 on the 5th in Ho Chi Minh City (UTC+7).
        { status: "scheduled", at: "2020-01-04 17:30Z" },
        { status: "scheduled", at: "2020-01-08 03:00Z" },
      ]);
      expect(await nextDay(tx, ids[0])).toBe("2020-01-05");
      expect(await nextDay(tx, ids[2])).toBe("2020-01-08");
      expect(await nextDay(tx, ids[3])).toBeNull();
      // From a cancelled session too (the walk does not depend on the session's own status).
      expect(await nextDay(tx, ids[1])).toBe("2020-01-05");
      expect(await settings(tx)).toEqual({ actor: "user", role: "teacher", branches: [B1, B2].join(","), user_id: teacherCtx().userId });
    });
  });

  it("walk order: by start first, not by sequence_no; a taught later session counts", async () => {
    await inRolledBack(async (tx) => {
      const ids = await makeClass(tx, [
        { status: "taught", at: "2020-02-01 03:00Z", seq: 1 },
        { status: "scheduled", at: "2020-02-09 03:00Z", seq: 2 },
        // A session moved earlier keeps its number: it comes before sequence_no 2 in the walk.
        { status: "taught", at: "2020-02-05 03:00Z", seq: 3 },
      ]);
      expect(await nextDay(tx, ids[0])).toBe("2020-02-05");
      expect(await nextDay(tx, ids[2])).toBe("2020-02-09");
      expect(await nextDay(tx, ids[1])).toBeNull();
    });
  });

  it("the substitute, and the class teacher whose next session is covered, get the date of a session they cannot see", async () => {
    await inRolledBack(async (tx) => {
      // The teacher login substitutes session 1 of a class taught by another teacher.
      const ids = await makeClass(tx, [
        { status: "taught", at: "2020-03-01 03:00Z", teacher: OTHER, substitute: ME.id },
        { status: "scheduled", at: "2020-03-04 03:00Z", teacher: OTHER },
      ]);
      expect(await rows(tx, sql`select id from class_session where id = ${ids[1]}`)).toEqual([]);
      expect(await nextDay(tx, ids[0])).toBe("2020-03-04");
      expect(await nextDay(tx, ids[1])).toBeNull(); // another teacher's session: not allowed
    });
    await inRolledBack(async (tx) => {
      // The teacher login teaches the class; the next session is covered by a substitute (still
      // visible: teacher_id is the caller's), the one after is handed to another teacher outright.
      const ids = await makeClass(tx, [
        { status: "taught", at: "2020-03-01 03:00Z" },
        { status: "cancelled", at: "2020-03-04 03:00Z" },
        { status: "scheduled", at: "2020-03-06 03:00Z", teacher: OTHER },
        { status: "scheduled", at: "2020-03-08 03:00Z", substitute: OTHER },
      ]);
      expect(await rows(tx, sql`select id from class_session where id = ${ids[2]}`)).toEqual([]);
      expect(await nextDay(tx, ids[0])).toBe("2020-03-06");
      expect(await nextDay(tx, ids[3])).toBeNull();
      expect(await settings(tx)).toMatchObject({ role: "teacher", branches: [B1, B2].join(",") });
    });
  });

  it("who gets a date: the session's teacher and substitute and the student-records roles of the branch; not HR, other teachers, other branches or tenants, system", async () => {
    await inRolledBack(async (tx) => {
      const ids = await makeClass(tx, [
        { status: "taught", at: "2020-04-01 03:00Z", teacher: OTHER, substitute: ME.id },
        { status: "taught", at: "2020-04-02 03:00Z", teacher: OTHER },
        { status: "scheduled", at: "2020-04-05 03:00Z", teacher: OTHER },
      ]);
      const day = async (c: RequestContext, id: string) => {
        await setRequestContext(tx, c);
        return nextDay(tx, id);
      };
      expect(await day(teacherCtx(), ids[0])).toBe("2020-04-02"); // substitute
      expect(await day(teacherCtx(), ids[1])).toBeNull(); // another teacher's session
      for (const role of ["owner", "branch_manager", "sales", "accountant"] as const) {
        expect(await day(ctx(role, role === "owner" ? {} : { branchIds: [B1] }), ids[1]), role).toBe("2020-04-05");
      }
      expect(await day(ctx("sales"), ids[1])).toBeNull(); // the seed's sales user works at branch 2 only
      expect(await day(ctx("hr", { branchIds: [B1, B2] }), ids[1])).toBeNull();
      expect(await day(ctx("branch_manager", { branchIds: [B2] }), ids[1])).toBeNull();
      expect(await day(ctx("owner", {}, B), ids[1])).toBeNull();
      expect(await day({ actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] }, ids[1])).toBeNull();
      expect(await day(ctx("owner"), "00000000-0000-4000-8000-000000000000")).toBeNull();
    });
  });

  it("is a pinned SECURITY DEFINER that only iem_app may execute", async () => {
    await inRolledBack(async (tx) => {
      const [f] = await rows<{ secdef: boolean; config: string[]; volatility: string; public_exec: boolean; app_exec: boolean }>(
        tx,
        sql`select p.prosecdef as secdef, p.proconfig as config, p.provolatile as volatility,
                   exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public_exec,
                   has_function_privilege(current_user, p.oid, 'EXECUTE') as app_exec
              from pg_proc p where p.oid = 'public.app_next_session_day(uuid)'::regprocedure`,
      );
      expect(f).toEqual({ secdef: true, config: ["search_path=pg_catalog, public, pg_temp"], volatility: "v", public_exec: false, app_exec: true });
    });
  });
});

describe("lesson report audit fields name exercises (#93, TS only)", () => {
  it("lesson_report.saved accepts 'exercises' in fields", () => {
    const r = validateAuditMetadata("lesson_report.saved", {
      classId: "00000000-0000-4000-8000-000000000001",
      syllabusLessonId: null,
      coverage: "full",
      created: false,
      fields: ["exercises"],
    });
    expect(r).toEqual({ data: expect.objectContaining({ fields: ["exercises"] }), dropped: [] });
  });
});

describe("rollback of 0028", () => {
  const DIR = path.resolve(import.meta.dirname, "../../drizzle");
  const upSql = readFileSync(path.join(DIR, "0028_next_session_day.sql"), "utf8");
  const downSql = readFileSync(path.join(DIR, "down", "0028_next_session_day.sql"), "utf8");
  const count = async (tx: postgres.TransactionSql) =>
    (await tx`select count(*)::int as n from pg_proc where pronamespace = 'public'::regnamespace
              and proname = 'app_next_session_day'`)[0].n;

  it("runs down and up again cleanly (inside one rolled-back transaction)", async () => {
    const seen: number[] = [];
    try {
      await owner.begin(async (tx) => {
        seen.push(await count(tx));
        await tx.unsafe(downSql);
        seen.push(await count(tx));
        await tx.unsafe(upSql);
        seen.push(await count(tx));
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
    expect(seen).toEqual([1, 0, 1]);
  });
});
