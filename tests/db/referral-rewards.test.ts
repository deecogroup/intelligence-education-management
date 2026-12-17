// Referral rewards (issue #149, drizzle/0149_referral_rewards.sql; defaults rows 10, 142): a referral is
// recorded only before the referred student's first payment; the reward job (app_referral_reward_pending,
// system actor only) rewards it on that payment with the tenant's reward (a gift, or a single-use voucher for
// the referring family's next enrolment), opens a follow-up task for the referring family's salesperson and
// notifies them; nobody else can move a referral to `rewarded` or open a referral task; who reads the
// referral and its task (HR and teachers nothing, sales only their own task); voided payments do not count;
// the job is idempotent; the audit categories; the rollback and its place in the chain.
// Rolled-back transactions on the seeded database as the APP role (the definer runs as the owner role);
// guardians, students, enrolments and payments are made inside them (generated, obviously fake).
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { dropAuditRowsOutside } from "./audit-rollback";
import { CLEAR_0148, DOWN_0148, REAPPLY_0148, ROLLBACK_0148 } from "./rollback-0148";
import { ACTIONS_0149, CLEAR_0149, DOWN_0149, REAPPLY_0149, ROLLBACK_0149, UP_0149 } from "./rollback-0149";
import { REAPPLY_0150, ROLLBACK_0150 } from "./rollback-0150";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const userOf = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole): RequestContext => ({
  tenantId: A.id,
  userId: userOf(role).id,
  role,
  branchIds: role === "owner" ? [B1, B2] : userOf(role).branchIds,
});
const SYSTEM: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] };
const ALL_ROLES: StaffRole[] = ["owner", "branch_manager", "accountant", "hr", "sales", "teacher"];
const SALES = userOf("sales").id; // branch 2 only
const MANAGER = userOf("branch_manager").id; // branch 1 only
// The seed's lead at branch 2 with its recorded referral (one per lead, 0055 seed).
const LEAD2 = A.records.growth.referrals.find((r) => r.branchId === B2)!;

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
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);
const today = async (tx: Tx) => (await rows<{ d: string }>(tx, sql`select app_tenant_today()::text as d`))[0].d;
const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const setting = (tx: Tx, key: string, value: unknown) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                 on conflict (tenant_id, key) do update set value = excluded.value`);

/** As the owner: a new student at `branchId` (status enrolled) with the guardian linked. */
async function newStudent(tx: Tx, branchId: string, guardianId?: string): Promise<string> {
  const id = randomUUID();
  await tx.execute(sql`insert into student (id, tenant_id, branch_id, student_code, status, full_name, date_of_birth)
    values (${id}, ${A.id}, ${branchId}, ${"GT-" + id.slice(0, 8)}, 'enrolled', 'Học viên mẫu (FAKE)', (current_date - interval '9 years')::date)`);
  if (guardianId) {
    await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship, is_primary)
                         values (${A.id}, ${id}, ${guardianId}, 'mother', true)`);
  }
  return id;
}
/** As the owner: a new guardian with a generated (fake) phone number. */
async function newGuardian(tx: Tx): Promise<string> {
  const phone = "09" + String(Math.floor(Math.random() * 1e8)).padStart(8, "0");
  const [g] = await rows<{ id: string }>(tx, sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, 'Phụ huynh mẫu (FAKE)', ${phone}) returning id`);
  return g.id;
}
/** As the owner: an enrolment of the student at `branchId`, credited to `salesperson`, priced at the fee less `discount`. */
async function enrol(tx: Tx, studentId: string, branchId: string, salesperson: string | null, discount = 0): Promise<string> {
  const course = A.records.courses.find((c) => c.branchIds.includes(branchId))!;
  const [e] = await rows<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, salesperson_user_id)
        values (${A.id}, ${branchId}, ${studentId}, ${course.id}, '2027-03-01', ${course.sessionCount}, ${salesperson}) returning id`,
  );
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                       select ${A.id}, ${branchId}, ${e.id}, 1, f.fee_vnd, f.fee_vnd - ${discount}
                         from enrolment x join course_fee f on f.tenant_id = x.tenant_id and f.course_id = x.course_id and f.branch_id = x.branch_id
                        where x.id = ${e.id}`);
  return e.id;
}
async function pay(tx: Tx, enrolmentId: string, amount = 1_000_000): Promise<string> {
  const [p] = await rows<{ payment_id: string }>(
    tx,
    sql`select payment_id from app_record_payment(${enrolmentId}::uuid, ${amount}::bigint, 'cash',
          ${new Date(Date.now() - 60_000).toISOString()}::timestamptz, null::text, true, ${randomUUID()}::uuid)`,
  );
  return p.payment_id;
}
type Rewarded = {
  referral_id: string;
  branch_id: string;
  student_id: string;
  referring_guardian_id: string;
  payment_id: string;
  reward_kind: string;
  reward_value_vnd: string | null;
  voucher_id: string | null;
  follow_up_task_id: string;
  assigned_user_id: string | null;
};
/** Runs the reward job as the system actor, then goes back to `back`. */
async function rewardJob(tx: Tx, back: RequestContext = ctx("owner")): Promise<Rewarded[]> {
  await as(tx, SYSTEM);
  const out = await rows<Rewarded>(tx, sql`select * from app_referral_reward_pending(100::integer)`);
  await as(tx, back);
  return out;
}
/**
 * As the owner: the seed lead at branch 2 referred by a new family whose other child is enrolled at
 * `familyBranch` credited to `familySales`; the seed referral of that lead is replaced by this one.
 */
async function scenario(tx: Tx, o: { familyBranch?: string; familySales?: string | null } = {}) {
  const guardianId = await newGuardian(tx);
  const sibling = await newStudent(tx, o.familyBranch ?? B2, guardianId);
  await enrol(tx, sibling, o.familyBranch ?? B2, o.familySales === undefined ? SALES : o.familySales);
  await tx.execute(sql`delete from referral where student_id = ${LEAD2.studentId}`);
  const [r] = await rows<{ id: string }>(
    tx,
    sql`insert into referral (tenant_id, branch_id, student_id, referring_guardian_id)
        values (${A.id}, ${B2}, ${LEAD2.studentId}, ${guardianId}) returning id`,
  );
  return { referralId: r.id, guardianId };
}

describe("recording (AC1): before the first payment only", () => {
  it("refuses a referral once the referred student has a payment that is not voided", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const guardianId = await newGuardian(tx);
      const enrolmentId = await enrol(tx, LEAD2.studentId, B2, null);
      const paymentId = await pay(tx, enrolmentId);
      await tx.execute(sql`delete from referral where student_id = ${LEAD2.studentId}`);
      await as(tx, ctx("sales"));
      const paid = await fails(
        tx,
        sql`insert into referral (tenant_id, branch_id, student_id, referring_guardian_id) values (${A.id}, ${B2}, ${LEAD2.studentId}, ${guardianId})`,
      );
      await as(tx, ctx("owner"));
      await tx.execute(sql`select * from app_void_payment(${paymentId}::uuid, 'Ghi nhầm khoản thu (mẫu)')`);
      await as(tx, ctx("sales"));
      const [after] = await rows<{ status: string; reward_voucher_id: string | null }>(
        tx,
        sql`insert into referral (tenant_id, branch_id, student_id, referring_guardian_id) values (${A.id}, ${B2}, ${LEAD2.studentId}, ${guardianId})
            returning status, reward_voucher_id`,
      );
      return { paid, after };
    });
    expect(r.paid).toMatchObject({ code: "23514", constraint: "referral_student_paid" });
    expect(r.after).toEqual({ status: "recorded", reward_voucher_id: null }); // the only payment was voided
  });

  it("nobody moves a referral to rewarded by a plain update (owner, sales, or the app role as the system actor)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const out: Record<string, PgFailure> = {};
      for (const c of [ctx("owner"), ctx("sales"), SYSTEM]) {
        await as(tx, c);
        out[c.role ?? "system"] = await fails(
          tx,
          sql`update referral set status = 'rewarded', reward_kind = 'gift' where student_id = ${LEAD2.studentId}`,
        );
      }
      return out;
    });
    for (const k of ["owner", "sales", "system"]) expect(r[k], k).toMatchObject({ code: "42501", constraint: "referral_reward_by_job" });
  });
});

describe("the reward job (AC2)", () => {
  it("is for the system actor only, with a batch of 1 to 10000", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const owner = await fails(tx, sql`select * from app_referral_reward_pending(10)`);
      await as(tx, SYSTEM);
      const zero = await fails(tx, sql`select * from app_referral_reward_pending(0)`);
      return { owner, zero };
    });
    expect(r.owner).toMatchObject({ code: "42501", constraint: "referral_reward_actor" });
    expect(r.zero).toMatchObject({ code: "22023" });
  });

  it("does nothing before a payment, and a voided payment does not count", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await scenario(tx);
      const before = await rewardJob(tx);
      const enrolmentId = await enrol(tx, LEAD2.studentId, B2, null);
      const paymentId = await pay(tx, enrolmentId);
      await tx.execute(sql`select * from app_void_payment(${paymentId}::uuid, 'Ghi nhầm khoản thu (mẫu)')`);
      const voided = await rewardJob(tx);
      const [ref] = await rows<{ status: string }>(tx, sql`select status from referral where student_id = ${LEAD2.studentId}`);
      return { before, voided, status: ref.status };
    });
    expect(r.before).toEqual([]);
    expect(r.voided).toEqual([]);
    expect(r.status).toBe("recorded");
  });

  it("gift (the default): rewards on the first payment, opens a task for the family's salesperson and notifies them; once only", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const { referralId, guardianId } = await scenario(tx);
      const enrolmentId = await enrol(tx, LEAD2.studentId, B2, null);
      const paymentId = await pay(tx, enrolmentId);
      const first = await rewardJob(tx);
      const again = await rewardJob(tx);
      const [ref] = await rows<Record<string, unknown>>(
        tx,
        sql`select status, reward_kind, reward_value_vnd, reward_note, reward_voucher_id, rewarded_by, rewarded_at is not null as stamped, version
              from referral where id = ${referralId}`,
      );
      const tasks = await rows<Record<string, unknown>>(
        tx,
        sql`select kind, status, branch_id, enrolment_id, student_id, assigned_user_id, due_on::text as due_on, created_by
              from follow_up_task where referral_id = ${referralId}`,
      );
      const notes = await rows<{ recipient_user_id: string; entity_id: string }>(
        tx,
        sql`select recipient_user_id, entity_id from notification where kind = 'referral.rewarded'`,
      );
      return { referralId, guardianId, enrolmentId, paymentId, first, again, ref, tasks, notes, today: await today(tx) };
    });
    expect(r.first).toHaveLength(1);
    expect(r.first[0]).toMatchObject({
      referral_id: r.referralId,
      branch_id: B2,
      student_id: LEAD2.studentId,
      referring_guardian_id: r.guardianId,
      payment_id: r.paymentId,
      reward_kind: "gift",
      reward_value_vnd: null,
      voucher_id: null,
      assigned_user_id: SALES,
    });
    expect(r.again).toEqual([]);
    expect(r.ref).toEqual({
      status: "rewarded",
      reward_kind: "gift",
      reward_value_vnd: null,
      reward_note: null,
      reward_voucher_id: null,
      rewarded_by: null,
      stamped: true,
      version: 2,
    });
    expect(r.tasks).toEqual([
      {
        kind: "referral",
        status: "open",
        branch_id: B2,
        enrolment_id: r.enrolmentId,
        student_id: LEAD2.studentId,
        assigned_user_id: SALES,
        due_on: r.today,
        created_by: null,
      },
    ]);
    // The notification is the salesperson's own: the owner's context reads none of them.
    expect(r.notes).toEqual([]);
  });

  it("discount: a single-use voucher at the referral's branch, valued and dated by the settings, usable at the family's next enrolment", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await setting(tx, "referrals.reward_kind", "discount");
      await setting(tx, "referrals.reward_discount_vnd", 300_000);
      await setting(tx, "referrals.reward_valid_days", 30);
      const { referralId, guardianId } = await scenario(tx);
      await pay(tx, await enrol(tx, LEAD2.studentId, B2, null));
      const [out] = await rewardJob(tx);
      const [v] = await rows<Record<string, unknown>>(
        tx,
        sql`select branch_id, code ~ '^GT-[0-9A-F]{10}$' as code_ok, discount_type, amount_vnd, percent_bp, usage_limit, used_count,
                   status, expires_on::text as expires_on, created_by
              from voucher where id = ${out.voucher_id}`,
      );
      const [ref] = await rows<{ reward_voucher_id: string; reward_value_vnd: string }>(
        tx,
        sql`select reward_voucher_id, reward_value_vnd from referral where id = ${referralId}`,
      );
      // The family's next enrolment takes it like any voucher (#148).
      const nextChild = await newStudent(tx, B2, guardianId);
      const next = await enrol(tx, nextChild, B2, SALES, 300_000);
      await tx.execute(sql`insert into enrolment_discount (tenant_id, branch_id, enrolment_id, price_revision, voucher_id, amount_vnd)
                           values (${A.id}, ${B2}, ${next}, 1, ${out.voucher_id}, 300000)`);
      await tx.execute(sql`set constraints all immediate`);
      const [used] = await rows<{ n: number }>(tx, sql`select used_count as n from voucher where id = ${out.voucher_id}`);
      return { out, v, ref, used: used.n, today: await today(tx) };
    });
    expect(r.out).toMatchObject({ reward_kind: "discount", reward_value_vnd: "300000", assigned_user_id: SALES });
    expect(r.v).toEqual({
      branch_id: B2,
      code_ok: true,
      discount_type: "amount",
      amount_vnd: "300000",
      percent_bp: null,
      usage_limit: 1,
      used_count: 0,
      status: "active",
      expires_on: plusDays(r.today, 30),
      created_by: null,
    });
    expect(r.ref).toEqual({ reward_voucher_id: r.out.voucher_id, reward_value_vnd: "300000" });
    expect(r.used).toBe(1);
  });

  it("assignee: a family salesperson who does not work at the task's branch is skipped for the paying enrolment's salesperson, else nobody", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      // The family's child is at branch 1, credited to the branch 1 manager (not at branch 2).
      await scenario(tx, { familyBranch: B1, familySales: MANAGER });
      await pay(tx, await enrol(tx, LEAD2.studentId, B2, SALES));
      const [fallback] = await rewardJob(tx);
      return { fallback };
    });
    expect(r.fallback.assigned_user_id).toBe(SALES);
    const none = await inRollback(ctx("owner"), async (tx) => {
      await scenario(tx, { familySales: null });
      await pay(tx, await enrol(tx, LEAD2.studentId, B2, null));
      const [out] = await rewardJob(tx);
      await as(tx, SYSTEM);
      const [n] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from notification where entity_id = ${out.follow_up_task_id}`);
      return { out, notifications: n.n };
    });
    expect(none.out.assigned_user_id).toBeNull();
    expect(none.notifications).toBe(0);
  });

  it("a rewarded referral is final: no guardian change, no delete, no second task", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const { referralId } = await scenario(tx);
      const enrolmentId = await enrol(tx, LEAD2.studentId, B2, null);
      await pay(tx, enrolmentId);
      await rewardJob(tx);
      const other = await newGuardian(tx);
      const guardian = await fails(tx, sql`update referral set referring_guardian_id = ${other} where id = ${referralId}`);
      const deleted = await rows(tx, sql`delete from referral where id = ${referralId} returning 1`);
      const task = await fails(
        tx,
        sql`insert into follow_up_task (tenant_id, branch_id, enrolment_id, student_id, kind, referral_id, due_on)
            values (${A.id}, ${B2}, ${enrolmentId}, ${LEAD2.studentId}, 'referral', ${referralId}, current_date)`,
      );
      return { guardian, deleted, task };
    });
    expect(r.guardian).toMatchObject({ code: "23514", constraint: "referral_rewarded_final" });
    expect(r.deleted).toEqual([]);
    expect(r.task).toMatchObject({ code: "42501" }); // staff never open a referral task (policy, then the guard)
  });

  it("the app role cannot create a voucher as the system actor; only the job's definer can", async () => {
    const r = await inRollback(SYSTEM, (tx) =>
      fails(
        tx,
        sql`insert into voucher (tenant_id, branch_id, code, discount_type, amount_vnd, expires_on)
            values (${A.id}, ${B2}, ${"GT-" + randomUUID().slice(0, 8).toUpperCase()}, 'amount', 100000, '2099-12-31')`,
      ),
    );
    expect(r).toMatchObject({ code: "42501" });
  });
});

describe("who reads referrals and referral tasks (AC3, AC4)", () => {
  it("owner, accountant and sales of the branch read the referral and its task; the branch 1 manager, HR and teachers nothing", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const { referralId } = await scenario(tx);
      await pay(tx, await enrol(tx, LEAD2.studentId, B2, null));
      await rewardJob(tx);
      const out: Record<string, { referral: number; task: number; notes: number }> = {};
      for (const role of ALL_ROLES) {
        await as(tx, ctx(role));
        const [c] = await rows<{ referral: number; task: number; notes: number }>(
          tx,
          sql`select (select count(*)::int from referral where id = ${referralId}) as referral,
                     (select count(*)::int from follow_up_task where referral_id = ${referralId}) as task,
                     (select count(*)::int from notification where kind = 'referral.rewarded') as notes`,
        );
        out[role] = c;
      }
      return out;
    });
    expect(r).toEqual({
      owner: { referral: 1, task: 1, notes: 0 },
      branch_manager: { referral: 0, task: 0, notes: 0 }, // works at branch 1 only
      accountant: { referral: 1, task: 1, notes: 0 },
      hr: { referral: 0, task: 0, notes: 0 },
      sales: { referral: 1, task: 1, notes: 1 }, // the assignee: their task and their notification
      teacher: { referral: 0, task: 0, notes: 0 },
    });
  });

  it("another center reads nothing of it", async () => {
    const other: RequestContext = {
      tenantId: B.id,
      userId: B.users.find((u) => u.role === "owner")!.id,
      role: "owner",
      branchIds: B.branches.map((b) => b.id),
    };
    const n = await inRollback(other, async (tx) => (await rows<{ n: number }>(tx, sql`select count(*)::int as n from referral where student_id = ${LEAD2.studentId}`))[0].n);
    expect(n).toBe(0);
  });
});

describe("audit (0149)", () => {
  it("files every referral action under tuition, in the database and in the action list", async () => {
    const r = await inRollback(ctx("owner"), (tx) =>
      rows<{ action: string; category: string | null; allowed: boolean }>(
        tx,
        sql`select a as action, app_audit_action_category(a) as category,
                   (select pg_get_constraintdef(oid) like '%''' || a || '''%' from pg_constraint where conname = 'audit_log_action_check') as allowed
              from unnest(${`{${ACTIONS_0149.join(",")}}`}::text[]) a`,
      ),
    );
    expect(r).toHaveLength(5);
    for (const x of r) expect(x, x.action).toMatchObject({ category: "tuition", allowed: true });
  });
});

describe("rollback of 0149 (drizzle/down/0149_referral_rewards.sql)", () => {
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
  type State = { voucherColumn: boolean; taskColumn: boolean; job: boolean; category: string | null; action: boolean; guard: boolean };
  const state = async (tx: postgres.TransactionSql): Promise<State> =>
    (
      await tx<State[]>`
        select exists (select 1 from information_schema.columns where table_name = 'referral' and column_name = 'reward_voucher_id') as "voucherColumn",
               exists (select 1 from information_schema.columns where table_name = 'follow_up_task' and column_name = 'referral_id') as "taskColumn",
               exists (select 1 from pg_proc where proname = 'app_referral_reward_pending') as job,
               app_audit_action_category('referral.rewarded') as category,
               (select pg_get_constraintdef(oid) like '%''referral.rewarded''%' from pg_constraint where conname = 'audit_log_action_check') as action,
               (select prosrc like '%referral_reward_by_job%' from pg_proc where proname = 'referral_guard') as guard`
    )[0];

  it("refuses while a rewarded referral exists", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await tx`alter table referral no force row level security`;
      await tx`alter table referral disable trigger referral_guard`;
      await tx`update referral set status = 'rewarded', reward_kind = 'gift', rewarded_at = now() where student_id = ${LEAD2.studentId}`;
      await tx`alter table referral enable trigger referral_guard`;
      await tx.unsafe(DOWN_0149);
      return "ran";
    });
    expect((err as Error).message).toMatch(/rewarded referrals exist; .* before rolling back 0149/);
  });

  it("refuses while a referral.* audit entry exists", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await tx`alter table audit_log no force row level security`;
      await tx`insert into audit_log (tenant_id, branch_id, actor_type, action, entity_type, entity_id)
               values (${A.id}, ${B2}, 'system', 'referral.rewarded', 'referral', ${randomUUID()})`;
      await tx`alter table audit_log force row level security`;
      await tx.unsafe(DOWN_0149);
      return "ran";
    });
    expect((err as Error).message).toMatch(/audit_log has referral entries/);
  });

  it("restores 0148's state and the up file re-applies it", async () => {
    const out = await ownerRolledBack(async (tx) => {
      const before = await state(tx);
      // 0150 (data export, #181, idx 117) is newer: rolled back first, as db:rollback would, and re-applied last.
      await dropAuditRowsOutside(tx, [ROLLBACK_0150, DOWN_0149]);
      await tx.unsafe(ROLLBACK_0150);
      await tx.unsafe(CLEAR_0149);
      await tx.unsafe(DOWN_0149);
      const down = await state(tx);
      await tx.unsafe(UP_0149);
      await tx.unsafe(REAPPLY_0150);
      return { before, down, up: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.before).toEqual({ voucherColumn: true, taskColumn: true, job: true, category: "tuition", action: true, guard: true });
    expect(out.down).toEqual({ voucherColumn: false, taskColumn: false, job: false, category: null, action: false, guard: false });
    expect(out.up).toEqual(out.before);
  });

  it("is chained after 0150 (newer) and before 0148: ROLLBACK_0148 runs it first and REAPPLY_0148 re-applies it last", async () => {
    expect(ROLLBACK_0149).toBe(`${ROLLBACK_0150}\n${CLEAR_0149}\n${DOWN_0149}`);
    expect(REAPPLY_0149).toBe(`${UP_0149}\n${REAPPLY_0150}`);
    expect(ROLLBACK_0148).toBe(`${ROLLBACK_0149}\n${CLEAR_0148}\n${DOWN_0148}`);
    const out = await ownerRolledBack(async (tx) => {
      await dropAuditRowsOutside(tx, [ROLLBACK_0148]);
      await tx.unsafe(ROLLBACK_0148);
      const down = await state(tx);
      await tx.unsafe(REAPPLY_0148);
      return { down, up: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.down).toMatchObject({ voucherColumn: false, taskColumn: false, job: false, action: false });
    expect(out.up).toEqual({ voucherColumn: true, taskColumn: true, job: true, category: "tuition", action: true, guard: true });
  });
});
