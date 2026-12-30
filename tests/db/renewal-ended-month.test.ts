// The month a course ended follows pauses (issue #653, migration 0181; defaults rows 137 and 380): the renewal
// list's `ended=` filter, the overview's renewal outcomes and the owner alert measures all use the end date the
// list shows (app_renewal_end_dates). Rolled-back transactions on the seeded database as the APP role; the owner
// role for the rollback. Generated, fake data.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { readOwnerAlertMeasures } from "@/features/owner-alerts/service";
import { getRenewalOutcomeMonths } from "@/features/renewals/outcomes";
import { listRenewals } from "@/features/renewals/service";
import type { StaffContext } from "@/lib/auth/session";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { DOWN_0180, REAPPLY_0180, ROLLBACK_0180, UP_0180 } from "./rollback-0180";
import { REAPPLY_0181, ROLLBACK_0181 } from "./rollback-0181";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const staff = (role: StaffRole, branchIds = [B1, B2]): StaffContext => ({
  actorType: "user",
  tenantId: A.id,
  userId: A.users.find((u) => u.role === role)!.id,
  role,
  branchIds,
});
const OWNER = staff("owner");
const SYSTEM: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] };
const MONTHS = A.records.courses.find((c) => c.billingUnit === "months")!; // 3 months, branch 2 only
const SESSIONS = A.records.courses.find((c) => c.billingUnit === "sessions" && c.branchIds.length === 2)!;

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
async function inRollback<T>(fn: (tx: Tx) => Promise<T>, via: "app" | "owner" = "app"): Promise<T> {
  let out: T | undefined;
  await withTenant(
    OWNER,
    async (tx) => {
      out = await fn(tx);
      throw new Rollback();
    },
    via === "owner" ? owner.db : app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}
async function asActor<T>(tx: Tx, c: RequestContext, fn: () => Promise<T>): Promise<T> {
  await setRequestContext(tx, c);
  const out = await fn();
  await setRequestContext(tx, OWNER);
  return out;
}

/** The day every renewal here opens. The app role cannot insert renewals: the sync creates them, as in production. */
const DUE_ON = "2026-01-20";
async function sync(tx: Tx) {
  for (const courseId of [MONTHS.id, SESSIONS.id])
    await tx.execute(sql`insert into renewal_rule (tenant_id, branch_id, course_id, days_before_end, sessions_left_threshold)
      values (${A.id}, ${B2}, ${courseId}, 60, ${courseId === MONTHS.id ? null : 10})
      on conflict (tenant_id, course_id, branch_id) do update
        set days_before_end = excluded.days_before_end, sessions_left_threshold = excluded.sessions_left_threshold`);
  await asActor(tx, SYSTEM, () => tx.execute(sql`select * from app_renewal_sync(${DUE_ON}::date)`));
}
/** An open renewal of a new student at branch 2. */
async function renewalOf(tx: Tx, o: { courseId: string; start: string; end?: string; pause?: [string, string] }): Promise<string> {
  const studentId = randomUUID();
  const id = randomUUID();
  await tx.execute(sql`insert into student (id, tenant_id, branch_id, student_code, status, full_name)
    values (${studentId}, ${A.id}, ${B2}, ${"EM-" + studentId.slice(0, 8)}, 'enrolled', 'Học viên mẫu (FAKE)')`);
  await tx.execute(sql`insert into enrolment (id, tenant_id, branch_id, student_id, course_id, start_date, end_date, sessions_purchased, status)
    values (${id}, ${A.id}, ${B2}, ${studentId}, ${o.courseId}, ${o.start}, ${o.end ?? null}, ${o.courseId === MONTHS.id ? null : 10}, 'active')`);
  if (o.pause)
    await tx.execute(sql`insert into pause (tenant_id, branch_id, enrolment_id, starts_on, ends_on, reason)
      values (${A.id}, ${B2}, ${id}, ${o.pause[0]}, ${o.pause[1]}, 'Việc gia đình (mẫu)')`);
  await sync(tx);
  return id;
}
/** 11 Nov 2025 to 10 Feb 2026; the 20 paused days move the end to 2 Mar 2026. The renewal opened in January. */
const PAUSED = { courseId: MONTHS.id, start: "2025-11-11", pause: ["2026-01-01", "2026-01-20"] as [string, string] };
const PLAIN = { ...PAUSED, pause: undefined };

const MONTH_KEYS = ["2026-01", "2026-02", "2026-03"];
const extendOff = (tx: Tx) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'pauses.extend_month_courses', 'false'::jsonb)
                 on conflict (tenant_id, key) do update set value = excluded.value`);
/** For each month: is the enrolment in the filtered list, and the end date shown there. */
async function listed(tx: Tx, id: string, c = OWNER) {
  const out: Record<string, string | null> = {};
  for (const ended of MONTH_KEYS) {
    let after: string | null = null;
    do {
      const page = await listRenewals(tx, c, { branchId: B2, status: "all", ended, courseId: null, dueFrom: null, dueTo: null, after });
      for (const i of page.items) if (i.enrolmentId === id) out[ended] = i.endOn;
      after = page.nextCursor;
    } while (after);
  }
  return out;
}
const openByMonth = async (tx: Tx) => {
  const { cells } = await getRenewalOutcomeMonths(tx, OWNER, { branchIds: [B2], from: MONTH_KEYS[0], to: MONTH_KEYS[2] });
  return MONTH_KEYS.map((m) => cells.find((c) => c.month === m)?.open ?? 0);
};
/** Open renewals the alerts count in each month, asked as of the 15th of the month after it. */
const alertOpenByMonth = (tx: Tx) =>
  asActor(tx, SYSTEM, async () => {
    const out: number[] = [];
    for (const today of ["2026-02-15", "2026-03-15", "2026-04-15"])
      out.push((await readOwnerAlertMeasures(tx, { today, classDaysAhead: 14 })).find((m) => m.branchId === B2)!.renewalsOpenLast!);
    return out;
  });
const added = (after: number[], before: number[]) => after.map((n, i) => n - before[i]);

describe("the month a course ended is the month of the end date the list shows", () => {
  it("a month course: after its pauses; without a pause its own last day, not the day the renewal opened", async () => {
    const r = await inRollback(async (tx) => {
      const paused = await renewalOf(tx, PAUSED);
      const plain = await renewalOf(tx, PLAIN);
      const on = [await listed(tx, paused), await listed(tx, plain)];
      await extendOff(tx);
      return { on, off: await listed(tx, paused) };
    });
    expect(r.on).toEqual([{ "2026-03": "2026-03-02" }, { "2026-02": "2026-02-10" }]);
    expect(r.off).toEqual({ "2026-02": "2026-02-10" });
  });

  it("a session course: its stored end date, else the day the renewal opened", async () => {
    const r = await inRollback(async (tx) => {
      const stored = await renewalOf(tx, { courseId: SESSIONS.id, start: "2025-11-11", end: "2026-02-10", pause: ["2026-01-01", "2026-01-20"] });
      const none = await renewalOf(tx, { courseId: SESSIONS.id, start: "2025-11-11" });
      return [await listed(tx, stored), await listed(tx, none)];
    });
    expect(r).toEqual([{ "2026-02": "2026-02-10" }, { "2026-01": null }]);
  });

  it("sales, who cannot read pauses, get the same month", async () => {
    const r = await inRollback(async (tx) => {
      const id = await renewalOf(tx, PAUSED);
      const sales = staff("sales", [B2]);
      return asActor(tx, sales, () => listed(tx, id, sales));
    });
    expect(r).toEqual({ "2026-03": "2026-03-02" });
  });

  it("the overview's outcomes and the owner alerts count it in that month too", async () => {
    const r = await inRollback(async (tx) => {
      await sync(tx); // the seed's own renewals first
      const before = [await openByMonth(tx), await alertOpenByMonth(tx)];
      await renewalOf(tx, PAUSED);
      const paused = [await openByMonth(tx), await alertOpenByMonth(tx)];
      await renewalOf(tx, PLAIN);
      const both = [await openByMonth(tx), await alertOpenByMonth(tx)];
      return { paused: paused.map((x, i) => added(x, before[i])), plain: both.map((x, i) => added(x, paused[i])) };
    });
    expect(r).toEqual({ paused: [[0, 0, 1], [0, 0, 1]], plain: [[0, 1, 0], [0, 1, 0]] });
  });
});

describe("rollback of 0181", () => {
  it("restores the alerts' earlier month and re-applying brings the new one back; grants stay; the chain", async () => {
    const r = await inRollback(async (tx) => {
      const grants = async () =>
        (await tx.execute(sql`select has_function_privilege('iem_app', p.oid, 'execute') as app, coalesce(p.proacl::text, '') like '%{=X%' as public
                                from pg_proc p where p.proname = 'app_owner_alert_measures'`)) as unknown as { app: boolean; public: boolean }[];
      await sync(tx);
      const base = await alertOpenByMonth(tx);
      await renewalOf(tx, PAUSED);
      const now = added(await alertOpenByMonth(tx), base);
      await tx.execute(sql.raw(`SET CONSTRAINTS ALL IMMEDIATE;\n${ROLLBACK_0181}`));
      const old = await alertOpenByMonth(tx);
      const during = [...(await grants())];
      await tx.execute(sql.raw(REAPPLY_0181));
      return { now, movedTo: old[0] > base[0], back: added(await alertOpenByMonth(tx), base), during, after: [...(await grants())] };
    }, "owner");
    expect(r).toEqual({ now: [0, 0, 1], movedTo: true, back: [0, 0, 1], during: [{ app: true, public: false }], after: [{ app: true, public: false }] });
    expect(ROLLBACK_0180).toBe(`${ROLLBACK_0181}\n${DOWN_0180}`);
    expect(REAPPLY_0180).toBe(`${UP_0180}\n${REAPPLY_0181}`);
  });
});
