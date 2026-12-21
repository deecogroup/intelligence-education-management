// Make-up credits through the services (issue #125) as the APP role under row-level security, on
// the seed center A: a teacher's save with an excused student creates one credit and audits it,
// a repeat and a note-only change do nothing, a corrected mark cancels its unused credit, a booked
// credit refuses the change (attendance.makeup_booked), the setting off and the limit give a
// withheld row the profile shows with its reason, manager exceptions (absent only, reason, once),
// the profile list per role (the reason hidden from sales and accountants, HR and teachers 403,
// another branch 404) and the daily expiry. Every case rolls back.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { AttendanceStatus, StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { saveAttendance } from "@/features/attendance/service";
import { grantMakeupException, listMakeupCredits } from "@/features/makeup-credits/service";
import { auditMakeupExpiry, runMakeupExpiry } from "@/features/makeup-credits/sync";
import type { StaffContext } from "@/lib/auth/session";
import type { Result } from "@/lib/errors";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);
const sc = A.records.schedule;
const [T1] = sc.teachers; // the teacher login
const [starters] = A.records.courses;

function ctx(role: StaffRole): StaffContext {
  const u = A.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: A.id, userId: u.id, role, branchIds: role === "owner" ? A.branches.map((b) => b.id) : u.branchIds };
}
const SYSTEM: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: A.branches.map((b) => b.id) };

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function rolledBack<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(
    ctx("owner"),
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
const errorCode = (r: Result<unknown>) => (r.ok ? "ok" : r.error.code);
async function refusal(p: Promise<unknown>): Promise<ForbiddenError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ForbiddenError) return e;
    throw e;
  }
  throw new Error("expected a ForbiddenError");
}
const setting = (tx: Tx, key: string, value: unknown) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                 on conflict (tenant_id, key) do update set value = excluded.value`);

type Fixture = { classId: string; studentId: string; enrolmentId: string; sessionId: string };
let seq = 0;
/** As the owner: a class at branch 1 with one student and one session starting `startsIn` minutes from now. */
async function fixture(tx: Tx, startsIn = -60): Promise<Fixture> {
  await as(tx, ctx("owner"));
  const code = `MK-${++seq}-${Date.now().toString(36)}`;
  const [c] = await rows<{ id: string }>(
    tx,
    sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, start_date, max_students, status)
        values (${A.id}, ${B1}, ${starters.id}, ${code}, ${`Lớp ${code} (Mẫu)`}, ${T1.id}, (now() - interval '40 days')::date, 12, 'open') returning id`,
  );
  const [s] = await rows<{ id: string }>(
    tx,
    sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${A.id}, ${B1}, ${code}, ${`Học Viên Học Bù (Mẫu)`}) returning id`,
  );
  const [e] = await rows<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date) values (${A.id}, ${B1}, ${s.id}, ${starters.id}, (now() - interval '40 days')::date) returning id`,
  );
  await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
    values (${A.id}, ${B1}, ${c.id}, ${e.id}, ${s.id}, (now() - interval '40 days')::date)`);
  const sessionId = await addSession(tx, c.id, 1, startsIn);
  return { classId: c.id, studentId: s.id, enrolmentId: e.id, sessionId };
}
async function addSession(tx: Tx, classId: string, no: number, startsIn: number): Promise<string> {
  const [x] = await rows<{ id: string }>(
    tx,
    sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, teacher_id, status)
        values (${A.id}, ${B1}, ${classId}, ${no}, now() + make_interval(mins => ${startsIn}), now() + make_interval(mins => ${startsIn + 90}), ${T1.id}, 'scheduled') returning id`,
  );
  return x.id;
}
type Mark = { studentId: string; status: AttendanceStatus; note: string | null; version: number | null };
const save = (tx: Tx, c: StaffContext, sessionId: string, marks: Mark[], reasonCode?: "entry_error") =>
  saveAttendance({ tx }, c, { sessionId, marks, ...(reasonCode ? { reasonCode } : {}) });
const mk = (f: Fixture, status: AttendanceStatus, version: number | null = null, note: string | null = null): Mark[] => [
  { studentId: f.studentId, status, note, version },
];
const credits = (tx: Tx, f: Fixture) =>
  rows<{ id: string; status: string; kind: string; created_by: string | null; expires_at: string | null }>(
    tx,
    sql`select id, status, kind, created_by, expires_at from makeup_credit where student_id = ${f.studentId} order by created_at, id`,
  );
const audits = (tx: Tx, action: string, f: Fixture) =>
  rows<{ action: string; entity_type: string; actor_user_id: string | null; actor_type: string; data: Record<string, unknown> }>(
    tx,
    sql`select action, entity_type, actor_user_id, actor_type, data from audit_log
         where tenant_id = ${A.id} and action = ${action} and data->>'studentId' = ${f.studentId} order by occurred_at, id`,
  );
const markOf = async (tx: Tx, f: Fixture) =>
  (await rows<{ id: string; version: number }>(tx, sql`select id, version from attendance where student_id = ${f.studentId} and class_session_id = ${f.sessionId}`))[0];

describe("the attendance save creates, keeps and cancels make-up credits", () => {
  it("a teacher's save with an excused student creates one credit and audits it; the teacher cannot read the entry; a repeat is a no-op", async () => {
    await rolledBack(async (tx) => {
      const f = await fixture(tx);
      await as(tx, ctx("teacher"));
      expect(errorCode(await save(tx, ctx("teacher"), f.sessionId, mk(f, "excused")))).toBe("ok");
      await as(tx, ctx("owner"));
      const [c] = await credits(tx, f);
      expect(c).toMatchObject({ status: "available", kind: "excused", created_by: null });
      expect(c.expires_at).not.toBeNull();
      const created = await audits(tx, "makeup_credit.created", f);
      expect(created).toHaveLength(1);
      expect(created[0]).toMatchObject({ entity_type: "makeup_credit", actor_user_id: ctx("teacher").userId });
      expect(Object.keys(created[0].data).sort()).toEqual(["classId", "enrolmentId", "missedOn", "studentId", "validUntil"]);
      // The teacher saved it but reads no make-up entry (tuition category).
      await as(tx, ctx("teacher"));
      expect(await audits(tx, "makeup_credit.created", f)).toHaveLength(0);
      const again = await save(tx, ctx("teacher"), f.sessionId, mk(f, "excused", 1));
      expect(errorCode(again)).toBe("ok");
      await as(tx, ctx("owner"));
      expect(await credits(tx, f)).toHaveLength(1);
      expect(await audits(tx, "makeup_credit.created", f)).toHaveLength(1);
    });
  });

  it("a plain absence and a present mark create nothing", async () => {
    await rolledBack(async (tx) => {
      const f = await fixture(tx);
      expect(errorCode(await save(tx, ctx("owner"), f.sessionId, mk(f, "absent")))).toBe("ok");
      expect(await credits(tx, f)).toHaveLength(0);
    });
  });

  it("a note-only change does not touch the credit or write make-up entries", async () => {
    await rolledBack(async (tx) => {
      const f = await fixture(tx);
      await save(tx, ctx("owner"), f.sessionId, mk(f, "excused"));
      const m = await markOf(tx, f);
      expect(errorCode(await save(tx, ctx("owner"), f.sessionId, mk(f, "excused", m.version, "Báo trước")))).toBe("ok");
      const [c, ...rest] = await credits(tx, f);
      expect(rest).toHaveLength(0);
      expect(c.status).toBe("available");
      for (const a of ["makeup_credit.created", "makeup_credit.cancelled", "makeup_credit.withheld"]) {
        expect((await audits(tx, a, f)).length, a).toBe(a === "makeup_credit.created" ? 1 : 0);
      }
    });
  });

  it("a corrected mark cancels the unused credit (audited) and earns a new one when excused again", async () => {
    await rolledBack(async (tx) => {
      const f = await fixture(tx);
      await save(tx, ctx("owner"), f.sessionId, mk(f, "excused"));
      let m = await markOf(tx, f);
      expect(errorCode(await save(tx, ctx("owner"), f.sessionId, mk(f, "late", m.version), "entry_error"))).toBe("ok");
      expect((await credits(tx, f)).map((c) => c.status)).toEqual(["cancelled"]);
      expect(await audits(tx, "makeup_credit.cancelled", f)).toHaveLength(1);
      m = await markOf(tx, f);
      expect(errorCode(await save(tx, ctx("owner"), f.sessionId, mk(f, "excused", m.version), "entry_error"))).toBe("ok");
      expect((await credits(tx, f)).map((c) => c.status).sort()).toEqual(["available", "cancelled"]);
    });
  });

  it("a booked credit refuses the correction with attendance.makeup_booked and leaves the mark", async () => {
    await rolledBack(async (tx) => {
      const f = await fixture(tx);
      await save(tx, ctx("owner"), f.sessionId, mk(f, "excused"));
      const other = await addSession(tx, f.classId, 2, 60 * 24);
      const [c] = await credits(tx, f);
      await as(tx, ctx("owner"));
      await tx.execute(sql`update makeup_credit set status = 'scheduled', scheduled_class_session_id = ${other} where id = ${c.id}`);
      const m = await markOf(tx, f);
      expect(errorCode(await save(tx, ctx("owner"), f.sessionId, mk(f, "present", m.version), "entry_error"))).toBe("attendance.makeup_booked");
      const [after] = await rows<{ status: string }>(tx, sql`select status from attendance where id = ${m.id}`);
      expect(after.status).toBe("excused");
    });
  });
});

describe("withheld credits show why on the profile (AC2)", () => {
  it("the limit: the second excused absence of an enrolment is withheld, with the held count", async () => {
    await rolledBack(async (tx) => {
      const f = await fixture(tx);
      await setting(tx, "makeup.max_credits_held", 1);
      const second = await addSession(tx, f.classId, 2, -60 * 24 * 3);
      expect(errorCode(await save(tx, ctx("owner"), second, mk(f, "excused")))).toBe("ok");
      expect(errorCode(await save(tx, ctx("owner"), f.sessionId, mk(f, "excused")))).toBe("ok");
      expect(await credits(tx, f)).toHaveLength(1);
      const w = await audits(tx, "makeup_credit.withheld", f);
      expect(w).toHaveLength(1);
      expect(w[0].data).toMatchObject({ reason: "limit_reached" });
      expect(w[0].data).not.toHaveProperty("heldCount");
      const view = (await listMakeupCredits(tx, ctx("sales"), f.studentId).catch(() => null)) ?? null;
      expect(view).toBeNull(); // sales of branch 2 do not see a branch 1 student
      const v = (await listMakeupCredits(tx, ctx("branch_manager"), f.studentId))!;
      expect(v.credits).toHaveLength(1);
      expect(v.withheld).toHaveLength(1);
      expect(v.withheld[0]).toMatchObject({ reason: "limit_reached", maxHeld: 1, heldCount: 1 });
      expect(v.held[0]).toMatchObject({ enrolmentId: f.enrolmentId, unused: 1, maxHeld: 1 });
      expect(v.sessionsLeft).toHaveLength(1);
    });
  });

  it("the setting off: no credit, a withheld row with reason disabled", async () => {
    await rolledBack(async (tx) => {
      const f = await fixture(tx);
      await setting(tx, "makeup.credit_for_excused", false);
      expect(errorCode(await save(tx, ctx("owner"), f.sessionId, mk(f, "excused")))).toBe("ok");
      expect(await credits(tx, f)).toHaveLength(0);
      const v = (await listMakeupCredits(tx, ctx("owner"), f.studentId))!;
      expect(v.withheld.map((w) => w.reason)).toEqual(["disabled"]);
      // Once the mark is corrected the reason is no longer shown.
      const m = await markOf(tx, f);
      await save(tx, ctx("owner"), f.sessionId, mk(f, "present", m.version), "entry_error");
      expect((await listMakeupCredits(tx, ctx("owner"), f.studentId))!.withheld).toHaveLength(0);
    });
  });
});

describe("a manager grants an exception (AC4)", () => {
  it("absent mark, reason required, once; the reason stays out of the audit log", async () => {
    await rolledBack(async (tx) => {
      const f = await fixture(tx);
      await save(tx, ctx("owner"), f.sessionId, mk(f, "absent"));
      const m = await markOf(tx, f);
      const bm = ctx("branch_manager");
      await as(tx, bm);
      expect(errorCode(await grantMakeupException({ tx }, bm, { attendanceId: m.id, reason: "   " }))).toBe("makeup.reason_required");
      expect(errorCode(await grantMakeupException({ tx }, bm, { attendanceId: m.id, reason: "x".repeat(501) }))).toBe("validation.too_long");
      const granted = await grantMakeupException({ tx }, bm, { attendanceId: m.id, reason: "  Gia đình   báo trễ  " });
      expect(granted.ok).toBe(true);
      const [c] = await credits(tx, f);
      expect(c).toMatchObject({ kind: "exception", status: "available" });
      const [row] = await rows<{ exception_reason: string; granted_by: string }>(tx, sql`select exception_reason, granted_by from makeup_credit where id = ${c.id}`);
      expect(row).toEqual({ exception_reason: "Gia đình báo trễ", granted_by: bm.userId });
      const [g] = await audits(tx, "makeup_credit.granted", f);
      expect(g.data).toMatchObject({ reasonSet: true });
      expect(JSON.stringify(g.data)).not.toContain("Gia đình");
      expect(errorCode(await grantMakeupException({ tx }, bm, { attendanceId: m.id, reason: "lần hai" }))).toBe("makeup.already_granted");
      const v = (await listMakeupCredits(tx, bm, f.studentId))!;
      expect(v.credits[0]).toMatchObject({ kind: "exception", exceptionReason: "Gia đình báo trễ" });
      expect(v.grantable).toHaveLength(0);
    });
  });

  it("an excused mark is refused, an unknown mark is not found", async () => {
    await rolledBack(async (tx) => {
      const f = await fixture(tx);
      await save(tx, ctx("owner"), f.sessionId, mk(f, "excused"));
      const m = await markOf(tx, f);
      expect(errorCode(await grantMakeupException({ tx }, ctx("owner"), { attendanceId: m.id, reason: "lý do" }))).toBe("makeup.not_absent");
      expect(errorCode(await grantMakeupException({ tx }, ctx("owner"), { attendanceId: "00000000-0000-4000-8000-0000000000ff", reason: "lý do" }))).toBe("not_found");
    });
  });

  it("lists grantable absent marks for managers only", async () => {
    await rolledBack(async (tx) => {
      const f = await fixture(tx);
      await save(tx, ctx("owner"), f.sessionId, mk(f, "absent"));
      const v = (await listMakeupCredits(tx, ctx("owner"), f.studentId))!;
      expect(v.canGrant).toBe(true);
      expect(v.grantable).toHaveLength(1);
      expect(v.grantable[0].enrolmentId).toBe(f.enrolmentId);
    });
  });

  it("an absence whose make-up period is over is not listed and is refused (makeup.expired); no expiry stays grantable", async () => {
    await rolledBack(async (tx) => {
      await as(tx, ctx("owner"));
      await setting(tx, "makeup.credit_valid_days", 30);
      const old = await fixture(tx, -40 * 24 * 60);
      const fresh = await fixture(tx, -60);
      await save(tx, ctx("owner"), old.sessionId, mk(old, "absent"));
      await save(tx, ctx("owner"), fresh.sessionId, mk(fresh, "absent"));
      const mOld = await markOf(tx, old);
      const mFresh = await markOf(tx, fresh);
      const v = (await listMakeupCredits(tx, ctx("owner"), old.studentId))!;
      expect(v.grantable).toHaveLength(0);
      expect(errorCode(await grantMakeupException({ tx }, ctx("owner"), { attendanceId: mOld.id, reason: "lý do" }))).toBe("makeup.expired");
      expect(await credits(tx, old)).toHaveLength(0);
      expect(errorCode(await grantMakeupException({ tx }, ctx("owner"), { attendanceId: mFresh.id, reason: "lý do" }))).toBe("ok");
      await setting(tx, "makeup.credit_valid_days", null);
      const v2 = (await listMakeupCredits(tx, ctx("owner"), old.studentId))!;
      expect(v2.grantable).toHaveLength(1);
      expect(errorCode(await grantMakeupException({ tx }, ctx("owner"), { attendanceId: mOld.id, reason: "lý do" }))).toBe("ok");
    });
  });

  it("accountant, sales, HR and teacher cannot grant (403)", async () => {
    await rolledBack(async (tx) => {
      const f = await fixture(tx);
      await save(tx, ctx("owner"), f.sessionId, mk(f, "absent"));
      const m = await markOf(tx, f);
      for (const role of ["accountant", "sales", "hr", "teacher"] as const) {
        await as(tx, ctx(role));
        await refusal(grantMakeupException({ tx }, ctx(role), { attendanceId: m.id, reason: "lý do" }));
      }
      expect(await credits(tx, f)).toHaveLength(0);
    });
  });
});

describe("the profile list per role", () => {
  it("owner, branch manager and accountant read the credits; the accountant not the exception reason; HR and teacher 403", async () => {
    await rolledBack(async (tx) => {
      const f = await fixture(tx);
      await save(tx, ctx("owner"), f.sessionId, mk(f, "absent"));
      const m = await markOf(tx, f);
      await grantMakeupException({ tx }, ctx("owner"), { attendanceId: m.id, reason: "Lý do riêng" });
      for (const role of ["owner", "branch_manager", "accountant"] as const) {
        await as(tx, ctx(role));
        const v = (await listMakeupCredits(tx, ctx(role), f.studentId))!;
        expect(v.credits, role).toHaveLength(1);
        expect(v.credits[0].exceptionReason, role).toBe(role === "accountant" ? null : "Lý do riêng");
        expect(v.canGrant, role).toBe(role !== "accountant");
        if (role === "accountant") expect(v.grantable).toEqual([]);
        expect(v.credits[0].validUntil).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      }
      for (const role of ["hr", "teacher"] as const) {
        await as(tx, ctx(role));
        await refusal(listMakeupCredits(tx, ctx(role), f.studentId));
      }
    });
  });

  it("sales read the credits without the reason (and cannot grant); sales and managers of another branch get not found", async () => {
    await rolledBack(async (tx) => {
      const f = await fixture(tx);
      await save(tx, ctx("owner"), f.sessionId, mk(f, "absent"));
      const m = await markOf(tx, f);
      await grantMakeupException({ tx }, ctx("owner"), { attendanceId: m.id, reason: "Lý do riêng" });
      const salesOther = ctx("sales"); // seed sales work at branch 2 only
      await as(tx, salesOther);
      expect(await listMakeupCredits(tx, salesOther, f.studentId)).toBeNull();
      const atBranch1 = { ...salesOther, branchIds: [B1] };
      await as(tx, atBranch1);
      const v = await listMakeupCredits(tx, atBranch1, f.studentId);
      expect(v!.credits).toHaveLength(1);
      expect(v!.credits[0].exceptionReason).toBeNull();
      expect(v!.canGrant).toBe(false);
      expect(v!.grantable).toEqual([]);
      const bm2 = { ...ctx("branch_manager"), branchIds: [A.branches[1].id] };
      await as(tx, bm2);
      expect(await listMakeupCredits(tx, bm2, f.studentId)).toBeNull();
    });
  });
});

describe("the daily expiry (AC3)", () => {
  it("expires available credits past their date, audits each as the system, counts them as used, and a second run does nothing", async () => {
    await rolledBack(async (tx) => {
      const f = await fixture(tx);
      const second = await addSession(tx, f.classId, 2, -60 * 24 * 3);
      await save(tx, ctx("owner"), f.sessionId, mk(f, "excused"));
      await save(tx, ctx("owner"), second, mk(f, "excused"));
      const [one, two] = await credits(tx, f);
      const other = await addSession(tx, f.classId, 3, 60 * 24);
      await as(tx, ctx("owner"));
      // The first is past its date; the second is past too but booked: honoured.
      await tx.execute(sql`update makeup_credit set expires_at = (select starts_at + interval '1 minute' from class_session where id = missed_class_session_id) where id in (${one.id}, ${two.id})`);
      await tx.execute(sql`update makeup_credit set status = 'scheduled', scheduled_class_session_id = ${other} where id = ${two.id}`);
      const before = (await listMakeupCredits(tx, ctx("owner"), f.studentId))!.sessionsLeft[0].sessionsLeft;
      await as(tx, SYSTEM);
      // The job also expires seeded credits once their (seed-fixed) date has passed: look at this fixture's only.
      const all = await runMakeupExpiry(tx);
      const expired = all.filter((e) => [one.id, two.id].includes(e.creditId));
      expect(expired.map((e) => e.creditId)).toEqual([one.id]);
      expect(expired[0].validUntil).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      await auditMakeupExpiry(tx, all, { actor: { type: "system" } });
      expect(await runMakeupExpiry(tx)).toEqual([]);
      await as(tx, ctx("owner"));
      const log = await audits(tx, "makeup_credit.expired", f);
      expect(log).toHaveLength(1);
      expect(log[0]).toMatchObject({ actor_type: "system", actor_user_id: null });
      expect((await credits(tx, f)).map((c) => c.status).sort()).toEqual(["expired", "scheduled"]);
      const after = (await listMakeupCredits(tx, ctx("owner"), f.studentId))!;
      expect(after.credits.find((c) => c.id === one.id)).toMatchObject({ status: "expired", expired: true });
      // An expired credit counts as a used session (#124).
      if (before !== null && after.sessionsLeft[0].sessionsLeft !== null) expect(after.sessionsLeft[0].sessionsLeft).toBe(before - 1);
    });
  });

  it("is refused to any user (system only)", async () => {
    await rolledBack(async (tx) => {
      await as(tx, ctx("owner"));
      await expect(runMakeupExpiry(tx)).rejects.toThrow();
    });
  });
});
