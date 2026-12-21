// Transfer flow services (issue #122): transferEnrolmentCommand, proposeEnrolmentTransfer,
// listPlacementClasses and getTransferScreen against the seeded database as the APP role. Every
// test runs in a transaction that is rolled back; nothing is committed. The database rules
// themselves (carry limit, caps, rights, as-of dates) are in refunds-transfers.test.ts; here: the
// order of checks (403 before the lookup, 404 for other branches and centers), that the TypeScript
// permission map agrees with the database (transfer_role), the proposal against the refund model,
// the effects of a transfer (old enrolment ends, new one starts with the carried money and the fee,
// roster places close, the student's branch and lead follow, audit entries per branch), the
// confirmation of a balance left behind, the price rule, replay, every mapped error, and the
// placement prompt (AC4) with the roster service of #39.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { addStudentsToClass } from "@/features/classes/roster";
import { getTransferScreen, listPlacementClasses, proposeEnrolmentTransfer, transferEnrolmentCommand } from "@/features/transfers/service";
import { todayIn } from "@/lib/format/date";
import { proposeDiscount } from "@/features/manual-discounts/service";
import { can, ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
type Ctx = PermissionContext & { branchIds: string[] };
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, t = A): Ctx => ({
  tenantId: t.id,
  userId: user(role, t).id,
  role,
  branchIds: role === "owner" ? t.branches.map((b) => b.id) : user(role, t).branchIds,
});
/** A branch manager who holds both branches (the seed's manager holds one). */
const bothBranchesManager = (): Ctx => ({ ...ctx("branch_manager"), branchIds: [B1, B2] });
const PAY1 = A.records.payments.find((p) => p.branchId === B1)!;
const E1 = A.records.enrolments.find((e) => e.id === PAY1.enrolmentId)!; // by sessions, 36 sessions, 2 700 000, paid 1 350 000, at branch 1
const SHARED = A.records.courses.find((c) => c.branchIds.length === 2 && c.billingUnit === "sessions")!; // offered at both branches, with a fee
const TODAY = todayIn("Asia/Ho_Chi_Minh");
const MISSING = "00000000-0000-4000-8000-0000000000ff";
const dayBefore = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: Ctx, fn: (tx: Tx) => Promise<T>): Promise<T> {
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

/** A fake sales user of center A at the given branches (inside the test's rolled-back transaction). */
async function salesAt(tx: Tx, branchIds: string[]): Promise<string> {
  const id = `00000000-0000-4000-8000-0000000f277${branchIds.length}`;
  await tx.execute(sql`insert into app_user (id, tenant_id, email, full_name, role, status)
                       values (${id}, ${A.id}, ${`sales.transfer${branchIds.length}@mau-a.example`}, ${"Tư vấn chuyển cơ sở (Mẫu)"}, 'sales', 'active')`);
  for (const b of branchIds) await tx.execute(sql`insert into user_branch (tenant_id, user_id, branch_id) values (${A.id}, ${id}, ${b})`);
  return id;
}

/** A complete request that carries nothing and releases nothing (always valid for an active enrolment with a fee at the target). */
const body = (enrolmentId: string, over: Record<string, unknown> = {}) => ({
  enrolmentId,
  courseId: SHARED.id,
  toBranchId: B1,
  transferOn: TODAY,
  startDate: TODAY,
  sessionsPurchased: null,
  agreedPriceVnd: null,
  amountCarriedVnd: 0,
  priceReleasedVnd: 0,
  sessionsCarried: 0,
  reason: null,
  confirmedBalance: true,
  idempotencyKey: randomUUID(),
  ...over,
});
const transfer = (tx: Tx, c: Ctx, raw: unknown) => transferEnrolmentCommand({ tx }, c, raw);
const money = async (tx: Tx, enrolmentId: string) =>
  (await rows<{ paid_vnd: string; due_vnd: string | null; balance_vnd: string | null; released_vnd: string }>(tx, sql`select * from app_tuition_breakdown(array[${enrolmentId}]::uuid[])`))[0];

/** The proposal's figures as a request body (what the form sends untouched). */
async function proposed(tx: Tx, c: Ctx, enrolmentId: string, over: Record<string, unknown> = {}) {
  const r = await proposeEnrolmentTransfer({ tx }, c, { enrolmentId, transferOn: (over.transferOn as string | undefined) ?? TODAY });
  if (!r.ok || !r.data.proposal) throw new Error(`no proposal: ${JSON.stringify(r)}`);
  const p = r.data.proposal;
  return { p, request: body(enrolmentId, { amountCarriedVnd: p.carriedVnd, priceReleasedVnd: p.releasedVnd, sessionsCarried: p.sessionsCarried, confirmedBalance: false, ...over }) };
}

describe("who may transfer (AC5): the map and the database agree", () => {
  const roles: [string, Ctx][] = [
    ["owner", ctx("owner")],
    ["branch manager of branch 1", ctx("branch_manager")],
    ["branch manager of both", bothBranchesManager()],
    ["accountant", ctx("accountant")],
    ["sales", ctx("sales")],
    ["hr", ctx("hr")],
    ["teacher", ctx("teacher")],
  ];
  const pairs: [string, string][] = [
    [B1, B1],
    [B1, B2],
  ];

  it("can(write, transfers) at the old and the new branch equals what app_transfer_enrolment lets through (transfer_role)", async () => {
    for (const [label, c] of roles) {
      for (const [from, to] of pairs) {
        const expected = can(c, "write", "transfers", from) && can(c, "write", "transfers", to);
        const outcome = await inRollback(c, async (tx) => {
          try {
            await tx.transaction((sp) =>
              sp.execute(
                sql`select * from app_transfer_enrolment(${E1.id}::uuid, ${SHARED.id}::uuid, ${from === to ? null : to}::uuid, ${TODAY}::date, ${TODAY}::date, null::integer, null::bigint, null::uuid,
                                                         0::bigint, 0::bigint, 0::integer, null::text, ${randomUUID()}::uuid)`,
              ),
            );
            return "allowed";
          } catch (e) {
            const cause = (e as { cause?: { constraint_name?: string } }).cause ?? (e as { constraint_name?: string });
            return cause.constraint_name === "transfer_role" ? "role" : `allowed (other: ${cause.constraint_name})`;
          }
        });
        expect({ label, from, to, db: outcome.startsWith("allowed") }).toEqual({ label, from, to, db: expected });
      }
    }
  });

  it("sales, HR, teachers and the accountant get 403 before anything is looked up, even for an enrolment that does not exist", async () => {
    for (const role of ["sales", "hr", "teacher", "accountant"] as const) {
      await inRollback(ctx(role), async (tx) => {
        expect(await refused(() => transfer(tx, ctx(role), body(E1.id))), role).toBeInstanceOf(ForbiddenError);
        expect(await refused(() => transfer(tx, ctx(role), body(MISSING))), role).toBeInstanceOf(ForbiddenError);
        expect(await refused(() => proposeEnrolmentTransfer({ tx }, ctx(role), { enrolmentId: E1.id, transferOn: TODAY })), role).toBeInstanceOf(ForbiddenError);
        // Placing in a class is the roster's right (owner, branch manager, sales): sales may list the classes.
        if (role !== "sales") expect(await refused(() => listPlacementClasses({ tx }, ctx(role), { enrolmentId: E1.id })), role).toBeInstanceOf(ForbiddenError);
      });
    }
  });

  it("a branch manager of branch 1 only cannot move a student to branch 2 (403 naming the new branch), but can change course at branch 1", async () => {
    await inRollback(ctx("branch_manager"), async (tx) => {
      const err = await refused(() => transfer(tx, ctx("branch_manager"), body(E1.id, { toBranchId: B2 })));
      expect(err).toBeInstanceOf(ForbiddenError);
      expect((err as ForbiddenError).branchId).toBe(B2);
      expect(await transfer(tx, ctx("branch_manager"), body(E1.id))).toMatchObject({ ok: true, data: { kind: "course", replayed: false } });
    });
  });

  it("another branch or another center is not found", async () => {
    await inRollback(ctx("branch_manager"), async (tx) => {
      const e2 = A.records.enrolments.find((e) => e.branchId === B2)!;
      expect(await transfer(tx, ctx("branch_manager"), body(e2.id))).toMatchObject({ ok: false, error: { code: "not_found" } });
      expect(await transfer(tx, ctx("branch_manager"), body(MISSING))).toMatchObject({ ok: false, error: { code: "not_found" } });
    });
    await inRollback(ctx("owner", B), async (tx) => {
      expect(await transfer(tx, ctx("owner", B), body(E1.id))).toMatchObject({ ok: false, error: { code: "not_found" } });
    });
  });
});

describe("a course transfer (AC1, AC2)", () => {
  it("the proposal is the refund model as of the transfer date, with the carry limit as paid", async () => {
    await inRollback(ctx("branch_manager"), async (tx) => {
      const [{ used }] = await rows<{ used: number }>(
        tx,
        sql`select count(*)::int as used from attendance a
              join class_enrolment ce on ce.id = a.class_enrolment_id
              join class_session cs on cs.id = a.class_session_id
             where ce.enrolment_id = ${E1.id} and a.status in ('present', 'late', 'absent') and cs.status <> 'cancelled'
               and (cs.starts_at at time zone 'Asia/Ho_Chi_Minh')::date < ${TODAY}::date`,
      );
      const { p } = await proposed(tx, ctx("branch_manager"), E1.id);
      const left = 36 - Math.min(used, 36);
      const released = Math.round((E1.agreedPriceVnd * left) / 36);
      const [{ limit }] = await rows<{ limit: string }>(tx, sql`select app_transfer_carry_limit(${E1.id}::uuid, ${TODAY}::date) as limit`);
      expect(p).toMatchObject({ basis: "sessions", sessionsPurchased: 36, sessionsUsed: Math.min(used, 36), sessionsCarried: left, releasedVnd: released, carryLimitVnd: Number(limit), transferOn: TODAY });
      expect(p.carriedVnd).toBe(Math.min(Number(limit), Math.max(Number(limit) - (E1.agreedPriceVnd - released), 0)));
    });
  });

  it("an earlier transfer date gives a proposal as of that date; a future date is refused", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const early = await proposeEnrolmentTransfer({ tx }, ctx("owner"), { enrolmentId: E1.id, transferOn: "2026-10-01" });
      expect(early).toMatchObject({ ok: true, data: { proposal: { transferOn: "2026-10-01" } } });
      const tomorrow = new Date(Date.parse(`${TODAY}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
      expect(await proposeEnrolmentTransfer({ tx }, ctx("owner"), { enrolmentId: E1.id, transferOn: tomorrow })).toMatchObject({ ok: false, error: { fields: { transferOn: "transfers.date_in_future" } } });
    });
  });

  it("the old enrolment ends, the new one starts with the fee and the carried money, the roster place closes, one audit entry", async () => {
    const r = await inRollback(ctx("branch_manager"), async (tx) => {
      const before = await money(tx, E1.id);
      const { request } = await proposed(tx, ctx("branch_manager"), E1.id, { reason: "Đổi sang khóa phù hợp hơn" });
      const done = await transfer(tx, ctx("branch_manager"), request);
      if (!done.ok) throw new Error(JSON.stringify(done.error));
      const toId = done.data.toEnrolmentId;
      const [oldE] = await rows<{ status: string; end_date: string }>(tx, sql`select status, end_date::text as end_date from enrolment where id = ${E1.id}`);
      const [newE] = await rows<{ status: string; course_id: string; branch_id: string; start_date: string; sessions_purchased: number | null }>(
        tx,
        sql`select status, course_id, branch_id, start_date::text as start_date, sessions_purchased from enrolment where id = ${toId}`,
      );
      const [price] = await rows<{ agreed_price_vnd: string; list_price_vnd: string | null; revision: number }>(tx, sql`select agreed_price_vnd, list_price_vnd, revision from enrolment_price where enrolment_id = ${toId}`);
      const open = await rows<{ n: number }>(tx, sql`select count(*)::int as n from class_enrolment where enrolment_id = ${E1.id} and left_on is null`);
      const after = await money(tx, E1.id);
      const next = await money(tx, toId);
      await as(tx, ctx("owner"));
      const audit = await rows<{ action: string; entity_type: string; entity_id: string; branch_id: string; data: Record<string, unknown> }>(
        tx,
        sql`select action, entity_type, entity_id, branch_id, data from audit_log where action = 'enrolment.transferred' and data->>'fromEnrolmentId' = ${E1.id}`,
      );
      const [fee] = await rows<{ fee_vnd: string }>(tx, sql`select fee_vnd from course_fee where course_id = ${SHARED.id} and branch_id = ${B1}`);
      return { before, done: done.data, oldE, newE, price, open: open[0].n, after, next, audit, request, fee };
    });
    expect(r.done).toMatchObject({ kind: "course", replayed: false, toBranchId: B1, startDate: TODAY });
    expect(r.oldE).toEqual({ status: "finished", end_date: dayBefore(TODAY) });
    expect(r.newE).toMatchObject({ status: "active", course_id: SHARED.id, branch_id: B1, start_date: TODAY });
    // The agreed price is the course fee at the target branch, price revision 1.
    expect(Number(r.price.agreed_price_vnd)).toBe(Number(r.fee.fee_vnd));
    expect(r.price.revision).toBe(1);
    expect(r.open).toBe(0);
    // Money: the new enrolment holds exactly the carried amount; the old one's paid fell by it.
    const carried = (r.request as { amountCarriedVnd: number }).amountCarriedVnd;
    expect(Number(r.next.paid_vnd)).toBe(carried);
    expect(Number(r.after.paid_vnd)).toBe(Number(r.before.paid_vnd) - carried);
    expect(r.done.toBalanceVnd).toBe(Number(r.fee.fee_vnd) - carried);
    // One entry: the old enrolment at its branch, with the sessions carried.
    expect(r.audit).toHaveLength(1);
    expect(r.audit[0]).toMatchObject({
      entity_type: "enrolment",
      entity_id: E1.id,
      branch_id: B1,
      data: { fromEnrolmentId: E1.id, toEnrolmentId: r.done.toEnrolmentId, kind: "course", courseId: SHARED.id, carriedVnd: carried, transferOn: TODAY, carriedCount: (r.request as { sessionsCarried: number }).sessionsCarried },
    });
  });

  it("a course change and a branch move close the old enrolment's waiting discount request and audit it once (#489)", async () => {
    for (const toBranchId of [null, B2]) {
      const c = toBranchId ? bothBranchesManager() : ctx("branch_manager");
      const r = await inRollback(ctx("owner"), async (tx) => {
        const waiting = await rows<{ id: string }>(tx, sql`select id::text from discount_request where enrolment_id = ${E1.id} and status = 'pending'`);
        const made = waiting.length ? null : await proposeDiscount({ tx }, ctx("owner"), { enrolmentId: E1.id, amountVnd: 100_000, reason: "Giảm giá thử (FAKE)" });
        if (made && !made.ok) throw new Error(`propose: ${made.error.code}`);
        const id = waiting[0]?.id ?? (made as { data: { id: string } }).data.id;
        await as(tx, c);
        const { request } = await proposed(tx, c, E1.id, toBranchId ? { toBranchId } : {});
        const done = await transfer(tx, c, request);
        if (!done.ok) throw new Error(JSON.stringify(done.error));
        await as(tx, ctx("owner"));
        const [status] = await rows<{ status: string }>(tx, sql`select status from discount_request where id = ${id}`);
        const audit = await rows<{ data: Record<string, unknown>; branch_id: string }>(tx, sql`select data, branch_id::text from audit_log where action = 'discount_request.closed' and entity_id = ${id}`);
        return { status: status.status, audit };
      });
      expect(r.status).toBe("closed");
      expect(r.audit).toEqual([{ data: { enrolmentId: E1.id }, branch_id: B1 }]);
    }
  });

  it("the screen shows the old enrolment as transferred and the new one with its origin (tuition roles)", async () => {
    await inRollback(ctx("branch_manager"), async (tx) => {
      const { request } = await proposed(tx, ctx("branch_manager"), E1.id);
      const done = await transfer(tx, ctx("branch_manager"), request);
      if (!done.ok) throw new Error(JSON.stringify(done.error));
      const old = await getTransferScreen({ tx }, ctx("branch_manager"), { id: E1.id, branchId: B1, status: "finished" });
      expect(old).toMatchObject({ endedByTransfer: true, canTransfer: false, links: { out: { toEnrolmentId: done.data.toEnrolmentId, kind: "course", transferOn: TODAY } } });
      const fresh = await getTransferScreen({ tx }, ctx("branch_manager"), { id: done.data.toEnrolmentId, branchId: B1, status: "active" });
      expect(fresh).toMatchObject({ endedByTransfer: false, canTransfer: true, links: { out: null, in: { transferOn: TODAY, kind: "course" } } });
      expect(fresh?.links.in?.carriedVnd).toBe((request as { amountCarriedVnd: number }).amountCarriedVnd);
      // The accountant views the lines but cannot transfer.
      await as(tx, ctx("accountant"));
      const viewOnly = await getTransferScreen({ tx }, ctx("accountant"), { id: E1.id, branchId: B1, status: "finished" });
      expect(viewOnly).toMatchObject({ canTransfer: false, endedByTransfer: true });
      // Sales, HR and teachers read nothing.
      for (const role of ["sales", "hr", "teacher"] as const) {
        await as(tx, ctx(role));
        expect(await getTransferScreen({ tx }, ctx(role), { id: E1.id, branchId: B1, status: "finished" }), role).toBeNull();
      }
    });
  });

  it("the screen of an active enrolment offers courses with their fees; branch managers get their own branches, the owner every branch; only the owner sets a price", async () => {
    await inRollback(ctx("branch_manager"), async (tx) => {
      const s = await getTransferScreen({ tx }, ctx("branch_manager"), { id: E1.id, branchId: B1, status: "active" });
      expect(s).toMatchObject({ canTransfer: true, canSetPrice: false, today: TODAY });
      expect(s!.branches.map((b) => b.id)).toEqual([B1]);
      // The current course is not offered for a course transfer.
      expect(s!.branches[0].courses.some((c) => c.id === E1.courseId)).toBe(false);
      expect(s!.branches[0].courses.find((c) => c.id === SHARED.id)?.feeVnd).toBeGreaterThan(0);
    });
    await inRollback(ctx("owner"), async (tx) => {
      const s = await getTransferScreen({ tx }, ctx("owner"), { id: E1.id, branchId: B1, status: "active" });
      expect(s).toMatchObject({ canTransfer: true, canSetPrice: true });
      expect(s!.branches.map((b) => b.id)).toEqual([B1, B2]);
    });
  });
});

describe("a branch transfer (AC2, AC3)", () => {
  it("moves the student, keeps past enrolments and payments at the old branch, hides the student from old-branch staff, one audit entry per branch", async () => {
    const r = await inRollback(bothBranchesManager(), async (tx) => {
      const { request } = await proposed(tx, bothBranchesManager(), E1.id, { toBranchId: B2 });
      const done = await transfer(tx, bothBranchesManager(), request);
      if (!done.ok) throw new Error(JSON.stringify(done.error));
      const toId = done.data.toEnrolmentId;
      const [s] = await rows<{ branch_id: string }>(tx, sql`select branch_id from student where id = ${E1.studentId}`);
      const [oldE] = await rows<{ branch_id: string; status: string }>(tx, sql`select branch_id, status from enrolment where id = ${E1.id}`);
      const [newE] = await rows<{ branch_id: string }>(tx, sql`select branch_id from enrolment where id = ${toId}`);
      const payments = await rows<{ branch_id: string }>(tx, sql`select branch_id from payment where enrolment_id = ${E1.id}`);
      await as(tx, ctx("owner"));
      const audit = await rows<{ entity_id: string; branch_id: string; data: Record<string, unknown> }>(
        tx,
        sql`select entity_id, branch_id, data from audit_log where action = 'enrolment.transferred' and data->>'fromEnrolmentId' = ${E1.id} order by branch_id`,
      );
      // The old branch's manager no longer sees the student, nor the new enrolment.
      await as(tx, ctx("branch_manager"));
      const seen = await rows<{ n: number }>(tx, sql`select count(*)::int as n from student where id = ${E1.studentId}`);
      const seenNew = await rows<{ n: number }>(tx, sql`select count(*)::int as n from enrolment where id = ${toId}`);
      return { done: done.data, s, oldE, newE, payments, audit, seen: seen[0].n, seenNew: seenNew[0].n, toId };
    });
    expect(r.done).toMatchObject({ kind: "branch", toBranchId: B2 });
    expect(r.s.branch_id).toBe(B2);
    expect(r.oldE).toEqual({ branch_id: B1, status: "finished" });
    expect(r.newE.branch_id).toBe(B2);
    expect(r.payments.every((p) => p.branch_id === B1)).toBe(true);
    expect(r.audit).toHaveLength(2);
    expect(r.audit.map((a) => [a.entity_id, a.branch_id].join("/")).sort()).toEqual([`${E1.id}/${B1}`, `${r.toId}/${B2}`].sort());
    expect(r.audit.every((a) => a.data.kind === "branch" && a.data.toBranchId === B2)).toBe(true);
    expect(r.seen).toBe(0);
    expect(r.seenNew).toBe(0);
  });

  it("the new enrolment's origin reaches the new branch only through the `in` amount row (the transfer row stays at the old branch)", async () => {
    await inRollback(bothBranchesManager(), async (tx) => {
      const { request } = await proposed(tx, bothBranchesManager(), E1.id, { toBranchId: B2 });
      const done = await transfer(tx, bothBranchesManager(), request);
      if (!done.ok) throw new Error(JSON.stringify(done.error));
      // A manager of branch 2 only: no `transfer` row, but the `in` row and so the origin line.
      const mgr2: Ctx = { ...ctx("branch_manager"), branchIds: [B2] };
      await as(tx, mgr2);
      expect((await rows<{ n: number }>(tx, sql`select count(*)::int as n from transfer where id = ${done.data.transferId}`))[0].n).toBe(0);
      const s = await getTransferScreen({ tx }, mgr2, { id: done.data.toEnrolmentId, branchId: B2, status: "active" });
      expect(s).toMatchObject({ links: { out: null, in: { transferOn: TODAY, kind: "branch" } } });
    });
  });

  it("a lead follows the student; a salesperson who does not work at the new branch is taken off it", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const mgr = user("branch_manager").id; // works at branch 1 only
      await tx.execute(sql`insert into lead (tenant_id, student_id, branch_id, stage, assigned_user_id) values (${A.id}, ${E1.studentId}, ${B1}, 'enquiry', ${mgr})`);
      const { request } = await proposed(tx, ctx("owner"), E1.id, { toBranchId: B2 });
      const done = await transfer(tx, ctx("owner"), request);
      expect(done.ok).toBe(true);
      const [l] = await rows<{ branch_id: string; assigned_user_id: string | null }>(tx, sql`select branch_id, assigned_user_id from lead where student_id = ${E1.studentId}`);
      expect(l).toEqual({ branch_id: B2, assigned_user_id: null });
      const [ev] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from lead_stage_event where student_id = ${E1.studentId} and kind = 'assignment'`);
      expect(ev.n).toBe(1);
      const aud = await rows<{ data: Record<string, unknown> }>(tx, sql`select data from audit_log where action = 'enrolment.transferred' and data->>'fromEnrolmentId' = ${E1.id}`);
      expect(aud[0].data).toMatchObject({ enquiryMoved: true, enquiryUnassigned: true });
    });
  });

  it("a salesperson only at the old branch: the lead is unassigned at the new one, with its history row and a lead.assigned entry (defaults row 157, #277)", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const sales = { id: await salesAt(tx, [B1]) };
      await tx.execute(sql`insert into lead (tenant_id, student_id, branch_id, stage, assigned_user_id) values (${A.id}, ${E1.studentId}, ${B1}, 'enquiry', ${sales.id})`);
      const { request } = await proposed(tx, ctx("owner"), E1.id, { toBranchId: B2 });
      const done = await transfer(tx, ctx("owner"), request);
      if (!done.ok) throw new Error(JSON.stringify(done.error));
      const [l] = await rows<{ branch_id: string; assigned_user_id: string | null }>(tx, sql`select branch_id, assigned_user_id from lead where student_id = ${E1.studentId}`);
      expect(l).toEqual({ branch_id: B2, assigned_user_id: null });
      const ev = await rows<{ id: string; from_user_id: string | null; to_user_id: string | null; by_user_id: string }>(
        tx,
        sql`select id, from_user_id, to_user_id, by_user_id from lead_stage_event where student_id = ${E1.studentId} and kind = 'assignment'`,
      );
      expect(ev).toEqual([{ id: expect.any(String), from_user_id: sales.id, to_user_id: null, by_user_id: user("owner").id }]);
      const aud = await rows<{ branch_id: string; entity_type: string; data: Record<string, unknown> }>(
        tx,
        sql`select branch_id, entity_type, data from audit_log where action = 'lead.assigned' and entity_id = ${E1.studentId}`,
      );
      expect(aud).toEqual([
        { branch_id: B2, entity_type: "student", data: { eventId: ev[0].id, fromUserId: sales.id, toUserId: null, mode: "transfer", memoSet: false } },
      ]);
    });
  });

  it("a salesperson who works at both branches keeps the lead: no history row, no lead.assigned entry", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const sales = { id: await salesAt(tx, [B1, B2]) };
      await tx.execute(sql`insert into lead (tenant_id, student_id, branch_id, stage, assigned_user_id) values (${A.id}, ${E1.studentId}, ${B1}, 'enquiry', ${sales.id})`);
      const { request } = await proposed(tx, ctx("owner"), E1.id, { toBranchId: B2 });
      const done = await transfer(tx, ctx("owner"), request);
      if (!done.ok) throw new Error(JSON.stringify(done.error));
      const [l] = await rows<{ branch_id: string; assigned_user_id: string | null }>(tx, sql`select branch_id, assigned_user_id from lead where student_id = ${E1.studentId}`);
      expect(l).toEqual({ branch_id: B2, assigned_user_id: sales.id });
      const [ev] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from lead_stage_event where student_id = ${E1.studentId} and kind = 'assignment'`);
      expect(ev.n).toBe(0);
      const [assigned] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from audit_log where action = 'lead.assigned' and entity_id = ${E1.studentId}`);
      expect(assigned.n).toBe(0);
      const aud = await rows<{ data: Record<string, unknown> }>(tx, sql`select data from audit_log where action = 'enrolment.transferred' and data->>'fromEnrolmentId' = ${E1.id}`);
      expect(aud).toHaveLength(2);
      expect(aud.every((a) => a.data.enquiryMoved === true && a.data.enquiryUnassigned === false)).toBe(true);
    });
  });

  it("the database alone refuses the lead's move while its salesperson does not work at the new branch (lead_assignee): the service unassigns first", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const sales = { id: await salesAt(tx, [B1]) };
      await tx.execute(sql`insert into lead (tenant_id, student_id, branch_id, stage, assigned_user_id) values (${A.id}, ${E1.studentId}, ${B1}, 'enquiry', ${sales.id})`);
      await tx.execute(sql`select * from app_transfer_enrolment(${E1.id}::uuid, ${SHARED.id}::uuid, ${B2}::uuid, ${TODAY}::date, ${TODAY}::date, null::integer, null::bigint, null::uuid, 0::bigint, 0::bigint, 0::integer, null::text, ${randomUUID()}::uuid)`);
      await tx.execute(sql`savepoint s`);
      const err = (await refused(() => tx.execute(sql`update lead set branch_id = ${B2}::uuid where student_id = ${E1.studentId}`))) as { cause?: { code?: string; constraint_name?: string } } | null;
      await tx.execute(sql`rollback to savepoint s`);
      expect(err?.cause).toMatchObject({ code: "23514", constraint_name: "lead_assignee" });
    });
  });

  it("a student with another active enrolment at the old branch cannot move until it is transferred or ended", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'payments.overdue_blocks_enrolment', 'false'::jsonb)`); // seeded student is overdue; the #120 block is not tested here
      const other = A.records.enrolments.find((e) => e.branchId === B1 && e.id !== E1.id && e.studentId !== E1.studentId)!;
      await tx.execute(sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, source) values (${A.id}, ${B1}, ${E1.studentId}, ${other.courseId}, ${TODAY}, 'manual')`);
      expect(await transfer(tx, ctx("owner"), body(E1.id, { toBranchId: B2 }))).toMatchObject({ ok: false, error: { code: "transfers.other_active_enrolments" } });
    });
  });
});

describe("the price of the new enrolment", () => {
  it("is the fee unless the owner gives another; a branch manager sending the fee itself is fine, another amount is refused", async () => {
    await inRollback(ctx("branch_manager"), async (tx) => {
      const [fee] = await rows<{ fee_vnd: string }>(tx, sql`select fee_vnd from course_fee where course_id = ${SHARED.id} and branch_id = ${B1}`);
      expect(await transfer(tx, ctx("branch_manager"), body(E1.id, { agreedPriceVnd: Number(fee.fee_vnd) - 1000 }))).toMatchObject({ ok: false, error: { fields: { price: "transfers.price_owner_only" } } });
      expect(await transfer(tx, ctx("branch_manager"), body(E1.id, { agreedPriceVnd: Number(fee.fee_vnd) }))).toMatchObject({ ok: true });
    });
    await inRollback(ctx("owner"), async (tx) => {
      const r = await transfer(tx, ctx("owner"), body(E1.id, { agreedPriceVnd: 2_500_000 }));
      if (!r.ok) throw new Error(JSON.stringify(r.error));
      const [price] = await rows<{ agreed_price_vnd: string; list_price_vnd: string | null }>(tx, sql`select agreed_price_vnd, list_price_vnd from enrolment_price where enrolment_id = ${r.data.toEnrolmentId}`);
      expect(Number(price.agreed_price_vnd)).toBe(2_500_000);
      expect(Number(price.list_price_vnd)).toBeGreaterThan(0);
    });
  });

  it("a course without a fee at the new branch needs the owner's price", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      // Course offered at branch 1 only has no fee at branch 2 and is not offered there: make a fee-less offer.
      const offeredAtB1Only = A.records.courses.find((c) => c.branchIds.length === 1 && c.branchIds[0] === B1 && c.id !== E1.courseId);
      if (!offeredAtB1Only) return;
      await tx.execute(sql`delete from course_fee where course_id = ${offeredAtB1Only.id} and branch_id = ${B1}`);
      expect(await transfer(tx, ctx("owner"), body(E1.id, { courseId: offeredAtB1Only.id }))).toMatchObject({ ok: false, error: { fields: { price: "transfers.price_required" } } });
      expect(await transfer(tx, ctx("owner"), body(E1.id, { courseId: offeredAtB1Only.id, agreedPriceVnd: 2_000_000 }))).toMatchObject({ ok: true });
    });
  });
});

describe("answers and errors", () => {
  it("a balance left on the old enrolment needs the confirmation (defaults row 123)", async () => {
    await inRollback(ctx("branch_manager"), async (tx) => {
      const { request, p } = await proposed(tx, ctx("branch_manager"), E1.id);
      // Carrying one đồng less than proposed (when anything is carried) leaves the old enrolment in credit; releasing one less leaves it owing.
      const lessReleased = { ...(request as object), priceReleasedVnd: Math.max(p.releasedVnd - 1000, 0) };
      if (p.releasedVnd > 0) {
        expect(await transfer(tx, ctx("branch_manager"), lessReleased)).toMatchObject({ ok: false, error: { code: "transfers.confirm_balance" } });
        expect(await transfer(tx, ctx("branch_manager"), { ...lessReleased, confirmedBalance: true })).toMatchObject({ ok: true });
      }
    });
  });

  it("refuses a carried amount above the limit, with the figure, and a release above what is due", async () => {
    await inRollback(ctx("branch_manager"), async (tx) => {
      const [{ limit }] = await rows<{ limit: string }>(tx, sql`select app_transfer_carry_limit(${E1.id}::uuid, ${TODAY}::date) as limit`);
      const r = await transfer(tx, ctx("branch_manager"), body(E1.id, { amountCarriedVnd: Number(limit) + 1 }));
      expect(r).toMatchObject({ ok: false, error: { code: "transfers.carried_exceeds_paid", meta: { paidVnd: Number(limit) } } });
      const b = await money(tx, E1.id);
      const d = await transfer(tx, ctx("branch_manager"), body(E1.id, { priceReleasedVnd: Number(b.due_vnd) + 1 }));
      expect(d).toMatchObject({ ok: false, error: { code: "transfers.release_exceeds_due", meta: { dueVnd: Number(b.due_vnd) } } });
    });
  });

  it("refuses a future date, a start before the transfer date and bad figures as field errors", async () => {
    await inRollback(ctx("branch_manager"), async (tx) => {
      const tomorrow = new Date(Date.parse(`${TODAY}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
      expect(await transfer(tx, ctx("branch_manager"), body(E1.id, { transferOn: tomorrow, startDate: tomorrow }))).toMatchObject({ ok: false, error: { fields: { transferOn: "transfers.date_in_future" } } });
      expect(await transfer(tx, ctx("branch_manager"), body(E1.id, { transferOn: TODAY, startDate: dayBefore(TODAY) }))).toMatchObject({ ok: false, error: { fields: { startDate: "transfers.start_before_transfer" } } });
      expect(await transfer(tx, ctx("branch_manager"), body(E1.id, { amountCarriedVnd: -5 }))).toMatchObject({ ok: false, error: { fields: { carried: "transfers.invalid_amount" } } });
      expect(await transfer(tx, ctx("branch_manager"), body(E1.id, { courseId: "nope" }))).toMatchObject({ ok: false, error: { fields: { courseId: "transfers.course_required" } } });
      expect(await transfer(tx, ctx("branch_manager"), body(E1.id, { reason: "a".repeat(2100) }))).toMatchObject({ ok: false, error: { fields: { reason: "validation.too_long" } } });
    });
  });

  it("the database refuses a date after today in the center's time zone even when the app's clock disagrees (transfer_on_check)", async () => {
    await inRollback(ctx("branch_manager"), async (tx) => {
      // The command compares with its own clock; a clock a day behind lets a future date through to the database.
      const behind = () => new Date(Date.now() - 2 * 86_400_000);
      const tomorrow = new Date(Date.parse(`${TODAY}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
      const r = await transferEnrolmentCommand({ tx, now: behind }, ctx("branch_manager"), body(E1.id, { transferOn: tomorrow, startDate: tomorrow }));
      expect(r).toMatchObject({ ok: false, error: { fields: { transferOn: "transfers.date_in_future" } } });
    });
  });

  it("the same course at the same branch is unchanged; a course not offered at the new branch; an enrolment already transferred", async () => {
    await inRollback(ctx("branch_manager"), async (tx) => {
      expect(await transfer(tx, ctx("branch_manager"), body(E1.id, { courseId: E1.courseId }))).toMatchObject({ ok: false, error: { code: "transfers.unchanged" } });
      const onlyB2 = A.records.courses.find((c) => c.branchIds.length === 1 && c.branchIds[0] === B2)!;
      expect(await transfer(tx, ctx("branch_manager"), body(E1.id, { courseId: onlyB2.id }))).toMatchObject({ ok: false, error: { code: "transfers.course_not_offered" } });
      expect(await transfer(tx, ctx("branch_manager"), body(E1.id, { courseId: randomUUID() }))).toMatchObject({ ok: false, error: { code: "transfers.course_not_offered" } });
      expect(await transfer(tx, ctx("branch_manager"), body(E1.id))).toMatchObject({ ok: true });
      expect(await transfer(tx, ctx("branch_manager"), body(E1.id))).toMatchObject({ ok: false, error: { code: "transfers.not_active" } });
    });
  });

  it("a repeat with the same key returns the first transfer and writes no second audit entry; another transfer under that key is refused", async () => {
    await inRollback(ctx("branch_manager"), async (tx) => {
      const request = body(E1.id);
      const first = await transfer(tx, ctx("branch_manager"), request);
      const again = await transfer(tx, ctx("branch_manager"), request);
      if (!first.ok || !again.ok) throw new Error("transfer failed");
      expect(again.data).toMatchObject({ transferId: first.data.transferId, toEnrolmentId: first.data.toEnrolmentId });
      // The second call finds the old enrolment ended; the database answers the replay before checking that.
      expect(again.data.replayed).toBe(true);
      expect(again.data.wasInClass).toBe(false);
      await as(tx, ctx("owner"));
      expect((await rows<{ n: number }>(tx, sql`select count(*)::int as n from audit_log where action = 'enrolment.transferred' and data->>'fromEnrolmentId' = ${E1.id}`))[0].n).toBe(1);
      await as(tx, ctx("branch_manager"));
      expect(await transfer(tx, ctx("branch_manager"), { ...request, amountCarriedVnd: 1 })).toMatchObject({ ok: false });
    });
  });

  it("a back-dated transfer from a date with attendance already taken is refused with its own message", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const [att] = await rows<{ enrolment_id: string }>(
        tx,
        sql`select ce.enrolment_id from attendance a join class_enrolment ce on ce.id = a.class_enrolment_id join enrolment e on e.id = ce.enrolment_id
             where e.status = 'active' and e.branch_id = ${B1} limit 1`,
      );
      const [e] = await rows<{ course_id: string }>(tx, sql`select course_id from enrolment where id = ${att.enrolment_id}`);
      const other = A.records.courses.find((c) => c.branchIds.includes(B1) && c.id !== e.course_id)!;
      const r = await transfer(tx, ctx("owner"), body(att.enrolment_id, { courseId: other.id, transferOn: "2000-01-02", startDate: "2000-01-02" }));
      expect(r).toMatchObject({ ok: false, error: { code: "transfers.attendance_conflict" } });
    });
  });
});

describe("the student is placed in a class of the new course (AC4)", () => {
  it("tells when the old enrolment had a class place, lists the classes of the new course and places the student with the roster service", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      // An active enrolment with an open class place at branch 1, and a class of another course at that branch.
      const [placed] = await rows<{ enrolment_id: string; course_id: string }>(
        tx,
        sql`select e.id as enrolment_id, e.course_id from enrolment e join class_enrolment ce on ce.enrolment_id = e.id
             where e.status = 'active' and e.branch_id = ${B1} and ce.left_on is null and ce.joined_on <= ${TODAY}::date limit 1`,
      );
      const [target] = await rows<{ id: string; course_id: string; start_date: string }>(
        tx,
        sql`select id, course_id, start_date::text as start_date from class where branch_id = ${B1} and course_id <> ${placed.course_id} and status in ('planned', 'open') limit 1`,
      );
      const { request } = await proposed(tx, ctx("owner"), placed.enrolment_id, { courseId: target.course_id, confirmedBalance: true });
      const done = await transfer(tx, ctx("owner"), request);
      if (!done.ok) throw new Error(JSON.stringify(done.error));
      expect(done.data.wasInClass).toBe(true);
      const list = await listPlacementClasses({ tx }, ctx("owner"), { enrolmentId: done.data.toEnrolmentId });
      expect(list.ok && list.data.classes.map((c) => c.id)).toContain(target.id);
      const joinedOn = done.data.startDate > target.start_date ? done.data.startDate : target.start_date;
      // The seeded class's planned end is a fixed date: open it so the join date is never "too late" as the calendar moves on.
      await tx.execute(sql`update class set planned_end_date = null where id = ${target.id}`);
      const added = await addStudentsToClass({ tx }, ctx("owner"), { classId: target.id, enrolmentIds: [done.data.toEnrolmentId], joinedOn });
      expect(added).toMatchObject({ ok: true, data: { added: 1 } });
      // Another enrolment of the old course is no candidate for the new class (wrong course), and a student without a place gets no prompt.
      const none = await transfer(tx, ctx("owner"), body(done.data.toEnrolmentId, { courseId: placed.course_id }));
      expect(none).toMatchObject({ ok: true, data: { wasInClass: true } });
    });
    await inRollback(ctx("owner"), async (tx) => {
      const [free] = await rows<{ id: string; course_id: string }>(
        tx,
        sql`select e.id, e.course_id from enrolment e where e.status = 'active' and e.branch_id = ${B1} and e.id not in (select enrolment_id from class_enrolment) limit 1`,
      );
      if (!free) return;
      const other = A.records.courses.find((c) => c.branchIds.includes(B1) && c.id !== free.course_id)!;
      const r = await transfer(tx, ctx("owner"), body(free.id, { courseId: other.id }));
      expect(r).toMatchObject({ ok: true, data: { wasInClass: false } });
    });
  });

  it("the placement list is for the owner, branch managers and sales of the branch only; other branches are not found", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const r = await transfer(tx, ctx("owner"), body(E1.id));
      if (!r.ok) throw new Error("transfer failed");
      await as(tx, ctx("branch_manager"));
      expect(await listPlacementClasses({ tx }, ctx("branch_manager"), { enrolmentId: r.data.toEnrolmentId })).toMatchObject({ ok: true });
      await as(tx, ctx("owner", B));
      expect(await listPlacementClasses({ tx }, ctx("owner", B), { enrolmentId: r.data.toEnrolmentId })).toMatchObject({ ok: false, error: { code: "not_found" } });
    });
  });
});
