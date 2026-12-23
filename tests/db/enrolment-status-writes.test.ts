// enrolment.status is written by database functions only (issue #429, migration 0165; defaults row
// 320), as the APP role unless a case says otherwise: who may end an enrolment by hand through
// app_enrolment_end_manual (as with the UPDATE it replaces), the revoked column grant, the only
// functions that write the status, and the rollback. The roster rule itself (enrolment_roster_closed)
// is in db-rule-hardening.test.ts. Every case rolls back.
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { buildSeedTenants } from "../../scripts/db/seed-data.mts";
import { endEnrolment } from "./end-enrolment";
import { DOWN_0164, REAPPLY_0164, ROLLBACK_0164, UP_0164 } from "./rollback-0164";
import { REAPPLY_0166, ROLLBACK_0166 } from "./rollback-0166";
import { DOWN_0165, REAPPLY_0165, ROLLBACK_0165, UP_0165 } from "./rollback-0165";

const [A, B] = buildSeedTenants();
const [B1, B2] = A.branches.map((b) => b.id);
const target = A.records.enrolments.find((e) => e.branchId === B1)!;

const staff = (role: StaffRole, branchIds: string[], t = A): RequestContext => ({
  tenantId: t.id,
  userId: t.users.find((u) => u.role === role)!.id,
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
const end = async (tx: Tx, ...args: Parameters<typeof endEnrolment>) => (await rows<{ version: number | null }>(tx, endEnrolment(...args)))[0].version;
type Row = { status: string; version: number; end_date: string | null; start_date: string };
const read = async (tx: Tx) => (await rows<Row>(tx, sql`select status, version, end_date::text, start_date::text from enrolment where id = ${target.id}`))[0];
async function failure(c: RequestContext, q: ReturnType<typeof sql>) {
  try {
    await rolledBack(c, (tx) => tx.execute(q));
  } catch (e) {
    const err = ((e as { cause?: unknown }).cause ?? e) as { code?: string; constraint_name?: string };
    return { code: err.code, constraint: err.constraint_name };
  }
  return null;
}

describe("app_enrolment_end_manual", () => {
  it("the owner, a branch manager, an accountant and sales end an enrolment at their branch", async () => {
    for (const role of ["owner", "branch_manager", "accountant", "sales"] as const) {
      const r = await rolledBack(staff(role, [B1]), async (tx) => {
        const before = await read(tx);
        return { before, version: await end(tx, target.id, "cancelled"), after: await read(tx) };
      });
      expect(r.version, role).toBe(r.before.version + 1);
      expect(r.after, role).toEqual({ ...r.before, status: "cancelled", version: r.before.version + 1 });
    }
  });

  it("HR, teachers, another branch, another center, a background job and a signed-out caller change nothing", async () => {
    const callers: Record<string, RequestContext> = {
      hr: staff("hr", [B1]),
      teacher: staff("teacher", [B1]),
      otherBranch: staff("branch_manager", [B2]),
      otherCenter: staff("owner", B.branches.map((b) => b.id), B),
      system: { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] },
      anonymous: { actorType: "anonymous", tenantId: A.id, userId: null, role: null, branchIds: [] },
    };
    for (const [who, c] of Object.entries(callers)) {
      expect(await rolledBack(c, (tx) => end(tx, target.id, "finished")), who).toBeNull();
    }
  });

  it("sets the end date when given, checks the version when given, and corrects finished to cancelled", async () => {
    const r = await rolledBack(staff("branch_manager", [B1]), async (tx) => {
      const before = await read(tx);
      const call = (status: string, version: number) =>
        rows<{ v: number | null }>(tx, sql`select app_enrolment_end_manual(${target.id}::uuid, ${status}, ${before.start_date}::date, ${version}) as v`);
      const [stale] = await call("finished", before.version + 5);
      const untouched = await read(tx);
      const [ok] = await call("finished", before.version);
      const finished = await read(tx);
      await end(tx, target.id, "cancelled");
      return { before, stale: stale.v, untouched, ok: ok.v, finished, corrected: await read(tx) };
    });
    expect(r.stale).toBeNull();
    expect(r.untouched).toEqual(r.before);
    expect(r.ok).toBe(r.before.version + 1);
    expect(r.finished).toMatchObject({ status: "finished", end_date: r.before.start_date });
    expect(r.corrected).toMatchObject({ status: "cancelled", end_date: r.before.start_date });
  });

  it("refuses any other status, and an end date before the start", async () => {
    const owner = staff("owner", [B1, B2]);
    for (const status of ["active", "paused", null]) {
      expect(await failure(owner, sql`select app_enrolment_end_manual(${target.id}::uuid, ${status}::text)`)).toEqual({ code: "22023", constraint: "enrolment_end_status" });
    }
    expect(await failure(owner, endEnrolment(target.id, "finished", "2000-01-01"))).toEqual({ code: "23514", constraint: "enrolment_end_date_check" });
  });
});

describe("nothing else writes the status", () => {
  it("the app role cannot update it, keeps its other columns, and cannot call app_enrolment_end", async () => {
    const owner = staff("owner", [B1, B2]);
    expect((await failure(owner, sql`update enrolment set status = 'finished' where id = ${target.id}`))?.code).toBe("42501");
    expect((await failure(owner, sql`select app_enrolment_end(${target.id}::uuid, current_date)`))?.code).toBe("42501");
    const [g] = await rolledBack(owner, (tx) =>
      rows<{ cols: string }>(
        tx,
        sql`select string_agg(attname, ',' order by attname) as cols from pg_attribute
             where attrelid = 'enrolment'::regclass and attnum > 0 and not attisdropped
               and has_column_privilege(current_user, attrelid, attnum, 'UPDATE')`,
      ),
    );
    expect(g.cols).toBe("end_date,start_date,updated_at,version");
  });

  it("only app_enrolment_end and app_enrolment_end_manual set it among the database functions", async () => {
    const found = await rolledBack(staff("owner", [B1, B2]), (tx) =>
      rows<{ name: string }>(
        tx,
        sql`select proname as name from pg_proc
             where pronamespace = 'public'::regnamespace
               and prosrc ~* 'update\\s+(public\\.)?enrolment\\s+(as\\s+)?(\\w+\\s+)?set\\s[^;]*\\mstatus\\s*=[^;]*\\mwhere\\M' order by 1`,
      ),
    );
    expect(found.map((f) => f.name)).toEqual(["app_enrolment_end", "app_enrolment_end_manual"]);
  });
});

describe("rollback of 0165 (drizzle/down/0165_enrolment_status_writes.sql)", () => {
  it("gives the grant back and drops the function; the up file restores both", async () => {
    const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    const state = async (tx: postgres.TransactionSql) =>
      (
        await tx`select has_column_privilege('iem_app', 'enrolment', 'status', 'UPDATE') as grant,
                        exists (select 1 from pg_proc where proname = 'app_enrolment_end_manual') as fn`
      )[0];
    let out: unknown[] = [];
    try {
      await s
        .begin(async (tx) => {
          const before = await state(tx);
          await tx.unsafe(ROLLBACK_0165);
          const down = await state(tx);
          await tx.unsafe(REAPPLY_0165);
          out = [before, down, await state(tx)];
          throw new Rollback();
        })
        .catch((e) => {
          if (!(e instanceof Rollback)) throw e;
        });
    } finally {
      await s.end({ timeout: 5 });
    }
    expect(out).toEqual([{ grant: false, fn: true }, { grant: true, fn: false }, { grant: false, fn: true }]);
  });

  it("is chained newest first", () => {
    expect(ROLLBACK_0165).toBe(`${ROLLBACK_0166}\n${DOWN_0165}`);
    expect(REAPPLY_0165).toBe(`${UP_0165}\n${REAPPLY_0166}`);
    expect(ROLLBACK_0164).toBe(`${ROLLBACK_0165}\n${DOWN_0164}`);
    expect(REAPPLY_0164).toBe(`${UP_0164}\n${REAPPLY_0165}`);
  });
});
