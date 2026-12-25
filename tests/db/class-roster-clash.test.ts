// Clash check when students are added to a class (issue #604, defaults rows 24, 222, 224, 259), as
// the APP role under row-level security: once the class has sessions, the students' other classes
// at the same times need a reason from a role in `schedule.clash_override_roles` (owner and branch
// manager by default); sales sees the clash and is refused; the override is audited as
// `class.clash_overridden` via `roster_added`. A class without sessions is not checked. Fixtures
// are written as the owner inside rolled-back transactions.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { addDays } from "@/features/classes/plan";
import { addStudentsToClass, previewRosterClashes } from "@/features/classes/roster";
import type { StaffContext } from "@/lib/auth/session";
import { todayIn } from "@/lib/format/date";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const [starters, b1Course] = A.records.courses;
const [T1] = A.records.schedule.teachers;
const TODAY = todayIn("Asia/Ho_Chi_Minh");
const d = (n: number) => addDays(TODAY, n);

function ctx(role: StaffRole, t = A, over: Partial<StaffContext> = {}): StaffContext {
  const u = t.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds, ...over };
}
const manager = () => ctx("branch_manager"); // branch 1
const manager2 = () => ctx("branch_manager", A, { branchIds: [B2] });
const sales = () => ctx("sales", A, { branchIds: [B1] });
const owner = () => ctx("owner");

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function rolledBack<T>(first: StaffContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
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
const as = (tx: Tx, c: StaffContext) => setRequestContext(tx, c);
const rows = async <T,>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? "ok" : r.error!.code);

let seq = 0;
async function newClass(tx: Tx, courseId: string, branchId = B1): Promise<string> {
  seq += 1;
  const [r] = await rows<{ id: string }>(tx, sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${branchId}, ${`Phòng KT604 ${seq}`}, 20) returning id`);
  const [c] = await rows<{ id: string }>(
    tx,
    sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, room_id, start_date, max_students, status)
        values (${A.id}, ${branchId}, ${courseId}, ${`KT604-${Date.now().toString(36)}-${seq}`.slice(0, 30)}, 'Lớp Kiểm Thử Trùng Lịch (Mẫu)', ${T1.id}, ${r.id}, ${d(10)}, 20, 'open') returning id`,
  );
  return c.id;
}
/** A session at `from` local time (UTC+7) on local day `day`. */
async function addSession(tx: Tx, classId: string, no: number, day: string, from = "18:00", to = "19:30") {
  await tx.execute(
    sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at)
        select ${A.id}, c.branch_id, c.id, ${no}, (${day}::date + ${from}::time) at time zone 'Asia/Ho_Chi_Minh', (${day}::date + ${to}::time) at time zone 'Asia/Ho_Chi_Minh'
          from class c where c.id = ${classId}`,
  );
}
async function enrolled(tx: Tx, courseId: string, branchId = B1) {
  seq += 1;
  const [s] = await rows<{ id: string }>(
    tx,
    sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${A.id}, ${branchId}, ${`KT604-${Date.now().toString(36)}-${seq}`}, ${`Học Viên Trùng Lịch ${seq} (Mẫu)`}) returning id`,
  );
  const [e] = await rows<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased) values (${A.id}, ${branchId}, ${s.id}, ${courseId}, ${d(-30)}, 24) returning id`,
  );
  return { studentId: s.id, enrolmentId: e.id };
}
const placeIn = (tx: Tx, classId: string, p: { studentId: string; enrolmentId: string }) =>
  tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
    values (${A.id}, (select branch_id from class where id = ${classId}), ${classId}, ${p.enrolmentId}, ${p.studentId}, ${d(-5)})`);

/** The target class (starters) has sessions on d(20) and d(22) at 18:00; the student's other class meets d(20) 18:30-20:00 (overlap). */
async function world(tx: Tx, opts: { otherDay?: string; otherFrom?: string; otherTo?: string; targetSessions?: boolean } = {}) {
  const target = await newClass(tx, starters.id);
  if (opts.targetSessions !== false) {
    await addSession(tx, target, 1, d(20));
    await addSession(tx, target, 2, d(22));
  }
  const other = await newClass(tx, b1Course.id);
  await addSession(tx, other, 1, opts.otherDay ?? d(20), opts.otherFrom ?? "18:30", opts.otherTo ?? "20:00");
  const student = await enrolled(tx, starters.id);
  // The student's place in the other class goes through its own enrolment of another course.
  const [e2] = await rows<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased) values (${A.id}, ${B1}, ${student.studentId}, ${b1Course.id}, ${d(-30)}, 12) returning id`,
  );
  await placeIn(tx, other, { studentId: student.studentId, enrolmentId: e2.id });
  return { target, other, student };
}
const input = (w: { target: string; student: { enrolmentId: string } }, extra: Record<string, unknown> = {}) => ({
  classId: w.target,
  enrolmentIds: [w.student.enrolmentId],
  joinedOn: d(15),
  ...extra,
});
const placed = async (tx: Tx, classId: string) => (await rows<{ n: number }>(tx, sql`select count(*)::int as n from class_enrolment where class_id = ${classId}`))[0].n;
const overrideAudits = (tx: Tx, classId: string) =>
  rows<{ data: Record<string, unknown>; entity_type: string; branch_id: string }>(
    tx,
    sql`select data, entity_type, branch_id::text from audit_log where action = 'class.clash_overridden' and entity_id = ${classId}`,
  );

describe("clash when adding students (#604)", () => {
  it("sales sees the clash and cannot continue, with or without a reason; nothing is written", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx);
      await as(tx, sales());
      const preview = await previewRosterClashes(tx, sales(), input(w));
      const plain = await addStudentsToClass({ tx }, sales(), input(w));
      const withReason = await addStudentsToClass({ tx }, sales(), input(w, { clashOverride: { reasonCode: "manager_decision" } }));
      return { preview, plain, withReason, n: await placed(tx, w.target), audits: await overrideAudits(tx, w.target) };
    });
    expect(r.preview.ok && r.preview.data.clashes.map((c) => c.kind)).toEqual(["student"]);
    expect(r.preview.ok && r.preview.data).toMatchObject({ needsOverride: true, canOverride: false, blocked: false, sessionCount: 2 });
    expect(code(r.plain)).toBe("classes.clashes");
    expect(r.plain.ok === false && (r.plain.error.details as { canOverride: boolean }).canOverride).toBe(false);
    expect(code(r.withReason)).toBe("classes.clash_override_not_allowed");
    expect(r.n).toBe(0);
    expect(r.audits).toEqual([]);
  });

  it("a branch manager and the owner pick a reason and continue; the override is audited via roster_added", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx);
      const w2 = await world(tx);
      await as(tx, manager());
      const preview = await previewRosterClashes(tx, manager(), input(w));
      const plain = await addStudentsToClass({ tx }, manager(), input(w));
      const done = await addStudentsToClass({ tx }, manager(), input(w, { clashOverride: { reasonCode: "family_agreed" } }));
      await as(tx, owner());
      const byOwner = await addStudentsToClass({ tx }, owner(), input(w2, { clashOverride: { reasonCode: "teacher_agreed" } }));
      const added = await rows<{ n: number }>(tx, sql`select count(*)::int as n from audit_log where action = 'class.student_added' and data->>'classId' = ${w.target}`);
      return { preview, plain, done, byOwner, n: await placed(tx, w.target), audits: await overrideAudits(tx, w.target), audits2: await overrideAudits(tx, w2.target), added, student: w.student.studentId };
    });
    expect(r.preview.ok && r.preview.data).toMatchObject({ needsOverride: true, canOverride: true });
    expect(code(r.plain)).toBe("classes.clashes");
    expect(r.done).toEqual({ ok: true, data: { added: 1, overMaximum: false } });
    expect(r.byOwner.ok).toBe(true);
    expect(r.n).toBe(1);
    expect(r.added[0].n).toBe(1);
    expect(r.audits).toHaveLength(1);
    expect(r.audits[0]).toMatchObject({ entity_type: "class", branch_id: B1 });
    expect(r.audits[0].data).toMatchObject({ via: "roster_added", reasonCode: "family_agreed", kinds: ["student"], studentIds: [r.student], clashCount: 1 });
    expect(r.audits2[0].data).toMatchObject({ via: "roster_added", reasonCode: "teacher_agreed" });
  });

  it("no clash: any planner adds without a reason, and a reason sent anyway writes no override entry", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      // The other class meets the day after the target's sessions' times only: 21:00-22:00 on d(20) does not overlap 18:00-19:30.
      const w = await world(tx, { otherFrom: "19:30", otherTo: "21:00" });
      await as(tx, sales());
      const preview = await previewRosterClashes(tx, sales(), input(w));
      const added = await addStudentsToClass({ tx }, sales(), input(w));
      await as(tx, owner());
      const w2 = await world(tx, { otherFrom: "19:30", otherTo: "21:00" });
      await as(tx, manager());
      const withReason = await addStudentsToClass({ tx }, manager(), input(w2, { clashOverride: { reasonCode: "other" } }));
      return { preview, added, withReason, audits: await overrideAudits(tx, w.target), audits2: await overrideAudits(tx, w2.target) };
    });
    expect(r.preview.ok && r.preview.data).toMatchObject({ clashes: [], needsOverride: false, sessionCount: 2 });
    expect(r.added.ok).toBe(true);
    expect(r.withReason.ok).toBe(true);
    expect(r.audits).toEqual([]);
    expect(r.audits2).toEqual([]);
  });

  it("a class without sessions is not checked; only sessions from the joined date count", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const none = await world(tx, { targetSessions: false });
      await as(tx, sales());
      const previewNone = await previewRosterClashes(tx, sales(), input(none));
      const addedNone = await addStudentsToClass({ tx }, sales(), input(none));
      // The clash is on d(20); joined on d(21) the student only has d(22) in this class: no overlap.
      await as(tx, owner());
      const late = await world(tx);
      await as(tx, sales());
      const addedLate = await addStudentsToClass({ tx }, sales(), input(late, { joinedOn: d(21) }));
      // A cancelled session is no clash either.
      await as(tx, owner());
      const cancelled = await world(tx);
      await tx.execute(sql`update class_session set status = 'cancelled' where class_id = ${cancelled.target} and sequence_no = 1`);
      await as(tx, sales());
      const addedCancelled = await addStudentsToClass({ tx }, sales(), input(cancelled));
      return { previewNone, addedNone, addedLate, addedCancelled };
    });
    expect(r.previewNone.ok && r.previewNone.data).toMatchObject({ clashes: [], needsOverride: false, sessionCount: 0 });
    expect(r.addedNone.ok).toBe(true);
    expect(r.addedLate.ok).toBe(true);
    expect(r.addedCancelled.ok).toBe(true);
  });

  it("the preview follows the add's visibility: another center, another branch, wrong roles", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx);
      const bClass = B.records.schedule.classes[0];
      await as(tx, manager2()); // branch 2 only: the class is at branch 1
      const otherBranch = await previewRosterClashes(tx, manager2(), input(w));
      await as(tx, manager());
      const otherCenter = await previewRosterClashes(tx, manager(), { classId: bClass.id, enrolmentIds: [w.student.enrolmentId], joinedOn: d(15) });
      const foreignEnrolment = await previewRosterClashes(tx, manager(), input(w, { enrolmentIds: ["00000000-0000-4000-8000-000000000001"] }));
      await as(tx, owner());
      const otherBranchStudent = await enrolled(tx, starters.id, B2);
      await as(tx, manager());
      const wrongBranch = await previewRosterClashes(tx, manager(), input(w, { enrolmentIds: [otherBranchStudent.enrolmentId] }));
      await as(tx, owner());
      const otherBranchPreview = await previewRosterClashes(tx, owner(), input(w, { enrolmentIds: [otherBranchStudent.enrolmentId] }));
      const bad = await previewRosterClashes(tx, manager(), { classId: w.target });
      const roles: Record<string, unknown> = {};
      for (const role of ["accountant", "hr", "teacher"] as const) {
        await as(tx, ctx(role));
        roles[role] = await previewRosterClashes(tx, ctx(role), input(w)).catch((e) => (e instanceof ForbiddenError ? "forbidden" : e));
        const added = await addStudentsToClass({ tx }, ctx(role), input(w)).catch((e) => (e instanceof ForbiddenError ? "forbidden" : e));
        roles[`${role}-add`] = added;
      }
      return { otherBranch, otherCenter, foreignEnrolment, wrongBranch, otherBranchPreview, bad, roles };
    });
    expect(code(r.otherBranch)).toBe("not_found");
    expect(code(r.otherCenter)).toBe("not_found");
    expect(code(r.foreignEnrolment)).toBe("not_found");
    expect(code(r.wrongBranch)).toBe("not_found");
    expect(code(r.otherBranchPreview)).toBe("classes.student_other_branch");
    expect(code(r.bad)).toBe("validation.invalid");
    for (const v of Object.values(r.roles)) expect(v).toBe("forbidden");
  });
  it("a student's own trial place in the class being joined is not a clash; a real clash is still found", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx, { otherDay: d(40) }); // the other class does not overlap
      await tx.execute(
        sql`insert into class_enrolment (tenant_id, branch_id, class_id, student_id, joined_on, left_on, tag)
            values (${A.id}, ${B1}, ${w.target}, ${w.student.studentId}, ${d(20)}, ${d(20)}, 'trial')`,
      );
      await as(tx, sales());
      const preview = await previewRosterClashes(tx, sales(), input(w));
      const added = await addStudentsToClass({ tx }, sales(), input(w));
      // Another class that really overlaps is still a clash.
      await as(tx, owner());
      const w2 = await world(tx);
      await tx.execute(
        sql`insert into class_enrolment (tenant_id, branch_id, class_id, student_id, joined_on, left_on, tag)
            values (${A.id}, ${B1}, ${w2.target}, ${w2.student.studentId}, ${d(20)}, ${d(20)}, 'trial')`,
      );
      await as(tx, sales());
      const real = await addStudentsToClass({ tx }, sales(), input(w2));
      return { preview, added, real };
    });
    expect(r.preview.ok && r.preview.data.clashes).toEqual([]);
    expect(code(r.added)).toBe("ok");
    expect(code(r.real)).toBe("classes.clashes");
  });
});
