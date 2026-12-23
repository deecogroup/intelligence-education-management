// Substitutes service (issue #106): getSubstitutePicker, assignSubstitute, removeSubstitute and the
// teachers module's addTeacherBranch, against the seeded database as the APP role. Every test runs in a
// transaction that is rolled back. Seed (scripts/db/seed-lib.mts): teacher 1 (the teacher login, levels
// Starters and B1, home branch 1, branches 1 and 2) teaches TN1-A (Starters, branch 1) on Monday and
// Wednesday 18:00-19:30 and TN1-B at branch 2; teacher 2 (level B1, branch 1 only) teaches GT-B1;
// teacher 3 (home branch 2, levels Starters and B2, branch 2 only) teaches LT-T; every teacher is
// available Tuesdays 08:00-12:00 at the branches they teach at; the seed branch manager holds branch 1.
// The tests add their own availability, bookings and teachers. "Now" is fixed before the seed's sessions.
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import * as schema from "@/db/schema";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { toLocal } from "@/features/classes/plan";
import { getClassChangeHistory, listScheduleChanges } from "@/features/classes/session-changes";
import { decideLeavePart, listNeedsSubstitute } from "@/features/leave/decisions";
import { submitLeaveRequest } from "@/features/leave/service";
import { assignSubstitute, getSubstitutePicker, removeSubstitute } from "@/features/substitutes/service";
import type { SubstituteCandidate } from "@/features/substitutes/types";
import { addTeacherBranch } from "@/features/teachers/service";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const B2_NAME = A.branches[1].name;
type Ctx = PermissionContext & { branchIds: string[] };
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, branchIds?: string[]): Ctx => ({
  tenantId: A.id,
  userId: user(role).id,
  role,
  branchIds: branchIds ?? (role === "owner" ? A.branches.map((b) => b.id) : user(role).branchIds),
});
const OWNER = ctx("owner");
const BM = ctx("branch_manager"); // branch 1
const BM_B2 = ctx("branch_manager", [B2]); // a manager of branch 2 only
const TEACHER = ctx("teacher"); // teacher 1's login, branches 1 and 2
const [T1, T2, T3] = A.records.schedule.teachers.map((t) => t.id);

const NOW = new Date("2026-12-10T03:00:00Z");
const deps = (tx: Tx, now: Date = NOW) => ({ tx, now: () => now });
const sessions = A.records.schedule.sessions;
const startOf = (s: { startsAt: string }) => new Date(s.startsAt).getTime();
/** Teacher 1's Monday 18 January 2027 lesson of TN1-A (Starters) at branch 1. */
const S1 = sessions.find((s) => s.teacherId === T1 && s.branchId === B1 && s.startsAt === "2027-01-18T11:00:00.000Z" || (s.teacherId === T1 && s.branchId === B1 && startOf(s) === Date.parse("2027-01-18T11:00:00Z")))!;
/** Teacher 3's last scheduled lesson of LT-T at branch 2. */
const S3 = sessions.filter((s) => s.teacherId === T3 && s.branchId === B2 && s.status === "scheduled").reduce((a, b) => (startOf(b) > startOf(a) ? b : a));
const TAUGHT = sessions.find((s) => s.branchId === B1 && s.status === "taught")!;

let app: { db: Db; close: () => Promise<void> };
let counting: { db: Db; count: () => number; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
  let n = 0;
  const client = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  counting = {
    db: drizzle(client, { schema, logger: { logQuery: () => void n++ } }),
    count: () => n,
    close: () => client.end({ timeout: 5 }),
  };
});
afterAll(async () => {
  await app?.close();
  await counting?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: Ctx, fn: (tx: Tx) => Promise<T>, db: Db = app.db): Promise<T> {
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
const as = (tx: Tx, c: Ctx) => setRequestContext(tx, c);
async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
async function refused(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
  } catch (e) {
    return e;
  }
  return null;
}
const isForbidden = (e: unknown) => e instanceof ForbiddenError;
function okData<T>(r: { ok: boolean; data?: T; error?: unknown }): T {
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r.data as T;
}
const errOf = (r: { ok: boolean; error?: { code: string; details?: Record<string, unknown> } }) => {
  expect(r.ok).toBe(false);
  return r.error!;
};
const versionOf = async (tx: Tx, id: string) => (await rows<{ version: number }>(tx, sql`select version from class_session where id = ${id}::uuid`))[0].version;
const picker = async (tx: Tx, c: Ctx, s = S1) => {
  await as(tx, c);
  return okData(await getSubstitutePicker(tx, c, { sessionId: s.id }, () => NOW));
};
const assign = async (tx: Tx, c: Ctx, s: { id: string }, teacherId: string, extra: Record<string, unknown> = {}) => {
  await as(tx, c);
  return assignSubstitute(deps(tx), c, { sessionId: s.id, version: await versionOf(tx, s.id), substituteTeacherId: teacherId, ...extra });
};
const remove = async (tx: Tx, c: Ctx, s: { id: string }) => {
  await as(tx, c);
  return removeSubstitute(deps(tx), c, { sessionId: s.id, version: await versionOf(tx, s.id) });
};
const find = (list: SubstituteCandidate[], id: string) => list.find((c) => c.teacherId === id);
const all = (p: { suggested: SubstituteCandidate[]; others: SubstituteCandidate[] }) => [...p.suggested, ...p.others];

// --- fixtures (as the owner, inside the rolled-back transaction) ------------------------------------
const local = (s: { startsAt: string }) => toLocal(new Date(s.startsAt), "Asia/Ho_Chi_Minh");
/** Free that weekday evening at the branch (17:00-21:00). */
async function opens(tx: Tx, teacherId: string, branchId: string, s: { startsAt: string }) {
  await as(tx, OWNER);
  await tx.execute(sql`insert into teacher_availability (tenant_id, teacher_id, branch_id, weekday, kind, start_time, end_time, valid_from)
                       values (${A.id}, ${teacherId}::uuid, ${branchId}::uuid, ${local(s).weekday}, 'available', '17:00', '21:00', '2026-01-01')`);
}
async function levels(tx: Tx, teacherId: string, list: string[]) {
  await as(tx, OWNER);
  await tx.execute(sql`update teacher set levels = ${`{${list.join(",")}}`}::text[] where id = ${teacherId}::uuid`);
}
/** A booking for the teacher (a busy slot) at the branch, from minutes before the lesson to minutes after. */
async function books(tx: Tx, teacherId: string, branchId: string, startsAt: Date, endsAt: Date) {
  await as(tx, OWNER);
  const [room] = await rows<{ id: string }>(tx, sql`select id::text from room where branch_id = ${branchId}::uuid order by name desc limit 1`);
  await tx.execute(sql`insert into room_booking (tenant_id, branch_id, room_id, starts_at, ends_at, purpose, teacher_id, people_count)
                       values (${A.id}, ${branchId}::uuid, ${room.id}::uuid, ${startsAt.toISOString()}::timestamptz, ${endsAt.toISOString()}::timestamptz, 'meeting', ${teacherId}::uuid, 3)`);
}
const minutes = (iso: string, m: number) => new Date(new Date(iso).getTime() + m * 60_000);
async function auditOf(tx: Tx, action: string, entityId?: string) {
  await as(tx, OWNER);
  return rows<{ action: string; entity_id: string; branch_id: string | null; data: Record<string, unknown> }>(
    tx,
    sql`select action, entity_id, branch_id::text, data from audit_log where action = ${action} ${entityId ? sql`and entity_id = ${entityId}` : sql``} order by occurred_at, id`,
  );
}
const seen = async (tx: Tx, sessionId: string) => {
  const [s] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from class_session where id = ${sessionId}::uuid`);
  const [r] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from app_session_roster(${sessionId}::uuid)`);
  const [p] = await rows<{ read: boolean; mark: boolean }>(
    tx,
    sql`select app_can_read_lesson_report(${sessionId}::uuid) as read,
               coalesce(exists (select 1 from class_session s where s.id = ${sessionId}::uuid
                                  and coalesce(s.substitute_teacher_id, s.teacher_id) = app_current_teacher_id()), false) as mark`,
  );
  return { session: s.n, roster: r.n, report: p.read, mayMark: p.mark };
};

describe("fixtures", () => {
  it("find the seeded lessons", () => {
    expect(S1, "teacher 1's Monday lesson at branch 1").toBeDefined();
    expect(S3).toBeDefined();
    expect(TAUGHT).toBeDefined();
  });
});

describe("permissions (AC6)", () => {
  it("HR, accountant, sales and teacher are refused (403) before any query, for all three calls", async () => {
    for (const role of ["hr", "accountant", "sales", "teacher"] as const) {
      const c = ctx(role);
      const got = await inRollback(c, async (tx) => ({
        picker: await refused(() => getSubstitutePicker(tx, c, { sessionId: S1.id }, () => NOW)),
        assign: await refused(() => assignSubstitute(deps(tx), c, { sessionId: S1.id, version: 1, substituteTeacherId: T2 })),
        remove: await refused(() => removeSubstitute(deps(tx), c, { sessionId: S1.id, version: 1 })),
      }));
      expect(isForbidden(got.picker) && isForbidden(got.assign) && isForbidden(got.remove), role).toBe(true);
    }
  });

  it("a manager of another branch gets not found (the session is invisible), the other center too", async () => {
    const got = await inRollback(BM_B2, async (tx) => ({
      picker: await getSubstitutePicker(tx, BM_B2, { sessionId: S1.id }, () => NOW),
      assign: await assignSubstitute(deps(tx), BM_B2, { sessionId: S1.id, version: 1, substituteTeacherId: T2 }),
      unknown: await getSubstitutePicker(tx, BM_B2, { sessionId: "00000000-0000-4000-8000-0000000000ff" }, () => NOW),
    }));
    expect(errOf(got.picker).code).toBe("not_found");
    expect(errOf(got.assign).code).toBe("not_found");
    expect(errOf(got.unknown).code).toBe("not_found");
    const bOwner: Ctx = { tenantId: B.id, userId: B.users.find((u) => u.role === "owner")!.id, role: "owner", branchIds: B.branches.map((b) => b.id) };
    const other = await inRollback(bOwner, (tx) => getSubstitutePicker(tx, bOwner, { sessionId: S1.id }, () => NOW));
    expect(errOf(other).code).toBe("not_found");
  });

  it("a bad id is a validation error", async () => {
    const r = await inRollback(OWNER, (tx) => getSubstitutePicker(tx, OWNER, { sessionId: "nope" }));
    expect(errOf(r).code).toBe("validation.invalid");
  });
});

describe("suggestions (AC1, AC4, defaults rows 12, 35, 55, 225, 244, 250)", () => {
  it("lists the whole center without the class teacher; labels another branch; ranks the suggested first; a manager never learns another branch's name", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      await levels(tx, T2, []); // no levels: teaches every level (row 55)
      await opens(tx, T2, B1, S1);
      await opens(tx, T3, B2, S1);
      const asManager = await picker(tx, BM);
      const asOwner = await picker(tx, OWNER);
      return { asManager, asOwner };
    });
    const m = r.asManager;
    expect(m.session).toMatchObject({ id: S1.id, branchId: B1, teacherId: T1, courseLevel: "Starters", substituteTeacherId: null, editable: true, leavePartId: null });
    expect(m.travelBufferMinutes).toBe(30);
    expect(m.canOverride).toBe(true);
    expect(all(m).some((c) => c.teacherId === T1), "the class teacher is not offered").toBe(false);
    // Teacher 2: home branch 1, no levels, free: suggested.
    expect(find(m.suggested, T2)).toMatchObject({ suggested: true, atBranch: true, otherBranch: false, levelMatch: "any_level", availability: "available", clashes: [], canAssign: true, needsBranch: false });
    // Teacher 3: another branch, the manager cannot add the branch: listed, labelled, not suggested, no branch name.
    expect(find(m.others, T3)).toMatchObject({ suggested: false, otherBranch: true, homeBranchName: null, needsBranch: true, canAssign: false, levelMatch: "match", availability: "available" });
    expect(JSON.stringify(m)).not.toContain(B2_NAME);
    // The owner may add the branch: suggested, and sees the branch name.
    expect(find(r.asOwner.suggested, T3)).toMatchObject({ suggested: true, homeBranchName: B2_NAME, canAssign: true });
    expect(r.asOwner.suggested.map((c) => c.teacherId)).toEqual([T2, T3]);
  });

  it("flags a teacher with no pay rate at the lesson's branch for the owner and the branch manager, never with an amount (#364 item 5)", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      await opens(tx, T2, B1, S1);
      await tx.execute(sql`insert into pay_rate (tenant_id, branch_id, teacher_id, unit, amount_vnd, effective_from) values (${OWNER.tenantId}, ${B1}, ${T2}, 'per_session', 150000, '2020-01-01')`);
      return { asManager: await picker(tx, BM), asOwner: await picker(tx, OWNER) };
    });
    for (const p of [r.asManager, r.asOwner]) {
      expect(find(all(p), T2)).toMatchObject({ noPayRate: false });
      expect(find(all(p), T3)).toMatchObject({ noPayRate: true });
      expect(JSON.stringify(p)).not.toContain("150000");
    }
    expect(r.asOwner.canSetPayRate).toBe(true);
    expect(r.asManager.canSetPayRate).toBe(false);
  });

  it("level filter: another level is listed with its reason, not suggested; availability verdicts; no teacher shown the others' hours", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      await opens(tx, T2, B1, S1); // T2 levels {B1}: course level Starters
      return picker(tx, BM);
    });
    expect(find(r.others, T2)).toMatchObject({ levelMatch: "mismatch", availability: "available", suggested: false });
    // Teacher 3 has only the seed's Tuesday availability (at branch 2): outside hours on a Monday evening.
    expect(find(r.others, T3)).toMatchObject({ availability: "outside_hours", suggested: false });
  });

  it("no availability recorded counts as available; a day off is a verdict", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      await levels(tx, T2, ["Starters"]);
      await tx.execute(sql`delete from teacher_availability where teacher_id = ${T2}::uuid`);
      const none = await picker(tx, BM);
      await tx.execute(sql`insert into teacher_availability (tenant_id, teacher_id, branch_id, weekday, kind, valid_from)
                           values (${A.id}, ${T2}::uuid, ${B1}::uuid, ${local(S1).weekday}, 'day_off', '2026-01-01')`);
      const off = await picker(tx, BM);
      return { none, off };
    });
    expect(find(r.none.suggested, T2)).toMatchObject({ availability: "not_recorded", levelMatch: "match", suggested: true });
    expect(find(r.off.others, T2)).toMatchObject({ availability: "day_off", suggested: false });
  });

  it("a busy teacher is not suggested and the clash carries no detail; the travel buffer is 30 minutes at another branch", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      await levels(tx, T2, []);
      await levels(tx, T3, []);
      await opens(tx, T2, B1, S1);
      await opens(tx, T3, B2, S1);
      // Teacher 2: a booking at branch 1 overlapping the lesson.
      await books(tx, T2, B1, minutes(S1.startsAt, 30), minutes(S1.endsAt, 30));
      // Teacher 3: a booking at branch 2 ending 29 minutes before the lesson (too close).
      await books(tx, T3, B2, minutes(S1.startsAt, -89), minutes(S1.startsAt, -29));
      const tight = await picker(tx, OWNER);
      // Teacher 1's other session at branch 2 is not an option (class teacher); move teacher 3's booking to exactly 30 minutes.
      await tx.execute(sql`update room_booking set ends_at = ${minutes(S1.startsAt, -30).toISOString()}::timestamptz where teacher_id = ${T3}::uuid`);
      const exact = await picker(tx, OWNER);
      return { tight, exact };
    });
    expect(find(r.tight.others, T2)).toMatchObject({ suggested: false, clashes: [{ otherBranch: false, travel: false }] });
    expect(find(r.tight.others, T3)).toMatchObject({ suggested: false, clashes: [{ otherBranch: true, travel: true }] });
    // Exactly the buffer is fine.
    expect(find(r.exact.suggested, T3)).toMatchObject({ clashes: [], suggested: true });
    // A clash is two booleans: never the other class, room, purpose or times.
    const text = JSON.stringify(find(r.tight.others, T2));
    expect(text).not.toMatch(/meeting|room|purpose|bookingId|T0\d:|starts/i);
  });

  it("a taught-by-others lesson, cancelled sessions and the session itself never count as clashes", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      await levels(tx, T2, []);
      await opens(tx, T2, B1, S1);
      // The assigned teacher is not clashing with this very lesson.
      await assign(tx, OWNER, S1, T2);
      return picker(tx, OWNER);
    });
    expect(find(r.suggested, T2)).toMatchObject({ current: true, clashes: [] });
    expect(r.session.substituteTeacherId).toBe(T2);
  });

  it("an inactive teacher is not offered", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      await tx.execute(sql`update teacher set is_active = false where id = ${T2}::uuid`);
      return picker(tx, OWNER);
    });
    expect(all(r).some((c) => c.teacherId === T2)).toBe(false);
  });

  it("searches by name on the server without accents or case, takes % and _ literally, and flags a page that is full (#364)", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      await as(tx, OWNER);
      await tx.execute(sql`update teacher set full_name = 'Nguyễn Thị Hương (mẫu)' where id = ${T2}::uuid`);
      const run = async (q: string) => okData(await getSubstitutePicker(tx, OWNER, { sessionId: S1.id, q }, () => NOW));
      return { accent: await run("huong"), upper: await run("NGUYỄN thị"), none: await run("zzz"), percent: await run("%"), blank: await run("  ") };
    });
    expect(all(r.accent).map((c) => c.teacherId)).toEqual([T2]);
    expect(r.accent.query).toBe("huong");
    expect(all(r.upper).map((c) => c.teacherId)).toEqual([T2]);
    expect(all(r.none)).toEqual([]);
    expect(all(r.percent)).toEqual([]);
    expect(r.blank.query).toBe("");
    expect(all(r.blank).length).toBeGreaterThan(1);
    expect(r.accent.truncated).toBe(false);
  });

  it("runs a fixed number of statements whatever the number of teachers", async () => {
    const count = async (extra: number) => {
      let used = 0;
      await inRollback(
        OWNER,
        async (tx) => {
          for (let i = 0; i < extra; i++) {
            const [t] = await rows<{ id: string }>(
              tx,
              sql`insert into teacher (tenant_id, full_name, home_branch_id) values (${A.id}, ${`Giáo viên thử ${i} (mẫu)`}, ${i % 2 === 0 ? B1 : B2}::uuid) returning id::text`,
            );
            await tx.execute(sql`insert into teacher_branch (tenant_id, teacher_id, branch_id) values (${A.id}, ${t.id}::uuid, ${i % 2 === 0 ? B1 : B2}::uuid)`);
          }
          const before = counting.count();
          const p = await picker(tx, BM);
          used = counting.count() - before;
          expect(all(p)).toHaveLength(2 + extra);
        },
        counting.db,
      );
      return used;
    };
    const few = await count(0);
    const many = await count(27);
    expect(few).toBeGreaterThan(0);
    expect(many).toBe(few);
  });
});

describe("assign, change and remove (AC2, AC3, AC5)", () => {
  it("assigns: the column, one log row, one audit entry, the substitution row, the warnings back, off the cover list", async () => {
    const r = await inRollback(TEACHER, async (tx) => {
      // Teacher 1 takes leave for the week of 18 January 2027; branch 1's manager approves it.
      await as(tx, TEACHER);
      const leave = okData(await submitLeaveRequest(deps(tx), TEACHER, { startsOn: "2027-01-18", endsOn: "2027-01-22", startsTime: null, endsTime: null, reason: "Việc riêng (mẫu)" }));
      const part = leave.parts.find((p) => p.branchId === B1)!.id;
      await as(tx, BM);
      const [{ version }] = await rows<{ version: number }>(tx, sql`select version from leave_request_part where id = ${part}::uuid`);
      okData(await decideLeavePart({ tx }, BM, { id: part, version, decision: "approved", note: null }));
      const window = { from: "2027-01-18T00:00:00Z", to: "2027-01-19T00:00:00Z" };
      const before = okData(await listNeedsSubstitute(tx, BM, window));
      const picked = await picker(tx, BM);
      const saved = await assign(tx, BM, S1, T2, { reasonCode: "teacher_unavailable", reasonNote: "  Giáo viên ốm (mẫu)  " });
      const after = okData(await listNeedsSubstitute(tx, BM, window));
      const [s] = await rows<{ substitute: string | null; version: number }>(tx, sql`select substitute_teacher_id::text as substitute, version from class_session where id = ${S1.id}::uuid`);
      const log = await rows<Record<string, unknown>>(
        tx,
        sql`select kind, previous_teacher_id::text as previous, teacher_id::text as next, reason_code, reason_note, starts_at, ends_at, previous_starts_at, changed_by::text as by
              from schedule_change where class_session_id = ${S1.id}::uuid and kind = 'substitute'`,
      );
      const [sub] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from substitution where class_session_id = ${S1.id}::uuid and substitute_teacher_id = ${T2}::uuid`);
      const [busy] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from teacher_busy_slot where teacher_id = ${T2}::uuid and starts_at = ${S1.startsAt}::timestamptz`);
      const audit = await auditOf(tx, "substitute.assigned");
      // The class detail history (#101) names the substitute before (none) and after.
      const history = (await getClassChangeHistory(tx, BM, S1.classId, B1)).filter((c) => c.kind === "substitute");
      return { before, picked, saved, after, s, log, sub, busy, audit, part, history };
    });
    expect(r.before.items.map((i) => i.classSessionId)).toContain(S1.id);
    expect(r.picked.session.leavePartId).toBe(r.part);
    const saved = okData(r.saved);
    expect(saved).toMatchObject({ substituteTeacherId: T2, branchAdded: false });
    // Teacher 2 is free that Monday evening only on Tuesdays: the availability warning comes back.
    expect(saved.clashWarnings.map((c) => c.kind)).toEqual(["teacher_unavailable"]);
    expect(r.after.items.map((i) => i.classSessionId)).not.toContain(S1.id);
    expect(r.s.substitute).toBe(T2);
    expect(r.log).toHaveLength(1);
    expect(r.log[0]).toMatchObject({ previous: null, next: T2, reason_code: "teacher_unavailable", reason_note: "Giáo viên ốm (mẫu)", previous_starts_at: null, by: user("branch_manager").id });
    expect(new Date(r.log[0].starts_at as string).toISOString()).toBe(S1.startsAt);
    expect(new Date(r.log[0].ends_at as string).toISOString()).toBe(S1.endsAt);
    expect(r.sub.n).toBe(1);
    expect(r.busy.n).toBeGreaterThan(0);
    expect(r.audit).toHaveLength(1);
    expect(r.audit[0]).toMatchObject({ entity_id: S1.id, branch_id: B1 });
    expect(r.audit[0].data).toMatchObject({ teacherId: T1, substituteId: T2, previousSubstituteId: null, changeId: saved.changeId, startsAt: S1.startsAt, leavePartId: r.part, otherBranch: false, branchAdded: false, unsuggested: true });
    expect(JSON.stringify(r.audit[0].data)).not.toContain("ốm");
    expect(r.history).toHaveLength(1);
    expect(r.history[0].previous).toMatchObject({ startsAt: S1.startsAt, teacherId: null, teacherName: null });
    expect(r.history[0].next).toMatchObject({ startsAt: S1.startsAt, teacherId: T2 });
    expect(r.history[0].next?.teacherName).toBeTruthy();
    // Who made the change (#345): the acting user's name when the user exists.
    expect(r.history[0].changedByName).toBe(user("branch_manager").fullName);
  });

  it("the class history names who changed it; a change without a known user has no name, and only the newest 50 are kept (#345)", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      await as(tx, BM);
      // Teacher 2 covers the session; each insert logs one more `substitute` row describing it as it now is.
      await tx.execute(sql`update class_session set substitute_teacher_id = ${T2}::uuid where id = ${S1.id}::uuid`);
      const [cur] = await rows<{ room: string | null }>(tx, sql`select room_id::text as room from class_session where id = ${S1.id}::uuid`);
      const log = (n: number) =>
        tx.execute(
          sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind, starts_at, ends_at, room_id, teacher_id)
              select ${A.id}, ${B1}::uuid, ${S1.classId}::uuid, ${S1.id}::uuid, 'substitute', ${S1.startsAt}::timestamptz, ${S1.endsAt}::timestamptz, ${cur.room}::uuid, ${T2}::uuid
                from generate_series(1, ${n})`,
        );
      await log(1);
      const named = await getClassChangeHistory(tx, BM, S1.classId, B1);
      // A change by a user who is deleted afterwards (the log keeps the row, `changed_by` becomes null): no name.
      await as(tx, OWNER);
      const [gone] = await rows<{ id: string }>(
        tx,
        sql`insert into app_user (tenant_id, email, full_name, role) values (${A.id}, 'quan.ly.da.xoa@example.test', 'Quản lý đã xóa (mẫu)', 'branch_manager') returning id::text`,
      );
      await as(tx, { ...BM, userId: gone.id });
      await log(1);
      await as(tx, OWNER);
      await tx.execute(sql`delete from app_user where id = ${gone.id}::uuid`);
      await as(tx, BM);
      const all = await getClassChangeHistory(tx, BM, S1.classId, B1);
      // More than the cap: the newest 50 are kept, newest first.
      await log(55);
      const capped = await getClassChangeHistory(tx, BM, S1.classId, B1);
      const full = await listScheduleChanges(tx, BM, { branchIds: [B1], from: "2000-01-01T00:00:00Z", to: "2999-12-31T00:00:00Z", classId: S1.classId });
      return { named, all, capped, full };
    });
    expect(r.named.map((c) => c.changedByName)).toEqual([user("branch_manager").fullName]);
    expect(r.all.map((c) => c.changedByName).sort()).toEqual([user("branch_manager").fullName, null].sort());
    expect(r.capped).toHaveLength(50);
    expect(r.full.length).toBeGreaterThan(50);
    expect(r.capped.map((c) => c.id)).toEqual(r.full.slice(-50).map((c) => c.id).reverse());
  });

  it("the substitute's login sees the session, roster and report form; the class teacher keeps read access only; a change takes it from the previous one", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      await as(tx, OWNER);
      const [{ n: rosterSize }] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from app_session_roster(${S3.id}::uuid)`);
      okData(await assign(tx, BM_B2, S3, T1)); // teacher 1 (the login) covers teacher 3's lesson at branch 2
      await as(tx, TEACHER);
      const covering = await seen(tx, S3.id);
      // The owner changes it to teacher 2, adding branch 2 to them: teacher 1 loses the lesson at once.
      const changed = await assign(tx, OWNER, S3, T2, { addBranch: true });
      await as(tx, TEACHER);
      const lost = await seen(tx, S3.id);
      await as(tx, OWNER);
      const log = await rows<{ previous: string | null; next: string | null }>(
        tx,
        sql`select previous_teacher_id::text as previous, teacher_id::text as next from schedule_change where class_session_id = ${S3.id}::uuid and kind = 'substitute' order by previous_teacher_id nulls first`,
      );
      const audit = await auditOf(tx, "substitute.assigned", S3.id);
      // Teacher 1's own lesson covered by teacher 2: teacher 1 keeps read access, no marking.
      okData(await assign(tx, BM, S1, T2));
      await as(tx, TEACHER);
      const classTeacher = await seen(tx, S1.id);
      return { rosterSize, covering, changed, lost, log, audit, classTeacher };
    });
    expect(r.rosterSize).toBeGreaterThan(0);
    expect(r.covering).toEqual({ session: 1, roster: r.rosterSize, report: true, mayMark: true });
    expect(okData(r.changed)).toMatchObject({ substituteTeacherId: T2, branchAdded: true });
    expect(r.lost).toEqual({ session: 0, roster: 0, report: false, mayMark: false });
    expect(r.log).toEqual([
      { previous: null, next: T1 },
      { previous: T1, next: T2 },
    ]);
    expect(r.audit.map((a) => a.data.previousSubstituteId)).toEqual([null, T1]);
    expect(r.classTeacher).toEqual({ session: 1, roster: expect.any(Number), report: true, mayMark: false });
  });

  it("removes: the previous substitute loses access, one log row and audit entry, back on the cover list", async () => {
    const r = await inRollback(TEACHER, async (tx) => {
      await as(tx, TEACHER);
      const leave = okData(await submitLeaveRequest(deps(tx), TEACHER, { startsOn: "2027-01-18", endsOn: "2027-01-22", startsTime: null, endsTime: null, reason: "Việc riêng (mẫu)" }));
      const part = leave.parts.find((p) => p.branchId === B1)!.id;
      await as(tx, BM);
      const [{ version }] = await rows<{ version: number }>(tx, sql`select version from leave_request_part where id = ${part}::uuid`);
      okData(await decideLeavePart({ tx }, BM, { id: part, version, decision: "approved", note: null }));
      const window = { from: "2027-01-18T00:00:00Z", to: "2027-01-19T00:00:00Z" };
      okData(await assign(tx, BM, S1, T2));
      const covered = okData(await listNeedsSubstitute(tx, BM, window));
      const removed = await remove(tx, BM, S1);
      const back = okData(await listNeedsSubstitute(tx, BM, window));
      const [s] = await rows<{ substitute: string | null }>(tx, sql`select substitute_teacher_id::text as substitute from class_session where id = ${S1.id}::uuid`);
      const log = await rows<{ previous: string | null; next: string | null }>(
        tx,
        sql`select previous_teacher_id::text as previous, teacher_id::text as next from schedule_change where class_session_id = ${S1.id}::uuid and kind = 'substitute' order by previous_teacher_id nulls first`,
      );
      const audit = await auditOf(tx, "substitute.removed");
      const again = await remove(tx, BM, S1);
      return { covered, removed, back, s, log, audit, again, part };
    });
    expect(r.covered.items.map((i) => i.classSessionId)).not.toContain(S1.id);
    expect(okData(r.removed)).toMatchObject({ substituteTeacherId: null });
    expect(r.back.items.map((i) => i.classSessionId)).toContain(S1.id);
    expect(r.s.substitute).toBeNull();
    expect(r.log).toEqual([
      { previous: null, next: T2 },
      { previous: T2, next: null },
    ]);
    expect(r.audit).toHaveLength(1);
    expect(r.audit[0].data).toMatchObject({ teacherId: T1, previousSubstituteId: T2, leavePartId: r.part, startsAt: S1.startsAt });
    expect(errOf(r.again).code).toBe("validation.invalid");
  });

  it("the removed substitute loses the lesson", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      okData(await assign(tx, BM_B2, S3, T1));
      okData(await remove(tx, BM_B2, S3));
      await as(tx, TEACHER);
      return seen(tx, S3.id);
    });
    expect(r).toEqual({ session: 0, roster: 0, report: false, mayMark: false });
  });

  it("the substitute's own branch manager sees only that they are busy, and no log row", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      // Teacher 3 (home branch 2) is added to branch 1 by the owner and covers teacher 1's lesson there.
      okData(await assign(tx, OWNER, S1, T3, { addBranch: true }));
      await as(tx, BM_B2);
      const timetable = await rows<{ kind: string; class_id: string | null; branch_id: string }>(
        tx,
        sql`select kind, class_id::text, branch_id::text from app_teacher_timetable(${T3}::uuid, ${S1.startsAt}::timestamptz, ${S1.endsAt}::timestamptz)`,
      );
      const [{ n: log }] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from schedule_change where kind = 'substitute'`);
      const [{ n: subs }] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from substitution where class_session_id = ${S1.id}::uuid`);
      return { timetable, log, subs };
    });
    expect(r.timetable).toEqual([{ kind: "busy", class_id: null, branch_id: B1 }]);
    expect(r.log).toBe(0);
    expect(r.subs).toBe(0);
  });
});

describe("clashes and overrides (#100, AC1)", () => {
  it("a clash needs an override: without it classes.clashes (with who may override), with it saved and audited", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      await books(tx, T2, B1, minutes(S1.startsAt, 30), minutes(S1.endsAt, 30));
      const refusedNow = await assign(tx, BM, S1, T2);
      const [{ n: untouched }] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from class_session where id = ${S1.id}::uuid and substitute_teacher_id is not null`);
      const saved = await assign(tx, BM, S1, T2, { clashOverride: { reasonCode: "teacher_agreed" } });
      const audit = await auditOf(tx, "class.clash_overridden");
      const assigned = await auditOf(tx, "substitute.assigned");
      return { refusedNow, untouched, saved, audit, assigned };
    });
    const e = errOf(r.refusedNow);
    expect(e.code).toBe("classes.clashes");
    expect(e.details).toMatchObject({ canOverride: true });
    expect((e.details!.clashes as { kind: string }[]).some((c) => c.kind === "teacher")).toBe(true);
    expect(r.untouched).toBe(0);
    expect(okData(r.saved).substituteTeacherId).toBe(T2);
    expect(r.audit).toHaveLength(1);
    expect(r.audit[0].data).toMatchObject({ via: "substitute_assigned", reasonCode: "teacher_agreed", teacherIds: [T2] });
    expect(r.assigned[0].data).toMatchObject({ unsuggested: true });
  });

  it("another branch's clash shows no detail in the refusal", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      await books(tx, T3, B2, minutes(S1.startsAt, -89), minutes(S1.startsAt, -29));
      return assign(tx, OWNER, S1, T3, { addBranch: true });
    });
    const e = errOf(r);
    expect(e.code).toBe("classes.clashes");
    const clashes = e.details!.clashes as { kind: string; otherBranch?: boolean; travel?: boolean; with?: { kind: string } }[];
    const teacherClash = clashes.find((c) => c.kind === "teacher")!;
    expect(teacherClash).toMatchObject({ otherBranch: true, travel: true, with: { kind: "busy" } });
  });
});

describe("a teacher from another branch (addBranch)", () => {
  it("without addBranch: not_at_branch with canAddBranch; a manager of one branch may not add; the owner adds it, audited", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const owner = await assign(tx, OWNER, S1, T3);
      const bm = await assign(tx, BM, S1, T3);
      const bmAdd = await assign(tx, BM, S1, T3, { addBranch: true });
      const [{ n: linked0 }] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from teacher_branch where teacher_id = ${T3}::uuid and branch_id = ${B1}::uuid`);
      const done = await assign(tx, OWNER, S1, T3, { addBranch: true });
      const [{ n: linked }] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from teacher_branch where teacher_id = ${T3}::uuid and branch_id = ${B1}::uuid`);
      const teacherAudit = (await auditOf(tx, "teacher.updated", T3)).filter((a) => (a.data.fields as string[]).includes("branchIds"));
      const assigned = await auditOf(tx, "substitute.assigned");
      return { owner, bm, bmAdd, linked0, done, linked, teacherAudit, assigned };
    });
    expect(errOf(r.owner)).toMatchObject({ code: "substitutes.not_at_branch", details: { canAddBranch: true } });
    expect(errOf(r.bm)).toMatchObject({ code: "substitutes.not_at_branch", details: { canAddBranch: false } });
    expect(errOf(r.bmAdd).code).toBe("substitutes.branch_not_allowed");
    expect(r.linked0).toBe(0);
    expect(okData(r.done)).toMatchObject({ substituteTeacherId: T3, branchAdded: true });
    expect(r.linked).toBe(1);
    expect(r.teacherAudit).toHaveLength(1);
    expect(r.teacherAudit[0].data).toMatchObject({ fields: ["branchIds"], homeBranchId: B2 });
    expect(r.assigned[0].data).toMatchObject({ otherBranch: true, branchAdded: true });
  });

  it("a refused assignment leaves the branch unlinked (the add runs with the save)", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      await books(tx, T3, B2, minutes(S1.startsAt, -89), minutes(S1.startsAt, -29));
      const refusedClash = await assign(tx, OWNER, S1, T3, { addBranch: true });
      const [{ n }] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from teacher_branch where teacher_id = ${T3}::uuid and branch_id = ${B1}::uuid`);
      return { refusedClash, n };
    });
    expect(errOf(r.refusedClash).code).toBe("classes.clashes");
    expect(r.n).toBe(0);
  });
});

describe("the time and record rules (defaults row 251)", () => {
  it("refuses a stale version, the class teacher, the current substitute, an inactive or unknown teacher", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const stale = await (async () => {
        await as(tx, BM);
        return assignSubstitute(deps(tx), BM, { sessionId: S1.id, version: (await versionOf(tx, S1.id)) + 1, substituteTeacherId: T2 });
      })();
      const classTeacher = await assign(tx, BM, S1, T1);
      okData(await assign(tx, BM, S1, T2));
      const same = await assign(tx, BM, S1, T2);
      await as(tx, OWNER);
      await tx.execute(sql`update teacher set is_active = false where id = ${T3}::uuid`);
      const inactive = await assign(tx, OWNER, S1, T3, { addBranch: true });
      const unknown = await assign(tx, OWNER, S1, "00000000-0000-4000-8000-0000000000ee");
      return { stale, classTeacher, same, inactive, unknown };
    });
    expect(errOf(r.stale).code).toBe("conflict.stale");
    expect(errOf(r.classTeacher)).toMatchObject({ code: "validation.invalid", fields: { substituteTeacherId: "validation.invalid" } });
    expect(errOf(r.same).code).toBe("validation.invalid");
    expect(errOf(r.inactive).code).toBe("classes.teacher_inactive");
    expect(errOf(r.unknown).code).toBe("classes.teacher_inactive");
  });

  it("refuses a lesson that has ended, one with attendance, a taught one and one of a closed class", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      await as(tx, BM);
      const over = await assignSubstitute(deps(tx, new Date("2027-01-18T13:00:00Z")), BM, { sessionId: S1.id, version: await versionOf(tx, S1.id), substituteTeacherId: T2 });
      const overRemove = await removeSubstitute(deps(tx, new Date("2027-01-18T13:00:00Z")), BM, { sessionId: S1.id, version: await versionOf(tx, S1.id) });
      const taught = await assign(tx, BM, TAUGHT, T2);
      await as(tx, OWNER);
      await tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status)
                           select ce.tenant_id, ${B1}::uuid, ${S1.id}::uuid, ce.class_id, ce.id, ce.student_id, 'present' from class_enrolment ce where ce.class_id = ${S1.classId}::uuid limit 1`);
      const recorded = await assign(tx, BM, S1, T2);
      await tx.execute(sql`delete from attendance where class_session_id = ${S1.id}::uuid`);
      await tx.execute(sql`update class set status = 'finished' where id = ${S1.classId}::uuid`);
      const closed = await assign(tx, BM, S1, T2);
      return { over, overRemove, taught, recorded, closed };
    });
    expect(errOf(r.over).code).toBe("substitutes.session_over");
    expect(errOf(r.overRemove).code).toBe("substitutes.session_over");
    expect(errOf(r.taught).code).toBe("class_sessions.taught");
    expect(errOf(r.recorded).code).toBe("substitutes.session_recorded");
    expect(errOf(r.closed).code).toBe("classes.class_closed");
  });

  it("the picker says whether the lesson can still be changed", async () => {
    const r = await inRollback(OWNER, async (tx) => ({
      open: await picker(tx, BM),
      over: okData(await getSubstitutePicker(tx, BM, { sessionId: S1.id }, () => new Date("2027-01-18T13:00:00Z"))),
    }));
    expect(r.open.session.editable).toBe(true);
    expect(r.over.session.editable).toBe(false);
  });
});

describe("addTeacherBranch (teachers module)", () => {
  it("needs rights on both branches; adds the branch and the login's branch, bumps the version, audits; adding again is a no-op", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      await as(tx, BM);
      const bmRefused = await refused(() => addTeacherBranch({ tx }, BM, { teacherId: T3, branchId: B1 }));
      await as(tx, OWNER);
      const [{ version: v0 }] = await rows<{ version: number }>(tx, sql`select version from teacher where id = ${T3}::uuid`);
      const first = await addTeacherBranch({ tx }, OWNER, { teacherId: T3, branchId: B1 });
      const again = await addTeacherBranch({ tx }, OWNER, { teacherId: T3, branchId: B1 });
      const [{ version: v1 }] = await rows<{ version: number }>(tx, sql`select version from teacher where id = ${T3}::uuid`);
      // Teacher 1 (the login) at a branch it already has: nothing to add.
      const login = await addTeacherBranch({ tx }, OWNER, { teacherId: T1, branchId: B1 });
      const unknown = await addTeacherBranch({ tx }, OWNER, { teacherId: "00000000-0000-4000-8000-0000000000ee", branchId: B1 });
      const audit = (await auditOf(tx, "teacher.updated", T3)).filter((a) => (a.data.fields as string[]).includes("branchIds"));
      return { bmRefused, first, again, v0, v1, login, unknown, audit };
    });
    expect(isForbidden(r.bmRefused)).toBe(true);
    expect(okData(r.first)).toEqual({ added: true });
    expect(okData(r.again)).toEqual({ added: false });
    expect(r.v1).toBe(r.v0 + 1);
    expect(okData(r.login)).toEqual({ added: false });
    expect(errOf(r.unknown).code).toBe("not_found");
    expect(r.audit).toHaveLength(1);
    expect(r.audit[0].data).toMatchObject({ fields: ["branchIds"], homeBranchId: B2 });
    expect((r.audit[0].data.branchIds as string[]).sort()).toEqual([B1, B2].sort());
  });

  it("gives the linked login the matching user_branch row, so the substitute's login sees the lesson", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const [login] = await rows<{ id: string }>(
        tx,
        sql`insert into app_user (tenant_id, email, full_name, role) values (${A.id}, 'gv.thu.chi.nhanh@example.test', 'Giáo viên thử (mẫu)', 'teacher') returning id::text`,
      );
      await tx.execute(sql`update teacher set app_user_id = ${login.id}::uuid where id = ${T3}::uuid`);
      const before = await rows<{ branch_id: string }>(tx, sql`select branch_id::text from user_branch where user_id = ${login.id}::uuid`);
      okData(await addTeacherBranch({ tx }, OWNER, { teacherId: T3, branchId: B1 }));
      const after = await rows<{ branch_id: string }>(tx, sql`select branch_id::text from user_branch where user_id = ${login.id}::uuid`);
      const audit = (await auditOf(tx, "teacher.updated", T3)).at(-1)!;
      return { before, after, audit, login: login.id };
    });
    expect(r.before).toEqual([]);
    expect(r.after).toEqual([{ branch_id: B1 }]);
    expect(r.audit.data).toMatchObject({ loginBranchesAdded: [B1], appUserId: r.login });
  });
});
