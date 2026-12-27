// Sibling and early-renewal discounts (issue #112, drizzle/0138_sibling_early_renewal.sql; defaults
// rows 56, 57, 335-340): app_promotion_conditions (who qualifies, roles, branches, tenants), the
// condition check of enrolment_discount_guard (lines of every kind, combinable flag, usage), who
// reads the stored reason, ON DELETE SET NULL of the condition enrolment, and the rollback.
// Rolled-back transactions on the seeded database as the APP role; the families, enrolments and
// promotions are made inside them as the owner (generated, obviously fake).
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { REAPPLY_0133, ROLLBACK_0133 } from "./rollback-0133";
import { REAPPLY_0135, ROLLBACK_0135 } from "./rollback-0135";
import { REAPPLY_0136, ROLLBACK_0136 } from "./rollback-0136";
import { DOWN_0137, REAPPLY_0137, ROLLBACK_0137, UP_0137 } from "./rollback-0137";
import { DOWN_0138, REAPPLY_0138, ROLLBACK_0138, UP_0138 } from "./rollback-0138";
import { REAPPLY_0139, ROLLBACK_0139 } from "./rollback-0139";
import { DOWN_0171, REAPPLY_0171, ROLLBACK_0171, UP_0171 } from "./rollback-0171";
import { DOWN_0172, REAPPLY_0172, ROLLBACK_0172, UP_0172 } from "./rollback-0172";
import { REAPPLY_0173, ROLLBACK_0173 } from "./rollback-0173";
import { endEnrolment } from "./end-enrolment";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
type Tenant = (typeof SEED_TENANTS)[number];
const staff = (role: StaffRole, t: Tenant = A): RequestContext => {
  const u = t.users.find((x) => x.role === role)!;
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
};
const system = (t: Tenant = A): RequestContext => ({ actorType: "system", tenantId: t.id, userId: null, role: null, branchIds: t.branches.map((b) => b.id) });
// Sessions course at both branches; month course (3 months) at branch 2 only.
const SESSIONS = A.records.courses.find((c) => c.billingUnit === "sessions" && c.branchIds.length === 2)!;
const MONTHS = A.records.courses.find((c) => c.billingUnit === "months")!;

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

class Rollback extends Error {}
async function inRollback<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>, via: "app" | "owner" = "app"): Promise<T> {
  let out: T | undefined;
  await withTenant(
    c,
    async (tx) => {
      // Imported enrolments are written by the import job, not by the app role: as the owner with the
      // enrolment guards off for this transaction (it is rolled back).
      if (via === "owner") await tx.execute(sql`alter table enrolment disable trigger user`);
      out = await fn(tx);
      throw new Rollback();
    },
    via === "owner" ? owner.db : app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}
const rows = async <T,>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
type PgFailure = { code?: string; constraint?: string; message: string };
async function fails(tx: Tx, q: ReturnType<typeof sql>): Promise<PgFailure> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
  } catch (e) {
    const err = e as { message: string; code?: string; constraint_name?: string; cause?: { message: string; code?: string; constraint_name?: string } };
    const c = err.cause ?? err;
    return { code: c.code, constraint: c.constraint_name, message: c.message };
  }
  throw new Error("expected the statement to fail");
}

const today = async (tx: Tx) => (await rows<{ d: string }>(tx, sql`select app_tenant_today()::text as d`))[0].d;
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

async function addStudent(tx: Tx, branchId: string): Promise<string> {
  const id = randomUUID();
  await tx.execute(sql`insert into student (id, tenant_id, branch_id, student_code, status, full_name, date_of_birth)
    values (${id}, ${A.id}, ${branchId}, ${"SE-" + id.slice(0, 8)}, 'enrolled', 'Học viên mẫu (FAKE)', (current_date - interval '9 years')::date)`);
  return id;
}
async function addGuardian(tx: Tx): Promise<string> {
  const id = randomUUID();
  const phone = "09" + String(Math.floor(Math.random() * 1e8)).padStart(8, "0");
  await tx.execute(sql`insert into guardian (id, tenant_id, full_name, phone) values (${id}, ${A.id}, 'Phụ huynh mẫu (FAKE)', ${phone})`);
  return id;
}
const link = (tx: Tx, studentId: string, guardianId: string) =>
  tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship) values (${A.id}, ${studentId}, ${guardianId}, 'mother')`);
async function addEnrolment(
  tx: Tx,
  o: { studentId: string; branchId: string; courseId?: string; start: string; end?: string | null; status?: string; createdAt?: string; source?: "manual" | "import" },
): Promise<string> {
  const months = o.courseId === MONTHS.id;
  const [e] = await rows<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, end_date, sessions_purchased, status, created_at, source)
        values (${A.id}, ${o.branchId}, ${o.studentId}, ${o.courseId ?? SESSIONS.id}, ${o.start}, ${o.end ?? null},
                ${months ? null : 24}, ${o.status ?? "active"}, coalesce(${o.createdAt ?? null}::timestamptz, now()), ${o.source ?? "manual"}) returning id`,
  );
  return e.id;
}
/** A new enrolment at the branch with its revision-1 price (list = the course fee there). */
async function priced(tx: Tx, studentId: string, branchId: string, agreed: number, courseId = SESSIONS.id): Promise<{ id: string; fee: number }> {
  const fee = A.records.courses.find((c) => c.id === courseId)!.feeVnd;
  const id = await addEnrolment(tx, { studentId, branchId, courseId, start: "2027-03-01" });
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                       values (${A.id}, ${branchId}, ${id}, 1, ${fee}, ${agreed})`);
  return { id, fee };
}
const line = (branchId: string, enrolmentId: string, promotionId: string, amount: number, cond: string | null = null, payBy: string | null = null) =>
  sql`insert into enrolment_discount (tenant_id, branch_id, enrolment_id, price_revision, promotion_id, amount_vnd, condition_enrolment_id, pay_by)
      values (${A.id}, ${branchId}, ${enrolmentId}, 1, ${promotionId}, ${amount}, ${cond}::uuid, ${payBy}::date)`;
async function promotion(
  tx: Tx,
  kind: "standard" | "sibling" | "early_renewal",
  o: { amount?: number; window?: number; combinable?: boolean; branches?: string[]; limit?: number } = {},
): Promise<string> {
  const [p] = await rows<{ id: string }>(
    tx,
    sql`insert into promotion (tenant_id, name, kind, renewal_window_days, discount_type, amount_vnd, valid_from, combinable, usage_limit, status, all_courses)
        values (${A.id}, ${`Ưu đãi ${kind} (mẫu)`}, ${kind}, ${kind === "early_renewal" ? (o.window ?? 7) : null}, 'amount', ${o.amount ?? 100_000},
                '2026-01-01', ${o.combinable ?? true}, ${o.limit ?? null}, 'active', true) returning id`,
  );
  for (const b of o.branches ?? [B1, B2]) await tx.execute(sql`insert into promotion_branch (tenant_id, promotion_id, branch_id) values (${A.id}, ${p.id}, ${b})`);
  return p.id;
}
type Cond = { branch_id: string; as_of: string; sibling_enrolment_id: string | null; sibling_student_id: string | null; current_enrolment_id: string | null; current_ends_on: string | null };
const conditions = (tx: Tx, studentId: string, asOf: string | null = null) =>
  rows<Cond>(tx, sql`select branch_id, as_of::text, sibling_enrolment_id, sibling_student_id, current_enrolment_id, current_ends_on::text
                       from app_promotion_conditions(${studentId}::uuid, ${asOf}::date)`);
const timesUsed = async (tx: Tx, id: string) => Number((await rows<{ n: number }>(tx, sql`select times_used as n from promotion where id = ${id}`))[0].n);
const commitChecks = (tx: Tx) => tx.execute(sql`set constraints enrolment_price_agreed_fee, enrolment_discount_agreed_price immediate`);

/**
 * A family as the owner: guardian G with an elder child (branch 1, active enrolment since
 * 2026-01-05) and a younger child (branch 2, no enrolment yet).
 */
async function family(tx: Tx) {
  const g = await addGuardian(tx);
  const elder = await addStudent(tx, B1);
  const younger = await addStudent(tx, B2);
  await link(tx, elder, g);
  await link(tx, younger, g);
  const elderEnrolment = await addEnrolment(tx, { studentId: elder, branchId: B1, start: "2026-01-05" });
  return { g, elder, younger, elderEnrolment };
}

describe("app_promotion_conditions: sibling (AC1, rows 335, 336)", () => {
  it("the second child qualifies through the elder's active enrolment at another branch; the first child does not", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const f = await family(tx);
      const younger = await conditions(tx, f.younger);
      const elder = await conditions(tx, f.elder);
      // The younger enrols too: the elder still ranks first (its enrolment is older).
      const youngerEnrolment = await addEnrolment(tx, { studentId: f.younger, branchId: B2, start: "2026-09-01" });
      const elderAfter = await conditions(tx, f.elder);
      const youngerAfter = await conditions(tx, f.younger);
      // The elder's enrolment finishes: the younger is now the first child; the elder, enrolling again, is the second.
      await tx.execute(endEnrolment(f.elderEnrolment, "finished"));
      const elderLater = await conditions(tx, f.elder);
      const youngerLater = await conditions(tx, f.younger);
      return { f, younger, elder, elderAfter, youngerAfter, youngerEnrolment, elderLater, youngerLater };
    });
    expect(r.younger).toEqual([expect.objectContaining({ branch_id: B2, sibling_enrolment_id: r.f.elderEnrolment, sibling_student_id: r.f.elder })]);
    expect(r.elder).toEqual([expect.objectContaining({ branch_id: B1, sibling_enrolment_id: null, sibling_student_id: null })]);
    expect(r.elderAfter[0].sibling_enrolment_id).toBeNull();
    expect(r.youngerAfter[0].sibling_enrolment_id).toBe(r.f.elderEnrolment);
    expect(r.elderLater[0]).toMatchObject({ sibling_enrolment_id: r.youngerEnrolment, sibling_student_id: r.f.younger });
    expect(r.youngerLater[0].sibling_enrolment_id).toBeNull();
  });

  it("no guardian in common, or a sibling without an active enrolment: no sibling", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const g1 = await addGuardian(tx);
      const g2 = await addGuardian(tx);
      const a = await addStudent(tx, B2);
      const b = await addStudent(tx, B2);
      await link(tx, a, g1);
      await link(tx, b, g2);
      const ofA = await addEnrolment(tx, { studentId: a, branchId: B2, start: "2026-01-05" });
      const unrelated = await conditions(tx, b);
      const c = await addStudent(tx, B2);
      await link(tx, c, g1);
      await tx.execute(endEnrolment(ofA, "cancelled"));
      const cancelled = await conditions(tx, c);
      return { unrelated, cancelled };
    });
    expect(r.unrelated[0].sibling_enrolment_id).toBeNull();
    expect(r.cancelled[0].sibling_enrolment_id).toBeNull();
  });
});

describe("app_promotion_conditions: current enrolment (AC2, row 337)", () => {
  it("the active enrolment at the branch ending first, on or after the day; month courses by their length; session courses only with an end date", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const t = await today(tx);
      const s = await addStudent(tx, B2);
      const none = await conditions(tx, s);
      const open = await addEnrolment(tx, { studentId: s, branchId: B2, start: "2026-01-05" }); // sessions, no end date
      const openOnly = await conditions(tx, s);
      // Month course of 3 months started about 3 months ago. Month arithmetic clamps at month end, so the
      // end date is derived from the chosen start the way the product does (start + 3 months - 1 day),
      // not assumed to be exactly today + 10; it always falls between today + 8 and today + 10.
      const [{ start, ends }] = await rows<{ start: string; ends: string }>(
        tx,
        sql`select s::text as start, ((s + interval '3 months')::date - 1)::text as ends
              from (select (${plusDays(t, 11)}::date - interval '3 months')::date as s) x`,
      );
      const month = await addEnrolment(tx, { studentId: s, branchId: B2, courseId: MONTHS.id, start });
      const monthOnly = await conditions(tx, s);
      const soon = await addEnrolment(tx, { studentId: s, branchId: B2, start: "2026-01-05", end: plusDays(t, 4) });
      const both = await conditions(tx, s);
      const past = await addEnrolment(tx, { studentId: s, branchId: B2, start: "2026-01-05", end: plusDays(t, -1) });
      const withPast = await conditions(tx, s);
      const later = await conditions(tx, s, plusDays(t, 5)); // as of a later day: the month course
      return { t, ends, open, month, soon, past, none, openOnly, monthOnly, both, withPast, later };
    });
    expect(r.none[0]).toMatchObject({ current_enrolment_id: null, current_ends_on: null, as_of: r.t });
    expect(r.openOnly[0].current_enrolment_id).toBeNull();
    expect(r.monthOnly[0]).toMatchObject({ current_enrolment_id: r.month, current_ends_on: r.ends });
    // Ordering below relies on the month course ending after the 'soon' enrolment (today + 4) but not before today + 5.
    expect(r.ends >= plusDays(r.t, 8) && r.ends <= plusDays(r.t, 10)).toBe(true);
    expect(r.both[0]).toMatchObject({ current_enrolment_id: r.soon, current_ends_on: plusDays(r.t, 4) });
    expect(r.withPast[0].current_enrolment_id).toBe(r.soon);
    expect(r.later[0]).toMatchObject({ current_enrolment_id: r.month, as_of: plusDays(r.t, 5) });
  });
});

describe("app_promotion_conditions: who may ask (roles, branches, tenants)", () => {
  it("owner, branch manager and sales of the student's branch and the system; accountant, HR and teacher get 42501", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const f = await family(tx);
      const out: Record<string, unknown> = {};
      for (const [name, c, student] of [
        ["owner", staff("owner"), f.younger],
        ["branch_manager", staff("branch_manager"), f.elder],
        ["sales", staff("sales"), f.younger],
        ["system", system(), f.younger],
      ] as const) {
        await setRequestContext(tx, c);
        out[name] = (await conditions(tx, student)).length;
      }
      for (const role of ["accountant", "hr", "teacher"] as const) {
        await setRequestContext(tx, staff(role));
        out[role] = await fails(tx, sql`select * from app_promotion_conditions(${f.younger}::uuid)`);
      }
      // Sales (branch 2) learn the id of the elder's branch-1 enrolment, never the elder's record.
      await setRequestContext(tx, staff("sales"));
      out.salesSeesElder = (await rows(tx, sql`select 1 from student where id = ${f.elder}`)).length;
      out.salesAskElder = (await conditions(tx, f.elder)).length; // a student of another branch: no row
      // Tenant B's owner: tenant A's student does not exist.
      await setRequestContext(tx, staff("owner", B));
      out.otherTenant = (await conditions(tx, f.younger)).length;
      return out;
    });
    expect(r).toMatchObject({ owner: 1, branch_manager: 1, sales: 1, system: 1, salesSeesElder: 0, salesAskElder: 0, otherTenant: 0 });
    for (const role of ["accountant", "hr", "teacher"]) expect(r[role], role).toMatchObject({ code: "42501", constraint: "promotion_conditions_role" });
  });

  it("the caller's branches are restored after the call", async () => {
    const r = await inRollback(staff("sales"), async (tx) => {
      const before = await rows<{ b: string }>(tx, sql`select current_setting('app.branch_ids') as b`);
      await rows(tx, sql`select * from app_promotion_conditions(${A.records.students.find((s) => s.branchId === B2)!.id}::uuid)`);
      const after = await rows<{ b: string }>(tx, sql`select current_setting('app.branch_ids') as b`);
      return { before: before[0].b, after: after[0].b };
    });
    expect(r.after).toBe(r.before);
    expect(r.after).toBe(B2);
  });

  it("the core function is not callable by the app role", async () => {
    const r = await inRollback(staff("owner"), (tx) =>
      fails(tx, sql`select * from app_promotion_conditions_core(${randomUUID()}::uuid, ${B1}::uuid, null, current_date)`),
    );
    expect(r.code).toBe("42501");
  });
});

describe("enrolment_discount_guard: the condition of each kind (AC1-AC4)", () => {
  it("a sibling line naming the sibling enrolment is accepted for sales (times_used + 1); without it, with another one or with a pay-by date it is refused", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const f = await family(tx);
      const promo = await promotion(tx, "sibling");
      const other = await addEnrolment(tx, { studentId: await addStudent(tx, B2), branchId: B2, start: "2026-01-05" });
      await setRequestContext(tx, staff("sales"));
      const e = await priced(tx, f.younger, B2, SESSIONS.feeVnd - 100_000);
      const out: Record<string, unknown> = {};
      out.missing = await fails(tx, line(B2, e.id, promo, 100_000));
      out.wrong = await fails(tx, line(B2, e.id, promo, 100_000, other));
      out.payBy = await fails(tx, line(B2, e.id, promo, 100_000, f.elderEnrolment, "2027-01-01"));
      await tx.execute(line(B2, e.id, promo, 100_000, f.elderEnrolment));
      await commitChecks(tx);
      out.stored = await rows(tx, sql`select condition_enrolment_id, pay_by from enrolment_discount where enrolment_id = ${e.id}`);
      await setRequestContext(tx, staff("owner"));
      out.used = await timesUsed(tx, promo);
      return { f, out };
    });
    for (const k of ["missing", "wrong", "payBy"]) {
      expect(r.out[k], k).toMatchObject({ code: "23514", constraint: "enrolment_discount_condition_not_met" });
    }
    expect(r.out.stored).toEqual([{ condition_enrolment_id: r.f.elderEnrolment, pay_by: null }]);
    expect(r.out.used).toBe(1);
  });

  it("the first child cannot get the sibling discount (branch manager, branch 1)", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const f = await family(tx);
      await addEnrolment(tx, { studentId: f.younger, branchId: B2, start: "2026-09-01" });
      const promo = await promotion(tx, "sibling");
      const youngerEnrolment = (await rows<{ id: string }>(tx, sql`select id from enrolment where student_id = ${f.younger}`))[0].id;
      await setRequestContext(tx, staff("branch_manager"));
      const e = await priced(tx, f.elder, B1, SESSIONS.feeVnd - 100_000);
      return fails(tx, line(B1, e.id, promo, 100_000, youngerEnrolment));
    });
    expect(r).toMatchObject({ code: "23514", constraint: "enrolment_discount_condition_not_met" });
  });

  it("an early-renewal line inside the window with the end date as pay-by is accepted; outside the window or with another date it is refused", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const t = await today(tx);
      const s = await addStudent(tx, B2);
      const current = await addEnrolment(tx, { studentId: s, branchId: B2, start: "2026-01-05", end: plusDays(t, 5) });
      const wide = await promotion(tx, "early_renewal", { window: 7 });
      const narrow = await promotion(tx, "early_renewal", { window: 3 });
      await setRequestContext(tx, staff("sales"));
      const e = await priced(tx, s, B2, SESSIONS.feeVnd - 100_000);
      const out: Record<string, unknown> = {};
      out.narrow = await fails(tx, line(B2, e.id, narrow, 100_000, current, plusDays(t, 5)));
      out.noPayBy = await fails(tx, line(B2, e.id, wide, 100_000, current));
      out.otherPayBy = await fails(tx, line(B2, e.id, wide, 100_000, current, plusDays(t, 6)));
      out.noCurrent = await fails(tx, line(B2, e.id, wide, 100_000, null, plusDays(t, 5)));
      await tx.execute(line(B2, e.id, wide, 100_000, current, plusDays(t, 5)));
      await commitChecks(tx);
      out.stored = await rows(tx, sql`select condition_enrolment_id, pay_by::text from enrolment_discount where enrolment_id = ${e.id}`);
      return { t, current, out };
    });
    for (const k of ["narrow", "noPayBy", "otherPayBy", "noCurrent"]) {
      expect(r.out[k], k).toMatchObject({ code: "23514", constraint: "enrolment_discount_condition_not_met" });
    }
    expect(r.out.stored).toEqual([{ condition_enrolment_id: r.current, pay_by: plusDays(r.t, 5) }]);
  });

  it("a standard line with a condition is refused; a standard line without one still goes through", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const f = await family(tx);
      const std = await promotion(tx, "standard");
      await setRequestContext(tx, staff("sales"));
      const e = await priced(tx, f.younger, B2, SESSIONS.feeVnd - 100_000);
      const withCond = await fails(tx, line(B2, e.id, std, 100_000, f.elderEnrolment));
      await tx.execute(line(B2, e.id, std, 100_000));
      await commitChecks(tx);
      return withCond;
    });
    expect(r).toMatchObject({ code: "23514", constraint: "enrolment_discount_condition_not_met" });
  });

  it("the combinable flag applies as for standard promotions (AC3)", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const t = await today(tx);
      const f = await family(tx);
      const current = await addEnrolment(tx, { studentId: f.younger, branchId: B2, start: "2026-02-01", end: plusDays(t, 2) });
      const sib = await promotion(tx, "sibling", { combinable: false });
      const early = await promotion(tx, "early_renewal", { combinable: true });
      const sib2 = await promotion(tx, "sibling", { combinable: true });
      await setRequestContext(tx, staff("sales"));
      const e1 = await priced(tx, f.younger, B2, SESSIONS.feeVnd - 200_000);
      await tx.execute(line(B2, e1.id, sib, 100_000, f.elderEnrolment));
      const blocked = await fails(tx, line(B2, e1.id, early, 100_000, current, plusDays(t, 2)));
      const e2 = await priced(tx, f.younger, B2, SESSIONS.feeVnd - 200_000);
      await tx.execute(line(B2, e2.id, sib2, 100_000, f.elderEnrolment));
      await tx.execute(line(B2, e2.id, early, 100_000, current, plusDays(t, 2)));
      // e1 has one line of 100,000 for a 200,000 discount: fix its price before the commit check.
      await setRequestContext(tx, staff("owner"));
      await tx.execute(sql`delete from enrolment where id = ${e1.id}`);
      await commitChecks(tx);
      return blocked;
    });
    expect(r).toMatchObject({ code: "23514", constraint: "enrolment_discount_not_combinable" });
  });
});

describe("reading the reason (AC5): tuition readers only", () => {
  it("owner, branch manager (own branch), sales and accountant read the line and its condition; HR and teacher read nothing; another tenant nothing", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const f = await family(tx);
      const promo = await promotion(tx, "sibling");
      await setRequestContext(tx, staff("sales"));
      const e = await priced(tx, f.younger, B2, SESSIONS.feeVnd - 100_000);
      await tx.execute(line(B2, e.id, promo, 100_000, f.elderEnrolment));
      await commitChecks(tx);
      const out: Record<string, number> = {};
      for (const role of ["owner", "branch_manager", "accountant", "hr", "sales", "teacher"] as const) {
        await setRequestContext(tx, staff(role));
        out[role] = (await rows(tx, sql`select condition_enrolment_id from enrolment_discount where enrolment_id = ${e.id}`)).length;
      }
      await setRequestContext(tx, staff("owner", B));
      out.otherTenant = (await rows(tx, sql`select 1 from enrolment_discount where enrolment_id = ${e.id}`)).length;
      return out;
    });
    // The branch manager works at branch 1 only; the line is at branch 2.
    expect(r).toEqual({ owner: 1, branch_manager: 0, accountant: 1, hr: 0, sales: 1, teacher: 0, otherTenant: 0 });
  });

  it("deleting the condition enrolment keeps the line and clears the reference (ON DELETE SET NULL)", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const f = await family(tx);
      const promo = await promotion(tx, "sibling");
      const e = await priced(tx, f.younger, B2, SESSIONS.feeVnd - 100_000);
      await tx.execute(line(B2, e.id, promo, 100_000, f.elderEnrolment));
      await commitChecks(tx);
      await tx.execute(sql`delete from enrolment where id = ${f.elderEnrolment}`);
      return rows(tx, sql`select condition_enrolment_id, amount_vnd::int as amount_vnd from enrolment_discount where enrolment_id = ${e.id}`);
    });
    expect(r).toEqual([{ condition_enrolment_id: null, amount_vnd: 100_000 }]);
  });
});

/** Two siblings: X (branch 1) and Y (branch 2) with a guardian in common, no enrolments yet. */
async function pair(tx: Tx) {
  const g = await addGuardian(tx);
  const x = await addStudent(tx, B1);
  const y = await addStudent(tx, B2);
  await link(tx, x, g);
  await link(tx, y, g);
  return { g, x, y };
}
const siblingOf = async (tx: Tx, studentId: string) => (await conditions(tx, studentId))[0].sibling_enrolment_id;

describe("sibling ranking by enrolment order (migration 0172, #112 AC1, row 335)", () => {
  // X enrolled first (May 1) for a course starting late (Sep 1); Y enrolled later (May 10) for a course starting sooner (Jun 1).
  const xFirst = async (tx: Tx) => {
    const f = await pair(tx);
    const ex = await addEnrolment(tx, { studentId: f.x, branchId: B1, start: "2026-09-01", createdAt: "2026-05-01T03:00:00Z" });
    const ey = await addEnrolment(tx, { studentId: f.y, branchId: B2, start: "2026-06-01", createdAt: "2026-05-10T03:00:00Z" });
    return { ...f, ex, ey };
  };

  it("the family member who enrolled first pays full price even if the course starts later, across branches; the discount guard agrees", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const f = await xFirst(tx);
      const x = await siblingOf(tx, f.x);
      const y = await siblingOf(tx, f.y);
      const promo = await promotion(tx, "sibling");
      const newX = await priced(tx, f.x, B1, SESSIONS.feeVnd - 100_000);
      const newY = await priced(tx, f.y, B2, SESSIONS.feeVnd - 100_000);
      const refused = await fails(tx, line(B1, newX.id, promo, 100_000, f.ey));
      await tx.execute(line(B2, newY.id, promo, 100_000, f.ex));
      await commitChecks(tx);
      return { f, x, y, refused };
    });
    expect(r.x).toBeNull();
    expect(r.y).toBe(r.f.ex);
    expect(r.refused).toMatchObject({ code: "23514", constraint: "enrolment_discount_condition_not_met" });
  });

  it("the same moment of enrolment: the earlier course start ranks first", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const f = await pair(tx);
      const ex = await addEnrolment(tx, { studentId: f.x, branchId: B1, start: "2026-09-01", createdAt: "2026-05-01T03:00:00Z" });
      const ey = await addEnrolment(tx, { studentId: f.y, branchId: B2, start: "2026-06-01", createdAt: "2026-05-01T03:00:00Z" });
      return { x: await siblingOf(tx, f.x), y: await siblingOf(tx, f.y), ex, ey };
    });
    expect(r.y).toBeNull();
    expect(r.x).toBe(r.ey);
  });

  it("X's enrolment finished or cancelled: Y counts as the first and X enrolling again qualifies through Y (row 335, confirmed 2026-12-27)", async () => {
    for (const status of ["finished", "cancelled"] as const) {
      const r = await inRollback(staff("owner"), async (tx) => {
        const f = await xFirst(tx);
        await tx.execute(endEnrolment(f.ex, status));
        return { f, x: await siblingOf(tx, f.x), y: await siblingOf(tx, f.y) };
      });
      expect(r.y, status).toBeNull();
      expect(r.x, status).toBe(r.f.ey);
    }
  });

  it("X's enrolment paused: it still counts and ranks first (row 335, confirmed 2026-12-26)", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const f = await xFirst(tx);
      const t = await today(tx);
      await tx.execute(sql`insert into pause (tenant_id, branch_id, enrolment_id, starts_on, ends_on, reason)
        values (${A.id}, ${B1}, ${f.ex}, ${plusDays(t, -1)}, ${plusDays(t, 20)}, 'Việc gia đình (mẫu)')`);
      return { f, x: await siblingOf(tx, f.x), y: await siblingOf(tx, f.y) };
    });
    expect(r.x).toBeNull();
    expect(r.y).toBe(r.f.ex);
  });

  it("imports: X older but uploaded later than Y's file: X still ranks first (the course start caps the enrolment moment)", async () => {
    const r = await inRollback(
      staff("owner"),
      async (tx) => {
        const f = await pair(tx);
        // Y's file was uploaded first (May 1), X's file later (May 10); X's course started in January, Y's in March.
        const ey = await addEnrolment(tx, { studentId: f.y, branchId: B2, start: "2026-03-01", createdAt: "2026-05-01T03:00:00Z", source: "import" });
        const ex = await addEnrolment(tx, { studentId: f.x, branchId: B1, start: "2026-01-10", createdAt: "2026-05-10T03:00:00Z", source: "import" });
        return { x: await siblingOf(tx, f.x), y: await siblingOf(tx, f.y), ex, ey };
      },
      "owner",
    );
    expect(r.x).toBeNull();
    expect(r.y).toBe(r.ex);
  });

  it("an imported enrolment with an old start against one entered by hand before the upload: the imported one ranks first", async () => {
    const r = await inRollback(
      staff("owner"),
      async (tx) => {
        const f = await pair(tx);
        const ey = await addEnrolment(tx, { studentId: f.y, branchId: B2, start: "2026-04-01", createdAt: "2026-05-01T03:00:00Z" });
        const ex = await addEnrolment(tx, { studentId: f.x, branchId: B1, start: "2026-01-10", createdAt: "2026-05-10T03:00:00Z", source: "import" });
        return { x: await siblingOf(tx, f.x), y: await siblingOf(tx, f.y), ex, ey };
      },
      "owner",
    );
    expect(r.x).toBeNull();
    expect(r.y).toBe(r.ex);
  });

  it("rolling back 0172 restores the course-start ranking; re-applying it restores the enrolment order", async () => {
    const r = await inRollback(
      staff("owner"),
      async (tx) => {
        const f = await xFirst(tx);
        const now = { x: await siblingOf(tx, f.x), y: await siblingOf(tx, f.y) };
        await tx.execute(sql.raw(ROLLBACK_0172));
        const old = { x: await siblingOf(tx, f.x), y: await siblingOf(tx, f.y) };
        await tx.execute(sql.raw(REAPPLY_0172));
        const back = { x: await siblingOf(tx, f.x), y: await siblingOf(tx, f.y) };
        return { f, now, old, back };
      },
      "owner",
    );
    expect(r.now).toEqual({ x: null, y: r.f.ex });
    // Old rule: Y's course starts first, so Y ranks first and X is the second child.
    expect(r.old).toEqual({ x: r.f.ey, y: null });
    expect(r.back).toEqual(r.now);
  });

  it("rollback chain: 0173 is the newest migration, 0172's chain runs it first and re-applies it last, 0171's chain runs 0172's", () => {
    expect(ROLLBACK_0172).toBe(`${ROLLBACK_0173}\n${DOWN_0172}`);
    expect(REAPPLY_0172).toBe(`${UP_0172}\n${REAPPLY_0173}`);
    expect(ROLLBACK_0171).toBe(`${ROLLBACK_0172}\n${DOWN_0171}`);
    expect(REAPPLY_0171).toBe(`${UP_0171}\n${REAPPLY_0172}`);
  });
});

/** A second sessions course offered at both branches, or any other course at branch 1: the target of a class change. */
const OTHER_COURSE = A.records.courses.find((c) => c.id !== SESSIONS.id && c.branchIds.includes(B1))!;
/** Moves an active enrolment as the product does (app_transfer_enrolment, today, no money); returns the new enrolment. */
async function transfer(tx: Tx, enrolmentId: string, courseId: string, branchId: string): Promise<string> {
  const t = await today(tx);
  const [r] = await rows<{ id: string }>(
    tx,
    sql`select to_enrolment_id as id from app_transfer_enrolment(${enrolmentId}::uuid, ${courseId}::uuid, ${branchId}::uuid, ${t}::date,
          ${t}::date, null::integer, 1000000::bigint, null::uuid, 0::bigint, 0::bigint, null::integer, null::text, ${randomUUID()}::uuid)`,
  );
  return r.id;
}
const statusOf = async (tx: Tx, id: string) => (await rows<{ status: string }>(tx, sql`select status from enrolment where id = ${id}`))[0].status;

describe("a transfer keeps the student's place in the family (migration 0173, #629, row 335)", () => {
  // X enrolled on May 1, Y on May 10; every transfer is made today, later than both.
  const xThenY = async (tx: Tx) => {
    const f = await pair(tx);
    const ex = await addEnrolment(tx, { studentId: f.x, branchId: B1, start: "2026-05-01", createdAt: "2026-05-01T03:00:00Z" });
    const ey = await addEnrolment(tx, { studentId: f.y, branchId: B2, start: "2026-05-10", createdAt: "2026-05-10T03:00:00Z" });
    return { ...f, ex, ey };
  };
  const both = async (tx: Tx, f: { x: string; y: string }) => ({ x: await siblingOf(tx, f.x), y: await siblingOf(tx, f.y) });

  it("the first sibling changes course, then branch: still the first; Y's condition names X's active enrolment", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const f = await xThenY(tx);
      const second = await transfer(tx, f.ex, OTHER_COURSE.id, B1);
      const once = await both(tx, f);
      const third = await transfer(tx, second, SESSIONS.id, B2);
      const twice = await both(tx, f);
      return { second, once, third, twice, old: [await statusOf(tx, f.ex), await statusOf(tx, second)] };
    });
    expect(r.old).not.toContain("active");
    expect(r.once).toEqual({ x: null, y: r.second });
    expect(r.twice).toEqual({ x: null, y: r.third });
  });

  it("the later sibling's transfer does not move it either: X still ranks first", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const f = await xThenY(tx);
      const z = await addStudent(tx, B1);
      await link(tx, z, f.g);
      const ez = await addEnrolment(tx, { studentId: z, branchId: B1, start: "2026-06-01", createdAt: "2026-06-01T03:00:00Z" });
      const ey2 = await transfer(tx, f.ey, SESSIONS.id, B1);
      const ofZ = await siblingOf(tx, z);
      await tx.execute(endEnrolment(f.ex, "finished"));
      return { f, ez, ey2, ofZ, y: await siblingOf(tx, f.y), z: await siblingOf(tx, z) };
    });
    expect(r.ofZ).toBe(r.f.ex);
    // X's course ended: Y (enrolled in May, transferred today) is the first, before Z (enrolled in June).
    expect(r.y).toBeNull();
    expect(r.z).toBe(r.ey2);
  });

  it("an imported first enrolment keeps its capped moment through a transfer", async () => {
    const r = await inRollback(
      staff("owner"),
      async (tx) => {
        const f = await pair(tx);
        const ey = await addEnrolment(tx, { studentId: f.y, branchId: B2, start: "2026-04-01", createdAt: "2026-05-01T03:00:00Z" });
        const ex = await addEnrolment(tx, { studentId: f.x, branchId: B1, start: "2026-01-10", createdAt: "2026-05-10T03:00:00Z", source: "import" });
        const moved = await transfer(tx, ex, OTHER_COURSE.id, B1);
        return { ey, moved, ...(await both(tx, f)) };
      },
      "owner",
    );
    expect(r.x).toBeNull();
    expect(r.y).toBe(r.moved);
  });

  it("the enrolment made by the transfer ends (finished or cancelled): the place is gone, Y is the first; X enrolling again is second", async () => {
    for (const status of ["finished", "cancelled"] as const) {
      const r = await inRollback(staff("owner"), async (tx) => {
        const f = await xThenY(tx);
        const moved = await transfer(tx, f.ex, OTHER_COURSE.id, B1);
        await tx.execute(endEnrolment(moved, status));
        await addEnrolment(tx, { studentId: f.x, branchId: B1, start: "2027-03-01" });
        return { f, ...(await both(tx, f)) };
      });
      expect(r.y, status).toBeNull();
      expect(r.x, status).toBe(r.f.ey);
    }
  });

  it("the discount guard: Y's line names X's transferred enrolment; the transferred enrolment itself gets no sibling line", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const f = await xThenY(tx);
      const promo = await promotion(tx, "sibling");
      const moved = await transfer(tx, f.ex, OTHER_COURSE.id, B1);
      const refused = await fails(tx, line(B1, moved, promo, 100_000, f.ey));
      const newY = await priced(tx, f.y, B2, SESSIONS.feeVnd - 100_000);
      const oldCondition = await fails(tx, line(B2, newY.id, promo, 100_000, f.ex));
      await setRequestContext(tx, staff("sales"));
      await tx.execute(line(B2, newY.id, promo, 100_000, moved));
      return { refused, oldCondition };
    });
    for (const k of ["refused", "oldCondition"] as const) {
      expect(r[k], k).toMatchObject({ code: "23514", constraint: "enrolment_discount_condition_not_met" });
    }
  });

  it("the chain helper is not callable by the app role", async () => {
    const r = await inRollback(staff("owner"), (tx) => fails(tx, sql`select app_enrolment_first_of_transfers(${randomUUID()}::uuid)`));
    expect(r.code).toBe("42501");
  });

  it("recorded prices and lines stay; rolling back 0173 ranks a transfer as new again, re-applying it restores the place", async () => {
    const r = await inRollback(
      staff("owner"),
      async (tx) => {
        const f = await xThenY(tx);
        const promo = await promotion(tx, "sibling");
        const newY = await priced(tx, f.y, B2, SESSIONS.feeVnd - 100_000);
        await tx.execute(line(B2, newY.id, promo, 100_000, f.ex));
        const recorded = () =>
          rows(tx, sql`select p.agreed_price_vnd::text as agreed, d.amount_vnd::text as amount, d.condition_enrolment_id as cond
                         from enrolment_price p join enrolment_discount d on d.enrolment_id = p.enrolment_id where p.enrolment_id = ${newY.id}`);
        const before = await recorded();
        const moved = await transfer(tx, f.ex, OTHER_COURSE.id, B1);
        const now = await both(tx, f);
        await tx.execute(sql.raw(ROLLBACK_0173));
        const old = await both(tx, f);
        await tx.execute(sql.raw(REAPPLY_0173));
        return { f, moved, now, old, back: await both(tx, f), before, after: await recorded() };
      },
      "owner",
    );
    expect(r.now).toEqual({ x: null, y: r.moved });
    expect(r.old).toEqual({ x: r.f.ey, y: null });
    expect(r.back).toEqual(r.now);
    expect(r.before).toHaveLength(1);
    expect(r.after).toEqual(r.before);
  });
});

describe("a paused enrolment gives no early renewal (migration 0173, #629, row 337)", () => {
  const pause = (tx: Tx, enrolmentId: string, from: string, to: string, status: "active" | "cancelled" = "active") =>
    rows<{ id: string }>(
      tx,
      sql`insert into pause (tenant_id, branch_id, enrolment_id, starts_on, ends_on, reason)
          values (${A.id}, ${B2}, ${enrolmentId}, ${from}, ${to}, 'Việc gia đình (mẫu)') returning id`,
    ).then(async ([p]) => {
      if (status === "cancelled") await tx.execute(sql`update pause set status = 'cancelled' where id = ${p.id}`);
    });
  const currentOf = async (tx: Tx, studentId: string, asOf: string | null = null) => (await conditions(tx, studentId, asOf))[0].current_enrolment_id;

  it("only an active pause covering the day counts, first and last day included", async () => {
    // [first day, last day, status, still qualifies today], in days from today; the course ends in 20 days.
    for (const [from, to, status, qualifies] of [
      [-3, 5, "active", false],
      [0, 5, "active", false],
      [-3, 0, "active", false],
      [-5, -1, "active", true],
      [1, 5, "active", true],
      [-3, 5, "cancelled", true],
    ] as const) {
      const r = await inRollback(staff("owner"), async (tx) => {
        const t = await today(tx);
        const s = await addStudent(tx, B2);
        const e = await addEnrolment(tx, { studentId: s, branchId: B2, start: "2026-01-05", end: plusDays(t, 20) });
        const before = await currentOf(tx, s);
        await pause(tx, e, plusDays(t, from), plusDays(t, to), status);
        return { e, before, now: await currentOf(tx, s), after: await currentOf(tx, s, plusDays(t, 6)) };
      });
      const label = `${from}..${to} ${status}`;
      expect(r.before, label).toBe(r.e);
      expect(r.now, label).toBe(qualifies ? r.e : null);
      expect(r.after, label).toBe(r.e); // as of a day after the pause
    }
  });

  it("another running course of the student at the branch still qualifies", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const t = await today(tx);
      const s = await addStudent(tx, B2);
      const paused = await addEnrolment(tx, { studentId: s, branchId: B2, start: "2026-01-05", end: plusDays(t, 4) });
      const running = await addEnrolment(tx, { studentId: s, branchId: B2, start: "2026-01-05", end: plusDays(t, 6) });
      const before = await currentOf(tx, s);
      await pause(tx, paused, plusDays(t, -1), plusDays(t, 2));
      return { paused, running, before, now: await currentOf(tx, s) };
    });
    expect(r.before).toBe(r.paused);
    expect(r.now).toBe(r.running);
  });

  it("the discount guard refuses the line for sales while paused; a line recorded before the pause stays", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const t = await today(tx);
      const s = await addStudent(tx, B2);
      const current = await addEnrolment(tx, { studentId: s, branchId: B2, start: "2026-01-05", end: plusDays(t, 5) });
      const promo = await promotion(tx, "early_renewal", { window: 7 });
      const first = await priced(tx, s, B2, SESSIONS.feeVnd - 100_000);
      await tx.execute(line(B2, first.id, promo, 100_000, current, plusDays(t, 5)));
      await pause(tx, current, t, plusDays(t, 2));
      await setRequestContext(tx, staff("sales"));
      const second = await priced(tx, s, B2, SESSIONS.feeVnd - 100_000);
      const refused = await fails(tx, line(B2, second.id, promo, 100_000, current, plusDays(t, 5)));
      return { refused, current, kept: await rows(tx, sql`select condition_enrolment_id, amount_vnd::int as amount_vnd from enrolment_discount where enrolment_id = ${first.id}`) };
    });
    expect(r.refused).toMatchObject({ code: "23514", constraint: "enrolment_discount_condition_not_met" });
    expect(r.kept).toEqual([{ condition_enrolment_id: r.current, amount_vnd: 100_000 }]);
  });
});

describe("rollback of 0138 (drizzle/down/0138_sibling_early_renewal.sql)", () => {
  it("refuses while a sibling line exists; otherwise restores 0084's guard and drops the columns; REAPPLY_0138 restores it", async () => {
    const pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    const state = async (tx: postgres.TransactionSql) =>
      (
        await tx<{ col: boolean; fn: boolean; guard: boolean }[]>`
          select exists (select 1 from information_schema.columns where table_name = 'enrolment_discount' and column_name = 'pay_by') as col,
                 exists (select 1 from pg_proc where proname = 'app_promotion_conditions') as fn,
                 (select prosrc like '%enrolment_discount_condition_not_met%' from pg_proc where proname = 'enrolment_discount_guard') as guard`
      )[0];
    class Done extends Error {}
    let out: Record<string, unknown> | undefined;
    try {
      await pg.begin(async (tx) => {
        const before = await state(tx);
        // 0139 (#128, idx 108) is newer and calls app_promotion_conditions_core: rolled back first, as db:rollback would.
        await tx.unsafe(ROLLBACK_0139);
        // The seed's active promotion has discount lines; made a sibling promotion, they look like sibling lines.
        const seedPromo = A.records.growth.promotions.find((p) => p.status === "active")!;
        await tx`alter table promotion no force row level security`;
        await tx`update promotion set kind = 'sibling' where id = ${seedPromo.id}`;
        const refused = await tx
          .savepoint((sp) => sp.unsafe(DOWN_0138))
          .then(() => "ran")
          .catch((err: Error) => (/before rolling back 0138/.test(err.message) ? "refused" : err.message));
        await tx`update promotion set kind = 'standard' where id = ${seedPromo.id}`;
        await tx`alter table promotion force row level security`;
        await tx.unsafe(DOWN_0138);
        const down = await state(tx);
        await tx.unsafe(REAPPLY_0138);
        const up = await state(tx);
        out = { before, refused, down, up };
        throw new Done();
      });
    } catch (err) {
      if (!(err instanceof Done)) throw err;
    } finally {
      await pg.end({ timeout: 5 });
    }
    expect(out!.before).toEqual({ col: true, fn: true, guard: true });
    expect(out!.refused).toBe("refused");
    expect(out!.down).toEqual({ col: false, fn: false, guard: false });
    expect(out!.up).toEqual({ col: true, fn: true, guard: true });
  });
});

describe("rollback chain of 0138 (idx 107, after 0137_slice_c_review_fixes)", () => {
  it("ROLLBACK_0137 runs it first, REAPPLY_0137 re-applies it last, and older chains reach it once", () => {
    // 0139 (#128, idx 108) is newer: ROLLBACK_0138 runs it first and REAPPLY_0138 re-applies it last.
    expect(ROLLBACK_0138).toBe(`${ROLLBACK_0139}\n${DOWN_0138}`);
    expect(REAPPLY_0138).toBe(`${UP_0138}\n${REAPPLY_0139}`);
    expect(ROLLBACK_0137).toBe(`${ROLLBACK_0138}\n${DOWN_0137}`);
    expect(REAPPLY_0137).toBe(`${UP_0137}\n${REAPPLY_0138}`);
    for (const chain of [ROLLBACK_0137, ROLLBACK_0136, ROLLBACK_0135, ROLLBACK_0133]) {
      expect(chain.split(DOWN_0138).length).toBe(2);
      expect(chain.indexOf(DOWN_0138)).toBeLessThan(chain.indexOf(DOWN_0137));
    }
    for (const chain of [REAPPLY_0137, REAPPLY_0136, REAPPLY_0135, REAPPLY_0133]) {
      expect(chain.split(UP_0138).length).toBe(2);
      expect(chain.indexOf(UP_0138)).toBeGreaterThan(chain.indexOf(UP_0137));
    }
  });
});
