// enrolment.end_date is written by database functions only (issue #570, migration 0167; defaults row
// 320), as the APP role unless a case says otherwise: the revoked column grant, the end date of an
// ended enrolment corrected through app_enrolment_end_manual with the roster check, and the rollback.
// The status side is in enrolment-status-writes.test.ts. Every case rolls back.
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { buildSeedTenants } from "../../scripts/db/seed-data.mts";
import { endEnrolment } from "./end-enrolment";
import { DOWN_0165, REAPPLY_0165, ROLLBACK_0165, UP_0165 } from "./rollback-0165";
import { DOWN_0167, REAPPLY_0167, ROLLBACK_0167, UP_0167 } from "./rollback-0167";
import { REAPPLY_0169, ROLLBACK_0169 } from "./rollback-0169";

const [A] = buildSeedTenants();
const [B1, B2] = A.branches.map((b) => b.id);
const staff = (role: StaffRole, branchIds: string[]): RequestContext => ({
  tenantId: A.id,
  userId: A.users.find((u) => u.role === role)!.id,
  role,
  branchIds,
});

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function rolledBack<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: { value: T } | undefined;
  await withTenant(
    c,
    async (tx) => {
      out = { value: await fn(tx) };
      throw new Rollback();
    },
    app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out!.value;
}
const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
/** Runs `fn` in a savepoint: null when it passes, else the database error. */
async function attempt(tx: Tx, fn: (sp: Tx) => Promise<unknown>) {
  try {
    await tx.transaction(async (sp) => {
      await fn(sp as unknown as Tx);
    });
    return null;
  } catch (e) {
    const err = ((e as { cause?: unknown }).cause ?? e) as { code?: string; constraint_name?: string; message?: string };
    return { code: err.code, constraint: err.constraint_name, message: err.message };
  }
}
/** An active enrolment at branch 1 with exactly one class place, still open. */
const openPlace = async (tx: Tx) =>
  (
    await rows<{ ce: string; e: string }>(
      tx,
      sql`select ce.id as ce, e.id as e
            from class_enrolment ce join enrolment e on e.tenant_id = ce.tenant_id and e.id = ce.enrolment_id
           where ce.branch_id = ${B1} and e.status = 'active' and ce.left_on is null and ce.tag = 'regular'
             and (select count(*) from class_enrolment o where o.enrolment_id = e.id) = 1
           order by ce.id limit 1`,
    )
  )[0];
const endDate = async (tx: Tx, id: string) =>
  (await rows<{ status: string; days: number | null }>(tx, sql`select status, end_date - current_date as days from enrolment where id = ${id}`))[0];

describe("the app role cannot update enrolment.end_date itself", () => {
  it("is refused for every role that writes enrolments, active or ended", async () => {
    for (const role of ["owner", "branch_manager", "accountant", "sales"] as const) {
      const r = await rolledBack(staff(role, [B1]), async (tx) => {
        const p = await openPlace(tx);
        const move = () => attempt(tx, (sp) => sp.execute(sql`update enrolment set end_date = current_date + 5 where id = ${p.e}`));
        const active = await move();
        await tx.execute(endEnrolment(p.e, "finished"));
        return { active, ended: await move(), together: await attempt(tx, (sp) => sp.execute(sql`update enrolment set version = version + 1, end_date = null where id = ${p.e}`)) };
      });
      for (const [when, f] of Object.entries(r)) {
        expect(f?.code, `${role} ${when}`).toBe("42501");
        expect(f?.message, `${role} ${when}`).toMatch(/permission denied/);
      }
    }
  });

  it("keeps the rest of the grants: other columns, and an end date on insert", async () => {
    const [g] = await rolledBack(staff("owner", [B1, B2]), (tx) =>
      rows<Record<string, boolean>>(
        tx,
        sql`select has_column_privilege('enrolment', 'end_date', 'UPDATE') as upd, has_column_privilege('enrolment', 'end_date', 'INSERT') as ins,
                   has_column_privilege('enrolment', 'end_date', 'SELECT') as sel, has_column_privilege('enrolment', 'start_date', 'UPDATE') as start`,
      ),
    );
    expect(g).toEqual({ upd: false, ins: true, sel: true, start: true });
  });

  it("every database function that sets it sets the status in the same statement, so the roster check fires", async () => {
    const found = await rolledBack(staff("owner", [B1, B2]), (tx) =>
      rows<{ name: string; with_status: boolean }>(
        tx,
        sql`select proname as name,
                   prosrc ~* 'update\\s+(public\\.)?enrolment\\s+(as\\s+)?(\\w+\\s+)?set\\s+status\\s*=[^;]*\\mend_date\\s*=[^;]*\\mwhere\\M' as with_status
              from pg_proc
             where pronamespace = 'public'::regnamespace
               and prosrc ~* 'update\\s+(public\\.)?enrolment\\s+(as\\s+)?(\\w+\\s+)?set\\s[^;]*\\mend_date\\s*=[^;]*\\mwhere\\M' order by 1`,
      ),
    );
    expect(found).toEqual([
      { name: "app_enrolment_end", with_status: true },
      { name: "app_enrolment_end_manual", with_status: true },
    ]);
  });
});

describe("app_enrolment_end_manual still writes it, with the roster check", () => {
  it("ends with an end date, then moves the date of the ended enrolment, but not before the class place's last day", async () => {
    const r = await rolledBack(staff("branch_manager", [B1]), async (tx) => {
      const p = await openPlace(tx);
      // SET CONSTRAINTS outlives a savepoint's rollback: each step starts deferred again.
      const step = (days: number) =>
        attempt(tx, async (sp) => {
          await sp.execute(sql`set constraints enrolment_roster_closed deferred`);
          await sp.execute(endEnrolment(p.e, "finished", sql`current_date + ${days}::int`));
          await sp.execute(sql`set constraints enrolment_roster_closed immediate`);
        });
      const placeOpen = await step(20);
      await tx.execute(sql`update class_enrolment set left_on = current_date + 20 where id = ${p.ce}`);
      const ended = { failure: await step(20), row: await endDate(tx, p.e) };
      const later = { failure: await step(25), row: await endDate(tx, p.e) };
      const tooEarly = { failure: await step(10), row: await endDate(tx, p.e) };
      return { placeOpen, ended, later, tooEarly };
    });
    const refused = { code: "23514", constraint: "enrolment_roster_open" };
    expect(r.placeOpen).toMatchObject(refused);
    expect(r.ended).toEqual({ failure: null, row: { status: "finished", days: 20 } });
    expect(r.later).toEqual({ failure: null, row: { status: "finished", days: 25 } });
    expect(r.tooEarly.failure).toMatchObject(refused);
    expect(r.tooEarly.row).toEqual({ status: "finished", days: 25 });
  });
});

describe("rollback of 0167 (drizzle/down/0167_enrolment_end_date_writes.sql)", () => {
  it("gives the grant back; the up file takes it again", async () => {
    const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    const granted = async (tx: postgres.TransactionSql) => (await tx`select has_column_privilege('iem_app', 'enrolment', 'end_date', 'UPDATE') as g`)[0].g;
    let out: unknown[] = [];
    try {
      await s
        .begin(async (tx) => {
          const before = await granted(tx);
          await tx.unsafe(ROLLBACK_0167);
          const down = await granted(tx);
          await tx.unsafe(REAPPLY_0167);
          out = [before, down, await granted(tx)];
          throw new Rollback();
        })
        .catch((e) => {
          if (!(e instanceof Rollback)) throw e;
        });
    } finally {
      await s.end({ timeout: 5 });
    }
    expect(out).toEqual([false, true, false]);
  });

  it("is chained newest first", () => {
    expect(ROLLBACK_0167).toBe(`${ROLLBACK_0169}\n${DOWN_0167}`);
    expect(REAPPLY_0167).toBe(`${UP_0167}\n${REAPPLY_0169}`);
    expect(ROLLBACK_0165).toBe(`${ROLLBACK_0167}\n${DOWN_0165}`);
    expect(REAPPLY_0165).toBe(`${UP_0165}\n${REAPPLY_0167}`);
  });
});
