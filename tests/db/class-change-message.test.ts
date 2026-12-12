// The class change message (issue #378, follow-up of #144 AC3; drizzle/0135_class_change_message.sql;
// architecture.md §4 "Migrated: class change message (#378)"). Runs as the APP role (iem_app)
// against the seed (tenant A: the branch manager works at branch 1, sales at branch 2; accountant,
// HR and the teacher at both); the rollback as the owner role. Every case rolls back. Covers: who
// files a class_change about a moved place (owner, branch manager, sales of the place's branch;
// teacher, accountant, HR, another branch refused; a place that is not a move refused; the pair
// CHECK; one message per move), what the worker renders (old and new class, the first session
// still to come and its room, branch; a cancelled first session skipped), when it is obsolete (no
// session left, moved again) or no longer holds (place deleted, another student, not a move), the
// queue's rules for the type, the first-session helper under the caller's row security, and the
// rollback of 0135 with its chain.
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { addDays } from "@/features/classes/plan";
import { todayIn } from "@/lib/format/date";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { CLEAR_0133, DOWN_0133, REAPPLY_0133, ROLLBACK_0133, UP_0133 } from "./rollback-0133";
import { CLEAR_0135, DOWN_0135, REAPPLY_0135, ROLLBACK_0135, UP_0135 } from "./rollback-0135";
import { DOWN_0136, REAPPLY_0136, ROLLBACK_0136, UP_0136 } from "./rollback-0136";
import { DOWN_0137, UP_0137 } from "./rollback-0137";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const [starters] = A.records.courses;
const [T1] = A.records.schedule.teachers;
const TODAY = todayIn("Asia/Ho_Chi_Minh");
const d = (n: number) => addDays(TODAY, n);
/** First day in the new class. */
const MOVE = d(20);

const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, branchIds?: string[]): RequestContext => ({
  actorType: "user",
  tenantId: A.id,
  userId: user(role).id,
  role,
  branchIds: branchIds ?? (role === "owner" ? A.branches.map((b) => b.id) : user(role).branchIds),
});
const SYSTEM: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] };

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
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
async function attempt(tx: Tx, q: ReturnType<typeof sql>): Promise<string> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
    return "ok";
  } catch (e) {
    const c = (e as { cause?: { code?: string; constraint_name?: string } }).cause ?? (e as { code?: string; constraint_name?: string });
    return c.constraint_name ?? c.code ?? "error";
  }
}

let seq = 0;
type World = { from: string; to: string; fromName: string; toName: string; roomName: string; student: string; studentName: string; enrolment: string; oldPlace: string; toSessions: string[] };

/**
 * As the owner, at `branchId`: two starters classes (old and new, each with its own room), a student
 * with an active enrolment placed in the old class from d(10), and three sessions of the new class
 * on d(21), d(25), d(29) in its room. The move itself is `move(tx, w)`.
 */
async function world(tx: Tx, branchId: string): Promise<World> {
  const made: { id: string; name: string; room: string; roomName: string }[] = [];
  for (const letter of ["Cũ", "Mới"]) {
    seq += 1;
    const roomName = `Phòng KT378 ${seq}`;
    const [r] = await rows<{ id: string }>(tx, sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${branchId}, ${roomName}, 12) returning id::text`);
    const name = `Lớp Kiểm Thử ${letter} ${seq} (Mẫu)`;
    const [c] = await rows<{ id: string }>(
      tx,
      sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, room_id, start_date, max_students, status)
          values (${A.id}, ${branchId}, ${starters.id}, ${`KT378-${Date.now().toString(36)}-${seq}`.slice(0, 30)}, ${name}, ${T1.id}, ${r.id}, ${d(10)}, 10, 'open')
          returning id::text`,
    );
    made.push({ id: c.id, name, room: r.id, roomName });
  }
  const [from, to] = made;
  seq += 1;
  const studentName = `Học Viên Chuyển Lớp ${seq} (Mẫu)`;
  const [s] = await rows<{ id: string }>(
    tx,
    sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${A.id}, ${branchId}, ${`KT378-${Date.now().toString(36)}-${seq}`}, ${studentName}) returning id::text`,
  );
  const [e] = await rows<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased)
        values (${A.id}, ${branchId}, ${s.id}, ${starters.id}, ${d(-30)}, 24) returning id::text`,
  );
  const [p] = await rows<{ id: string }>(
    tx,
    sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
        values (${A.id}, ${branchId}, ${from.id}, ${e.id}, ${s.id}, ${d(10)}) returning id::text`,
  );
  const toSessions: string[] = [];
  for (const [i, day] of [d(21), d(25), d(29)].entries()) {
    const [x] = await rows<{ id: string }>(
      tx,
      sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id)
          values (${A.id}, ${branchId}, ${to.id}, ${i + 1}, (${day}::date + time '11:00') at time zone 'UTC',
                  (${day}::date + time '12:30') at time zone 'UTC', ${to.room}) returning id::text`,
    );
    toSessions.push(x.id);
  }
  return { from: from.id, to: to.id, fromName: from.name, toName: to.name, roomName: to.roomName, student: s.id, studentName, enrolment: e.id, oldPlace: p.id, toSessions };
}
/** The move as moveStudentToClass writes it: the old place leaves the day before MOVE, the new one names it. Returns the new place. */
async function move(tx: Tx, w: World, branchId: string): Promise<string> {
  await tx.execute(sql`update class_enrolment set left_on = ${addDays(MOVE, -1)} where id = ${w.oldPlace}`);
  const [n] = await rows<{ id: string }>(
    tx,
    sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, moved_from_id)
        values (${A.id}, ${branchId}, ${w.to}, ${w.enrolment}, ${w.student}, ${MOVE}, ${w.oldPlace}) returning id::text`,
  );
  return n.id;
}
const file = (branchId: string, studentId: string, placeId: string, requestedBy: string | null, relatedType = "class_enrolment") =>
  sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, related_type, related_id, requested_by)
      values (${A.id}, ${branchId}, 'class_change', 'student', ${studentId}, ${relatedType}, ${placeId}, ${requestedBy})
      on conflict do nothing`;
type V = {
  related_ok: boolean;
  cancelled: boolean | null;
  student_name: string | null;
  class_name: string | null;
  previous_class_name: string | null;
  branch_name: string | null;
  session_starts_at: string | null;
  room_name: string | null;
  change_kind: string | null;
  portal_account_id: string | null;
};
const valuesOf = (tx: Tx, messageId: string) => one<V>(tx, sql`select * from app_message_render_values(${messageId}::uuid)`);
const startOf = async (tx: Tx, sessionId: string) =>
  new Date((await one<{ s: string }>(tx, sql`select starts_at::text as s from class_session where id = ${sessionId}`)).s).toISOString();

describe("class_change: who files it (#378, #144 AC3)", () => {
  it("owner, branch manager and sales of the place's branch file it; teacher, accountant, HR and another branch cannot; one per move", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const w1 = await world(tx, B1);
      const p1 = await move(tx, w1, B1);
      const w2 = await world(tx, B2);
      const p2 = await move(tx, w2, B2);
      const out: Record<string, string> = {};
      // Branch 2: sales (branch 2) files it; teacher, accountant and HR (both branches) cannot; the branch manager is at branch 1 only.
      for (const role of ["teacher", "accountant", "hr", "sales"] as const) {
        await as(tx, ctx(role));
        out[role] = await attempt(tx, file(B2, w2.student, p2, user(role).id));
      }
      await as(tx, ctx("branch_manager"));
      out.managerOtherBranch = await attempt(tx, file(B2, w2.student, p2, user("branch_manager").id));
      out.manager = await attempt(tx, file(B1, w1.student, p1, user("branch_manager").id));
      // The old place is not a move: refused. A class_change about a session: the pair CHECK.
      out.notAMove = await attempt(tx, file(B1, w1.student, w1.oldPlace, user("branch_manager").id));
      out.otherStudent = await attempt(tx, file(B1, w2.student, p1, user("branch_manager").id));
      await as(tx, ctx("owner"));
      out.pair = await attempt(tx, file(B1, w1.student, w1.toSessions[0], user("owner").id, "class_session"));
      out.ownerAgain = await attempt(tx, file(B1, w1.student, p1, user("owner").id));
      const n = await one<{ n: number }>(tx, sql`select count(*)::int as n from message where message_type = 'class_change' and related_id in (${p1}::uuid, ${p2}::uuid)`);
      return { out, n: n.n };
    });
    expect(r.out.sales).toBe("ok");
    expect(r.out.manager).toBe("ok");
    for (const k of ["teacher", "accountant", "hr", "managerOtherBranch", "notAMove", "otherStudent"]) expect(r.out[k], k).toBe("42501");
    expect(r.out.pair).toBe("message_type_related_check");
    expect(r.out.ownerAgain).toBe("ok"); // same idempotency key: nothing new
    expect(r.n).toBe(2);
  });

  it("the queue's rules know the type (automatic, on, unless the center saved a message setting)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) =>
      one<{ message_type: string; sending_mode: string; enabled: boolean }>(tx, sql`select message_type, sending_mode, enabled from app_message_rules('class_change')`),
    );
    expect(r).toEqual({ message_type: "class_change", sending_mode: "automatic", enabled: true });
  });

  it("app_class_change_first_session under the caller's row security: the mover sees the first session; another branch, an old place or no tenant see none", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const w = await world(tx, B2);
      const place = await move(tx, w, B2);
      const first = (c: RequestContext, id: string) =>
        as(tx, c).then(() => rows<{ class_session_id: string }>(tx, sql`select class_session_id::text from app_class_change_first_session(${id}::uuid, now())`));
      return {
        w,
        sales: await first(ctx("sales"), place),
        managerOtherBranch: await first(ctx("branch_manager"), place),
        notAMove: await first(ctx("owner"), w.oldPlace),
        teacher: await first(ctx("teacher"), place),
      };
    });
    expect(r.sales.map((x) => x.class_session_id)).toEqual([r.w.toSessions[0]]);
    expect(r.managerOtherBranch).toEqual([]);
    expect(r.notAMove).toEqual([]);
    expect(r.teacher).toEqual([]); // a teacher reads only their own sessions' rosters, never class_enrolment
  });
});

describe("class_change: what the worker renders and when it is no longer due", () => {
  it("old and new class, first session to come and its room, branch; a cancelled first session is skipped; none left is obsolete", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const w = await world(tx, B1);
      const place = await move(tx, w, B1);
      await as(tx, ctx("branch_manager"));
      await tx.execute(file(B1, w.student, place, user("branch_manager").id));
      await as(tx, SYSTEM);
      const [{ id: m }] = await rows<{ id: string }>(tx, sql`select id::text from message where message_type = 'class_change' and related_id = ${place}`);
      const first = await valuesOf(tx, m);
      await as(tx, ctx("owner"));
      await tx.execute(sql`update class_session set status = 'cancelled' where id = ${w.toSessions[0]}`);
      await as(tx, SYSTEM);
      const second = await valuesOf(tx, m);
      await as(tx, ctx("owner"));
      await tx.execute(sql`update class_session set status = 'cancelled' where id in (${w.toSessions[1]}::uuid, ${w.toSessions[2]}::uuid)`);
      await as(tx, SYSTEM);
      const none = await valuesOf(tx, m);
      // Another role than the worker reads nothing.
      await as(tx, ctx("owner"));
      const staff = await attempt(tx, sql`select * from app_message_render_values(${m}::uuid)`);
      return { w, first, second, none, staff, s0: await startOf(tx, w.toSessions[0]), s1: await startOf(tx, w.toSessions[1]) };
    });
    expect(r.first).toMatchObject({
      related_ok: true,
      cancelled: false,
      student_name: r.w.studentName,
      class_name: r.w.toName,
      previous_class_name: r.w.fromName,
      branch_name: A.branches.find((b) => b.id === B1)!.name,
      room_name: r.w.roomName,
      change_kind: null,
      portal_account_id: null,
    });
    expect(new Date(r.first.session_starts_at!).toISOString()).toBe(r.s0);
    expect(r.second.cancelled).toBe(false);
    expect(new Date(r.second.session_starts_at!).toISOString()).toBe(r.s1);
    expect(r.none.related_ok).toBe(true);
    expect(r.none.cancelled).toBe(true);
    expect(r.none.session_starts_at).toBeNull();
    expect(r.staff).toBe("42501");
  });

  it("no longer holds for another student, a place that is not a move or a made-up id (related_ok false, no values)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const w = await world(tx, B1);
      const place = await move(tx, w, B1);
      const other = await world(tx, B1);
      // The system actor's inserts are not checked against the related record (only the recipient's
      // branch, message_insert): the worker's read is.
      await as(tx, SYSTEM);
      const out: Record<string, V> = {};
      for (const [k, branch, student, related] of [
        ["otherStudent", B1, other.student, place],
        ["notAMove", B1, w.student, w.oldPlace],
        ["madeUp", B1, w.student, crypto.randomUUID()],
      ] as const) {
        const [{ id }] = await rows<{ id: string }>(
          tx,
          sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, related_type, related_id)
              values (${A.id}, ${branch}, 'class_change', 'student', ${student}, 'class_enrolment', ${related}) returning id::text`,
        );
        out[k] = await valuesOf(tx, id);
      }
      return out;
    });
    for (const [k, v] of Object.entries(r)) {
      expect(v.related_ok, k).toBe(false);
      expect([v.class_name, v.previous_class_name, v.session_starts_at, v.room_name, v.student_name], k).toEqual([null, null, null, null, null]);
    }
  });

  it("moved again before sending: obsolete; the place deleted (move undone): no longer holds", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const w = await world(tx, B1);
      const place = await move(tx, w, B1);
      await tx.execute(file(B1, w.student, place, user("owner").id));
      const [{ id: m }] = await rows<{ id: string }>(tx, sql`select id::text from message where message_type = 'class_change' and related_id = ${place}`);
      // A second move out of the new place into a third class (back to the old one is not allowed: one place per class and enrolment).
      const w3 = await world(tx, B1);
      const again = addDays(MOVE, 5);
      await tx.execute(sql`update class_enrolment set left_on = ${addDays(again, -1)} where id = ${place}`);
      const [p3] = await rows<{ id: string }>(
        tx,
        sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, moved_from_id)
            values (${A.id}, ${B1}, ${w3.to}, ${w.enrolment}, ${w.student}, ${again}, ${place}) returning id::text`,
      );
      await as(tx, SYSTEM);
      const movedAgain = await valuesOf(tx, m);
      await as(tx, ctx("owner"));
      await tx.execute(sql`delete from class_enrolment where id = ${p3.id}`);
      await tx.execute(sql`delete from class_enrolment where id = ${place}`);
      await as(tx, SYSTEM);
      const deleted = await valuesOf(tx, m);
      return { movedAgain, deleted };
    });
    expect(r.movedAgain).toMatchObject({ related_ok: true, cancelled: true });
    expect(r.deleted.related_ok).toBe(false);
  });
});

describe("rollback of 0135 (drizzle/down/0135_class_change_message.sql)", () => {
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
  type State = { typeCheck: boolean; relatedCheck: boolean; pairCheck: boolean; settingCheck: boolean; helper: boolean; previousColumn: boolean; salesAllowed: boolean };
  const state = async (tx: postgres.TransactionSql): Promise<State> =>
    (
      await tx<State[]>`
        select (select pg_get_constraintdef(oid) like '%class_change%' from pg_constraint where conname = 'message_message_type_check') as "typeCheck",
               (select pg_get_constraintdef(oid) like '%class_enrolment%' from pg_constraint where conname = 'message_related_type_check') as "relatedCheck",
               (select pg_get_constraintdef(oid) like '%class_change:class_enrolment%' from pg_constraint where conname = 'message_type_related_check') as "pairCheck",
               (select pg_get_constraintdef(oid) like '%class_change%' from pg_constraint where conname = 'message_setting_message_type_check') as "settingCheck",
               exists (select 1 from pg_proc where proname = 'app_class_change_first_session') as "helper",
               (select pg_get_function_result(oid) like '%previous_class_name%' from pg_proc where proname = 'app_message_render_values') as "previousColumn",
               (select prosrc like '%''class_change''%' from pg_proc where proname = 'app_message_type_allowed') as "salesAllowed"`
    )[0];
  const UP: State = { typeCheck: true, relatedCheck: true, pairCheck: true, settingCheck: true, helper: true, previousColumn: true, salesAllowed: true };
  const DOWN: State = { typeCheck: false, relatedCheck: false, pairCheck: false, settingCheck: false, helper: false, previousColumn: false, salesAllowed: false };

  it("refuses while a class_change message exists", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await tx`alter table message no force row level security`;
      // related_id has no foreign key: any id fits the CHECKs.
      const place = A.records.schedule.classEnrolments[0];
      await tx`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, related_type, related_id)
               values (${A.id}, ${place.branchId}, 'class_change', 'student', ${place.studentId}, 'class_enrolment', ${crypto.randomUUID()})`;
      await tx`alter table message force row level security`;
      await tx.unsafe(ROLLBACK_0136); // 0136 (#119) is newer: rolled back first, as db:rollback would
      await tx.unsafe(DOWN_0135);
      return "ran";
    });
    expect((err as Error).message).toMatch(/class_change messages, templates or settings exist/);
  });

  it("restores 0133's state, deletes the built-in templates, and the up file re-applies it", async () => {
    const out = await ownerRolledBack(async (tx) => {
      const before = await state(tx);
      await tx.unsafe(ROLLBACK_0136); // 0136 (#119) is newer: rolled back first, as db:rollback would
      await tx.unsafe(CLEAR_0135);
      await tx.unsafe(DOWN_0135);
      const down = await state(tx);
      const templates = (await tx<{ n: number }[]>`select count(*)::int as n from message_template_default where message_type = 'class_change'`)[0].n;
      await tx.unsafe(UP_0135);
      await tx.unsafe(REAPPLY_0136);
      return { before, down, templates, up: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.before).toEqual(UP);
    expect(out.down).toEqual(DOWN);
    expect(out.templates).toBe(0);
    expect(out.up).toEqual(UP);
  });

  it("is chained newest first: ROLLBACK_0133 runs ROLLBACK_0135 first and REAPPLY_0133 re-applies it last", async () => {
    // 0136 (#119, idx 105) is newer and replaces 0135's app_message_render_values: ROLLBACK_0135
    // runs ROLLBACK_0136 first and REAPPLY_0135 re-applies it last; older chains reach 0136 once.
    expect(ROLLBACK_0135).toBe(`${ROLLBACK_0136}\n${CLEAR_0135}\n${DOWN_0135}`);
    expect(REAPPLY_0135).toBe(`${UP_0135}\n${REAPPLY_0136}`);
    expect(ROLLBACK_0133.split(DOWN_0136).length).toBe(2);
    expect(REAPPLY_0133.split(UP_0136).length).toBe(2);
    // 0137 (#450, idx 106) is newer still: reached once, through 0136.
    expect(ROLLBACK_0133.split(DOWN_0137).length).toBe(2);
    expect(REAPPLY_0133.split(UP_0137).length).toBe(2);
    expect(ROLLBACK_0133).toBe(`${ROLLBACK_0135}\n${CLEAR_0133}\n${DOWN_0133}`);
    expect(REAPPLY_0133).toBe(`${UP_0133}\n${REAPPLY_0135}`);
    const out = await ownerRolledBack(async (tx) => {
      await tx.unsafe(ROLLBACK_0133);
      const at0132 = await state(tx);
      await tx.unsafe(REAPPLY_0133);
      return { at0132, up: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.at0132).toEqual(DOWN);
    expect(out.up).toEqual(UP);
  });
});
