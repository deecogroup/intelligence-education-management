// Trial lessons (issue #154, drizzle/0094_trial_booking.sql; architecture.md §4 "Migrated: trial
// lessons (#154)"). Runs as the APP role (iem_app) against the seed (scripts/db/seed-data.mts:
// tenant A, the branch manager works at branch 1, sales at branch 2, accountant, HR and the teacher
// at both; the teacher login is teacher 1, who teaches TN1-A at branch 1 and TN1-B at branch 2).
// Every case rolls back. Covers: who places and removes a trial place (owner, branch manager,
// sales of the branch; HR, accountant, teacher refused), a teacher sees a trial place on the
// session roster with its tag but not on the class roster, app_trial_sync_done (who, present or
// late moves trial -> trial_done once with its history row, absent and other stages move nothing,
// a cancelled session, the flag gives the app role nothing), the trial_confirmation message (who
// files it, what the worker renders, when it no longer holds or is obsolete), the two audit
// actions, and the rollback of 0094 with its chain.
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { writeAudit } from "@/lib/audit";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { dropAuditRowsOutside } from "./audit-rollback";
import { CLEAR_0092, DOWN_0092, REAPPLY_0092, ROLLBACK_0092, UP_0092 } from "./rollback-0092";
import { CLEAR_0093, DOWN_0093, REAPPLY_0093, ROLLBACK_0093, UP_0093 } from "./rollback-0093";
import { CLEAR_0094, DOWN_0094, REAPPLY_0094, ROLLBACK_0094, UP_0094 } from "./rollback-0094";
import { DOWN_0096, REAPPLY_0096, ROLLBACK_0096 } from "./rollback-0096";
import { DOWN_0173, REAPPLY_0173, ROLLBACK_0173, UP_0173 } from "./rollback-0173";
import { REAPPLY_0174, ROLLBACK_0174 } from "./rollback-0174";
import { SEED_TAUGHT_BEFORE } from "../../scripts/db/seed-data.mts";
import { moveSessionToNow, scheduledSessionAhead } from "./session-time";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const sc = A.records.schedule;
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, branchIds?: string[]): RequestContext => ({
  actorType: "user",
  tenantId: A.id,
  userId: user(role).id,
  role,
  branchIds: branchIds ?? (role === "owner" ? A.branches.map((b) => b.id) : user(role).branchIds),
});
const SYSTEM: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] };
const C1 = sc.classes.find((c) => c.code === "TN1-A")!; // branch 1, teacher 1 (the teacher login)
const C2 = sc.classes.find((c) => c.code === "TN1-B")!; // branch 2, teacher 1
const LEAD1 = A.records.students.find((s) => s.status === "lead" && s.branchId === B1)!;
const LEAD2 = A.records.students.find((s) => s.status === "lead" && s.branchId === B2)!;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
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
const failed = (f: "ok" | Failure): string => (f === "ok" ? "ok" : (f.constraint ?? f.code ?? "error"));

type Session = { id: string; day: string; starts_at: Date };
/**
 * A session of the class that is not cancelled, taught by teacher 1 (no substitute), 5 days ago: the
 * teacher's default window (one day after the session) is closed, wideWindow opens it. The database
 * compares the session with the real clock (app_attendance_window), so the seeded session is moved
 * to now() - 5 days inside the test transaction (room cleared: no time-of-day clash), which keeps the
 * test independent of the seed date. Call it as the owner.
 */
async function recentSession(tx: Tx, classId: string): Promise<Session> {
  const picked = await one<{ id: string }>(
    tx,
    sql`select s.id::text from class_session s
         where s.class_id = ${classId} and s.status <> 'cancelled' and s.substitute_teacher_id is null
           and s.starts_at < ${SEED_TAUGHT_BEFORE}::timestamptz - interval '3 days' and s.starts_at > ${SEED_TAUGHT_BEFORE}::timestamptz - interval '30 days'
         order by s.starts_at desc limit 1`,
  );
  if (!picked) return picked;
  await moveSessionToNow(tx, picked.id, "-5 days");
  return one<Session>(
    tx,
    sql`select s.id::text, ((s.starts_at at time zone t.time_zone)::date)::text as day, s.starts_at
          from class_session s join tenant t on t.id = s.tenant_id where s.id = ${picked.id}`,
  );
}
/**
 * A later session of the class (a trial booked ahead): a seeded scheduled session moved to now() + `ahead`
 * inside the test transaction (room cleared), so it exists whatever the date. Call it as the owner; give two
 * sessions of teacher 1 different `ahead` values.
 */
async function futureSession(tx: Tx, classId: string, ahead = "2 days"): Promise<Session> {
  const id = await scheduledSessionAhead(tx, classId, ahead);
  return one<Session>(
    tx,
    sql`select s.id::text, ((s.starts_at at time zone t.time_zone)::date)::text as day, s.starts_at
          from class_session s join tenant t on t.id = s.tenant_id where s.id = ${id}`,
  );
}
const trialPlace = (branchId: string, classId: string, studentId: string, day: string) =>
  sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on, tag)
      values (${A.id}, ${branchId}, ${classId}, null, ${studentId}, ${day}, ${day}, 'trial') returning id::text`;
const markTrial = (placeId: string, s: Session, classId: string, studentId: string, status: string) =>
  sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status)
      values (${A.id}, ${B1}, ${s.id}, ${classId}, ${placeId}, ${studentId}, ${status})`;
const stageOf = async (tx: Tx, studentId: string) => (await one<{ stage: string }>(tx, sql`select stage from lead where student_id = ${studentId}`))?.stage;
/** Puts the lead in `stage` as the owner (app_lead_move), unless it is there already. */
async function leadTo(tx: Tx, studentId: string, stage: string) {
  if ((await stageOf(tx, studentId)) !== stage) await tx.execute(sql`select app_lead_move(${studentId}::uuid, ${stage}, null, null)`);
}
const syncDone = (tx: Tx, sessionId: string) =>
  rows<{ student_id: string; branch_id: string; class_enrolment_id: string; event_id: string }>(
    tx,
    sql`select student_id::text, branch_id::text, class_enrolment_id::text, event_id::text from app_trial_sync_done(${sessionId}::uuid)`,
  );
/** The teacher's attendance window reaches back far enough for the recent session. */
const wideWindow = (tx: Tx) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'attendance.teacher_edit_days_after', '31'::jsonb)
                 on conflict (tenant_id, key) do update set value = excluded.value`);

// ===== Places ======================================================================================

describe("trial places: owner, branch managers and sales of the branch (#154 AC1, AC5)", () => {
  it("planners place and remove a trial; HR, accountants and teachers cannot; sales not at another branch", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const s1 = await futureSession(tx, C1.id);
      const s2 = await futureSession(tx, C2.id, "3 days");
      const out: Record<string, string> = {};
      for (const [name, c, branch, cls, lead, s] of [
        ["owner", ctx("owner"), B1, C1.id, LEAD1.id, s1],
        ["branch_manager", ctx("branch_manager"), B1, C1.id, LEAD1.id, s1],
        ["sales", ctx("sales"), B2, C2.id, LEAD2.id, s2],
        ["salesOtherBranch", ctx("sales"), B1, C1.id, LEAD1.id, s1],
        ["hr", ctx("hr"), B1, C1.id, LEAD1.id, s1],
        ["accountant", ctx("accountant"), B1, C1.id, LEAD1.id, s1],
        ["teacher", ctx("teacher"), B1, C1.id, LEAD1.id, s1],
      ] as const) {
        await as(tx, c);
        const inserted = await attempt(tx, trialPlace(branch, cls, lead, s.day));
        let removed: "ok" | Failure | null = null;
        if (inserted === "ok") {
          removed = await attempt(tx, sql`delete from class_enrolment where tag = 'trial' and student_id = ${lead} and class_id = ${cls}`);
        }
        out[name] = `${failed(inserted)}/${removed === null ? "-" : failed(removed)}`;
      }
      return out;
    });
    expect(r.owner).toBe("ok/ok");
    expect(r.branch_manager).toBe("ok/ok");
    expect(r.sales).toBe("ok/ok");
    for (const k of ["salesOtherBranch", "hr", "accountant", "teacher"]) expect(r[k], k).toBe("42501/-");
  });

  it("a trial place with attendance cannot be removed (cancel only before the lesson is marked)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const s = await recentSession(tx, C1.id);
      const [place] = await rows<{ id: string }>(tx, trialPlace(B1, C1.id, LEAD1.id, s.day));
      await tx.execute(markTrial(place.id, s, C1.id, LEAD1.id, "present"));
      return attempt(tx, sql`delete from class_enrolment where id = ${place.id}`);
    });
    expect(r !== "ok" && r.code).toBe("23503");
  });

  it("a teacher sees the trial on the session's roster with its tag, never on the class roster; office roles see both", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const s = await futureSession(tx, C1.id);
      await rows(tx, trialPlace(B1, C1.id, LEAD1.id, s.day));
      const classRoster = sql`select student_id::text, tag from app_class_roster(${C1.id}::uuid, ${s.day}::date)`;
      const sessionRoster = sql`select student_id::text, tag from app_session_roster(${s.id}::uuid)`;
      const ownerClass = await rows<{ student_id: string; tag: string }>(tx, classRoster);
      await as(tx, ctx("sales", [B1]));
      const salesClass = await rows<{ student_id: string; tag: string }>(tx, classRoster);
      await as(tx, ctx("teacher"));
      const teacherClass = await rows<{ student_id: string; tag: string }>(tx, classRoster);
      const teacherSession = await rows<{ student_id: string; tag: string }>(tx, sessionRoster);
      return { ownerClass, salesClass, teacherClass, teacherSession };
    });
    const trialOf = (xs: { student_id: string; tag: string }[]) => xs.filter((x) => x.student_id === LEAD1.id).map((x) => x.tag);
    expect(trialOf(r.ownerClass)).toEqual(["trial"]);
    expect(trialOf(r.salesClass)).toEqual(["trial"]);
    expect(r.teacherClass.length).toBeGreaterThan(0); // the regular students
    expect(trialOf(r.teacherClass)).toEqual([]);
    expect(trialOf(r.teacherSession)).toEqual(["trial"]);
  });
});

// ===== Trial done ==================================================================================

describe("app_trial_sync_done: attendance moves the lead to trial done (#154 AC4)", () => {
  /** A trial place of LEAD1 on a recent TN1-A session, marked `status` by the owner, the lead in `stage`. */
  async function fixture(tx: Tx, status: string, stage = "trial") {
    await wideWindow(tx);
    const s = await recentSession(tx, C1.id);
    const [place] = await rows<{ id: string }>(tx, trialPlace(B1, C1.id, LEAD1.id, s.day));
    await tx.execute(markTrial(place.id, s, C1.id, LEAD1.id, status));
    await leadTo(tx, LEAD1.id, stage);
    return { s, place };
  }

  it("the session's teacher saving present moves trial -> trial done once, with a history row by the teacher", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const { s, place } = await fixture(tx, "present");
      const versionBefore = (await one<{ version: number }>(tx, sql`select version from lead where student_id = ${LEAD1.id}`)).version;
      await as(tx, ctx("teacher"));
      const moved = await syncDone(tx, s.id);
      const again = await syncDone(tx, s.id);
      const flagAfter = (await one<{ v: string | null }>(tx, sql`select current_setting('app.trial_done_writer', true) as v`)).v;
      await as(tx, ctx("owner"));
      const lead = await one<{ stage: string; version: number }>(tx, sql`select stage, version from lead where student_id = ${LEAD1.id}`);
      const event = await one<{ kind: string; from_stage: string; to_stage: string; by_user_id: string; note: string | null }>(
        tx,
        sql`select kind, from_stage, to_stage, by_user_id::text, note from lead_stage_event where id = ${moved[0]?.event_id}`,
      );
      return { moved, again, flagAfter, lead, versionBefore, event, place: place.id };
    });
    expect(r.moved).toHaveLength(1);
    expect(r.moved[0]).toMatchObject({ student_id: LEAD1.id, branch_id: B1, class_enrolment_id: r.place });
    expect(r.again).toEqual([]);
    expect(r.flagAfter ?? "").toBe("");
    expect(r.lead.stage).toBe("trial_done");
    expect(r.lead.version).toBe(r.versionBefore + 1);
    expect(r.event).toEqual({ kind: "stage", from_stage: "trial", to_stage: "trial_done", by_user_id: user("teacher").id, note: null });
  });

  it("late counts as done; absent and excused do not; a lead in another stage never moves", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const out: Record<string, string> = {};
      for (const [status, stage] of [
        ["late", "trial"],
        ["absent", "trial"],
        ["excused", "trial"],
        ["present", "enquiry"],
        ["present", "trial_done"],
        ["present", "lost"],
      ] as const) {
        await tx.execute(sql`savepoint c`);
        await as(tx, ctx("owner"));
        const { s } = await fixture(tx, status, stage === "lost" ? "trial" : stage);
        if (stage === "lost") await tx.execute(sql`select app_lead_move(${LEAD1.id}::uuid, 'lost', 'price', null)`);
        await as(tx, ctx("branch_manager"));
        const moved = await syncDone(tx, s.id);
        out[`${status}/${stage}`] = `${moved.length}:${await stageOf(tx, LEAD1.id)}`;
        await tx.execute(sql`rollback to savepoint c`);
      }
      return out;
    });
    expect(r).toEqual({
      "late/trial": "1:trial_done",
      "absent/trial": "0:trial",
      "excused/trial": "0:trial",
      "present/enquiry": "0:enquiry",
      "present/trial_done": "0:trial_done",
      "present/lost": "0:lost",
    });
  });

  it("only the attendance writers of the session: sales, accountant, HR, the system, another branch and a teacher outside the window are refused", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const { s } = await fixture(tx, "present");
      const s2 = await recentSession(tx, C2.id);
      const out: Record<string, string> = {};
      const call = (id: string) => attempt(tx, sql`select * from app_trial_sync_done(${id}::uuid)`);
      for (const [name, c] of [
        ["sales", ctx("sales", [B1, B2])],
        ["accountant", ctx("accountant")],
        ["hr", ctx("hr")],
        ["system", SYSTEM],
        ["bmOtherBranch", ctx("branch_manager", [B2])],
        ["owner", ctx("owner")],
      ] as const) {
        await as(tx, c);
        out[name] = failed(await call(s.id));
      }
      // The teacher outside the window: the setting back to one day after the session.
      await as(tx, ctx("owner"));
      await tx.execute(sql`delete from tenant_setting where tenant_id = ${A.id} and key = 'attendance.teacher_edit_days_after'`);
      await as(tx, ctx("teacher"));
      out.teacherClosed = failed(await call(s.id));
      out.unknownSession = failed(await call(crypto.randomUUID()));
      out.otherClassTeacherClosed = s2 ? failed(await call(s2.id)) : "trial_done_role";
      return out;
    });
    for (const k of ["sales", "accountant", "hr", "system", "bmOtherBranch", "teacherClosed", "unknownSession", "otherClassTeacherClosed"]) {
      expect(r[k], k).toBe("trial_done_role");
    }
    expect(r.owner).toBe("ok");
  });

  it("a cancelled session moves nothing", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const { s } = await fixture(tx, "present");
      await tx.execute(sql`update class_session set status = 'cancelled' where id = ${s.id}`);
      const moved = await syncDone(tx, s.id);
      return { moved, stage: await stageOf(tx, LEAD1.id) };
    });
    expect(r).toEqual({ moved: [], stage: "trial" });
  });

  it("the writer flag gives the app role nothing: a teacher who sets it reads no lead and moves none", async () => {
    const r = await inRollback(ctx("teacher"), async (tx) => {
      await tx.execute(sql`select set_config('app.trial_done_writer', 'on', true)`);
      return {
        leads: (await one<{ n: number }>(tx, sql`select count(*)::int as n from lead`)).n,
        history: (await one<{ n: number }>(tx, sql`select count(*)::int as n from lead_stage_event`)).n,
        move: failed(await attempt(tx, sql`select app_lead_move(${LEAD1.id}::uuid, 'trial_done', null, null)`)),
        updated: (await rows(tx, sql`update lead set next_follow_up_date = null where student_id = ${LEAD1.id} returning 1`)).length,
      };
    });
    expect(r.leads).toBe(0);
    expect(r.history).toBe(0);
    expect(r.move).toBe("42501");
    expect(r.updated).toBe(0);
  });

  it("the lead policies keep their app-role rules: the accountant reads leads but writes none", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => ({
      reads: (await one<{ n: number }>(tx, sql`select count(*)::int as n from lead`)).n,
      history: (await one<{ n: number }>(tx, sql`select count(*)::int as n from lead_stage_event`)).n,
      updated: (await rows(tx, sql`update lead set next_follow_up_date = null where student_id = ${LEAD1.id} returning 1`)).length,
    }));
    expect(r.reads).toBeGreaterThan(0);
    expect(r.history).toBeGreaterThan(0);
    expect(r.updated).toBe(0);
  });
});

// ===== Confirmation message ========================================================================

describe("trial_confirmation (#154 AC3)", () => {
  const enqueue = (studentId: string, branchId: string, sessionId: string, requestedBy: string) =>
    sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, related_type, related_id, requested_by)
        values (${A.id}, ${branchId}, 'trial_confirmation', 'student', ${studentId}, 'class_session', ${sessionId}, ${requestedBy})
        on conflict do nothing`;

  it("sales, branch managers and the owner file it for a lead with a trial place in that session; teachers, accountants and HR cannot", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const s = await futureSession(tx, C2.id);
      const out: Record<string, string> = {};
      out.withoutPlace = failed(await attempt(tx, enqueue(LEAD2.id, B2, s.id, user("owner").id)));
      await rows(tx, trialPlace(B2, C2.id, LEAD2.id, s.day));
      for (const role of ["sales", "owner", "teacher", "accountant", "hr"] as const) {
        await as(tx, ctx(role, role === "owner" ? undefined : [B2]));
        out[role] = failed(await attempt(tx, enqueue(LEAD2.id, B2, s.id, user(role).id)));
      }
      await as(tx, ctx("branch_manager", [B2]));
      out.branch_manager = failed(await attempt(tx, enqueue(LEAD2.id, B2, s.id, user("branch_manager").id)));
      await as(tx, ctx("owner"));
      out.count = String((await one<{ n: number }>(tx, sql`select count(*)::int as n from message where message_type = 'trial_confirmation'`)).n);
      return out;
    });
    expect(r.withoutPlace).toBe("42501");
    expect(r.sales).toBe("ok");
    expect(r.owner).toBe("ok"); // same idempotency key: nothing new
    expect(r.branch_manager).toBe("ok");
    for (const role of ["teacher", "accountant", "hr"]) expect(r[role], role).toBe("42501");
    expect(r.count).toBe("1");
  });

  it("staff may name only the student's own trial place of that session as the occasion (0174)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const s = await futureSession(tx, C2.id);
      const [place] = await rows<{ id: string }>(tx, trialPlace(B2, C2.id, LEAD2.id, s.day));
      const [other] = await rows<{ id: string }>(
        tx,
        sql`select id::text from class_enrolment where tenant_id = ${A.id} and class_id = ${C2.id} and tag = 'regular' limit 1`,
      );
      const hex = (id: string) => id.replaceAll("-", "");
      const file = (occasion: string, type = "trial_confirmation") =>
        sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, related_type, related_id, requested_by, occasion)
            values (${A.id}, ${B2}, ${type}, 'student', ${LEAD2.id}, 'class_session', ${s.id}, ${user("sales").id}, ${occasion})`;
      await as(tx, ctx("sales", [B2]));
      return {
        free: failed(await attempt(tx, file("d7"))),
        unknown: failed(await attempt(tx, file("0".repeat(32)))),
        regular: failed(await attempt(tx, file(hex(other.id)))),
        otherType: failed(await attempt(tx, file(hex(place.id), "makeup_confirmation"))),
        own: failed(await attempt(tx, file(hex(place.id)))),
        repeat: failed(await attempt(tx, file(hex(place.id)))),
      };
    });
    expect(r).toEqual({ free: "42501", unknown: "42501", regular: "42501", otherType: "42501", own: "ok", repeat: "message_idempotency_key" });
  });

  it("0174 rolls back to one confirmation per session and re-applies; 0173's chain runs it first", async () => {
    expect(ROLLBACK_0173).toBe(`${ROLLBACK_0174}\n${DOWN_0173}`);
    expect(REAPPLY_0173).toBe(`${UP_0173}\n${REAPPLY_0174}`);
    const sqlOwner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1 });
    type State = { check: string; helper: boolean; render: string };
    const seen: State[] = [];
    try {
      await sqlOwner.begin(async (tx) => {
        const read = async () => {
          const [s] = await tx<State[]>`
            select (select pg_get_expr(polwithcheck, polrelid) from pg_policy where polname = 'message_insert') as "check",
                   exists (select 1 from pg_proc where proname = 'app_message_trial_booking') as helper,
                   (select prosrc from pg_proc where proname = 'app_message_render_values') as render`;
          seen.push(s);
        };
        await read();
        await tx.unsafe(ROLLBACK_0174);
        await read();
        await tx.unsafe(REAPPLY_0174);
        await read();
        throw new Error("rollback");
      }).catch((e: Error) => {
        if (e.message !== "rollback") throw e;
      });
    } finally {
      await sqlOwner.end();
    }
    expect(seen[0].helper).toBe(true);
    expect(seen[1].helper).toBe(false);
    expect(seen[1].check).not.toContain("trial_confirmation");
    expect(seen[1].render).not.toContain("0174");
    expect(seen[2]).toEqual(seen[0]);
  });

  it("the worker renders the student, class, branch and start; a removed place fails it; a cancelled or past session is obsolete", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const s = await futureSession(tx, C2.id);
      const [place] = await rows<{ id: string }>(tx, trialPlace(B2, C2.id, LEAD2.id, s.day));
      await as(tx, ctx("sales", [B2]));
      await tx.execute(enqueue(LEAD2.id, B2, s.id, user("sales").id));
      await as(tx, SYSTEM);
      const [m] = await rows<{ id: string }>(tx, sql`select id::text from message where message_type = 'trial_confirmation' and student_id = ${LEAD2.id}`);
      type V = { related_ok: boolean; student_name: string | null; class_name: string | null; branch_name: string | null; session_starts_at: Date | null; portal_account_id: string | null; cancelled: boolean | null };
      const values = () => one<V>(tx, sql`select * from app_message_render_values(${m.id}::uuid)`);
      const ok = await values();
      await as(tx, ctx("owner"));
      await tx.execute(sql`delete from class_enrolment where id = ${place.id}`);
      await as(tx, SYSTEM);
      const gone = await values();
      await as(tx, ctx("owner"));
      // Cancel first, then put the place back: cancelling releases an unmarked trial place of that day (0168) unless the
      // class has another session the same local day, which only happens on some weekdays of the run.
      await tx.execute(sql`update class_session set status = 'cancelled' where id = ${s.id}`);
      await rows(tx, trialPlace(B2, C2.id, LEAD2.id, s.day));
      await as(tx, SYSTEM);
      const cancelled = await values();
      return { ok, cancelled, gone, starts: s.starts_at };
    });
    expect(r.ok.related_ok).toBe(true);
    expect(r.ok.student_name).toBe(LEAD2.fullName);
    expect(r.ok.class_name).toBe(C2.name);
    expect(r.ok.branch_name).toBe(A.branches.find((b) => b.id === B2)!.name);
    expect(new Date(r.ok.session_starts_at!).toISOString()).toBe(new Date(r.starts).toISOString());
    expect(r.ok.portal_account_id).toBeNull();
    expect(r.ok.cancelled).toBe(false);
    expect(r.gone.related_ok).toBe(false);
    expect(r.cancelled.related_ok).toBe(true);
    expect(r.cancelled.cancelled).toBe(true);
  });
});

// ===== Audit =======================================================================================

describe("trial.booked and trial.cancelled", () => {
  it("refuse a name or a session key; trial.cancelled is a general entry at the class's branch with ids, a day and an instant", async () => {
    const r = await inRollback(ctx("sales", [B2]), async (tx) => {
      const placeId = crypto.randomUUID();
      const refused = await writeAudit(tx, {
        action: "trial.booked",
        entityType: "class_enrolment",
        entityId: placeId,
        branchId: B2,
        metadata: {
          classId: C2.id,
          studentId: LEAD2.id,
          trialOn: "2027-01-05",
          startsAt: "2027-01-05T10:00:00.000Z",
          fromStage: "enquiry",
          stageMoved: true,
          confirmation: "no_consent",
          overMaximum: false,
          leadName: "Học viên mẫu",
          classSessionId: crypto.randomUUID(),
        },
      }).then(
        () => null,
        (e: Error) => e.message,
      );
      await writeAudit(tx, {
        action: "trial.cancelled",
        entityType: "class_enrolment",
        entityId: placeId,
        branchId: B2,
        metadata: { classId: C2.id, studentId: LEAD2.id, trialOn: "2027-01-05", startsAt: "2027-01-05T10:00:00.000Z" },
      });
      const stored = await rows<{ action: string; branch: string; data: Record<string, unknown>; category: string | null }>(
        tx,
        sql`select action, branch_id::text as branch, data, app_audit_action_category(action) as category
              from audit_log where entity_id = ${placeId} order by id`,
      );
      return { refused, stored };
    });
    expect(r.refused).toMatch(/classSessionId/);
    expect(r.refused).toMatch(/leadName/);
    expect(r.stored.map((x) => x.action)).toEqual(["trial.cancelled"]);
    expect(r.stored[0].branch).toBe(B2);
    expect(r.stored[0].category).toBeNull();
    expect(r.stored[0].data).toEqual({ classId: C2.id, studentId: LEAD2.id, trialOn: "2027-01-05", startsAt: "2027-01-05T10:00:00.000Z" });
  });

  it("a booking entry with only allowed keys is stored as given", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const placeId = crypto.randomUUID();
      await writeAudit(tx, {
        action: "trial.booked",
        entityType: "class_enrolment",
        entityId: placeId,
        branchId: B1,
        metadata: {
          classId: C1.id,
          studentId: LEAD1.id,
          trialOn: "2027-01-05",
          startsAt: "2027-01-05T10:00:00.000Z",
          fromStage: "placement_test",
          stageMoved: true,
          confirmation: "queued",
          overMaximum: true,
          reasonCode: "manager_decision",
        },
      });
      return one<{ data: Record<string, unknown>; category: string | null }>(
        tx,
        sql`select data, app_audit_action_category(action) as category from audit_log where entity_id = ${placeId}`,
      );
    });
    expect(r.category).toBeNull();
    expect(r.data).toEqual({
      classId: C1.id,
      studentId: LEAD1.id,
      trialOn: "2027-01-05",
      startsAt: "2027-01-05T10:00:00.000Z",
      fromStage: "placement_test",
      stageMoved: true,
      confirmation: "queued",
      overMaximum: true,
      reasonCode: "manager_decision",
    });
  });
});

// ===== Rollback ====================================================================================

describe("rollback of 0094 (drizzle/down/0094_trial_booking.sql)", () => {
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
  type State = { trialAction: boolean; payAction: boolean; clashAction: boolean; trialType: boolean; syncFn: boolean; writerFn: boolean; leadReadRoles: string; ownerTwins: number; classIdx: boolean };
  const state = async (tx: postgres.TransactionSql): Promise<State> =>
    (
      await tx<State[]>`
        select (select pg_get_constraintdef(oid) like '%trial.booked%' from pg_constraint where conname = 'audit_log_action_check') as "trialAction",
               (select pg_get_constraintdef(oid) like '%pay_statement.discarded%' from pg_constraint where conname = 'audit_log_action_check') as "payAction",
               (select pg_get_constraintdef(oid) like '%class.clash_overridden%' from pg_constraint where conname = 'audit_log_action_check') as "clashAction",
               (select pg_get_constraintdef(oid) like '%trial_confirmation%' from pg_constraint where conname = 'message_message_type_check') as "trialType",
               exists (select 1 from pg_proc where proname = 'app_trial_sync_done') as "syncFn",
               exists (select 1 from pg_proc where proname = 'app_trial_done_writer') as "writerFn",
               (select array_to_string(roles::text[], ',') from pg_policies where tablename = 'lead' and policyname = 'lead_read') as "leadReadRoles",
               (select count(*)::int from pg_policies where policyname in ('lead_read_owner', 'lead_update_owner', 'lead_stage_event_read_owner', 'lead_stage_event_insert_owner')) as "ownerTwins",
               exists (select 1 from pg_indexes where indexname = 'class_enrolment_tenant_class_idx') as "classIdx"`
    )[0];
  const UP: State = { trialAction: true, payAction: true, clashAction: true, trialType: true, syncFn: true, writerFn: true, leadReadRoles: "iem_app", ownerTwins: 4, classIdx: true };
  const DOWN: State = { trialAction: false, payAction: true, clashAction: true, trialType: false, syncFn: false, writerFn: false, leadReadRoles: "public", ownerTwins: 0, classIdx: false };
  const entry = (tx: postgres.TransactionSql) => tx`
    insert into audit_log (tenant_id, branch_id, actor_type, action, entity_type, entity_id)
    values (${A.id}, ${B1}, 'system', 'trial.booked', 'class_enrolment', ${crypto.randomUUID()})`;

  it("refuses while a trial entry exists", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await tx`alter table audit_log no force row level security`;
      await entry(tx);
      await tx`alter table audit_log force row level security`;
      await tx.unsafe(DOWN_0094);
      return "ran";
    });
    expect((err as Error).message).toMatch(/remove them by hand before rolling back 0094/);
  });

  it("refuses while a trial_confirmation message exists", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await tx`alter table message no force row level security`;
      const session = sc.sessions.find((x) => x.classId === C2.id)!;
      await tx`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, related_type, related_id)
               values (${A.id}, ${B2}, 'trial_confirmation', 'student', ${LEAD2.id}, 'class_session', ${session.id})`;
      await tx`alter table message force row level security`;
      await dropAuditRowsOutside(tx, DOWN_0094);
      await tx.unsafe(DOWN_0094);
      return "ran";
    });
    expect((err as Error).message).toMatch(/trial_confirmation messages, templates or settings exist/);
  });

  it("restores 0093's state (0093_pay_statement_build's action list, message types, lead policies for every role, no trial functions) and the up file re-applies it", async () => {
    const out = await ownerRolledBack(async (tx) => {
      const before = await state(tx);
      // 0096 (#131) restates the audit action list after 0094: rolled back first, re-applied last.
      await dropAuditRowsOutside(tx, [DOWN_0096, DOWN_0094]);
      await tx.unsafe(ROLLBACK_0096);
      await tx.unsafe(CLEAR_0094);
      await tx.unsafe(DOWN_0094);
      const down = await state(tx);
      const templates = (await tx<{ n: number }[]>`
        select count(*)::int as n from message_template_default where message_type = 'trial_confirmation'`)[0].n;
      await tx.unsafe(UP_0094);
      await tx.unsafe(REAPPLY_0096);
      return { before, down, templates, up: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.before).toEqual(UP);
    expect(out.down).toEqual(DOWN);
    expect(out.templates).toBe(0);
    expect(out.up).toEqual(UP);
  });

  it("is chained newest first: ROLLBACK_0093 runs ROLLBACK_0094 first and REAPPLY_0093 re-applies it last; older chains inherit it", async () => {
    // 0096 (message log, #131, idx 79) is newer: ROLLBACK_0094 runs it first, REAPPLY_0094 re-applies it last.
    expect(ROLLBACK_0094).toBe(`${ROLLBACK_0096}\n${CLEAR_0094}\n${DOWN_0094}`);
    expect(REAPPLY_0094).toBe(`${UP_0094}\n${REAPPLY_0096}`);
    expect(ROLLBACK_0093).toBe(`${ROLLBACK_0094}\n${CLEAR_0093}\n${DOWN_0093}`);
    expect(REAPPLY_0093).toBe(`${UP_0093}\n${REAPPLY_0094}`);
    expect(ROLLBACK_0092).toBe(`${ROLLBACK_0093}\n${CLEAR_0092}\n${DOWN_0092}`);
    expect(REAPPLY_0092).toBe(`${UP_0092}\n${REAPPLY_0093}`);
    const out = await ownerRolledBack(async (tx) => {
      await dropAuditRowsOutside(tx, [DOWN_0096, DOWN_0094, DOWN_0093, DOWN_0092]);
      await tx.unsafe(ROLLBACK_0093);
      const at0092 = await state(tx);
      await tx.unsafe(REAPPLY_0093);
      const again = await state(tx);
      await tx.unsafe(ROLLBACK_0092);
      const at0090 = await state(tx);
      await tx.unsafe(REAPPLY_0092);
      return { at0092, again, at0090, up: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.at0092).toEqual({ ...DOWN, payAction: false });
    expect(out.again).toEqual(UP);
    expect(out.at0090).toEqual({ ...DOWN, payAction: false, clashAction: false });
    expect(out.up).toEqual(UP);
  });
});
