// Schema v2 part 2 (issue #26): rooms, holidays, teachers, classes, sessions, rosters and
// attendance, the teacher busy-slot projection, and the two follow-ups of the #51 review that
// 0005 carries (64-bit write stamp; portal links are in schema-v2-records.test.ts). Runs as the
// APP role. The generic checks (forced RLS, tenant_id NOT NULL, tenant-led index, no rows
// without context, rows in both tenants and none of the other) run in tenancy.test.ts.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import type { RequestContext, UserContext } from "@/db/context";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { moveSessionToNow } from "./session-time";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!;

/** Context of a seed user: owners get every branch, others their user_branch rows. */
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
/** The seed branch manager: branch 1 only. */
const branchOneOnly = () => ctx("branch_manager");
/** The seed teacher login: branches 1 and 2; its profile is teacher 1. */
const teacherCtx = () => ctx("teacher");

let app: { db: Db; close: () => Promise<void> };

async function rows<T>(db: Db | Tx, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}
const count = async (tx: Tx, query: ReturnType<typeof sql>) =>
  (await rows<{ n: number }>(tx, query))[0].n;

async function pgError(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const err = e as { message: string; cause?: { message?: string } };
    return err.cause?.message ?? err.message;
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
const failsIn = (c: RequestContext, q: ReturnType<typeof sql>) =>
  pgError(inRolledBack(c, (tx) => tx.execute(q)));
const read = <T,>(c: RequestContext, q: ReturnType<typeof sql>) =>
  withTenant(c, (tx) => rows<T>(tx, q), app.db);

/** Switch the request context inside one transaction (to play two users in one rollback). */
async function switchTo(tx: Tx, c: RequestContext) {
  await setRequestContext(tx, c);
}

// Seed rows used below (deterministic ids, see scripts/db/seed-data.mts).
const sc = A.records.schedule;
const [T1, T2, T3] = sc.teachers;
const cls = (code: string) => sc.classes.find((c) => c.code === code)!;
const C1 = cls("TN1-A"); // branch 1, teacher 1 (the teacher login)
const C2 = cls("GT-B1"); // branch 1, teacher 2; teacher 1 substitutes session 3
const C3 = cls("LT-T"); // branch 2, teacher 3
const C4 = cls("TN1-B"); // branch 2, teacher 1
const sessionsOf = (c: { id: string }) => sc.sessions.filter((s) => s.classId === c.id);
const covered = sessionsOf(C2).find((s) => s.substituteTeacherId === T1.id)!;
const notCovered = sessionsOf(C2).find((s) => s.substituteTeacherId === null && s.status === "taught")!;
const futureOf = (c: { id: string }) => sessionsOf(c).find((s) => s.status === "scheduled")!;
const rosterOf = (c: { id: string }) => sc.classEnrolments.filter((ce) => ce.classId === c.id && ce.leftOn === null);
const ownSessions = sc.sessions.filter((s) => s.teacherId === T1.id || s.substituteTeacherId === T1.id);
const attendanceOf = (ids: string[]) => sc.attendance.filter((a) => ids.includes(a.classSessionId));
const insertAttendance = (s: (typeof sc.sessions)[number], ce: (typeof sc.classEnrolments)[number], status = "present") =>
  sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status)
      values (${A.id}, ${s.branchId}, ${s.id}, ${s.classId}, ${ce.id}, ${ce.studentId}, ${status})
      returning recorded_by, updated_by`;

/**
 * Move a session to "now" (started 5 minutes ago) as the current context (a planner), so a
 * teacher's write falls inside the attendance window (defaults row 22, migration 0015) whatever
 * day the suite runs. The room is cleared so no seeded session in that room at this time of day clashes. Use inside a rolled-back transaction, then switch to the teacher.
 */
const makeLive = (tx: Tx, s: { id: string }) =>
  tx.execute(sql`update class_session set room_id = null, starts_at = now() - interval '5 minutes',
                   ends_at = now() + interval '85 minutes' where id = ${s.id}`);

beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

const TABLES = [
  "room",
  "holiday",
  "teacher",
  "teacher_branch",
  "class",
  "class_pattern",
  "class_session",
  "class_enrolment",
  "attendance",
];
const NARROW_GRANTS: Record<string, string> = {
  teacher_branch: "DELETE,INSERT,SELECT", // key columns only
  class_enrolment: "DELETE,INSERT,SELECT", // UPDATE is column-level
  attendance: "DELETE,INSERT,SELECT", // UPDATE is column-level
};
// teacher_busy_slot: written only by the sync triggers (#56); read without source_type and
// source_id (column grants, 0086 and defaults row 35), see "teacher busy slots" below.

describe("schema v2 part 2 tables (criterion 1)", () => {
  it("exist with grants for the app role", async () => {
    const r = await read<{ table_name: string; privs: string }>(
      ctx("owner"),
      sql`select table_name, string_agg(privilege_type, ',' order by privilege_type) as privs
          from information_schema.role_table_grants
          where grantee = 'iem_app' and table_schema = 'public'
            and table_name in ${sql.raw(`(${TABLES.map((t) => `'${t}'`).join(", ")})`)}
          group by table_name`,
    );
    const privs = Object.fromEntries(r.map((x) => [x.table_name, x.privs]));
    for (const t of TABLES) expect(privs[t], t).toBe(NARROW_GRANTS[t] ?? "DELETE,INSERT,SELECT,UPDATE");
  });

  it("rosters and attendance are updatable only in their dates, status, note and bookkeeping", async () => {
    const r = await read<{ table_name: string; cols: string }>(
      ctx("owner"),
      sql`select table_name, string_agg(column_name, ',' order by column_name) as cols
          from information_schema.column_privileges
          where grantee = 'iem_app' and privilege_type = 'UPDATE'
            and table_name in ('class_enrolment', 'attendance')
          group by table_name`,
    );
    expect(Object.fromEntries(r.map((x) => [x.table_name, x.cols]))).toEqual({
      attendance: "note,status,updated_at,version",
      class_enrolment: "joined_on,left_on,tag,updated_at,version",
    });
  });

  it("form-edited tables carry version (ADR 0005)", async () => {
    const r = await read<{ table_name: string }>(
      ctx("owner"),
      sql`select table_name from information_schema.columns
          where table_schema = 'public' and column_name = 'version' and data_type = 'integer'
            and is_nullable = 'NO' and column_default = '1'`,
    );
    const have = r.map((x) => x.table_name);
    for (const t of ["room", "holiday", "teacher", "class", "class_session", "class_enrolment", "attendance"]) {
      expect(have, t).toContain(t);
    }
  });

  it("room: name unique within the branch, capacity > 0", async () => {
    const add = (name: string, capacity: number, b = B1) =>
      sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${b}, ${name}, ${capacity})`;
    expect(await failsIn(ctx("owner"), add(sc.rooms[0].name, 10))).toMatch(/room_tenant_branch_name_key/);
    expect(await failsIn(ctx("owner"), add("Phòng mới", 0))).toMatch(/room_capacity_check/);
    // The same name at another branch is fine.
    expect(await inRolledBack(ctx("owner"), (tx) => tx.execute(add(sc.rooms[0].name, 10, B2)))).toBeDefined();
  });

  it("attendance status is one of defaults row 1; one row per session and student", async () => {
    const s = futureOf(C2);
    const ce = rosterOf(C2)[0];
    expect(await failsIn(ctx("owner"), insertAttendance(s, ce, "sick"))).toMatch(/attendance_status_check/);
    const err = await pgError(
      inRolledBack(ctx("owner"), async (tx) => {
        await tx.execute(insertAttendance(s, ce));
        await tx.execute(insertAttendance(s, ce, "late"));
      }),
    );
    expect(err).toMatch(/attendance_tenant_session_student_key/);
  });

  it("class session status and taught_at agree; taught_at is stamped when a planner marks it taught", async () => {
    const s = futureOf(C1);
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      const [a] = await rows<{ stamped: boolean }>(
        tx,
        sql`update class_session set status = 'taught' where id = ${s.id} returning taught_at = now() as stamped`,
      );
      const [b] = await rows<{ cleared: boolean }>(
        tx,
        sql`update class_session set status = 'scheduled' where id = ${s.id} returning taught_at is null as cleared`,
      );
      return { ...a, ...b };
    });
    expect(r).toEqual({ stamped: true, cleared: true });
  });
});

describe("branch-scoped tables (criterion 9): a branch-1 user and branch 2", () => {
  const tables = ["room", "class", "class_pattern", "class_session", "class_enrolment", "attendance"] as const;

  it("selects return only rows of allowed branches", async () => {
    await withTenant(
      branchOneOnly(),
      async (tx) => {
        for (const t of tables) {
          const q = (b: string) => sql`select count(*)::int as n from ${sql.identifier(t)} where branch_id = ${b}`;
          expect(await count(tx, q(B2)), `${t} in branch 2`).toBe(0);
          expect(await count(tx, q(B1)), `${t} in branch 1`).toBeGreaterThan(0);
        }
      },
      app.db,
    );
  });

  const classIn = (b: string) => (b === B1 ? C2 : C3);
  const waitingIn = (b: string) => {
    const placed = new Set(sc.classEnrolments.map((ce) => ce.enrolmentId));
    return A.records.enrolments.find((e) => e.branchId === b && e.source === "manual" && !placed.has(e.id))!;
  };
  const inserts: Record<(typeof tables)[number], (b: string) => ReturnType<typeof sql>> = {
    room: (b) => sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${b}, 'Phòng thử', 8)`,
    class: (b) =>
      sql`insert into class (tenant_id, branch_id, course_id, code, name, start_date, max_students)
          values (${A.id}, ${b}, ${A.records.courses[0].id}, 'THU-1', 'Lớp thử (Mẫu)', '2027-01-04', 10)`,
    class_pattern: (b) =>
      sql`insert into class_pattern (tenant_id, branch_id, class_id, weekday, start_time, end_time, time_zone)
          values (${A.id}, ${b}, ${classIn(b).id}, 7, '09:00', '10:30', 'Asia/Ho_Chi_Minh')`,
    class_session: (b) =>
      sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at)
          values (${A.id}, ${b}, ${classIn(b).id}, 99, '2027-06-01T02:00Z', '2027-06-01T03:30Z')`,
    class_enrolment: (b) => {
      const e = waitingIn(b);
      return sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
          values (${A.id}, ${b}, ${b === B1 ? C2.id : C3.id}, ${e.id}, ${e.studentId}, '2026-12-01')`;
    },
    attendance: (b) => {
      const c = classIn(b);
      return insertAttendance(futureOf(c), rosterOf(c)[0]);
    },
  };

  for (const t of tables) {
    it(`${t}: insert into the allowed branch works, into another branch fails`, async () => {
      expect(await inRolledBack(branchOneOnly(), (tx) => tx.execute(inserts[t](B1)))).toBeDefined();
      // attendance_guard refuses a session the caller cannot see before RLS does (#56).
      expect(await failsIn(branchOneOnly(), inserts[t](B2))).toMatch(
        /row-level security|session of this attendance was not found/,
      );
    });

    it(`${t}: cannot move a row to another branch or touch the other branch's rows`, async () => {
      // class_session_guard checks the teacher teaches at the new branch BEFORE the row-level security
      // check, and its message would come first for whichever row the scan meets first (heap order,
      // which other tests and e2e runs change). Only move sessions of a teacher at both branches
      // (teacher 1, the substitute likewise), so the refusal is the one this test is about.
      const rowFilter = t === "class_session"
        ? sql` and teacher_id = ${T1.id} and (substitute_teacher_id is null or substitute_teacher_id = ${T1.id})`
        : sql``;
      const move = sql`update ${sql.identifier(t)} set branch_id = ${B2} where branch_id = ${B1}${rowFilter}`;
      const [{ n }] = await read<{ n: number }>(
        branchOneOnly(),
        sql`select count(*)::int as n from ${sql.identifier(t)} where branch_id = ${B1}${rowFilter}`,
      );
      expect(n).toBeGreaterThan(0); // the update below must have a row to refuse
      expect(await failsIn(branchOneOnly(), move)).toMatch(/row-level security|permission denied/);
      const touched = await inRolledBack(branchOneOnly(), async (tx) => ({
        updated: (await rows(tx, sql`update ${sql.identifier(t)} set updated_at = updated_at where branch_id = ${B2} returning 1`))
          .length,
        deleted: (await rows(tx, sql`delete from ${sql.identifier(t)} where branch_id = ${B2} returning 1`)).length,
      }));
      expect(touched).toEqual({ updated: 0, deleted: 0 });
    });
  }

  it("rows cannot point at another tenant's rows (composite keys)", async () => {
    const bCourse = B.records.courses[0].id;
    const bTeacher = B.records.schedule.teachers[0].id;
    const bRoom = B.records.schedule.rooms[0].id;
    expect(
      await failsIn(
        ctx("owner"),
        sql`insert into class (tenant_id, branch_id, course_id, code, name, start_date, max_students)
            values (${A.id}, ${B1}, ${bCourse}, 'X-1', 'X', '2027-01-04', 10)`,
      ),
    ).toMatch(/class_course_fk|course is not offered/);
    expect(
      await failsIn(ctx("owner"), sql`update class set teacher_id = ${bTeacher} where id = ${C1.id}`),
    ).toMatch(/class_teacher_fk|does not teach/);
    expect(await failsIn(ctx("owner"), sql`update class set room_id = ${bRoom} where id = ${C1.id}`)).toMatch(
      /class_room_fk/,
    );
    expect(
      await failsIn(
        ctx("owner"),
        sql`insert into teacher (tenant_id, full_name, home_branch_id) values (${A.id}, 'X (Mẫu)', ${B.branches[0].id})`,
      ),
    ).toMatch(/teacher_home_branch_fk|row-level security/);
  });

  it("a class uses a room of its own branch only", async () => {
    const roomB2 = sc.rooms.find((r) => r.branchId === B2)!;
    expect(await failsIn(ctx("owner"), sql`update class set room_id = ${roomB2.id} where id = ${C1.id}`)).toMatch(
      /class_room_fk/,
    );
    expect(
      await failsIn(ctx("owner"), sql`update class_session set room_id = ${roomB2.id} where class_id = ${C1.id}`),
    ).toMatch(/class_session_room_fk/);
  });
});

describe("holidays (criterion 3, defaults row 20)", () => {
  const centerWide = sc.holidays.find((h) => h.branchId === null)!;
  const branchTwo = sc.holidays.find((h) => h.branchId === B2)!;
  const add = (b: string | null) =>
    sql`insert into holiday (tenant_id, branch_id, name, start_date, end_date)
        values (${A.id}, ${b}, 'Nghỉ thử (Mẫu)', '2027-02-01', '2027-02-03')`;

  for (const role of ["teacher", "hr", "sales", "branch_manager", "accountant"] as const) {
    it(`${role} reads every closure of the center, branch rows included`, async () => {
      const r = await read<{ id: string }>(ctx(role), sql`select id from holiday`);
      expect(r.map((x) => x.id).sort()).toEqual(sc.holidays.map((h) => h.id).sort());
    });
  }

  it("a branch manager writes closures of its own branch only, never center-wide ones", async () => {
    expect(await inRolledBack(branchOneOnly(), (tx) => tx.execute(add(B1)))).toBeDefined();
    expect(await failsIn(branchOneOnly(), add(B2))).toMatch(/row-level security/);
    expect(await failsIn(branchOneOnly(), add(null))).toMatch(/row-level security/);
    const touched = await inRolledBack(branchOneOnly(), async (tx) => ({
      updated: (await rows(tx, sql`update holiday set name = 'x' where id in (${centerWide.id}, ${branchTwo.id}) returning 1`))
        .length,
      deleted: (await rows(tx, sql`delete from holiday where id in (${centerWide.id}, ${branchTwo.id}) returning 1`)).length,
      // Turning its own branch closure into a center-wide one is refused too.
      widen: await pgError(
        (async () => {
          await tx.execute(sql`savepoint s`);
          try {
            await tx.execute(sql`insert into holiday (tenant_id, branch_id, name, start_date, end_date)
                values (${A.id}, ${B1}, 'Nghỉ CS1 (Mẫu)', '2027-02-01', '2027-02-01')`);
            await tx.execute(sql`update holiday set branch_id = null where name = 'Nghỉ CS1 (Mẫu)'`);
          } finally {
            await tx.execute(sql`rollback to savepoint s`);
          }
        })(),
      ),
    }));
    expect(touched.updated).toBe(0);
    expect(touched.deleted).toBe(0);
    expect(touched.widen).toMatch(/row-level security/);
  });

  it("only the owner writes center-wide closures", async () => {
    expect(await inRolledBack(ctx("owner"), (tx) => tx.execute(add(null)))).toBeDefined();
    for (const role of ["hr", "accountant", "sales", "teacher"] as const) {
      expect(await failsIn(ctx(role), add(null)), role).toMatch(/row-level security/);
      expect(await failsIn(ctx(role), add(user(role).branchIds[0])), role).toMatch(/row-level security/);
    }
  });

  it("the seed generator skipped closed days: no session falls on a closure of its branch", async () => {
    const r = await read<{ n: number }>(
      ctx("owner"),
      sql`select count(*)::int as n from class_session s join tenant t on t.id = s.tenant_id
          join holiday h on h.tenant_id = s.tenant_id and (h.branch_id is null or h.branch_id = s.branch_id)
          where (s.starts_at at time zone t.time_zone)::date between h.start_date and h.end_date`,
    );
    expect(r[0].n).toBe(0);
  });
});

describe("teachers (criterion 4)", () => {
  it("every staff role reads teacher profiles and their branches", async () => {
    for (const role of ["teacher", "hr", "sales", "accountant", "branch_manager"] as const) {
      const r = await read<{ n: number }>(ctx(role), sql`select count(*)::int as n from teacher`);
      expect(r[0].n, role).toBe(sc.teachers.length);
    }
  });

  it("a profile links only to a login with the role teacher, once per tenant", async () => {
    const add = (userId: string) =>
      sql`insert into teacher (tenant_id, full_name, app_user_id, home_branch_id)
          values (${A.id}, 'Giáo viên thử (Mẫu)', ${userId}, ${B1})`;
    expect(await failsIn(ctx("owner"), add(user("hr").id))).toMatch(/role teacher/);
    expect(await failsIn(ctx("owner"), add(user("teacher").id))).toMatch(/teacher_tenant_app_user_key/);
    expect(
      await failsIn(ctx("owner"), sql`update app_user set role = 'sales' where id = ${user("teacher").id}`),
    ).toMatch(/linked to a teacher profile/);
    // Unlinking first allows the role change.
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      await tx.execute(sql`update teacher set app_user_id = null where id = ${T1.id}`);
      return rows(tx, sql`update app_user set role = 'sales' where id = ${user("teacher").id} returning 1`);
    });
    expect(r).toHaveLength(1);
  });

  it("HR and branch managers manage profiles of their branches; others cannot", async () => {
    const add = (b: string) =>
      sql`insert into teacher (tenant_id, full_name, home_branch_id) values (${A.id}, 'Giáo viên mới (Mẫu)', ${b})`;
    const link = (teacherId: string, b: string) =>
      sql`insert into teacher_branch (tenant_id, teacher_id, branch_id) values (${A.id}, ${teacherId}, ${b})`;
    expect(await inRolledBack(ctx("hr"), (tx) => tx.execute(add(B2)))).toBeDefined();
    expect(await inRolledBack(branchOneOnly(), (tx) => tx.execute(add(B1)))).toBeDefined();
    expect(await failsIn(branchOneOnly(), add(B2))).toMatch(/row-level security/);
    // Teacher 3's home is branch 2: the branch-1 manager may neither add branch 1 to them nor
    // edit the profile; only the owner, HR or the home-branch manager change branches (#36 AC3).
    expect(await failsIn(branchOneOnly(), link(T3.id, B1))).toMatch(/row-level security/);
    expect(await inRolledBack(ctx("hr"), (tx) => tx.execute(link(T3.id, B1)))).toBeDefined();
    const edits = await inRolledBack(branchOneOnly(), async (tx) => ({
      update: (await rows(tx, sql`update teacher set is_active = false where id = ${T3.id} returning 1`)).length,
      unlink: (await rows(tx, sql`delete from teacher_branch where teacher_id = ${T3.id} returning 1`)).length,
    }));
    expect(edits).toEqual({ update: 0, unlink: 0 });
    for (const role of ["teacher", "sales", "accountant"] as const) {
      expect(await failsIn(ctx(role), add(user(role).branchIds[0])), role).toMatch(/row-level security/);
      expect(await failsIn(ctx(role), link(T2.id, B2)), role).toMatch(/row-level security/);
      const upd = await inRolledBack(ctx(role), (tx) =>
        rows(tx, sql`update teacher set is_active = false returning 1`),
      );
      expect(upd, role).toHaveLength(0);
    }
  });

  it("a class or session teacher must teach at its branch", async () => {
    expect(await failsIn(ctx("owner"), sql`update class set teacher_id = ${T2.id} where id = ${C3.id}`)).toMatch(
      /does not teach at this branch/,
    );
    expect(
      await failsIn(
        ctx("owner"),
        sql`update class_session set substitute_teacher_id = ${T2.id} where id = ${futureOf(C3).id}`,
      ),
    ).toMatch(/substitute does not teach at this branch/);
  });
});

describe("classes, patterns and rosters (criteria 5 and 7)", () => {
  it("a class's course must be offered at its branch", async () => {
    const branchOneCourse = A.records.courses.find((c) => c.branchIds.length === 1 && c.branchIds[0] === B1)!;
    expect(
      await failsIn(
        ctx("owner"),
        sql`insert into class (tenant_id, branch_id, course_id, code, name, start_date, max_students)
            values (${A.id}, ${B2}, ${branchOneCourse.id}, 'X-2', 'X', '2027-01-04', 10)`,
      ),
    ).toMatch(/not offered at this branch/);
  });

  it("maximum, minimum to open and status are checked", async () => {
    expect(await failsIn(ctx("owner"), sql`update class set min_students = 20 where id = ${C1.id}`)).toMatch(
      /class_min_students_check/,
    );
    expect(await failsIn(ctx("owner"), sql`update class set status = 'running' where id = ${C1.id}`)).toMatch(
      /class_status_check/,
    );
  });

  it("a pattern stores local times in a zone; sessions are those local times in UTC", async () => {
    const r = await read<{ n: number; off: number }>(
      ctx("owner"),
      sql`select count(*)::int as n,
                 count(*) filter (where not exists (
                   select 1 from class_pattern p
                   where p.class_id = s.class_id
                     and extract(isodow from s.starts_at at time zone p.time_zone) = p.weekday
                     and (s.starts_at at time zone p.time_zone)::time = p.start_time
                     and (s.ends_at at time zone p.time_zone)::time = p.end_time))::int as off
          from class_session s`,
    );
    expect(r[0].n).toBe(sc.sessions.length);
    expect(r[0].off).toBe(0);
    // 18:00 in Ho Chi Minh City is 11:00 UTC.
    expect(sessionsOf(C1)[0].startsAt).toBe("2026-11-02T11:00:00.000Z");
  });

  it("the pattern's zone defaults to the tenant's and must be a real zone", async () => {
    const add = (tz: string | null) =>
      sql`insert into class_pattern (tenant_id, branch_id, class_id, weekday, start_time, end_time, time_zone)
          values (${A.id}, ${B1}, ${C1.id}, 6, '09:00', '10:00', ${tz}) returning time_zone`;
    const r = await inRolledBack(ctx("owner"), (tx) => rows<{ time_zone: string }>(tx, add(null)));
    expect(r).toEqual([{ time_zone: "Asia/Ho_Chi_Minh" }]);
    expect(await failsIn(ctx("owner"), add("Mars/Olympus"))).toMatch(/time zone/);
  });

  it("a roster row joins an enrolment of the same course, branch and student", async () => {
    const placed = new Set(sc.classEnrolments.map((ce) => ce.enrolmentId));
    const waiting = A.records.enrolments.find((e) => e.branchId === B1 && e.source === "manual" && !placed.has(e.id))!;
    const other = sc.classes.find((c) => c.branchId === B1 && c.courseId !== waiting.courseId)!;
    const place = (classId: string, studentId = waiting.studentId, branchId = B1) =>
      sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
          values (${A.id}, ${branchId}, ${classId}, ${waiting.id}, ${studentId}, '2026-12-01')`;
    expect(await failsIn(ctx("owner"), place(other.id))).toMatch(/course they are enrolled in/);
    const someoneElse = A.records.students.find((s) => s.branchId === B1 && s.id !== waiting.studentId)!;
    const right = sc.classes.find((c) => c.branchId === B1 && c.courseId === waiting.courseId)!;
    expect(await failsIn(ctx("owner"), place(right.id, someoneElse.id))).toMatch(/class_enrolment_enrolment_fk/);
    expect(await inRolledBack(ctx("owner"), (tx) => tx.execute(place(right.id)))).toBeDefined();
  });

  it("only planners (owner, branch manager, sales) write classes, sessions and rosters", async () => {
    for (const role of ["teacher", "hr", "accountant"] as const) {
      const c = ctx(role, { branchIds: [B1, B2] });
      const r = await inRolledBack(c, async (tx) => ({
        cls: (await rows(tx, sql`update class set version = version returning 1`)).length,
        pat: (await rows(tx, sql`update class_pattern set end_time = end_time returning 1`)).length,
        ce: (await rows(tx, sql`update class_enrolment set version = version returning 1`)).length,
      }));
      expect(r, role).toEqual({ cls: 0, pat: 0, ce: 0 });
      expect(
        await failsIn(
          c,
          sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at)
              values (${A.id}, ${B1}, ${C1.id}, 99, '2027-06-01T02:00Z', '2027-06-01T03:30Z')`,
        ),
        role,
      ).toMatch(/row-level security/);
    }
    const sales = await inRolledBack(ctx("sales"), (tx) =>
      rows(tx, sql`update class set version = version + 1 where id = ${C3.id} returning 1`),
    );
    expect(sales).toHaveLength(1);
  });
});

describe("teacher access (criterion 10, roles denied)", () => {
  it("a teacher reads only sessions they teach or substitute", async () => {
    const r = await read<{ id: string }>(teacherCtx(), sql`select id from class_session`);
    expect(r.map((x) => x.id).sort()).toEqual(ownSessions.map((s) => s.id).sort());
    // The substitute sees the covered session of teacher 2's class and no other session of it.
    const c2 = r.filter((x) => sessionsOf(C2).some((s) => s.id === x.id)).map((x) => x.id);
    expect(c2).toEqual([covered.id]);
  });

  it("a teacher reads only classes and patterns they teach in", async () => {
    const r = await withTenant(
      teacherCtx(),
      async (tx) => ({
        classes: (await rows<{ id: string }>(tx, sql`select id from class`)).map((x) => x.id).sort(),
        patterns: (await rows<{ class_id: string }>(tx, sql`select distinct class_id from class_pattern`))
          .map((x) => x.class_id)
          .sort(),
      }),
      app.db,
    );
    const expected = [C1.id, C2.id, C4.id].sort();
    expect(r).toEqual({ classes: expected, patterns: expected });
  });

  it("a teacher reads no roster rows and no student rows directly", async () => {
    const r = await withTenant(
      teacherCtx(),
      async (tx) => ({
        rosters: await count(tx, sql`select count(*)::int as n from class_enrolment`),
        students: await count(tx, sql`select count(*)::int as n from student`),
        guardians: await count(tx, sql`select count(*)::int as n from guardian`),
      }),
      app.db,
    );
    expect(r).toEqual({ rosters: 0, students: 0, guardians: 0 });
  });

  it("a teacher reads attendance of their own sessions only (substitute: that session only)", async () => {
    const r = await read<{ class_session_id: string }>(teacherCtx(), sql`select class_session_id from attendance`);
    const expected = attendanceOf(ownSessions.map((s) => s.id));
    expect(r.length).toBe(expected.length);
    expect(r.some((x) => x.class_session_id === covered.id)).toBe(true);
    expect(r.some((x) => x.class_session_id === notCovered.id)).toBe(false);
    expect(attendanceOf([notCovered.id]).length).toBeGreaterThan(0);
  });

  it("app_session_roster: names and codes for the teacher's sessions, nothing for others", async () => {
    const roster = (id: string) =>
      sql`select * from app_session_roster(${id}) order by student_code`;
    const r = await withTenant(
      teacherCtx(),
      async (tx) => ({
        own: await rows<Record<string, unknown>>(tx, roster(futureOf(C1).id)),
        sub: await rows<Record<string, unknown>>(tx, roster(covered.id)),
        notSub: await rows(tx, roster(notCovered.id)),
        otherTeacher: await rows(tx, roster(futureOf(C3).id)),
      }),
      app.db,
    );
    expect(r.own.length).toBe(rosterOf(C1).length);
    expect(Object.keys(r.own[0]).sort()).toEqual(["class_enrolment_id", "full_name", "student_code", "student_id", "tag"]);
    const student = A.records.students.find((s) => s.id === rosterOf(C1)[0].studentId)!;
    expect(r.own[0]).toMatchObject({ full_name: student.fullName, student_code: student.studentCode });
    expect(r.sub.length).toBeGreaterThan(0);
    expect(r.notSub).toEqual([]);
    expect(r.otherTeacher).toEqual([]);
  });

  it("app_session_roster: office roles and HR (#41 AC7) see names; students who left drop off", async () => {
    const roster = (id: string) => sql`select student_id from app_session_roster(${id})`;
    expect((await read(branchOneOnly(), roster(futureOf(C2).id))).length).toBe(rosterOf(C2).length);
    expect((await read(ctx("hr"), roster(futureOf(C2).id))).length).toBe(rosterOf(C2).length);
    expect(await read(branchOneOnly(), roster(futureOf(C3).id))).toEqual([]); // branch 2
    const left = sc.classEnrolments.find((ce) => ce.leftOn !== null)!;
    const after = sc.sessions.find((s) => s.classId === left.classId && s.status === "scheduled")!;
    const names = await read<{ student_id: string }>(ctx("owner"), roster(after.id));
    expect(names.map((x) => x.student_id)).not.toContain(left.studentId);
  });

  it("the effective teacher records and corrects attendance; the database stamps who and when", async () => {
    const s = futureOf(C1);
    const ce = rosterOf(C1)[0];
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      await makeLive(tx, s);
      await switchTo(tx, teacherCtx());
      const [ins] = await rows<{ recorded_by: string; updated_by: string }>(tx, insertAttendance(s, ce));
      await switchTo(tx, ctx("owner"));
      const [upd] = await rows<{ recorded_by: string; updated_by: string; changed: boolean }>(
        tx,
        sql`update attendance set status = 'late', note = 'Đến muộn 10 phút'
            where class_session_id = ${s.id} and student_id = ${ce.studentId}
            returning recorded_by, updated_by, updated_at = now() as changed`,
      );
      return { ins, upd };
    });
    expect(r.ins).toEqual({ recorded_by: user("teacher").id, updated_by: user("teacher").id });
    expect(r.upd).toEqual({ recorded_by: user("teacher").id, updated_by: user("owner").id, changed: true });
    // The substitute records attendance for the covered session.
    const subRoster = rosterOf(C2)[0];
    const futureCovered = await inRolledBack(ctx("owner"), async (tx) => {
      const f = futureOf(C2);
      await makeLive(tx, f);
      await tx.execute(sql`update class_session set substitute_teacher_id = ${T1.id} where id = ${f.id}`);
      await switchTo(tx, teacherCtx());
      return rows(tx, insertAttendance(f, subRoster));
    });
    expect(futureCovered).toHaveLength(1);
  });

  it("a teacher cannot write attendance of sessions they do not teach", async () => {
    const c2Future = futureOf(C2);
    // Sessions the teacher cannot see: attendance_guard fails closed (#56) before RLS refuses.
    expect(await failsIn(teacherCtx(), insertAttendance(c2Future, rosterOf(C2)[0]))).toMatch(
      /session of this attendance was not found/,
    );
    expect(await failsIn(teacherCtx(), insertAttendance(futureOf(C3), rosterOf(C3)[0]))).toMatch(
      /session of this attendance was not found/,
    );
    const touched = await inRolledBack(teacherCtx(), async (tx) => ({
      updated: (await rows(tx, sql`update attendance set status = 'present' where class_session_id = ${notCovered.id} returning 1`))
        .length,
      deleted: (await rows(tx, sql`delete from attendance returning 1`)).length,
    }));
    expect(touched).toEqual({ updated: 0, deleted: 0 });
  });

  it("a class teacher replaced by a substitute reads the session but cannot take its attendance", async () => {
    const s = futureOf(C1);
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      await tx.execute(sql`update class_session set substitute_teacher_id = ${T2.id} where id = ${s.id}`);
      await switchTo(tx, teacherCtx());
      const seen = await count(tx, sql`select count(*)::int as n from class_session where id = ${s.id}`);
      const taught = (await rows(tx, sql`update class_session set status = 'taught' where id = ${s.id} returning 1`))
        .length;
      await tx.execute(sql`savepoint a`);
      const err = await pgError(tx.execute(insertAttendance(s, rosterOf(C1)[0])));
      await tx.execute(sql`rollback to savepoint a`);
      return { seen, taught, err };
    });
    expect(r.seen).toBe(1);
    expect(r.taught).toBe(0);
    expect(r.err).toMatch(/row-level security/);
  });

  it("a teacher marks their own session taught (defaults row 8) and changes nothing else", async () => {
    const s = futureOf(C1);
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      await makeLive(tx, s);
      await switchTo(tx, teacherCtx());
      return rows<{ status: string; stamped: boolean }>(
        tx,
        sql`update class_session set status = 'taught', taught_at = '2000-01-01' where id = ${s.id}
            returning status, taught_at = now() as stamped`,
      );
    });
    expect(r).toEqual([{ status: "taught", stamped: true }]);
    for (const q of [
      sql`update class_session set starts_at = starts_at + interval '1 hour' where id = ${s.id}`,
      sql`update class_session set substitute_teacher_id = ${T2.id} where id = ${s.id}`,
      sql`update class_session set status = 'cancelled' where id = ${s.id}`,
    ]) {
      expect(await failsIn(teacherCtx(), q)).toMatch(/only mark their own session as taught/);
    }
    const others = await inRolledBack(teacherCtx(), async (tx) =>
      rows(tx, sql`update class_session set status = 'taught' where id = ${futureOf(C2).id} returning 1`),
    );
    expect(others).toHaveLength(0);
    const deleted = await inRolledBack(teacherCtx(), (tx) =>
      rows(tx, sql`delete from class_session where id = ${s.id} returning 1`),
    );
    expect(deleted).toHaveLength(0);
  });

  it("other roles: HR and office roles read their branches (#41 AC7); sales cannot record it", async () => {
    const q = sql`select branch_id from attendance`;
    expect((await read(ctx("hr"), q)).length).toBe(sc.attendance.length);
    expect((await read(branchOneOnly(), q)).every((x) => (x as { branch_id: string }).branch_id === B1)).toBe(true);
    const acc = await read<{ branch_id: string }>(ctx("accountant"), q);
    expect(acc.length).toBe(sc.attendance.length);
    const sales = await read<{ branch_id: string }>(ctx("sales"), q);
    expect(new Set(sales.map((x) => x.branch_id))).toEqual(new Set([B2]));
    expect(await failsIn(ctx("sales"), insertAttendance(futureOf(C3), rosterOf(C3)[0]))).toMatch(
      /row-level security/,
    );
  });

  it("attendance is only for students on the session's roster that day, never for a cancelled session", async () => {
    const left = sc.classEnrolments.find((ce) => ce.leftOn !== null)!;
    const after = sc.sessions.find((s) => s.classId === left.classId && s.status === "scheduled")!;
    expect(await failsIn(ctx("owner"), insertAttendance(after, left))).toMatch(/not on the roster/);
    const s = futureOf(C1);
    const err = await pgError(
      inRolledBack(ctx("owner"), async (tx) => {
        await tx.execute(sql`update class_session set status = 'cancelled' where id = ${s.id}`);
        await tx.execute(insertAttendance(s, rosterOf(C1)[0]));
      }),
    );
    expect(err).toMatch(/cancelled session/);
    // A roster row of another class does not fit the session (composite key).
    expect(await failsIn(ctx("owner"), insertAttendance(s, rosterOf(C2)[0]))).toMatch(
      /attendance_class_enrolment_fk/,
    );
  });
});

describe("teacher busy slots (ADR 0006 §3)", () => {
  it("carry no personal or class data, and the app cannot read what made the teacher busy (0086, row 35)", async () => {
    const all = await read<{ column_name: string }>(
      ctx("owner"),
      sql`select attname as column_name from pg_attribute
          where attrelid = 'teacher_busy_slot'::regclass and attnum > 0 and not attisdropped order by 1`,
    );
    expect(all.map((x) => x.column_name)).toEqual([
      "branch_id",
      "created_at",
      "ends_at",
      "id",
      "source_id",
      "source_type",
      "starts_at",
      "teacher_id",
      "tenant_id",
    ]);
    const readable = await read<{ column_name: string }>(
      ctx("owner"),
      sql`select column_name from information_schema.column_privileges
          where grantee = 'iem_app' and table_name = 'teacher_busy_slot' and privilege_type = 'SELECT' order by 1`,
    );
    expect(readable.map((x) => x.column_name)).toEqual(["branch_id", "created_at", "ends_at", "id", "starts_at", "teacher_id", "tenant_id"]);
    const tableLevel = await read<{ privilege_type: string }>(
      ctx("owner"),
      sql`select privilege_type from information_schema.role_table_grants where grantee = 'iem_app' and table_name = 'teacher_busy_slot'`,
    );
    expect(tableLevel).toEqual([]);
    for (const c of [ctx("owner"), teacherCtx()]) {
      expect(await failsIn(c, sql`select source_type from teacher_busy_slot limit 1`)).toMatch(/permission denied for table teacher_busy_slot/);
    }
  });

  it("are readable across branches by every staff role, the teacher included", async () => {
    const expected = sc.sessions.filter((s) => s.status !== "cancelled").length;
    for (const c of [teacherCtx(), branchOneOnly(), ctx("sales"), ctx("hr")]) {
      const r = await read<{ n: number; branches: number }>(
        c,
        sql`select count(*)::int as n, count(distinct branch_id)::int as branches from teacher_busy_slot`,
      );
      expect(r[0], c.role!).toEqual({ n: expected, branches: 2 });
    }
  });

  it("stay in sync with sessions: effective teacher, times, cancellation, deletion", async () => {
    const s = futureOf(C1);
    // The app cannot read source_id (0086): the session's slot is the one at its branch ending at
    // its end (no other session of the branch ends then; only the start is moved below).
    const slot = sql`select teacher_id, starts_at from teacher_busy_slot
        where branch_id = ${s.branchId} and ends_at = ${s.endsAt}::timestamptz`;
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      const before = await rows<{ teacher_id: string }>(tx, slot);
      await tx.execute(sql`update class_session set substitute_teacher_id = ${T2.id} where id = ${s.id}`);
      const sub = await rows<{ teacher_id: string }>(tx, slot);
      await tx.execute(sql`update class_session set starts_at = starts_at - interval '30 minutes' where id = ${s.id}`);
      const [moved] = await rows<{ same: boolean }>(
        tx,
        sql`select b.starts_at = s.starts_at as same from teacher_busy_slot b
            join class_session s on s.branch_id = b.branch_id and s.ends_at = b.ends_at
            where s.id = ${s.id}`,
      );
      await tx.execute(sql`update class_session set status = 'cancelled' where id = ${s.id}`);
      const cancelled = await rows(tx, slot);
      await tx.execute(sql`update class_session set status = 'scheduled' where id = ${s.id}`);
      const back = await rows(tx, slot);
      await tx.execute(sql`delete from class_session where id = ${s.id}`);
      const gone = await rows(tx, slot);
      return { before: before[0].teacher_id, sub: sub[0].teacher_id, moved: moved.same, cancelled, back: back.length, gone };
    });
    expect(r).toEqual({ before: T1.id, sub: T2.id, moved: true, cancelled: [], back: 1, gone: [] });
  });

  it("are written only by the class_session trigger: no role inserts, updates or deletes them (#56)", async () => {
    // The attack from the #55 review: a planner forging a slot (to block a teacher) or
    // reassigning / removing one (to hide a clash).
    const slot = sessionsOf(C1)[0];
    const attacks = (b: string) => [
      sql`insert into teacher_busy_slot (tenant_id, teacher_id, branch_id, starts_at, ends_at, source_type, source_id)
          values (${A.id}, ${T1.id}, ${b}, '2027-06-01T02:00Z', '2027-06-01T03:00Z', 'class_session', gen_random_uuid())`,
      sql`update teacher_busy_slot set teacher_id = ${T2.id} where source_id = ${slot.id}`,
      sql`update teacher_busy_slot set ends_at = starts_at + interval '1 minute'`,
      sql`delete from teacher_busy_slot where source_id = ${slot.id}`,
    ];
    for (const c of [ctx("owner"), branchOneOnly(), ctx("sales", { branchIds: [B1, B2] }), teacherCtx()]) {
      for (const q of attacks(B1)) expect(await failsIn(c, q), c.role ?? "").toMatch(/permission denied for table teacher_busy_slot/);
    }
  });

  it("the sync trigger is SECURITY DEFINER with a pinned search_path", async () => {
    const [f] = await read<{ prosecdef: boolean; proconfig: string[] | null; owner: string }>(
      ctx("owner"),
      sql`select prosecdef, proconfig, pg_get_userbyid(proowner) as owner from pg_proc
          where proname = 'class_session_busy_sync'`,
    );
    expect(f).toEqual({ prosecdef: true, proconfig: ["search_path=pg_catalog, public, pg_temp"], owner: "iem_owner" });
  });

  it("app_teacher_timetable: details where the caller may see the session, busy elsewhere", async () => {
    const tt = (teacherId: string) =>
      sql`select kind, class_session_id, class_id, room_id, branch_id
          from app_teacher_timetable(${teacherId}, '2026-11-01T00:00Z', '2027-06-01T00:00Z')`;
    type Row = { kind: string; class_session_id: string | null; class_id: string | null; room_id: string | null; branch_id: string };
    // The teacher about themself: every own session in detail, nothing as busy.
    const own = await read<Row>(teacherCtx(), tt(T1.id));
    expect(own.length).toBe(ownSessions.length);
    expect(own.filter((x) => x.kind === "busy")).toEqual([]);
    expect(own.filter((x) => x.kind === "substitute").map((x) => x.class_session_id)).toEqual([covered.id]);
    // The teacher about teacher 2: the covered session in detail ('replaced'), the rest busy only.
    const other = await read<Row>(teacherCtx(), tt(T2.id));
    expect(other.filter((x) => x.kind !== "busy").map((x) => [x.kind, x.class_session_id])).toEqual([
      ["replaced", covered.id],
    ]);
    const busy = other.filter((x) => x.kind === "busy");
    expect(busy.length).toBe(sessionsOf(C2).length - 1);
    expect(busy.every((x) => x.class_session_id === null && x.class_id === null && x.room_id === null)).toBe(true);
    // A branch-1 manager about teacher 1: details at branch 1, busy at branch 2 (spec 04).
    const bm = await read<Row>(branchOneOnly(), tt(T1.id));
    expect(new Set(bm.filter((x) => x.kind === "busy").map((x) => x.branch_id))).toEqual(new Set([B2]));
    expect(new Set(bm.filter((x) => x.kind !== "busy").map((x) => x.branch_id))).toEqual(new Set([B1]));
  });
});

describe("#51 review follow-up: 64-bit 'written by this transaction' stamp", () => {
  it("guardian, course, import_job, enrolment_price (and since 0019 enrolment, student, student_guardian; since 0025 syllabus, syllabus_lesson; since 0032 payment; since 0051 promotion; since 0174 class, class_enrolment, room, teacher, teacher_contact) carry last_write_xact xid8; the xmin variant is gone", async () => {
    const r = await read<{ table_name: string; udt_name: string }>(
      ctx("owner"),
      sql`select table_name, udt_name from information_schema.columns
          where column_name = 'last_write_xact' order by table_name`,
    );
    expect(r).toEqual([
      // class, class_enrolment, room, teacher, teacher_contact: undo of a schedule import (0174, #177).
      { table_name: "class", udt_name: "xid8" },
      { table_name: "class_enrolment", udt_name: "xid8" },
      { table_name: "course", udt_name: "xid8" },
      // enrolment, student, student_guardian: import undo (0019) reads them as "edited since".
      { table_name: "enrolment", udt_name: "xid8" },
      // enrolment_price: insert-only, stamped by enrolment_price_stamp (0016).
      { table_name: "enrolment_price", udt_name: "xid8" },
      { table_name: "guardian", udt_name: "xid8" },
      { table_name: "import_job", udt_name: "xid8" },
      // payment: insert-only (app_record_payment), stamped by payment_guard (0032).
      { table_name: "payment", udt_name: "xid8" },
      // promotion: a branch manager's new draft before its branches (0051, #75).
      { table_name: "promotion", udt_name: "xid8" },
      { table_name: "room", udt_name: "xid8" },
      { table_name: "student", udt_name: "xid8" },
      { table_name: "student_guardian", udt_name: "xid8" },
      // syllabus, syllabus_lesson: syllabus import undo (0025) reads them as "edited since".
      { table_name: "syllabus", udt_name: "xid8" },
      { table_name: "syllabus_lesson", udt_name: "xid8" },
      { table_name: "teacher", udt_name: "xid8" },
      { table_name: "teacher_contact", udt_name: "xid8" },
    ]);
    const f = await read<{ args: string }>(
      ctx("owner"),
      sql`select pg_get_function_identity_arguments(oid) as args from pg_proc where proname = 'app_xact_wrote'`,
    );
    expect(f).toEqual([{ args: "p_stamp xid8" }]);
  });

  it("the database stamps every write with the top-level transaction, whatever the statement says", async () => {
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      const [ins] = await rows<{ mine: boolean }>(
        tx,
        sql`insert into course (tenant_id, name, billing_unit, session_count, session_minutes, last_write_xact)
            values (${A.id}, 'Khoá thử (Mẫu)', 'sessions', 10, 60, '1')
            returning last_write_xact = pg_current_xact_id() as mine`,
      );
      // A stored row written by an earlier transaction is not "ours" until we write it.
      const c = A.records.courses[0].id;
      const [before] = await rows<{ wrote: boolean }>(
        tx,
        sql`select app_xact_wrote(last_write_xact) as wrote from course where id = ${c}`,
      );
      await tx.execute(sql`update course set version = version + 1 where id = ${c}`);
      const [after] = await rows<{ wrote: boolean }>(
        tx,
        sql`select app_xact_wrote(last_write_xact) as wrote from course where id = ${c}`,
      );
      return { ins: ins.mine, before: before.wrote, after: after.wrote };
    });
    expect(r).toEqual({ ins: true, before: false, after: true });
  });

  it("a row written inside a released savepoint counts as written by the transaction", async () => {
    // A branch manager creates a course inside a nested transaction, then offers it at its
    // branch: allowed, because the stamp is the top-level transaction id.
    const r = await inRolledBack(branchOneOnly(), async (tx) => {
      const [c] = await tx.transaction(async (inner) =>
        rows<{ id: string }>(
          inner,
          sql`insert into course (tenant_id, name, billing_unit, session_count, session_minutes)
              values (${A.id}, 'Khoá lồng (Mẫu)', 'sessions', 10, 60) returning id`,
        ),
      );
      return rows(
        tx,
        sql`insert into course_branch (tenant_id, course_id, branch_id) values (${A.id}, ${c.id}, ${B1}) returning 1`,
      );
    });
    expect(r).toHaveLength(1);
  });
});

describe("#56: taught sessions (defaults rows 8 and 41)", () => {
  const sales = () => ctx("sales"); // branch 2 only
  const pastB1 = () => futureOf(C1); // scheduled, already started (seed), branch 1
  const pastB2 = () => futureOf(C4); // scheduled, already started (seed), branch 2
  const laterB1 = () => sessionsOf(C1).at(-1)!; // scheduled, months ahead
  const taughtB2 = () => sessionsOf(C4).find((s) => s.status === "taught")!;
  const NOT_ALLOWED = /only the session's teacher, the owner or a branch manager may mark a session taught/;

  it("taught_at is never before starts_at (CHECK and guard)", async () => {
    const [c] = await read<{ def: string }>(
      ctx("owner"),
      sql`select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'class_session_taught_at_check'`,
    );
    expect(c.def).toMatch(/taught_at IS NULL\) OR \(taught_at >= starts_at/);
    const s = pastB1();
    expect(
      await failsIn(
        ctx("owner"),
        sql`update class_session set status = 'taught', taught_at = starts_at - interval '1 minute' where id = ${s.id}`,
      ),
    ).toMatch(/cannot be taught before it starts/);
    // Sales cannot even try; the owner backfilling a time inside the session is fine.
    const ok = await inRolledBack(ctx("owner"), (tx) =>
      rows(tx, sql`update class_session set status = 'taught', taught_at = starts_at + interval '5 minutes'
                   where id = ${s.id} returning 1`),
    );
    expect(ok).toHaveLength(1);
    // A teacher cannot mark a session that has not started yet.
    // (The seeded "later" session is in the past once the calendar has moved on: it is put 30 days ahead first.)
    expect(
      await pgError(
        inRolledBack(ctx("owner"), async (tx) => {
          await moveSessionToNow(tx, laterB1().id, "30 days");
          await switchTo(tx, teacherCtx());
          await tx.execute(sql`update class_session set status = 'taught' where id = ${laterB1().id}`);
        }),
      ),
    ).toMatch(/cannot be taught before it starts/);
  });

  it("sales cannot mark a session taught, insert one as taught, or move one back", async () => {
    const s = pastB2();
    const t = taughtB2();
    for (const q of [
      sql`update class_session set status = 'taught' where id = ${s.id}`,
      sql`update class_session set status = 'taught', taught_at = starts_at where id = ${s.id}`,
      sql`update class_session set status = 'scheduled' where id = ${t.id}`,
      sql`update class_session set status = 'cancelled' where id = ${t.id}`,
      // A taught session is a pay record: sales cannot re-point or move it either.
      sql`update class_session set teacher_id = ${T3.id} where id = ${t.id}`,
      sql`update class_session set taught_at = taught_at + interval '1 minute' where id = ${t.id}`,
      sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, status)
          values (${A.id}, ${B2}, ${C4.id}, 99, '2026-11-01T02:00Z', '2026-11-01T03:30Z', 'taught')`,
    ]) {
      expect(await failsIn(sales(), q)).toMatch(NOT_ALLOWED);
    }
    // Sales still plans sessions that are not taught.
    const moved = await inRolledBack(sales(), (tx) =>
      rows(tx, sql`update class_session set starts_at = starts_at + interval '1 hour',
                   ends_at = ends_at + interval '1 hour' where id = ${laterB1().id} or id = ${sessionsOf(C4).at(-1)!.id}
                   returning 1`),
    );
    expect(moved).toHaveLength(1); // the branch-2 one; branch 1 is not sales' branch
  });

  it("the owner and a branch manager move sessions to and from taught", async () => {
    for (const c of [ctx("owner"), branchOneOnly()]) {
      const r = await inRolledBack(c, async (tx) => ({
        to: (await rows(tx, sql`update class_session set status = 'taught' where id = ${pastB1().id} returning 1`)).length,
        back: (await rows(tx, sql`update class_session set status = 'scheduled' where id = ${pastB1().id} returning 1`))
          .length,
      }));
      expect(r, c.role ?? "").toEqual({ to: 1, back: 1 });
    }
  });

  it("only the owner or a branch manager deletes a taught session, directly or through its class", async () => {
    // A taught session without attendance (attendance blocks deletes altogether).
    const setup = async (tx: Tx) => {
      const [k] = await rows<{ id: string }>(
        tx,
        sql`insert into class (tenant_id, branch_id, course_id, code, name, start_date, max_students)
            values (${A.id}, ${B2}, ${C4.courseId}, 'DEL-1', 'Lớp xoá (Mẫu)', '2026-11-01', 10) returning id`,
      );
      const [s] = await rows<{ id: string }>(
        tx,
        sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, status)
            values (${A.id}, ${B2}, ${k.id}, 1, '2026-11-01T02:00Z', '2026-11-01T03:30Z', 'taught') returning id`,
      );
      return { classId: k.id, sessionId: s.id };
    };
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      const { classId, sessionId } = await setup(tx);
      await switchTo(tx, sales());
      const direct = (await rows(tx, sql`delete from class_session where id = ${sessionId} returning 1`)).length;
      await tx.execute(sql`savepoint a`);
      const cascade = await pgError(tx.execute(sql`delete from class where id = ${classId}`));
      await tx.execute(sql`rollback to savepoint a`);
      await switchTo(tx, ctx("owner"));
      const byOwner = (await rows(tx, sql`delete from class where id = ${classId} returning 1`)).length;
      return { direct, cascade, byOwner };
    });
    expect(r.direct).toBe(0);
    expect(r.cascade).toMatch(/only the owner or a branch manager may delete a taught session/);
    expect(r.byOwner).toBe(1);
    // A branch manager deletes a taught session of their branch directly.
    const bm = await inRolledBack(ctx("owner"), async (tx) => {
      await tx.execute(sql`update class_session set status = 'taught' where id = ${pastB1().id}`);
      await switchTo(tx, branchOneOnly());
      return rows(tx, sql`delete from class_session where id = ${pastB1().id} returning 1`);
    });
    expect(bm).toHaveLength(1);
  });
});
