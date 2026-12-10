// Moving a student to another class of the same course (issue #144, migration 0120; defaults rows
// 41, 255-259): the schema the move service writes through. class_enrolment.moved_from_id links
// the new regular place to the old one, which left the day before (class_enrolment_move_guard,
// 23514 class_enrolment_move_check); one move out of a row (class_enrolment_tenant_moved_from_key);
// only regular places (class_enrolment_moved_from_check); the app role cannot change the link
// afterwards (no UPDATE grant); the key's SET NULL clears only the link; the audit action
// class.student_moved; the rollback. Runs as the APP role; the SET NULL case and the rollback as
// the owner role. The service rules (dates, capacity, clashes, lesson gap) are TypeScript and are
// tested with the #144 service (builder).
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import type { UserContext } from "@/db/context";
import { writeAudit } from "@/lib/audit";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { ACTIONS_0120, CLEAR_0120, DOWN_0120, REAPPLY_0120, ROLLBACK_0120, UP_0120 } from "./rollback-0120";
import { REAPPLY_0122, ROLLBACK_0122 } from "./rollback-0122";

const [A] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);
const [starters] = A.records.courses;
const [T1] = A.records.schedule.teachers;

function ctx(role: StaffRole): UserContext {
  const u = A.users.find((x) => x.role === role)!;
  return { tenantId: A.id, userId: u.id, role, branchIds: role === "owner" ? A.branches.map((b) => b.id) : u.branchIds };
}
const owner = () => ctx("owner");
const manager = () => ctx("branch_manager"); // branch 1

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function rolledBack<T>(first: UserContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(
    first,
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
const rows = async <T,>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
type PgErr = { code?: string; constraint?: string };
async function failure(tx: Tx, q: ReturnType<typeof sql>): Promise<PgErr> {
  try {
    await tx.transaction((sp) => sp.execute(q));
  } catch (e) {
    const err = e as { cause?: { code?: string; constraint_name?: string }; code?: string; constraint_name?: string };
    const c = err.cause ?? err;
    return { code: c.code, constraint: c.constraint_name };
  }
  throw new Error("expected the statement to fail");
}

let seq = 0;
type Fixture = { classA: string; classB: string; classC: string; enrolment: string; student: string; other: { enrolment: string; student: string } };
/** As the owner: three starters classes at branch 1 and two students with an active enrolment, the first placed in class A. */
async function fixture(tx: Tx): Promise<Fixture & { placeA: string }> {
  const classes: string[] = [];
  for (const letter of ["A", "B", "C"]) {
    seq += 1;
    const [c] = await rows<{ id: string }>(
      tx,
      sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, start_date, max_students)
          values (${A.id}, ${B1}, ${starters.id}, ${`KT144-${Date.now().toString(36)}-${seq}${letter}`}, 'Lớp Kiểm Thử Chuyển Lớp (Mẫu)',
                  ${T1.id}, '2026-11-02', 12) returning id`,
    );
    classes.push(c.id);
  }
  const people: { enrolment: string; student: string }[] = [];
  for (let i = 0; i < 2; i++) {
    seq += 1;
    const [s] = await rows<{ id: string }>(
      tx,
      sql`insert into student (tenant_id, branch_id, student_code, full_name)
          values (${A.id}, ${B1}, ${`KT144-${Date.now().toString(36)}-${seq}`}, ${`Học Viên Chuyển Lớp ${seq} (Mẫu)`}) returning id`,
    );
    const [e] = await rows<{ id: string }>(
      tx,
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased)
          values (${A.id}, ${B1}, ${s.id}, ${starters.id}, '2026-11-01', 24) returning id`,
    );
    people.push({ enrolment: e.id, student: s.id });
  }
  const [placed] = await rows<{ id: string }>(
    tx,
    sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
        values (${A.id}, ${B1}, ${classes[0]}, ${people[0].enrolment}, ${people[0].student}, '2026-11-02') returning id`,
  );
  return { classA: classes[0], classB: classes[1], classC: classes[2], enrolment: people[0].enrolment, student: people[0].student, other: people[1], placeA: placed.id };
}
/** The new place in `classId`, moved from `from`, joining on `joined`. */
const movedPlace = (f: { enrolment: string; student: string }, classId: string, from: string, joined: string) =>
  sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, moved_from_id)
      values (${A.id}, ${B1}, ${classId}, ${f.enrolment}, ${f.student}, ${joined}, ${from}) returning id::text`;
const leave = (id: string, leftOn: string) => sql`update class_enrolment set left_on = ${leftOn} where id = ${id}`;

describe("class_enrolment.moved_from_id (#144)", () => {
  it("a branch manager moves a student: the old place leaves the day before, the new one names it", async () => {
    const out = await rolledBack(owner(), async (tx) => {
      const f = await fixture(tx);
      await setRequestContext(tx, manager());
      await tx.execute(leave(f.placeA, "2026-12-06"));
      const [moved] = await rows<{ id: string }>(tx, movedPlace(f, f.classB, f.placeA, "2026-12-07"));
      const [row] = await rows<{ moved_from_id: string; joined_on: string; left_on: string | null }>(
        tx,
        sql`select moved_from_id::text, joined_on::text, left_on::text from class_enrolment where id = ${moved.id}`,
      );
      // A second move out of the same row (to class C, after leaving B) is refused by the key.
      await tx.execute(leave(moved.id, "2026-12-13"));
      const twice = await failure(tx, movedPlace(f, f.classC, f.placeA, "2026-12-14"));
      // The app role cannot change the link afterwards (no UPDATE grant on the column).
      const relink = await failure(tx, sql`update class_enrolment set moved_from_id = null where id = ${moved.id}`);
      return { f, row, twice, relink };
    });
    expect(out.row).toEqual({ moved_from_id: out.f.placeA, joined_on: "2026-12-07", left_on: null });
    expect(out.twice).toMatchObject({ code: "23505", constraint: "class_enrolment_tenant_moved_from_key" });
    expect(out.relink.code).toBe("42501");
  });

  it("refuses a link that does not describe a move (23514 class_enrolment_move_check)", async () => {
    const out = await rolledBack(owner(), async (tx) => {
      const f = await fixture(tx);
      // Another student's place in class C, left on 6 December.
      const [otherPlace] = await rows<{ id: string }>(
        tx,
        sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on)
            values (${A.id}, ${B1}, ${f.classC}, ${f.other.enrolment}, ${f.other.student}, '2026-11-02', '2026-12-06') returning id::text`,
      );
      await setRequestContext(tx, manager());
      await tx.execute(leave(f.placeA, "2026-12-05"));
      // A gap: left on the 5th, joins on the 7th.
      const gap = await failure(tx, movedPlace(f, f.classB, f.placeA, "2026-12-07"));
      // Another enrolment's place.
      const foreign = await failure(tx, movedPlace(f, f.classB, otherPlace.id, "2026-12-07"));
      // A trial place cannot carry a link (CHECK).
      const trial = await failure(
        tx,
        sql`insert into class_enrolment (tenant_id, branch_id, class_id, student_id, joined_on, left_on, tag, moved_from_id)
            values (${A.id}, ${B1}, ${f.classB}, ${f.other.student}, '2026-12-07', '2026-12-07', 'trial', ${f.placeA})`,
      );
      return { gap, foreign, trial };
    });
    expect(out.gap).toMatchObject({ code: "23514", constraint: "class_enrolment_move_check" });
    expect(out.foreign).toMatchObject({ code: "23514", constraint: "class_enrolment_move_check" });
    expect(out.trial).toMatchObject({ code: "23514", constraint: "class_enrolment_moved_from_check" });
  });

  it("refuses a link from the old place that is still open (the open-place key answers first)", async () => {
    const out = await rolledBack(owner(), async (tx) => {
      const f = await fixture(tx);
      await setRequestContext(tx, manager());
      return failure(tx, movedPlace(f, f.classB, f.placeA, "2026-12-07"));
    });
    // The one-open-place key answers before any trigger.
    expect(out).toMatchObject({ code: "23505", constraint: "class_enrolment_tenant_enrolment_open_key" });
  });

  it("writes class.student_moved; HR, accountant and teacher cannot insert roster rows at all", async () => {
    const out = await rolledBack(owner(), async (tx) => {
      const f = await fixture(tx);
      await setRequestContext(tx, manager());
      await tx.execute(leave(f.placeA, "2026-12-06"));
      const [moved] = await rows<{ id: string }>(tx, movedPlace(f, f.classB, f.placeA, "2026-12-07"));
      await writeAudit(tx, {
        action: "class.student_moved",
        entityType: "class_enrolment",
        entityId: moved.id,
        branchId: B1,
        metadata: {
          fromClassId: f.classA,
          toClassId: f.classB,
          fromClassEnrolmentId: f.placeA,
          enrolmentId: f.enrolment,
          studentId: f.student,
          movedOn: "2026-12-07",
          lessonGap: -2,
          overMaximum: false,
        },
      });
      const [audit] = await rows<{ action: string; data: Record<string, unknown> }>(
        tx,
        sql`select action, data from audit_log where action = 'class.student_moved' and entity_id = ${moved.id}`,
      );
      const refused: Record<string, string | undefined> = {};
      for (const role of ["hr", "accountant", "teacher"] as const) {
        await setRequestContext(tx, ctx(role));
        refused[role] = (await failure(tx, movedPlace(f.other, f.classC, f.placeA, "2026-12-07"))).code;
      }
      return { audit, refused };
    });
    expect(out.audit.action).toBe("class.student_moved");
    expect(out.audit.data).toMatchObject({ movedOn: "2026-12-07", lessonGap: -2, overMaximum: false });
    for (const code of Object.values(out.refused)) expect(code).toBe("42501");
  });
});

describe("owner role: the key's SET NULL and the rollback of 0120", () => {
  const state = async (tx: postgres.TransactionSql) =>
    (
      await tx<{ column: boolean; guard: boolean; action: boolean; older: boolean }[]>`
        select exists (select 1 from information_schema.columns where table_name = 'class_enrolment' and column_name = 'moved_from_id') as column,
               exists (select 1 from pg_trigger where tgname = 'class_enrolment_move_guard') as guard,
               (select pg_get_constraintdef(oid) like '%''class.student_moved''%' from pg_constraint where conname = 'audit_log_action_check') as action,
               (select pg_get_constraintdef(oid) like '%''user.reactivated''%' from pg_constraint where conname = 'audit_log_action_check') as older`
    )[0];

  it("deleting the old place clears only the link; the down script refuses while entries exist, then drops the link; REAPPLY_0120 restores it", async () => {
    const pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    class Done extends Error {}
    let out: Record<string, unknown> | undefined;
    try {
      await pg.begin(async (tx) => {
        const before = await state(tx);
        // The fixture is written as the owner user (request context set), under row security.
        const o = owner();
        await tx`select set_config('app.tenant_id', ${o.tenantId}, true), set_config('app.actor_type', 'user', true),
                        set_config('app.user_id', ${o.userId}, true), set_config('app.role', 'owner', true),
                        set_config('app.branch_ids', ${o.branchIds.join(",")}, true)`;
        const [cA] = await tx<{ id: string }[]>`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, start_date, max_students)
          values (${A.id}, ${B1}, ${starters.id}, ${`KT144-O-${Date.now().toString(36)}A`}, 'Lớp Kiểm Thử (Mẫu)', ${T1.id}, '2026-11-02', 12) returning id`;
        const [cB] = await tx<{ id: string }[]>`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, start_date, max_students)
          values (${A.id}, ${B1}, ${starters.id}, ${`KT144-O-${Date.now().toString(36)}B`}, 'Lớp Kiểm Thử (Mẫu)', ${T1.id}, '2026-11-02', 12) returning id`;
        const [s] = await tx<{ id: string }[]>`insert into student (tenant_id, branch_id, student_code, full_name)
          values (${A.id}, ${B1}, ${`KT144-O-${Date.now().toString(36)}`}, 'Học Viên Kiểm Thử (Mẫu)') returning id`;
        const [e] = await tx<{ id: string }[]>`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased)
          values (${A.id}, ${B1}, ${s.id}, ${starters.id}, '2026-11-01', 24) returning id`;
        const [oldPlace] = await tx<{ id: string }[]>`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on)
          values (${A.id}, ${B1}, ${cA.id}, ${e.id}, ${s.id}, '2026-11-02', '2026-12-06') returning id`;
        const [newPlace] = await tx<{ id: string }[]>`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, moved_from_id)
          values (${A.id}, ${B1}, ${cB.id}, ${e.id}, ${s.id}, '2026-12-07', ${oldPlace.id}) returning id`;
        // Regular places are not deleted by the app; the owner role deletes this one directly.
        await tx`alter table class_enrolment no force row level security`;
        await tx`delete from class_enrolment where id = ${oldPlace.id}`;
        const [kept] = await tx<{ tenant_id: string; moved_from_id: string | null }[]>`select tenant_id::text, moved_from_id::text from class_enrolment where id = ${newPlace.id}`;
        await tx`alter table class_enrolment force row level security`;

        await tx`alter table audit_log no force row level security`;
        await tx`insert into audit_log (tenant_id, actor_type, action, entity_type) values (${A.id}, 'system', ${ACTIONS_0120[0]}, 'class_enrolment')`;
        await tx`alter table audit_log force row level security`;
        const refused = await tx
          .savepoint((sp) => sp.unsafe(DOWN_0120))
          .then(() => "ran")
          .catch((err: Error) => (/remove them by hand before rolling back 0120/.test(err.message) ? "refused" : err.message));
        // 0122 (#145) is newer: rolled back first, as `pnpm db:rollback` would.
        await tx.unsafe(ROLLBACK_0122);
        await tx.unsafe(CLEAR_0120);
        await tx.unsafe(DOWN_0120);
        const down = await state(tx);
        await tx.unsafe(REAPPLY_0120);
        const up = await state(tx);
        await tx.unsafe(ROLLBACK_0120);
        await tx.unsafe(REAPPLY_0120);
        out = { before, kept, refused, down, up, last: await state(tx) };
        throw new Done();
      });
    } catch (err) {
      if (!(err instanceof Done)) throw err;
    } finally {
      await pg.end({ timeout: 5 });
    }
    const on = { column: true, guard: true, action: true, older: true };
    expect(out!.before).toEqual(on);
    expect(out!.kept).toEqual({ tenant_id: A.id, moved_from_id: null });
    expect(out!.refused).toBe("refused");
    expect(out!.down).toEqual({ column: false, guard: false, action: false, older: true });
    expect(out!.up).toEqual(on);
    expect(out!.last).toEqual(on);
    expect(ROLLBACK_0120).toBe(`${ROLLBACK_0122}\n${CLEAR_0120}\n${DOWN_0120}`);
    expect(REAPPLY_0120).toBe(`${UP_0120}\n${REAPPLY_0122}`);
  });
});
