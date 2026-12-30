// Message queue, templates, settings and portal links (issue #74, drizzle/0030_message_queue.sql,
// ADR 0011). Runs as the APP role unless stated otherwise. The generic checks (forced RLS,
// tenant_id NOT NULL, tenant-led index, rows in both tenants and none of the other, branch
// isolation of `message`, foreign-key indexes) run in tenancy.test.ts, branch-isolation.test.ts
// and schema-conventions.test.ts.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import {
  MESSAGE_RELATED_TYPE_OF,
  MESSAGE_RELATED_TYPES,
  MESSAGE_TYPES,
  MESSAGE_TYPES_BY_ROLE,
  STAFF_ROLES,
  type MessageType,
  type StaffRole,
} from "@/db/schema";
import { setRequestContext, withSystemActor, withTenant } from "@/db/tenant";
import { anonymousContext, type RequestContext } from "@/db/context";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { sentMessageSeedId } from "../../scripts/db/seed-lib.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);

const userOf = (role: StaffRole, t = A) => t.users.find((x) => x.role === role)!;
function staff(role: StaffRole, t = A, branchIds?: string[]): RequestContext {
  const u = userOf(role, t);
  return {
    tenantId: t.id,
    userId: u.id,
    role,
    branchIds: branchIds ?? (role === "owner" ? t.branches.map((b) => b.id) : u.branchIds),
  };
}
const system = (t = A): RequestContext => ({
  actorType: "system",
  tenantId: t.id,
  userId: null,
  role: null,
  branchIds: t.branches.map((b) => b.id),
});

let app: { db: Db; close: () => Promise<void> };
let owner: { db: Db; close: () => Promise<void> };

beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
  owner = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
  await owner?.close();
});

async function rows<T>(db: Db | Tx, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}
/** Rows written by an INSERT/UPDATE/DELETE without RETURNING (postgres.js result count). */
async function affected(db: Db | Tx, query: ReturnType<typeof sql>): Promise<number> {
  return ((await db.execute(query)) as unknown as { count: number }).count;
}

type PgErr = { code?: string; message: string };
async function pgError(p: Promise<unknown>): Promise<PgErr> {
  try {
    await p;
  } catch (e) {
    const err = e as { message: string; code?: string; cause?: { message?: string; code?: string } };
    return { code: err.cause?.code ?? err.code, message: err.cause?.message ?? err.message };
  }
  throw new Error("expected the query to fail");
}

class Rollback extends Error {}
/** Run `fn` inside withTenant and roll back, so tests leave the seed intact. */
async function inRolledBack<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>, db: Db = app.db): Promise<T> {
  let result: T | undefined;
  try {
    await withTenant(
      c,
      async (tx) => {
        result = await fn(tx);
        throw new Rollback();
      },
      db,
    );
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result as T;
}
const failsIn = (c: RequestContext, q: ReturnType<typeof sql>) => pgError(inRolledBack(c, (tx) => tx.execute(q)));
const count = async (c: RequestContext, q: ReturnType<typeof sql>) =>
  (await withTenant(c, (tx) => rows<{ n: number }>(tx, q), app.db))[0].n;

/** A student of `branchId` with a linked guardian; `enrolled`: with (or without) an enrolment there. */
function recipientIn(branchId: string, t = A, enrolled?: boolean) {
  const r = t.records;
  const link = r.studentGuardians.find(
    (l) =>
      r.students.find((s) => s.id === l.studentId)?.branchId === branchId &&
      (enrolled === undefined ||
        r.enrolments.some((e) => e.studentId === l.studentId && e.branchId === branchId) === enrolled),
  )!;
  return { studentId: link.studentId, guardianId: link.guardianId };
}

/**
 * A student of branch 2 with no enrolment at branch 1, never moved: not branch 1's to message. A
 * student who moved away keeps their old enrolment there (a branch transfer is the only move, 0067).
 */
function awayFromB1() {
  const r = A.records;
  const link = r.studentGuardians.find(
    (l) =>
      r.students.find((s) => s.id === l.studentId)?.branchId === B2 &&
      !r.week4.moves.some((m) => m.studentId === l.studentId) &&
      !r.enrolments.some((e) => e.studentId === l.studentId && e.branchId === B1),
  )!;
  return { studentId: link.studentId, guardianId: link.guardianId };
}

const MADE_UP_ID = "00000000-0000-4000-8000-0000000f0009";
/** The seed teacher's profile id (tenant A). */
const myTeacherId = (t = A) => t.records.schedule.teachers.find((x) => x.appUserId === userOf("teacher", t).id)!.id;
const isMine = (x: { teacherId: string; substituteTeacherId: string | null }, t = A) =>
  [x.teacherId, x.substituteTeacherId].includes(myTeacherId(t));

/** A message type of `role` about a record of `relatedType` (else any type about it, else absent_notice). */
function typeFor(role: StaffRole, relatedType: string): MessageType {
  const about = (list: readonly MessageType[]) => list.find((x) => MESSAGE_RELATED_TYPE_OF[x] === relatedType);
  return about(MESSAGE_TYPES_BY_ROLE[role]) ?? about(MESSAGE_TYPES) ?? "absent_notice";
}

/**
 * The seed record of the kind `type` is about, belonging to `studentId` in `branchId` (for a
 * teacher: one of their own sessions); a made-up id when there is none.
 */
function relatedFor(t: typeof A, role: StaffRole, branchId: string, type: MessageType, studentId: string) {
  const sc = t.records.schedule;
  const rt = MESSAGE_RELATED_TYPE_OF[type];
  const onRoster = (classId: string) => sc.classEnrolments.some((ce) => ce.classId === classId && ce.studentId === studentId);
  const session = sc.sessions.find((x) => x.branchId === branchId && onRoster(x.classId) && (role !== "teacher" || isMine(x, t)));
  const ids: Record<string, string | undefined> = {
    student: studentId,
    enrolment: t.records.enrolments.find((e) => e.studentId === studentId && e.branchId === branchId)?.id,
    absence_report: sc.absenceReports.find((a) => a.studentId === studentId && a.branchId === branchId)?.id,
    class_session: session?.id,
    lesson_report: sc.lessonReports.find((l) => l.branchId === branchId && onRoster(l.classId))?.id,
    exercise: sc.exercises.find((x) => x.branchId === branchId && onRoster(sc.lessonReports.find((l) => l.id === x.lessonReportId)!.classId))?.id,
  };
  return { type: rt, id: ids[rt] ?? MADE_UP_ID };
}

/**
 * The default recipient of `role` in `branchId`, with a linked guardian: for a teacher a student
 * on the roster of one of their own sessions there; for the others a student of the branch with
 * an enrolment there (the default payment reminder names it).
 */
function defaultRecipient(t: typeof A, role: StaffRole, branchId: string) {
  if (role !== "teacher") return recipientIn(branchId, t, true);
  const sc = t.records.schedule;
  const link = t.records.studentGuardians.find((l) =>
    sc.sessions.some(
      (x) =>
        x.branchId === branchId &&
        isMine(x, t) &&
        sc.classEnrolments.some((ce) => ce.classId === x.classId && ce.studentId === l.studentId),
    ),
  )!;
  return { studentId: link.studentId, guardianId: link.guardianId };
}

/**
 * The enqueue statement slice code runs on behalf of a staff member (#80), idempotent: a request
 * only, no params and no occasion. A teacher context enqueues student recipients only (it may
 * not see family links), so `kind` defaults to `student` for teachers. By default a type the
 * role may trigger (teacher: absent notice about their own session; others: payment reminder
 * about the student's enrolment), and the seed record that type is about (`relatedFor`);
 * `related` names another record (the type then follows it, `typeFor`).
 */
function enqueue(
  t: typeof A,
  role: StaffRole,
  branchId: string,
  {
    related = undefined as { type: string; id: string } | undefined,
    type = (related ? typeFor(role, related.type) : role === "teacher" ? "absent_notice" : "payment_reminder") as MessageType,
    kind = (role === "teacher" ? "student" : "guardian") as "guardian" | "student",
    recipient = defaultRecipient(t, role, branchId),
    extra = sql``,
    extraValues = sql``,
    requestedBy = userOf(role, t).id,
    onConflict = true,
  } = {},
) {
  const { studentId, guardianId } = recipient;
  const rel = related ?? relatedFor(t, role, branchId, type, studentId);
  return sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id,
                                  related_type, related_id, requested_by ${extra})
             values (${t.id}, ${branchId}, ${type}, ${kind}, ${studentId}, ${kind === "guardian" ? guardianId : null},
                     ${rel.type}, ${rel.id}, ${requestedBy} ${extraValues})
             ${onConflict ? sql`on conflict do nothing` : sql``}`;
}

const messageCount = sql`select count(*)::int as n from message`;

describe("grants", () => {
  it("gives the app role only the verbs each table needs", async () => {
    const r = await rows<{ table_name: string; privilege_type: string }>(
      owner.db,
      sql`select table_name, privilege_type from information_schema.role_table_grants
          where grantee = 'iem_app' and table_name in
            ('message', 'message_setting', 'message_template', 'message_template_default', 'portal_link_token')
          order by 1, 2`,
    );
    const by = (t: string) => r.filter((x) => x.table_name === t).map((x) => x.privilege_type);
    expect(by("message")).toEqual(["INSERT", "SELECT"]);
    expect(by("message_setting")).toEqual(["DELETE", "INSERT", "SELECT"]);
    expect(by("message_template")).toEqual(["INSERT", "SELECT"]);
    expect(by("message_template_default")).toEqual(["SELECT"]);
    // 0040_portal_links: links are created and used only through definers; DELETE (and SELECT of
    // tenant_id and expires_at, below) stays for the anonymous cleanup and the isolation suites.
    expect(by("portal_link_token")).toEqual(["DELETE"]);
    const cols = await rows<{ table_name: string; column_name: string }>(
      owner.db,
      sql`select table_name, column_name from information_schema.column_privileges
          where grantee = 'iem_app' and privilege_type = 'UPDATE' and table_name in
            ('message', 'message_template', 'portal_link_token')
          order by 1, 2`,
    );
    const upd = (t: string) => cols.filter((x) => x.table_name === t).map((x) => x.column_name);
    expect(upd("message")).toEqual(
      [
        // 0143 (#130): the approval decision (owner, branch manager; message_guard). The rules
        // filed with a message (rule_sending_mode, rule_enabled) are not updatable.
        "approval_decided_at",
        "approval_decided_by",
        "approval_decision",
        "attempts",
        "channel",
        "cost_vnd",
        "default_template_id",
        "last_attempt_at",
        "last_error_code",
        "provider_message_id",
        // 0096 (#131): the masked phone (worker) and the retry by hand (owner, branch manager; message_guard).
        "recipient_phone_masked",
        "rendered_text",
        "retried_at",
        "retried_by",
        "retry_error_code",
        "send_after",
        "sent_at",
        "status",
        "template_id",
        "template_revision",
        "updated_at",
      ].sort(),
    );
    expect(upd("message_template")).toEqual(["active", "updated_at"]);
    expect(upd("portal_link_token")).toEqual([]);
    const readable = await rows<{ column_name: string }>(
      owner.db,
      sql`select column_name from information_schema.column_privileges
          where grantee = 'iem_app' and privilege_type = 'SELECT' and table_name = 'portal_link_token'
          order by 1`,
    );
    expect(readable.map((x) => x.column_name)).toEqual(["expires_at", "tenant_id"]);
  });
});

describe("message: who reads (#74 AC3)", () => {
  it("the owner reads every branch, a branch manager only their branch", async () => {
    const all = await count(staff("owner"), messageCount);
    expect(all).toBeGreaterThanOrEqual(3);
    const bm = staff("branch_manager");
    expect(bm.branchIds).toEqual([B1]);
    const r = await withTenant(
      bm,
      (tx) => rows<{ branch_id: string }>(tx, sql`select distinct branch_id::text from message`),
      app.db,
    );
    expect(r.map((x) => x.branch_id)).toEqual([B1]);
    // A manager narrowed to branch 2 sees branch 2 only.
    const other = await withTenant(
      { ...bm, branchIds: [B2] },
      (tx) => rows<{ branch_id: string }>(tx, sql`select distinct branch_id::text from message`),
      app.db,
    );
    expect(other.map((x) => x.branch_id)).toEqual([B2]);
  });

  it.each(["teacher", "hr", "accountant", "sales"] as const)("%s reads no message, even of their own branch", async (role) => {
    expect(await count(staff(role), messageCount)).toBe(0);
  });

  it("the anonymous actor reads no message", async () => {
    expect(await count(anonymousContext(A.id), messageCount)).toBe(0);
  });

  it("the system actor reads every message of its tenant, none of another", async () => {
    const mine = await count(system(), messageCount);
    expect(mine).toBe(await count(staff("owner"), messageCount));
    const leak = await withSystemActor(
      A.id,
      (tx) =>
        rows<{ n: number }>(
          tx,
          sql`select count(*)::int as n from message where tenant_id = ${B.id} or id = ${sentMessageSeedId(B)}`,
        ),
      app.db,
    );
    expect(leak[0].n).toBe(0);
  });
});

describe("message: enqueue on behalf of staff (#80 AC1, AC6)", () => {
  it.each(["owner", "branch_manager", "accountant", "sales", "teacher"] as const)(
    "%s inserts a queued message for their branch, without reading it back",
    async (role) => {
      const ctx = staff(role);
      const branchId = ctx.branchIds[0];
      const r = await inRolledBack(ctx, async (tx) => ({
        first: await affected(tx, enqueue(A, role, branchId)),
        // Attendance saved twice: the same related record, type and recipient is skipped.
        second: await affected(tx, enqueue(A, role, branchId)),
      }));
      expect(r).toEqual({ first: 1, second: 0 });
    },
  );

  it("the duplicate is refused by the idempotency key without ON CONFLICT, also with no guardian", async () => {
    const { code } = await pgError(
      inRolledBack(staff("teacher"), async (tx) => {
        await tx.execute(enqueue(A, "teacher", B1, { onConflict: false }));
        await tx.execute(enqueue(A, "teacher", B1, { onConflict: false }));
      }),
    );
    expect(code).toBe("23505");
    const { studentId } = recipientIn(B1);
    const student = sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id,
                                             related_type, related_id)
                        values (${A.id}, ${B1}, 'lesson_report_ready', 'student', ${studentId}, 'lesson_report',
                                '00000000-0000-4000-8000-0000000f0002')`;
    const r = await pgError(
      inRolledBack(system(), async (tx) => {
        await tx.execute(student);
        await tx.execute(student);
      }),
    );
    expect(r.code).toBe("23505");
    // Another occasion of the same record (a reminder 7 days after the 14-day one) is a new message.
    const reminders = await inRolledBack(system(), async (tx) => {
      const ins = (occasion: string) =>
        affected(
          tx,
          sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, related_type, related_id, occasion)
              values (${A.id}, ${B1}, 'payment_reminder', 'student', ${studentId}, 'enrolment',
                      '00000000-0000-4000-8000-0000000f0003', ${occasion}) on conflict do nothing`,
        );
      return [await ins("d14"), await ins("d7"), await ins("d14")];
    });
    expect(reminders).toEqual([1, 1, 0]);
  });

  it("HR cannot enqueue", async () => {
    const r = await failsIn(staff("hr"), enqueue(A, "hr", B1));
    expect(r.message).toMatch(/row-level security/);
  });

  it("a staff member cannot enqueue for a branch outside their list", async () => {
    const bm = staff("branch_manager");
    const r = await failsIn(bm, enqueue(A, "branch_manager", B2));
    expect(r.message).toMatch(/row-level security/);
  });

  it("a staff member cannot queue a message to a family of another branch under their own branch (review of #74)", async () => {
    // The reproduced case: sales of branch 2 only, a payment reminder filed under branch 2 for a
    // student and guardian of branch 1.
    const sales = staff("sales");
    expect(sales.branchIds).toEqual([B2]);
    const other = recipientIn(B1);
    for (const kind of ["guardian", "student"] as const) {
      const r = await failsIn(sales, enqueue(A, "sales", B2, { type: "payment_reminder", kind, recipient: other }));
      expect(r.message, kind).toMatch(/row-level security/);
    }
    // Nor as the owner (every branch) or the system actor: the branch must be the student's.
    for (const c of [staff("owner"), system()]) {
      const q = enqueue(A, "owner", B2, {
        type: "payment_reminder",
        recipient: other,
        requestedBy: c.role ? userOf("owner").id : (null as unknown as string),
      });
      expect((await failsIn(c, q)).message, c.actorType ?? "owner").toMatch(/row-level security/);
    }
  });

  it("a guardian must be linked to the student; a teacher enqueues student recipients only", async () => {
    const { studentId } = recipientIn(B1);
    const stranger = A.records.guardians.find(
      (g) => !A.records.studentGuardians.some((l) => l.studentId === studentId && l.guardianId === g.id),
    )!;
    for (const c of [staff("owner"), staff("branch_manager"), system()]) {
      const q = enqueue(A, "owner", B1, {
        recipient: { studentId, guardianId: stranger.id },
        requestedBy: c.role ? userOf(c.role as StaffRole).id : (null as unknown as string),
      });
      expect((await failsIn(c, q)).message, c.role ?? "system").toMatch(/row-level security/);
    }
    const teacher = await failsIn(staff("teacher"), enqueue(A, "teacher", B1, { kind: "guardian" }));
    expect(teacher.message).toMatch(/row-level security/);
    expect(await inRolledBack(staff("teacher"), (tx) => affected(tx, enqueue(A, "teacher", B1)))).toBe(1);
  });

  it("after a transfer, the old branch may still message the student about its enrolment there", async () => {
    // A student of branch 1 with one enrolment there moves to branch 2 by a branch transfer (the
    // only way, 0067; enrolments keep their branch). Not the student the seed already sent a
    // consent request (seedMessages: the first link), nor one of the seed's own transfers.
    const r1 = A.records;
    const moved = r1.studentGuardians.find(
      (l) =>
        l.studentId !== recipientIn(B1).studentId &&
        r1.students.find((s) => s.id === l.studentId)?.branchId === B1 &&
        r1.enrolments.filter((e) => e.studentId === l.studentId && e.branchId === B1).length === 1 &&
        r1.courses.find((c) => c.id === r1.enrolments.find((e) => e.studentId === l.studentId && e.branchId === B1)!.courseId)!.branchIds.includes(B2) &&
        !r1.week4.transfers.some((t) => r1.enrolments.find((e) => e.id === t.fromEnrolmentId)?.studentId === l.studentId) &&
        !r1.week4.moves.some((m) => m.studentId === l.studentId),
    )!;
    const enrolmentThere = r1.enrolments.find((e) => e.studentId === moved.studentId && e.branchId === B1)!;
    const r = await inRolledBack(staff("owner"), async (tx) => {
      expect((await pgError(tx.transaction((sp) => sp.execute(sql`update student set branch_id = ${B2} where id = ${moved.studentId}`)))).message).toMatch(
        /a student changes branch only by a branch transfer/,
      );
      await tx.execute(sql`select * from app_transfer_enrolment(${enrolmentThere.id}::uuid, ${enrolmentThere.courseId}::uuid, ${B2}::uuid,
                             '2026-11-09'::date, '2026-11-09'::date, null::integer, 1000000::bigint, null::uuid, 0::bigint, 0::bigint,
                             0::integer, 'Chuyển cơ sở (mẫu)', ${crypto.randomUUID()}::uuid)`);
      await setRequestContext(tx, staff("branch_manager")); // branch 1 only
      const oldBranch = await affected(
        tx,
        enqueue(A, "branch_manager", B1, {
          type: "overdue_reminder",
          recipient: moved,
          related: { type: "enrolment", id: enrolmentThere.id },
        }),
      );
      await setRequestContext(tx, staff("sales")); // branch 2 only: the new home branch
      const newBranch = await affected(tx, enqueue(A, "sales", B2, { type: "consent_request", recipient: moved }));
      return { oldBranch, newBranch };
    });
    expect(r).toEqual({ oldBranch: 1, newBranch: 1 });
    // Without an enrolment at branch 1, a student of branch 2 is not branch 1's to message.
    const unenrolled = awayFromB1();
    const refused = await pgError(
      inRolledBack(staff("owner"), async (tx) => {
        await setRequestContext(tx, staff("branch_manager"));
        await tx.execute(enqueue(A, "branch_manager", B1, { type: "overdue_reminder", recipient: unenrolled }));
      }),
    );
    expect(refused.message).toMatch(/row-level security/);
  });

  it("the related record is of a known type, for every actor", async () => {
    const { studentId } = recipientIn(B1);
    for (const type of ["class", "payment_schedule", "Student", ""]) {
      const q = sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, related_type, related_id)
                    values (${A.id}, ${B1}, 'payment_reminder', 'student', ${studentId}, ${type}, ${studentId})`;
      expect((await failsIn(system(), q)).message, type).toMatch(/message_related_type_check/);
    }
  });

  describe("a staff request names a related record of the student, in the message's branch (review of #74)", () => {
    const sc = A.records.schedule;
    const homeB1 = (id: string) => A.records.students.find((s) => s.id === id)?.branchId === B1;
    const onRoster = (classId: string, id: string) => sc.classEnrolments.some((ce) => ce.classId === classId && ce.studentId === id);
    // X: a branch-1 student on the roster of a class with a lesson report and an exercise.
    const exercise = sc.exercises.find((x) => {
      const lr = sc.lessonReports.find((l) => l.id === x.lessonReportId)!;
      return x.branchId === B1 && sc.classEnrolments.some((ce) => ce.classId === lr.classId && homeB1(ce.studentId));
    })!;
    const report = sc.lessonReports.find((l) => l.id === exercise.lessonReportId)!;
    const session = sc.sessions.find((x) => x.id === report.classSessionId)!;
    const X = sc.classEnrolments.find((ce) => ce.classId === report.classId && homeB1(ce.studentId))!.studentId;
    const xEnrolment = A.records.enrolments.find((e) => e.studentId === X && e.branchId === B1)!;
    // Y: another branch-1 student, not on that class's roster, with an absence report of their own.
    const absence = sc.absenceReports.find((a) => a.branchId === B1 && a.studentId !== X && homeB1(a.studentId) && !onRoster(report.classId, a.studentId))!;
    const Y = absence.studentId;
    // A message about the student themselves is a consent request, to a guardian (CHECKs): a
    // guardian other than the one the seed already asked (seedMessages), else any.
    const seeded = recipientIn(B1);
    const links = (id: string) => A.records.studentGuardians.filter((l) => l.studentId === id);
    const guardianOf = (id: string) =>
      (links(id).find((l) => !(l.studentId === seeded.studentId && l.guardianId === seeded.guardianId)) ?? links(id)[0])
        .guardianId;
    const Z = A.records.studentGuardians.find((l) => homeB1(l.studentId) && l.studentId !== seeded.studentId)!.studentId;
    const as = (studentId: string, related: { type: string; id: string }, role: StaffRole = "owner") =>
      related.type === "student"
        ? enqueue(A, role, B1, { kind: "guardian", recipient: { studentId, guardianId: guardianOf(studentId) }, related })
        : enqueue(A, role, B1, { kind: "student", recipient: { studentId, guardianId: "" }, related });
    const own: [string, string, { type: string; id: string }][] = [
      ["Z", Z, { type: "student", id: Z }],
      ["X", X, { type: "enrolment", id: xEnrolment.id }],
      ["X", X, { type: "class_session", id: session.id }],
      ["X", X, { type: "lesson_report", id: report.id }],
      ["X", X, { type: "exercise", id: exercise.id }],
      ["Y", Y, { type: "absence_report", id: absence.id }],
    ];

    it("the seed fixture has what the cases need", () => {
      expect([X, Y, Z, xEnrolment, absence].every(Boolean)).toBe(true);
      expect(X).not.toBe(Y);
    });

    it.each(own)("accepts %s's own %j", async (_who, studentId, related) => {
      expect(await inRolledBack(staff("owner"), (tx) => affected(tx, as(studentId, related)))).toBe(1);
    });

    it("refuses made-up ids of every type (no 50 reminders under random ids)", async () => {
      const made = "00000000-0000-4000-8000-0000000f0001";
      for (const type of ["student", "enrolment", "class_session", "lesson_report", "exercise", "absence_report"]) {
        const r = await failsIn(staff("owner"), as(X, { type, id: made }));
        expect(r.message, type).toMatch(/row-level security/);
      }
    });

    it("refuses another student's record (X's data would be rendered to Y's family)", async () => {
      for (const [, owner, related] of own) {
        const other = owner === X ? Y : X;
        for (const role of ["owner", "branch_manager", "accountant"] as const) {
          const q = as(other, related, role);
          const r = await failsIn(staff(role), q);
          expect(r.message, `${role} ${JSON.stringify(related)}`).toMatch(/row-level security/);
        }
      }
    });

    it("refuses a record of the student in another branch than the message's", async () => {
      // X's enrolment of branch 1 named on a message filed under branch 2 by the owner (all branches).
      const r = await failsIn(
        staff("owner"),
        enqueue(A, "owner", B2, { kind: "student", recipient: { studentId: X, guardianId: "" }, related: { type: "enrolment", id: xEnrolment.id } }),
      );
      expect(r.message).toMatch(/row-level security/);
    });

    it("a teacher names only their own sessions, lesson reports and exercises", async () => {
      const me = sc.teachers.find((t) => t.appUserId === userOf("teacher").id)!.id;
      const mine = (x: { teacherId: string; substituteTeacherId: string | null }) => me === x.teacherId || me === x.substituteTeacherId;
      const pick = (isMine: boolean) => {
        const s = sc.sessions.find((x) => x.branchId === B1 && mine(x) === isMine && sc.classEnrolments.some((ce) => ce.classId === x.classId))!;
        return { session: s, studentId: sc.classEnrolments.find((ce) => ce.classId === s.classId)!.studentId };
      };
      const ok = pick(true);
      const other = pick(false);
      const ask = (p: typeof ok) =>
        enqueue(A, "teacher", B1, { recipient: { studentId: p.studentId, guardianId: "" }, related: { type: "class_session", id: p.session.id } });
      expect(await inRolledBack(staff("teacher"), (tx) => affected(tx, ask(ok)))).toBe(1);
      expect((await failsIn(staff("teacher"), ask(other))).message).toMatch(/row-level security/);
      // The owner may name the other teacher's session.
      const byOwner = enqueue(A, "owner", B1, { kind: "student", recipient: { studentId: other.studentId, guardianId: "" }, related: { type: "class_session", id: other.session.id } });
      expect(await inRolledBack(staff("owner"), (tx) => affected(tx, byOwner))).toBe(1);
    });

    it("a teacher cannot name an absence report or an enrolment, not even through the definer directly (S1, review of #74)", async () => {
      // The definer bypasses the iem_app-only absence_report_select; it repeats its condition.
      const belongs = (c: RequestContext, type: string, id: string, studentId: string) =>
        withTenant(
          c,
          async (tx) =>
            (await rows<{ ok: boolean }>(tx, sql`select app_message_related_belongs(${type}, ${id}, ${studentId}, ${B1}) as ok`))[0].ok,
          app.db,
        );
      expect(await belongs(staff("owner"), "absence_report", absence.id, Y)).toBe(true);
      expect(await belongs(staff("branch_manager"), "absence_report", absence.id, Y)).toBe(true);
      expect(await belongs(staff("teacher"), "absence_report", absence.id, Y)).toBe(false);
      expect(await belongs(staff("owner"), "enrolment", xEnrolment.id, X)).toBe(true);
      expect(await belongs(staff("teacher"), "enrolment", xEnrolment.id, X)).toBe(false);
      // The teacher's own app role does not read absence reports either.
      expect(await count(staff("teacher"), sql`select count(*)::int as n from absence_report`)).toBe(0);
      // And the insert is refused (the type is not a teacher's, and the record check fails).
      const q = enqueue(A, "teacher", B1, {
        type: "absence_confirmation",
        recipient: { studentId: Y, guardianId: "" },
        related: { type: "absence_report", id: absence.id },
      });
      expect((await failsIn(staff("teacher"), q)).message).toMatch(/row-level security/);
    });

    it("the system actor is not checked at insert (the worker re-checks before rendering, ADR 0011 §3)", async () => {
      const q = sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, related_type, related_id)
                    values (${A.id}, ${B1}, 'lesson_report_ready', 'student', ${Y}, 'lesson_report', ${report.id})`;
      expect(await inRolledBack(system(), (tx) => affected(tx, q))).toBe(1);
    });
  });

  describe("who may trigger which type (review of #74: no tuition messages from teachers)", () => {
    it("app_message_type_allowed is MESSAGE_TYPES_BY_ROLE, for every role and type; no other actor", async () => {
      const allowed = async (c: RequestContext) =>
        (
          await withTenant(
            c,
            (tx) =>
              rows<{ t: string }>(
                tx,
                sql`select t from unnest(${sql.raw(`array[${MESSAGE_TYPES.map((x) => `'${x}'`).join(", ")}]`)}::text[]) as t
                    where app_message_type_allowed(t) order by t`,
              ),
            app.db,
          )
        ).map((x) => x.t);
      for (const role of STAFF_ROLES) {
        expect(await allowed(staff(role)), role).toEqual([...MESSAGE_TYPES_BY_ROLE[role]].sort());
      }
      for (const c of [system(), anonymousContext(A.id)]) expect(await allowed(c), c.actorType).toEqual([]);
      // Tuition messages only for roles that read tuition (roles.md).
      for (const type of ["payment_reminder", "overdue_reminder", "renewal_reminder"] as const) {
        for (const role of ["teacher", "hr"] as const) {
          expect((MESSAGE_TYPES_BY_ROLE[role] as readonly string[]).includes(type), `${role} ${type}`).toBe(false);
        }
      }
    });

    it("a teacher cannot enqueue a payment, overdue or renewal reminder about a student of their own session", async () => {
      const { studentId } = defaultRecipient(A, "teacher", B1);
      const enrolment = A.records.enrolments.find((e) => e.studentId === studentId && e.branchId === B1)!;
      expect(enrolment).toBeDefined();
      for (const type of ["payment_reminder", "overdue_reminder", "renewal_reminder"] as const) {
        const q = enqueue(A, "teacher", B1, { type, related: { type: "enrolment", id: enrolment.id } });
        expect((await failsIn(staff("teacher"), q)).message, type).toMatch(/row-level security/);
      }
      // Nor by pairing a type of theirs with the enrolment (CHECK, every actor).
      // (RLS is checked before CHECKs, so the teacher sees the policy refusal; the system actor the CHECK.)
      const paired = enqueue(A, "teacher", B1, { type: "absent_notice", related: { type: "enrolment", id: enrolment.id } });
      expect((await failsIn(staff("teacher"), paired)).message).toMatch(/row-level security/);
      const bySystem = sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, related_type, related_id)
                           values (${A.id}, ${B1}, 'absent_notice', 'student', ${studentId}, 'enrolment', ${enrolment.id})`;
      expect((await failsIn(system(), bySystem)).message).toMatch(/message_type_related_check/);
      // The same student, about their own session: accepted.
      expect(await inRolledBack(staff("teacher"), (tx) => affected(tx, enqueue(A, "teacher", B1)))).toBe(1);
      // The branch manager may send the reminder about that enrolment.
      const bm = enqueue(A, "branch_manager", B1, {
        type: "overdue_reminder",
        recipient: recipientIn(B1, A, true),
      });
      expect(await inRolledBack(staff("branch_manager"), (tx) => affected(tx, bm))).toBe(1);
    });

    it("each role enqueues its own types and is refused the others", async () => {
      const cases: [StaffRole, string, MessageType, boolean][] = [
        ["accountant", B1, "payment_reminder", true],
        ["accountant", B1, "overdue_reminder", true],
        ["accountant", B1, "renewal_reminder", false],
        ["accountant", B1, "consent_request", false],
        ["sales", B2, "renewal_reminder", true],
        ["sales", B2, "consent_request", true],
        ["sales", B2, "schedule_change", false],
        ["sales", B2, "absent_notice", false],
        // 0133 (#139): only the system job files schedule_change (about a schedule_notice).
        ["teacher", B1, "schedule_change", false],
        ["teacher", B1, "absent_notice", true],
        ["teacher", B1, "makeup_reminder", true],
        ["teacher", B1, "consent_request", false],
      ];
      // A consent request to a guardian the seed has not asked yet (seedMessages: the first link).
      const unasked = (branchId: string) =>
        A.records.studentGuardians.find(
          (l) => l.studentId !== recipientIn(branchId).studentId && A.records.students.find((s) => s.id === l.studentId)?.branchId === branchId,
        )!;
      for (const [role, branchId, type, ok] of cases) {
        const q = enqueue(A, role, branchId, type === "consent_request" ? { type, recipient: unasked(branchId) } : { type });
        if (ok) expect(await inRolledBack(staff(role), (tx) => affected(tx, q)), `${role} ${type}`).toBe(1);
        else expect((await failsIn(staff(role), q)).message, `${role} ${type}`).toMatch(/row-level security/);
      }
    });

    it("every type names its own kind of related record, for every actor", async () => {
      const { studentId } = recipientIn(B1);
      for (const type of MESSAGE_TYPES) {
        for (const relatedType of MESSAGE_RELATED_TYPES.filter((r) => r !== MESSAGE_RELATED_TYPE_OF[type])) {
          const occasion = type === "absence_follow_up" ? "q1" : "";
          const q = sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id, occasion)
                        values (${A.id}, ${B1}, ${type}, 'guardian', ${studentId}, ${recipientIn(B1).guardianId}, ${relatedType}, ${MADE_UP_ID}, ${occasion})`;
          expect((await failsIn(system(), q)).message, `${type} ${relatedType}`).toMatch(/message_type_related_check/);
        }
      }
    });
  });

  it("a consent request goes to a guardian, never to the student", async () => {
    const { studentId } = recipientIn(B1);
    const q = sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, related_type, related_id)
                  values (${A.id}, ${B1}, 'consent_request', 'student', ${studentId}, 'student', ${studentId})`;
    expect((await failsIn(system(), q)).message).toMatch(/message_consent_request_check/);
    const r = await failsIn(staff("owner"), enqueue(A, "owner", B1, { type: "consent_request", kind: "student" }));
    expect(r.message).toMatch(/message_consent_request_check/);
  });

  it("staff cannot store text, params, an occasion, a status, a cost or another requester (no arbitrary text to families)", async () => {
    // Sales of branch 2 would succeed with the plain request (first case), so each refusal is
    // the column's own.
    const ctx = staff("sales");
    expect(ctx.branchIds).toEqual([B2]);
    expect(await inRolledBack(ctx, (tx) => affected(tx, enqueue(A, "sales", B2)))).toBe(1);
    const cases = [
      { extra: sql`, params`, extraValues: sql`, '{"so_tien": "Chuyển khoản tại https://example.invalid"}'::jsonb` },
      { extra: sql`, params`, extraValues: sql`, '{"ngay": "2026-12-01"}'::jsonb` },
      { extra: sql`, occasion`, extraValues: sql`, 'o1'` },
      { extra: sql`, occasion`, extraValues: sql`, 'd14'` },
      { extra: sql`, rendered_text`, extraValues: sql`, 'Nội dung tùy ý'` },
      { extra: sql`, status`, extraValues: sql`, 'sent'` },
      { extra: sql`, status`, extraValues: sql`, 'waiting_approval'` },
      { extra: sql`, channel`, extraValues: sql`, 'sms'` },
      { extra: sql`, cost_vnd`, extraValues: sql`, 0` },
      { extra: sql`, attempts`, extraValues: sql`, 1` },
      { extra: sql`, provider_message_id`, extraValues: sql`, 'x'` },
      { extra: sql`, template_id, template_revision`, extraValues: sql`, ${"00000000-0000-4000-800a-" + A.id.slice(-12)}::uuid, 1` },
      { requestedBy: userOf("owner").id },
    ];
    for (const c of cases) {
      const r = await failsIn(ctx, enqueue(A, "sales", B2, c));
      expect(r.message, JSON.stringify(c.requestedBy ?? "")).toMatch(/row-level security/);
    }
  });

  it("staff cannot update or delete messages, not even the owner", async () => {
    for (const role of ["owner", "branch_manager", "teacher"] as const) {
      // The one update an owner or branch manager may attempt is the single retry of a failed
      // message (#131, covered by its own tests); other test files may have left such a message
      // committed, so it is left out here instead of relying on there being none.
      const n = await inRolledBack(staff(role), (tx) =>
        affected(
          tx,
          sql`update message set status = 'skipped_disabled', last_error_code = null
              where not (status = 'failed' and retried_at is null)`,
        ),
      );
      expect(n, role).toBe(0);
      const del = await failsIn(staff(role), sql`delete from message`);
      expect(del.code, role).toBe("42501");
    }
    // Nor the recipient, type or params, for anyone using the app role (column grants).
    const r = await failsIn(system(), sql`update message set params = '{}'::jsonb`);
    expect(r.code).toBe("42501");
    const sys = await failsIn(system(), sql`delete from message`);
    expect(sys.code).toBe("42501");
  });
});

describe("message: the worker (system actor, #80 AC5, AC7, AC8)", () => {
  it("sends a queued message and records channel, text, cost and provider id", async () => {
    const r = await inRolledBack(system(), async (tx) => {
      const [m] = await rows<{ id: string }>(
        tx,
        sql`select id from message where status = 'queued' and branch_id = ${B2} limit 1`,
      );
      await tx.execute(sql`update message set status = 'sending', attempts = attempts + 1, last_attempt_at = now() where id = ${m.id}`);
      await tx.execute(
        sql`update message set status = 'sent', channel = 'fake', rendered_text = 'Nội dung mẫu', cost_vnd = 0,
                               provider_message_id = 'fake-1', sent_at = now() where id = ${m.id}`,
      );
      return rows<{ status: string; attempts: number; cost_vnd: number }>(
        tx,
        sql`select status, attempts, cost_vnd::int from message where id = ${m.id}`,
      );
    });
    expect(r).toEqual([{ status: "sent", attempts: 1, cost_vnd: 0 }]);
  });

  it("a sent message is final; a sent message needs its channel, text and cost", async () => {
    const id = sentMessageSeedId(A);
    for (const set of [sql`status = 'queued', sent_at = null`, sql`cost_vnd = 100`, sql`attempts = 2`]) {
      const r = await failsIn(system(), sql`update message set ${set} where id = ${id}`);
      expect(r.message).toMatch(/is final/);
    }
    const missing = await failsIn(
      system(),
      sql`update message set status = 'sent', sent_at = now() where status = 'queued' and branch_id = ${B1}`,
    );
    expect(missing.message).toMatch(/message_sent_check/);
    const failed = await failsIn(system(), sql`update message set status = 'failed' where status = 'queued'`);
    expect(failed.message).toMatch(/message_failed_check/);
  });

  it("attempts never go down; a stored provider id is never replaced", async () => {
    const twice = (first: ReturnType<typeof sql>, second: ReturnType<typeof sql>) =>
      pgError(
        inRolledBack(system(), async (tx) => {
          await tx.execute(sql`update message set ${first} where status = 'queued' and branch_id = ${B1}`);
          await tx.execute(sql`update message set ${second} where status = 'queued' and branch_id = ${B1}`);
        }),
      );
    expect((await twice(sql`attempts = 2`, sql`attempts = 1`)).message).toMatch(/only change its delivery state/);
    expect((await twice(sql`provider_message_id = 'a'`, sql`provider_message_id = 'b'`)).message).toMatch(
      /only change its delivery state/,
    );
  });

  it("the owner role (definer functions, the seed) cannot change a message's recipient either", async () => {
    const r = await pgError(
      withTenant(
        system(),
        (tx) => tx.execute(sql`update message set params = '{"x": "y"}'::jsonb where status = 'queued'`),
        owner.db,
      ),
    );
    expect(r.message).toMatch(/only change its delivery state/);
  });

  it("a job for tenant A cannot read or write tenant B's messages", async () => {
    const id = sentMessageSeedId(B);
    const r = await inRolledBack(system(A), async (tx) => ({
      read: (await rows<{ n: number }>(tx, sql`select count(*)::int as n from message where id = ${id}`))[0].n,
      updated: await affected(tx, sql`update message set send_after = now() where tenant_id = ${B.id}`),
    }));
    expect(r).toEqual({ read: 0, updated: 0 });
    const ins = await failsIn(system(A), enqueue(B, "owner", B.branches[0].id, { requestedBy: null as unknown as string }));
    expect(ins.message).toMatch(/row-level security/);
  });
});

describe("app_message_recipient (system actor only)", () => {
  it("returns the guardian's phone, the link, the branch, the recipient choice and the latest messages consent", async () => {
    const id = sentMessageSeedId(A);
    const [got] = await withTenant(
      system(),
      (tx) => rows<Record<string, unknown>>(tx, sql`select * from app_message_recipient(${id})`),
      app.db,
    );
    // The same facts read the staff way, as the owner (seed students: message_recipient parent).
    const [want] = await withTenant(
      staff("owner"),
      (tx) =>
        rows<Record<string, unknown>>(
          tx,
          sql`select 'guardian' as recipient_kind, g.phone, true as linked, s.branch_id = m.branch_id as in_branch,
                     s.message_recipient, s.message_recipient in ('parent', 'both') as recipient_allowed,
                     s.status as student_status,
                     (select c.decision from consent_record c where c.student_id = m.student_id and c.scope = 'messages'
                       order by c.occurred_at desc, c.id desc limit 1) as messages_consent
              from message m join guardian g on g.id = m.guardian_id join student s on s.id = m.student_id
              where m.id = ${id}`,
        ),
      app.db,
    );
    expect(got).toEqual(want);
    expect(got).toMatchObject({ in_branch: true, message_recipient: "parent", recipient_allowed: true });
    expect(got.phone).toEqual(expect.any(String));
  });

  /**
   * As the owner: enqueue a guardian and a student message for a branch-1 student, apply
   * `change` (link removed, recipient choice, branch move), then read both as the worker.
   */
  async function recipientsAfter(
    change: (tx: Tx, studentId: string, guardianId: string) => Promise<unknown>,
    who = recipientIn(B1),
    db: Db = app.db,
  ) {
    const { studentId, guardianId } = who;
    const ids = ["00000000-0000-4000-800c-000000000001", "00000000-0000-4000-800c-000000000002"];
    return inRolledBack(system(), async (tx) => {
      // A system job's reminders (not checked at insert), then the change as the owner.
      await tx.execute(
        sql`insert into message (id, tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id)
            values (${ids[0]}, ${A.id}, ${B1}, 'renewal_reminder', 'guardian', ${studentId}, ${guardianId}, 'enrolment', ${MADE_UP_ID}),
                   (${ids[1]}, ${A.id}, ${B1}, 'renewal_reminder', 'student', ${studentId}, null, 'enrolment', ${MADE_UP_ID})`,
      );
      await setRequestContext(tx, staff("owner"));
      await change(tx, studentId, guardianId);
      const [phones] = await rows<{ guardian: string | null; student: string | null }>(
        tx,
        sql`select (select phone from guardian where id = ${guardianId}) as guardian,
                   (select phone from student where id = ${studentId}) as student`,
      );
      await setRequestContext(tx, system());
      const got = await rows<{
        recipient_kind: string;
        phone: string | null;
        linked: boolean;
        in_branch: boolean;
        message_recipient: string;
        recipient_allowed: boolean;
      }>(
        tx,
        sql`select r.recipient_kind, r.phone, r.linked, r.in_branch, r.message_recipient, r.recipient_allowed
            from unnest(array[${ids[0]}, ${ids[1]}]::uuid[]) as m(id) cross join lateral app_message_recipient(m.id) r order by 1`,
      );
      return { got, phones };
    }, db);
  }

  it("reports a guardian no longer linked, and gives no phone for it", async () => {
    const { got, phones } = await recipientsAfter((tx, studentId, guardianId) =>
      tx.execute(sql`delete from student_guardian where student_id = ${studentId} and guardian_id = ${guardianId}`),
    );
    expect(got).toEqual([
      { recipient_kind: "guardian", phone: null, linked: false, in_branch: true, message_recipient: "parent", recipient_allowed: true },
      // Default "parent": the student is not a recipient.
      { recipient_kind: "student", phone: null, linked: true, in_branch: true, message_recipient: "parent", recipient_allowed: false },
    ]);
    expect(phones.guardian).toEqual(expect.any(String));
  });

  it("follows the student's message_recipient (parent, student, both)", async () => {
    const setTo = (v: string) => (tx: Tx, studentId: string) =>
      tx.execute(sql`update student set message_recipient = ${v}, phone = coalesce(phone, '0900000001') where id = ${studentId}`);
    const student = await recipientsAfter(setTo("student"));
    expect(student.got.map((x) => [x.recipient_kind, x.recipient_allowed, x.phone])).toEqual([
      ["guardian", false, null],
      ["student", true, student.phones.student],
    ]);
    expect(student.phones.student).toEqual(expect.any(String));
    const both = await recipientsAfter(setTo("both"));
    expect(both.got.map((x) => [x.recipient_kind, x.recipient_allowed, x.phone])).toEqual([
      ["guardian", true, both.phones.guardian],
      ["student", true, both.phones.student],
    ]);
  });

  it("the consent request goes to a guardian whatever the student chose", async () => {
    const { studentId } = recipientIn(B1);
    const r = await inRolledBack(staff("owner"), async (tx) => {
      await tx.execute(sql`update student set message_recipient = 'student' where id = ${studentId}`);
      await setRequestContext(tx, system());
      return rows<{ recipient_allowed: boolean; phone: string | null }>(
        tx,
        sql`select r.recipient_allowed, r.phone from message m cross join lateral app_message_recipient(m.id) r
            where m.message_type = 'consent_request' and m.student_id = ${studentId} and m.recipient_kind = 'guardian'`,
      );
    });
    expect(r.length).toBeGreaterThan(0);
    for (const x of r) expect(x).toEqual({ recipient_allowed: true, phone: expect.any(String) });
  });

  it("never allows a consent request to the student, even if the CHECK were gone", async () => {
    // As the owner role in a rolled-back transaction: drop the CHECK, store the row the CHECK
    // forbids, and ask the worker's function.
    const { studentId } = recipientIn(B1);
    const id = "00000000-0000-4000-800c-000000000003";
    const r = await inRolledBack(
      system(),
      async (tx) => {
        await tx.execute(sql`alter table message drop constraint message_consent_request_check`);
        await tx.execute(sql`update student set message_recipient = 'both', phone = coalesce(phone, '0900000001') where id = ${studentId}`);
        await tx.execute(
          sql`insert into message (id, tenant_id, branch_id, message_type, recipient_kind, student_id, related_type, related_id)
              values (${id}, ${A.id}, ${B1}, 'consent_request', 'student', ${studentId}, 'student', ${studentId})`,
        );
        return rows<{ recipient_allowed: boolean; phone: string | null }>(
          tx,
          sql`select recipient_allowed, phone from app_message_recipient(${id})`,
        );
      },
      owner.db,
    );
    expect(r).toEqual([{ recipient_allowed: false, phone: null }]);
  });

  it("reports a student who left the message's branch, and gives no phone", async () => {
    // A student of branch 1 without an enrolment there (else that enrolment keeps them in it). Since
    // 0067 a student changes branch only by a branch transfer, which leaves an enrolment behind, so
    // the app cannot reach this state; it is made as the owner role, with the transfer's marker
    // (app_message_recipient is a definer: it answers the same for either role).
    const { got } = await recipientsAfter(
      async (tx, studentId) => {
        await tx.execute(sql`select set_config('app.student_branch_move', ${studentId}, true)`);
        await tx.execute(sql`update student set branch_id = ${B2} where id = ${studentId}`);
      },
      recipientIn(B1, A, false),
      owner.db,
    );
    expect(got.map((x) => [x.recipient_kind, x.in_branch, x.phone])).toEqual([
      ["guardian", false, null],
      ["student", false, null],
    ]);
  });

  it("refuses every other actor, and finds nothing of another tenant", async () => {
    const id = sentMessageSeedId(A);
    for (const c of [staff("owner"), staff("branch_manager"), staff("teacher"), anonymousContext(A.id)]) {
      const r = await failsIn(c, sql`select * from app_message_recipient(${id})`);
      expect(r.code, c.role ?? "anonymous").toBe("42501");
    }
    const other = await count(system(B), sql`select count(*)::int as n from app_message_recipient(${id})`);
    expect(other).toBe(0);
  });

  it("does not widen what the app role reads as the system actor", async () => {
    for (const table of ["student", "guardian", "student_guardian", "consent_record"]) {
      expect(await count(system(), sql`select count(*)::int as n from ${sql.identifier(table)}`), table).toBe(0);
    }
  });
});

describe("message_setting and app_message_rules (#74 AC2, defaults rows 2 and 53)", () => {
  const rules = (type: string, at: string) =>
    sql`select message_type, sending_mode, enabled, quiet_hours_start::text, quiet_hours_end::text, time_zone,
               to_char(quiet_until at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') as quiet_until
          from app_message_rules(${type}, ${at}::timestamptz)`;
  type Rule = {
    message_type: string;
    sending_mode: string;
    enabled: boolean;
    quiet_hours_start: string;
    quiet_hours_end: string;
    time_zone: string;
    quiet_until: string | null;
  };
  const read = (c: RequestContext, type: string, at: string) =>
    withTenant(c, async (tx) => (await rows<Rule>(tx, rules(type, at)))[0], app.db);

  it("defaults: automatic, enabled, quiet 21:00-07:00 in the tenant's time zone", async () => {
    const r = await read(staff("teacher"), "absent_notice", "2026-12-08T05:00:00Z"); // 12:00 local
    expect(r).toEqual({
      message_type: "absent_notice",
      sending_mode: "automatic",
      enabled: true,
      quiet_hours_start: "21:00:00",
      quiet_hours_end: "07:00:00",
      time_zone: "Asia/Ho_Chi_Minh",
      quiet_until: null,
    });
  });

  it("a stored setting wins (the seed holds homework reminders for approval)", async () => {
    const r = await read(system(), "homework_reminder", "2026-12-08T05:00:00Z");
    expect([r.sending_mode, r.enabled]).toEqual(["staff_approval", true]);
  });

  it("inside quiet hours, quiet_until is when they end (across midnight)", async () => {
    // 22:30 local on 8 Dec -> 07:00 local on 9 Dec = 00:00 UTC on 9 Dec.
    expect((await read(system(), "absent_notice", "2026-12-08T15:30:00Z")).quiet_until).toEqual(
      "2026-12-09T00:00:00Z",
    );
    // 06:59 local on 9 Dec -> 07:00 local the same day.
    expect((await read(system(), "absent_notice", "2026-12-08T23:59:00Z")).quiet_until).toEqual(
      "2026-12-09T00:00:00Z",
    );
    // 21:00 sharp is quiet, 07:00 sharp is not.
    expect((await read(system(), "absent_notice", "2026-12-08T14:00:00Z")).quiet_until).not.toBeNull();
    expect((await read(system(), "absent_notice", "2026-12-09T00:00:00Z")).quiet_until).toBeNull();
  });

  it("reads the quiet-hours tenant settings; equal start and end means no quiet hours", async () => {
    const r = await inRolledBack(staff("owner"), async (tx) => {
      await tx.execute(
        sql`insert into tenant_setting (tenant_id, key, value) values
              (${A.id}, 'messaging.quiet_hours_start_minute', '780'::jsonb),
              (${A.id}, 'messaging.quiet_hours_end_minute', '840'::jsonb)`,
      );
      const inside = (await rows<Rule>(tx, rules("absent_notice", "2026-12-08T06:30:00Z")))[0]; // 13:30 local
      const night = (await rows<Rule>(tx, rules("absent_notice", "2026-12-08T15:30:00Z")))[0]; // 22:30 local
      await tx.execute(sql`update tenant_setting set value = '780'::jsonb where key = 'messaging.quiet_hours_end_minute'`);
      const none = (await rows<Rule>(tx, rules("absent_notice", "2026-12-08T06:30:00Z")))[0];
      return { inside: [inside.quiet_hours_start, inside.quiet_until], night: night.quiet_until, none: none.quiet_until };
    });
    expect(r).toEqual({ inside: ["13:00:00", "2026-12-08T07:00:00Z"], night: null, none: null });
  });

  it("knows every message type and refuses an unknown one", async () => {
    for (const type of MESSAGE_TYPES) {
      expect((await read(system(), type, "2026-12-08T05:00:00Z")).message_type).toBe(type);
    }
    const r = await failsIn(system(), sql`select * from app_message_rules('newsletter')`);
    expect(r.code).toBe("22023");
  });

  it("returns nothing without a tenant", async () => {
    const r = await rows<{ n: number }>(app.db, sql`select count(*)::int as n from app_message_rules('absent_notice')`);
    expect(r[0].n).toBe(0);
  });

  it("only the owner writes settings, stamped with their own id", async () => {
    const ins = (by: string) =>
      sql`insert into message_setting (tenant_id, message_type, sending_mode, updated_by)
          values (${A.id}, 'schedule_change', 'staff_approval', ${by})`;
    expect(await inRolledBack(staff("owner"), (tx) => affected(tx, ins(userOf("owner").id)))).toBe(1);
    expect((await failsIn(staff("owner"), ins(userOf("branch_manager").id))).message).toMatch(/row-level security/);
    for (const role of ["branch_manager", "accountant", "sales", "teacher", "hr"] as const) {
      expect((await failsIn(staff(role), ins(userOf(role).id))).message, role).toMatch(/row-level security/);
      const n = await inRolledBack(staff(role), (tx) => affected(tx, sql`update message_setting set enabled = false`));
      expect(n, role).toBe(0);
    }
    expect((await failsIn(system(), ins(userOf("owner").id))).message).toMatch(/row-level security/);
  });
});

describe("message templates (#74 AC1)", () => {
  // A built-in row committed for these tests (inactive, so it never competes with real ones)
  // and removed afterwards, both by the owner role without a tenant context (the template sync).
  const DEFAULT_ID = "00000000-0000-4000-800d-000000000999";
  beforeAll(async () => {
    await owner.db.execute(
      sql`insert into message_template_default (id, message_type, channel, revision, body, parameters, active)
          values (${DEFAULT_ID}, 'renewal_reminder', 'sms', 999, 'Mẫu {ten_hoc_vien}', array['ten_hoc_vien'], false)
          on conflict (id) do nothing`,
    );
  });
  afterAll(async () => {
    await owner.db.execute(sql`delete from message_template_default where id = ${DEFAULT_ID}`);
  });

  it("built-in defaults: every app context of a tenant reads them, no context without a tenant", async () => {
    const q = sql`select count(*)::int as n from message_template_default where id = ${DEFAULT_ID}`;
    for (const c of [staff("teacher"), system(), anonymousContext(A.id), staff("owner", B)]) {
      expect(await count(c, q)).toBe(1);
    }
    expect((await rows<{ n: number }>(app.db, q))[0].n).toBe(0);
  });

  it("built-in defaults: the app never writes them; the owner role only outside a tenant", async () => {
    const ins = sql`insert into message_template_default (message_type, channel, revision, body)
                    values ('renewal_reminder', 'zalo', 998, 'Mẫu')`;
    expect((await failsIn(staff("owner"), ins)).code).toBe("42501");
    expect((await failsIn(system(), sql`update message_template_default set body = 'x'`)).code).toBe("42501");
    // The owner role inside a tenant context (a definer function, the seed) is refused by RLS.
    const inTenant = await pgError(withTenant(system(), (tx) => tx.execute(ins), owner.db));
    expect(inTenant.message).toMatch(/row-level security/);
    const changed = await withTenant(
      system(),
      (tx) => affected(tx, sql`update message_template_default set body = 'x' where id = ${DEFAULT_ID}`),
      owner.db,
    );
    expect(changed).toBe(0);
  });

  it("built-in defaults: even the template sync cannot rewrite a stored revision, only switch it", async () => {
    // The owner role without a tenant context (the sync of #82), in a rolled-back transaction.
    const run = (q: ReturnType<typeof sql>) =>
      pgError(
        owner.db.transaction(async (tx) => {
          await tx.execute(q);
          throw new Rollback();
        }),
      );
    for (const set of [sql`body = 'Mẫu khác'`, sql`parameters = array['ngay']`, sql`revision = 997`, sql`channel = 'zalo'`]) {
      expect((await run(sql`update message_template_default set ${set} where id = ${DEFAULT_ID}`)).message).toMatch(
        /cannot be rewritten/,
      );
    }
    expect((await run(sql`update message_template_default set active = false where id = ${DEFAULT_ID}`)).message).toBe(
      "",
    );
  });

  it("a message can name a built-in template with its revision, not a tenant one at the same time", async () => {
    const r = await inRolledBack(system(), (tx) =>
      affected(
        tx,
        sql`update message set default_template_id = ${DEFAULT_ID}, template_revision = 999
            where status = 'queued' and branch_id = ${B1}`,
      ),
    );
    expect(r).toBeGreaterThan(0);
    const both = await failsIn(
      system(),
      sql`update message set default_template_id = ${DEFAULT_ID}, template_id = ${"00000000-0000-4000-800a-" + A.id.slice(-12)},
                             template_revision = 1 where status = 'queued' and branch_id = ${B1}`,
    );
    expect(both.message).toMatch(/message_template_check/);
    const noRevision = await failsIn(
      system(),
      sql`update message set default_template_id = ${DEFAULT_ID} where status = 'queued' and branch_id = ${B1}`,
    );
    expect(noRevision.message).toMatch(/message_template_check/);
  });

  const override = (by: string, revision = 2, body = "Mẫu riêng: {ten_hoc_vien}") =>
    sql`insert into message_template (tenant_id, message_type, channel, revision, body, parameters, created_by, active)
        values (${A.id}, 'absent_notice', 'sms', ${revision}, ${body}, array['ten_hoc_vien'], ${by}, false)`;

  it("tenant overrides: every staff role and the worker read them; only the owner adds or switches revisions", async () => {
    for (const c of [staff("teacher"), staff("hr"), system()]) {
      expect(await count(c, sql`select count(*)::int as n from message_template`)).toBeGreaterThanOrEqual(1);
    }
    expect(await inRolledBack(staff("owner"), (tx) => affected(tx, override(userOf("owner").id)))).toBe(1);
    expect((await failsIn(staff("owner"), override(userOf("branch_manager").id))).message).toMatch(/row-level security/);
    for (const role of ["branch_manager", "accountant", "sales", "teacher", "hr"] as const) {
      expect((await failsIn(staff(role), override(userOf(role).id))).message, role).toMatch(/row-level security/);
      const n = await inRolledBack(staff(role), (tx) => affected(tx, sql`update message_template set active = false`));
      expect(n, role).toBe(0);
    }
    expect((await failsIn(system(), override(userOf("owner").id))).message).toMatch(/row-level security/);
  });

  it("a stored revision's text never changes; one active revision per type and channel; no deletes", async () => {
    expect((await failsIn(staff("owner"), sql`update message_template set body = 'Khác'`)).code).toBe("42501");
    // Not even by the owner role (a definer function, a script) in the tenant's context.
    const asOwnerRole = await pgError(
      withTenant(staff("owner"), (tx) => tx.execute(sql`update message_template set body = 'Khác', parameters = '{}'`), owner.db),
    );
    expect(asOwnerRole.message).toMatch(/cannot be rewritten/);
    expect((await failsIn(staff("owner"), sql`delete from message_template`)).code).toBe("42501");
    const second = await pgError(
      inRolledBack(staff("owner"), async (tx) => {
        await tx.execute(override(userOf("owner").id));
        await tx.execute(sql`update message_template set active = true where revision = 2`);
      }),
    );
    expect(second.code).toBe("23505");
    // Switching: deactivate the old revision, then activate the new one.
    const switched = await inRolledBack(staff("owner"), async (tx) => {
      await tx.execute(override(userOf("owner").id));
      await tx.execute(sql`update message_template set active = false where revision = 1`);
      return affected(tx, sql`update message_template set active = true where revision = 2`);
    });
    expect(switched).toBe(1);
  });

  it("rejects malformed templates", async () => {
    const ownerId = userOf("owner").id;
    for (const [q, check] of [
      [override(ownerId, 3, "   "), "message_template_body_check"],
      [override(ownerId, 0), "message_template_revision_check"],
      [
        sql`insert into message_template (tenant_id, message_type, channel, revision, body, parameters, created_by)
            values (${A.id}, 'absent_notice', 'sms', 5, 'Mẫu', array['Tên học viên'], ${ownerId})`,
        "message_template_parameters_check",
      ],
      [
        sql`insert into message_template (tenant_id, message_type, channel, revision, body, zalo_template_id, created_by)
            values (${A.id}, 'absent_notice', 'sms', 5, 'Mẫu', '12345', ${ownerId})`,
        "message_template_zalo_template_id_check",
      ],
    ] as const) {
      expect((await failsIn(staff("owner"), q)).message).toMatch(check);
    }
  });
});

describe("portal_link_token (#74 AC4; access narrowed by 0040)", () => {
  // Since 0040 the app role neither reads, inserts nor updates link rows: the definers
  // app_portal_link_create / app_portal_link_redeem do (tests/db/portal-links.test.ts). The table's
  // CHECKs, guard and policies still bind those definers (owner role, FORCE RLS), so they are
  // tested here as the owner role in the same request contexts.
  const HASH = "ab".repeat(32);
  const create = (t = A, hash = HASH, extra = sql``, extraValues = sql``) =>
    sql`insert into portal_link_token (tenant_id, portal_account_id, target_path, token_hash, sent_to_phone, expires_at ${extra})
        values (${t.id}, ${t.records.portalAccount.id}, '/portal/bao-cao', ${hash}, ${t.records.portalAccount.phone}, now() + interval '7 days' ${extraValues})`;
  const tokenCount = sql`select count(*)::int as n from portal_link_token`;
  const ownerFailsIn = (c: RequestContext, q: ReturnType<typeof sql>) =>
    pgError(inRolledBack(c, (tx) => tx.execute(q), owner.db));
  const ownerCount = async (c: RequestContext, q: ReturnType<typeof sql>) =>
    (await withTenant(c, (tx) => rows<{ n: number }>(tx, q), owner.db))[0].n;

  it("stores only the hash of the token", async () => {
    const r = await rows<{ column_name: string }>(
      owner.db,
      sql`select column_name from information_schema.columns where table_name = 'portal_link_token' order by 1`,
    );
    expect(r.map((x) => x.column_name)).toEqual(
      ["created_at", "expires_at", "id", "message_id", "portal_account_id", "sent_to_phone", "target_path", "tenant_id", "token_hash", "used_at"],
    );
    expect((await ownerFailsIn(system(), create(A, "not-a-hash"))).message).toMatch(/portal_link_token_token_hash_check/);
  });

  it("the app role reads, creates and changes no link in any context", async () => {
    for (const c of [staff("owner"), staff("branch_manager"), staff("teacher"), system(), anonymousContext(A.id)]) {
      const label = c.role ?? c.actorType;
      expect((await failsIn(c, create())).message, label).toMatch(/permission denied/);
      expect((await failsIn(c, sql`select token_hash from portal_link_token`)).message, label).toMatch(/permission denied/);
      expect((await failsIn(c, sql`update portal_link_token set used_at = now()`)).message, label).toMatch(/permission denied/);
    }
  });

  it("policies: only the system actor inserts; the anonymous actor and the owner role as system read", async () => {
    for (const role of ["owner", "branch_manager", "teacher"] as const) {
      expect(await ownerCount(staff(role), tokenCount), role).toBe(0);
      expect((await ownerFailsIn(staff(role), create())).message, role).toMatch(/row-level security/);
    }
    expect(await ownerCount(anonymousContext(A.id), tokenCount)).toBeGreaterThanOrEqual(1);
    // Since 0040 the system actor reads and updates links when the current user is the owner
    // role (app_portal_link_create ends a message's earlier links); the app role has neither
    // privilege, so a job running as the app role still reads and updates none.
    expect(await ownerCount(system(), tokenCount)).toBeGreaterThanOrEqual(1);
    const r = await inRolledBack(
      system(),
      async (tx) => ({
        created: await affected(tx, create()),
        updated: await affected(tx, sql`update portal_link_token set expires_at = now() + interval '1 second' where token_hash = ${HASH}`),
        deleted: await affected(tx, sql`delete from portal_link_token`),
      }),
      owner.db,
    );
    expect(r).toEqual({ created: 1, updated: 1, deleted: 0 });
    // The system branch names the owner role, so the app role in a system context would see no
    // row even if it were granted the privileges by mistake.
    const [pol] = await rows<{ q: string }>(
      owner.db,
      sql`select qual as q from pg_policies where tablename = 'portal_link_token' and policyname = 'portal_link_token_update'`,
    );
    expect(pol.q).toMatch(/'system'[^]*iem_owner/);
    expect((await ownerFailsIn(anonymousContext(A.id), create())).message).toMatch(/row-level security/);
  });

  it("a link lives at most 30 days", async () => {
    const long = sql`insert into portal_link_token (tenant_id, portal_account_id, target_path, token_hash, sent_to_phone, expires_at)
                     values (${A.id}, ${A.records.portalAccount.id}, '/portal', ${HASH}, ${A.records.portalAccount.phone}, now() + interval '30 days 1 second')`;
    expect((await ownerFailsIn(system(), long)).message).toMatch(/portal_link_token_expires_check/);
    const max = sql`insert into portal_link_token (tenant_id, portal_account_id, target_path, token_hash, sent_to_phone, expires_at)
                    values (${A.id}, ${A.records.portalAccount.id}, '/portal', ${HASH}, ${A.records.portalAccount.phone}, now() + interval '30 days')`;
    expect(await inRolledBack(system(), (tx) => affected(tx, max), owner.db)).toBe(1);
  });

  it("a link is used once and never made unused or extended (guard, every role)", async () => {
    const r = await inRolledBack(
      system(),
      async (tx) => {
        await tx.execute(create());
        await setRequestContext(tx, anonymousContext(A.id));
        const used = await affected(tx, sql`update portal_link_token set used_at = now() where token_hash = ${HASH} and used_at is null`);
        const fail = (q: ReturnType<typeof sql>) => pgError(tx.transaction(async (sp) => sp.execute(q)));
        return {
          used,
          reset: (await fail(sql`update portal_link_token set used_at = null where token_hash = ${HASH}`)).message,
          later: (await fail(sql`update portal_link_token set expires_at = expires_at + interval '1 day' where token_hash = ${HASH}`)).message,
          otherCenter: await (async () => {
            await setRequestContext(tx, anonymousContext(B.id));
            return (await rows<{ n: number }>(tx, sql`select count(*)::int as n from portal_link_token where token_hash = ${HASH}`))[0].n;
          })(),
        };
      },
      owner.db,
    );
    expect(r.used).toBe(1);
    // (Re-stamping at a later now() is refused too; one transaction has one now().)
    for (const m of [r.reset, r.later]) expect(m).toMatch(/used now \(once\) or expire sooner/);
    expect(r.otherCenter).toBe(0);
  });

  it("the anonymous cleanup deletes only used or expired links, filtering by expiry", async () => {
    // The app role's cleanup statement (it can read tenant_id and expires_at only).
    const cleanup = await inRolledBack(anonymousContext(A.id), (tx) =>
      affected(tx, sql`delete from portal_link_token where expires_at < now() - interval '30 days'`),
    );
    expect(cleanup).toBe(0);
    expect((await failsIn(anonymousContext(A.id), sql`delete from portal_link_token where token_hash = ${HASH}`)).message).toMatch(
      /permission denied/,
    );
    // The delete policy (every role): live links stay, used and expired ones go.
    const r = await inRolledBack(
      system(),
      async (tx) => {
        await tx.execute(create());
        await tx.execute(create(A, "cd".repeat(32)));
        await tx.execute(sql`alter table portal_link_token disable trigger portal_link_token_guard`);
        await tx.execute(
          sql`insert into portal_link_token (tenant_id, portal_account_id, target_path, token_hash, sent_to_phone, created_at, expires_at)
              values (${A.id}, ${A.records.portalAccount.id}, '/portal', ${"ef".repeat(32)}, ${A.records.portalAccount.phone}, now() - interval '2 days', now() - interval '1 day')`,
        );
        await tx.execute(sql`alter table portal_link_token enable trigger portal_link_token_guard`);
        await setRequestContext(tx, anonymousContext(A.id));
        const hashes = sql`(${HASH}, ${"cd".repeat(32)}, ${"ef".repeat(32)})`;
        const first = await affected(tx, sql`delete from portal_link_token where token_hash in ${hashes}`);
        await tx.execute(sql`update portal_link_token set used_at = now() where token_hash = ${HASH}`);
        const second = await affected(tx, sql`delete from portal_link_token where token_hash in ${hashes}`);
        return { first, second };
      },
      owner.db,
    );
    expect(r).toEqual({ first: 1, second: 1 });
  });

  it("a new link starts unused; the target is a portal path", async () => {
    const used = await ownerFailsIn(system(), create(A, HASH, sql`, used_at`, sql`, now()`));
    expect(used.message).toMatch(/starts unused/);
    for (const path of ["//evil.example/x", "https://evil.example", "portal", "/a\\b", "/x y", "/staff", "/portal/../staff", "/portal//x"]) {
      const r = await ownerFailsIn(
        system(),
        sql`insert into portal_link_token (tenant_id, portal_account_id, target_path, token_hash, sent_to_phone, expires_at)
            values (${A.id}, ${A.records.portalAccount.id}, ${path}, ${HASH}, ${A.records.portalAccount.phone}, now() + interval '1 day')`,
      );
      expect(r.message, path).toMatch(/portal_link_token_target_path_check/);
    }
  });

  it("a job for tenant A cannot create a link of tenant B; tenant A's sign-in context sees none of B", async () => {
    expect(
      await ownerCount(anonymousContext(A.id), sql`select count(*)::int as n from portal_link_token where tenant_id = ${B.id}`),
    ).toBe(0);
    expect((await ownerFailsIn(system(A), create(B))).message).toMatch(/row-level security|foreign key/);
  });
});

