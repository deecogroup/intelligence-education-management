// Payment schedule screen service (issue #83): getEnrolmentSchedule and savePaymentSchedule
// against the seeded database as the APP role. Every test runs in a transaction that is rolled
// back. The database rules themselves are tested in payment-schedule.test.ts; here: the order of
// checks (403 before lookup, 404 for other branches), the error codes and figures the screen
// shows, the settings, and the audit entry.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { getEnrolmentSchedule, listEnrolmentSchedules, savePaymentSchedule } from "@/features/payment-schedules/service";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, t = A): PermissionContext & { branchIds: string[] } => ({
  tenantId: t.id,
  userId: user(role, t).id,
  role,
  branchIds: role === "owner" ? t.branches.map((b) => b.id) : user(role, t).branchIds,
});

const PAY1 = A.records.payments.find((p) => p.branchId === B1)!;
const PAY1_ENROLMENT = A.records.enrolments.find((e) => e.id === PAY1.enrolmentId)!;
const PRICE1 = PAY1_ENROLMENT.agreedPriceVnd;
const PAY2 = A.records.payments.find((p) => p.branchId !== B1)!;
const PAY2_ENROLMENT = A.records.enrolments.find((e) => e.id === PAY2.enrolmentId)!;
/** A manual branch-1 enrolment with a price and no schedule or payments. */
const FREE = A.records.enrolments.find(
  (e) => e.branchId === B1 && e.source === "manual" && e.agreedPriceVnd >= 100_000 && !A.records.payments.some((p) => p.enrolmentId === e.id),
)!;
const MISSING = "00000000-0000-4000-8000-0000000000ff";

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: PermissionContext & { branchIds: string[] }, fn: (tx: Tx) => Promise<T>): Promise<T> {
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

/** Tenant settings are written by the owner only; set them in the owner's context first. */
async function setSetting(tx: Tx, key: string, value: unknown) {
  await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                       on conflict (tenant_id, key) do update set value = excluded.value`);
}
/** Switches the transaction's actor (as the DB tests do), after the owner wrote a setting. */
const actAs = (tx: Tx, role: StaffRole) => setRequestContext(tx, ctx(role));

const save = (tx: Tx, c: PermissionContext, raw: unknown) => savePaymentSchedule({ tx }, c, raw);
const freeStamp = async (tx: Tx, c: PermissionContext) => (await getEnrolmentSchedule(tx, c, FREE.studentId, FREE.id))!.schedule.stamp;

describe("getEnrolmentSchedule (AC1, AC5, AC6)", () => {
  it("shows the owner the instalments with what was paid, the maximum and the edit right", async () => {
    const v = await inRollback(ctx("owner"), (tx) => getEnrolmentSchedule(tx, ctx("owner"), PAY1_ENROLMENT.studentId, PAY1.enrolmentId));
    expect(v).not.toBeNull();
    expect(v!.enrolment).toMatchObject({ id: PAY1.enrolmentId, branchId: B1, studentId: PAY1_ENROLMENT.studentId });
    expect(v!.schedule.match).toBe("matches");
    expect(v!.schedule.instalments.map((i) => [i.amountVnd, i.paid])).toEqual([
      [PAY1.instalments[0].amountVnd, "paid"],
      [PAY1.instalments[1].amountVnd, "unpaid"],
    ]);
    expect(v!.maxInstalments).toBe(6);
    expect(v!.canEdit).toBe(true);
  });

  it("says `none` for an enrolment without a schedule (the screen proposes one instalment)", async () => {
    const v = await inRollback(ctx("branch_manager"), (tx) => getEnrolmentSchedule(tx, ctx("branch_manager"), FREE.studentId, FREE.id));
    expect(v!.schedule).toMatchObject({ match: "none", instalmentCount: 0, agreedPriceVnd: FREE.agreedPriceVnd });
    expect(v!.enrolment.startDate).toBe(FREE.startDate);
  });

  it.each(["teacher", "hr"] as const)("refuses %s before looking anything up (403)", async (role) => {
    await expect(inRollback(ctx(role), (tx) => getEnrolmentSchedule(tx, ctx(role), FREE.studentId, MISSING))).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("is null for another branch, another student or another center (404)", async () => {
    // Sales of center A work at branch 2 only.
    expect(await inRollback(ctx("sales"), (tx) => getEnrolmentSchedule(tx, ctx("sales"), FREE.studentId, FREE.id))).toBeNull();
    expect(await inRollback(ctx("owner"), (tx) => getEnrolmentSchedule(tx, ctx("owner"), PAY2_ENROLMENT.studentId, PAY1.enrolmentId))).toBeNull();
    const ownerB = ctx("owner", B);
    expect(await inRollback(ownerB, (tx) => getEnrolmentSchedule(tx, ownerB, FREE.studentId, FREE.id))).toBeNull();
  });

  it("follows payments.schedule_roles for the edit right and payments.max_instalments for the maximum", async () => {
    const v = await inRollback(ctx("owner"), async (tx) => {
      await setSetting(tx, "payments.schedule_roles", ["owner", "branch_manager"]);
      await setSetting(tx, "payments.max_instalments", 3);
      await actAs(tx, "sales");
      return getEnrolmentSchedule(tx, ctx("sales"), PAY2_ENROLMENT.studentId, PAY2.enrolmentId);
    });
    expect(v).toMatchObject({ canEdit: false, maxInstalments: 3 });
  });

  it("lists the schedules of the enrolments the user may see (profile)", async () => {
    const m = await inRollback(ctx("branch_manager"), (tx) => listEnrolmentSchedules(tx, ctx("branch_manager"), [{ id: PAY1.enrolmentId }, { id: PAY2.enrolmentId }, { id: FREE.id }]));
    expect([...m.keys()].sort()).toEqual([PAY1.enrolmentId, FREE.id].sort());
  });

  it("lists no schedule for teacher or HR (AC6: tuition is restricted)", async () => {
    for (const role of ["teacher", "hr"] as const) {
      const m = await inRollback(ctx(role), (tx) => listEnrolmentSchedules(tx, ctx(role), [{ id: PAY1.enrolmentId }, { id: PAY2.enrolmentId }, { id: FREE.id }]));
      expect(m.size, role).toBe(0);
    }
  });
});

describe("savePaymentSchedule (AC2-AC6)", () => {
  it("saves a split schedule in due date order and writes payment_schedule.changed", async () => {
    const half = Math.floor(FREE.agreedPriceVnd / 2);
    const r = await inRollback(ctx("branch_manager"), async (tx) => {
      const c = ctx("branch_manager");
      const stamp = await freeStamp(tx, c);
      const saved = await save(tx, c, {
        enrolmentId: FREE.id,
        stamp,
        instalments: [
          { id: null, dueDate: "2027-03-01", amountVnd: FREE.agreedPriceVnd - half },
          { id: null, dueDate: "2027-02-01", amountVnd: half },
        ],
      });
      const after = await getEnrolmentSchedule(tx, c, FREE.studentId, FREE.id);
      const audit = (await tx.execute(
        sql`select data, branch_id from audit_log where action = 'payment_schedule.changed' and entity_id = ${FREE.id}`,
      )) as unknown as { data: Record<string, unknown>; branch_id: string }[];
      return { saved, after, audit };
    });
    expect(r.saved).toMatchObject({ ok: true, data: { changed: true } });
    expect(r.after!.schedule.match).toBe("matches");
    expect(r.after!.schedule.instalments.map((i) => [i.dueDate, i.amountVnd])).toEqual([
      ["2027-02-01", half],
      ["2027-03-01", FREE.agreedPriceVnd - half],
    ]);
    expect(r.audit).toEqual([{ branch_id: B1, data: { instalmentCount: 2, added: 2, changed: 0, removed: 0, totalVnd: FREE.agreedPriceVnd } }]);
  });

  it("AC2: refuses amounts that do not add up, with the figures for the difference", async () => {
    const r = await inRollback(ctx("owner"), async (tx) =>
      save(tx, ctx("owner"), { enrolmentId: FREE.id, stamp: await freeStamp(tx, ctx("owner")), instalments: [{ id: null, dueDate: "2027-02-01", amountVnd: FREE.agreedPriceVnd - 1000 }] }),
    );
    expect(r).toEqual({
      ok: false,
      error: { code: "payment_schedule.sum_mismatch", meta: { agreedVnd: FREE.agreedPriceVnd, totalVnd: FREE.agreedPriceVnd - 1000, differenceVnd: 1000, direction: "short" } },
    });
  });

  it("a stale stamp is conflict.stale (reload)", async () => {
    const r = await inRollback(ctx("owner"), (tx) =>
      save(tx, ctx("owner"), { enrolmentId: FREE.id, stamp: "0".repeat(32), instalments: [{ id: null, dueDate: "2027-02-01", amountVnd: FREE.agreedPriceVnd }] }),
    );
    expect(r).toEqual({ ok: false, error: { code: "conflict.stale" } });
  });

  it("refuses more instalments than the setting allows, naming the maximum", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await setSetting(tx, "payments.max_instalments", 2);
      const items = [1, 2, 3].map((n) => ({ id: null, dueDate: `2027-0${n}-01`, amountVnd: n === 3 ? FREE.agreedPriceVnd - 2000 : 1000 }));
      return save(tx, ctx("owner"), { enrolmentId: FREE.id, stamp: await freeStamp(tx, ctx("owner")), instalments: items });
    });
    expect(r).toEqual({ ok: false, error: { code: "payment_schedule.too_many", meta: { max: 2 } } });
  });

  it("AC3: an instalment with payments can be neither removed nor lowered below what was paid", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const c = ctx("owner");
      const v = (await getEnrolmentSchedule(tx, c, PAY1_ENROLMENT.studentId, PAY1.enrolmentId))!;
      const [first, second] = v.schedule.instalments;
      const removed = await save(tx, c, { enrolmentId: PAY1.enrolmentId, stamp: v.schedule.stamp, instalments: [{ id: second.id, dueDate: second.dueDate, amountVnd: PRICE1 }] });
      const lowered = await save(tx, c, {
        enrolmentId: PAY1.enrolmentId,
        stamp: v.schedule.stamp,
        instalments: [
          { id: first.id, dueDate: first.dueDate, amountVnd: first.paidVnd - 1 },
          { id: second.id, dueDate: second.dueDate, amountVnd: second.amountVnd + 1 },
        ],
      });
      return { removed, lowered, paid: first.paidVnd };
    });
    expect(r.removed).toEqual({ ok: false, error: { code: "payment_schedule.paid_removed" } });
    expect(r.lowered).toEqual({ ok: false, error: { code: "payment_schedule.below_paid_amount", meta: { paidVnd: r.paid } } });
  });

  it("an unchanged schedule saves nothing and writes no audit entry", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const c = ctx("owner");
      const v = (await getEnrolmentSchedule(tx, c, PAY1_ENROLMENT.studentId, PAY1.enrolmentId))!;
      const saved = await save(tx, c, {
        enrolmentId: PAY1.enrolmentId,
        stamp: v.schedule.stamp,
        instalments: v.schedule.instalments.map((i) => ({ id: i.id, dueDate: i.dueDate, amountVnd: i.amountVnd })),
      });
      const [{ n }] = (await tx.execute(
        sql`select count(*)::int as n from audit_log where action = 'payment_schedule.changed' and entity_id = ${PAY1.enrolmentId}`,
      )) as unknown as { n: number }[];
      return { saved, n };
    });
    expect(r.saved).toMatchObject({ ok: true, data: { changed: false } });
    expect(r.n).toBe(0);
  });

  it("AC4: after a price change the schedule is `mismatch` until saved again", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const c = ctx("owner");
      await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                           values (${A.id}, ${B1}, ${PAY1.enrolmentId}, 2, null, ${PRICE1 - 10_000})`);
      const v = (await getEnrolmentSchedule(tx, c, PAY1_ENROLMENT.studentId, PAY1.enrolmentId))!;
      const [first, second] = v.schedule.instalments;
      const saved = await save(tx, c, {
        enrolmentId: PAY1.enrolmentId,
        stamp: v.schedule.stamp,
        instalments: [
          { id: first.id, dueDate: first.dueDate, amountVnd: first.amountVnd },
          { id: second.id, dueDate: second.dueDate, amountVnd: second.amountVnd - 10_000 },
        ],
      });
      const after = (await getEnrolmentSchedule(tx, c, PAY1_ENROLMENT.studentId, PAY1.enrolmentId))!;
      return { before: v.schedule.match, saved, after: after.schedule.match };
    });
    expect(r).toMatchObject({ before: "mismatch", saved: { ok: true }, after: "matches" });
  });

  it.each(["teacher", "hr"] as const)("refuses %s before any lookup (403)", async (role) => {
    await expect(
      inRollback(ctx(role), (tx) => save(tx, ctx(role), { enrolmentId: MISSING, stamp: "x", instalments: [{ id: null, dueDate: "2027-01-01", amountVnd: 1 }] })),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("is not_found for another branch's enrolment and for another center's", async () => {
    const body = { enrolmentId: FREE.id, stamp: "x", instalments: [{ id: null, dueDate: "2027-01-01", amountVnd: FREE.agreedPriceVnd }] };
    expect(await inRollback(ctx("sales"), (tx) => save(tx, ctx("sales"), body))).toEqual({ ok: false, error: { code: "not_found" } });
    expect(await inRollback(ctx("owner", B), (tx) => save(tx, ctx("owner", B), body))).toEqual({ ok: false, error: { code: "not_found" } });
  });

  it("refuses a role taken out of payments.schedule_roles (403)", async () => {
    await expect(
      inRollback(ctx("owner"), async (tx) => {
        await setSetting(tx, "payments.schedule_roles", ["owner"]);
        await actAs(tx, "sales");
        const c = ctx("sales");
        const v = (await getEnrolmentSchedule(tx, c, PAY2_ENROLMENT.studentId, PAY2.enrolmentId))!;
        return save(tx, c, { enrolmentId: PAY2.enrolmentId, stamp: v.schedule.stamp, instalments: v.schedule.instalments.map((i) => ({ id: i.id, dueDate: i.dueDate, amountVnd: i.amountVnd })) });
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it("answers validation codes for malformed input without touching the database", async () => {
    const r = await inRollback(ctx("owner"), (tx) => save(tx, ctx("owner"), { enrolmentId: FREE.id, stamp: "x", instalments: [] }));
    expect(r).toEqual({ ok: false, error: { code: "payment_schedule.empty" } });
    const r2 = await inRollback(ctx("owner"), (tx) => save(tx, ctx("owner"), { enrolmentId: FREE.id, stamp: "x", instalments: [{ id: null, dueDate: "2027-01-01", amountVnd: 1.5 }] }));
    expect(r2).toEqual({ ok: false, error: { code: "payment_schedule.invalid_amount" } });
  });
});
