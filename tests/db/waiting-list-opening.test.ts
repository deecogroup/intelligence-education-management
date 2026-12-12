// Waiting list for a planned class and the minimum-to-open alert (issue #145, migration 0122;
// defaults rows 24, 213, 275-280): the schema the #145 service writes through.
// - The offer of enrolment (AC3): waiting_list_entry.offered_at / offered_by, stamped by
//   waiting_list_entry_guard; only on a waiting entry; offered_by never written by the app.
// - Status moves only from waiting (placed and withdrawn are final).
// - waiting_list_entry_minimum_notify (AC2): reaching a planned class's minimum notifies the
//   branch managers and sales of the class's branch (owners when the branch has no manager),
//   never the adder; once per crossing, also for a batch and for two concurrent adds.
// - The rollback (owner role). Runs as the APP role otherwise. The service rules (planned class,
//   same branch, opening) are TypeScript and are tested with the #145 service (builder).
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import type { UserContext } from "@/db/context";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { REAPPLY_0120, ROLLBACK_0120 } from "./rollback-0120";
import { REAPPLY_0121, ROLLBACK_0121 } from "./rollback-0121";
import { ACTIONS_0122, CLEAR_0122, DOWN_0122, REAPPLY_0122, ROLLBACK_0122, UP_0122 } from "./rollback-0122";
import { REAPPLY_0124, ROLLBACK_0124 } from "./rollback-0124";
import { DOWN_0133, UP_0133 } from "./rollback-0133";
import { DOWN_0132, UP_0132 } from "./rollback-0132";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const [starters] = A.records.courses; // offered at both branches
const [T1] = A.records.schedule.teachers; // teaches at both branches

function ctx(role: StaffRole): UserContext {
  const u = A.users.find((x) => x.role === role)!;
  return { tenantId: A.id, userId: u.id, role, branchIds: role === "owner" ? A.branches.map((b) => b.id) : u.branchIds };
}
const user = (role: StaffRole) => A.users.find((x) => x.role === role)!.id;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function rolledBack<T>(first: UserContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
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
const rows = async <T,>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
type PgErr = { code?: string; constraint?: string };
async function failure(tx: Tx, q: ReturnType<typeof sql>): Promise<PgErr> {
  try {
    await tx.transaction((sp) => sp.execute(q));
  } catch (e) {
    const err = e as { cause?: { code?: string; constraint_name?: string }; code?: string; constraint_name?: string };
    const c = err.cause ?? err;
    return { code: c.code, constraint: c.constraint_name };
  }
  throw new Error("expected the statement to fail");
}

let seq = 0;
const tag = () => `KT145-${Date.now().toString(36)}-${++seq}`;
/** A class at `branch` (planned unless said otherwise), with no sessions. */
async function newClass(tx: Tx, branch: string, opts: { min?: number | null; status?: "planned" | "open" } = {}): Promise<string> {
  const [c] = await rows<{ id: string }>(
    tx,
    sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, start_date, max_students, min_students, status)
        values (${A.id}, ${branch}, ${starters.id}, ${tag()}, 'Lớp Kiểm Thử Danh Sách Chờ (Mẫu)', ${T1.id}, '2027-01-04', 12,
                ${opts.min === undefined ? 3 : opts.min}, ${opts.status ?? "planned"}) returning id`,
  );
  return c.id;
}
/** `n` new leads at `branch`. */
async function newLeads(tx: Tx, branch: string, n: number): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const [s] = await rows<{ id: string }>(
      tx,
      sql`insert into student (tenant_id, branch_id, student_code, full_name, status)
          values (${A.id}, ${branch}, ${tag()}, ${`Học Viên Chờ Lớp ${seq} (Mẫu)`}, 'lead') returning id`,
    );
    ids.push(s.id);
  }
  return ids;
}
const addAll = (branch: string, classId: string, students: string[]) =>
  sql`insert into waiting_list_entry (tenant_id, branch_id, class_id, student_id)
      select ${A.id}::uuid, ${branch}::uuid, ${classId}::uuid, s from unnest(${`{${students.join(",")}}`}::uuid[]) s returning id::text`;
/** Notifications about `classId` each user reads (recipient-only policy), by role. */
async function alertsBy(tx: Tx, classId: string, roles: StaffRole[]): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const role of roles) {
    await setRequestContext(tx, ctx(role));
    const [r] = await rows<{ n: number }>(
      tx,
      sql`select count(*)::int as n from notification where entity_type = 'class' and entity_id = ${classId} and kind = 'waiting_list.minimum_reached'`,
    );
    out[role] = r.n;
  }
  return out;
}
const ALL: StaffRole[] = ["owner", "branch_manager", "accountant", "hr", "sales", "teacher"];

describe("offer of enrolment (AC3)", () => {
  it("is stamped by the database, kept when set again, cleared with NULL; only on a waiting entry", async () => {
    const out = await rolledBack(ctx("owner"), async (tx) => {
      const cls = await newClass(tx, B2);
      const [s1, s2] = await newLeads(tx, B2, 2);
      const [[e1], [e2]] = [await rows<{ id: string }>(tx, addAll(B2, cls, [s1])), await rows<{ id: string }>(tx, addAll(B2, cls, [s2]))];
      await setRequestContext(tx, ctx("sales"));
      const fresh = await rows<{ by: string | null; none: boolean; v: number }>(
        tx,
        sql`select offered_by::text as by, offered_at is null as none, version as v from waiting_list_entry where id = ${e1.id}`,
      );
      const [offered] = await rows<{ by: string; recent: boolean }>(
        tx,
        sql`update waiting_list_entry set offered_at = '2000-01-01' where id = ${e1.id}
            returning offered_by::text as by, offered_at > now() - interval '1 minute' as recent`,
      );
      const [first] = await rows<{ at: string }>(tx, sql`select offered_at::text as at from waiting_list_entry where id = ${e1.id}`);
      await setRequestContext(tx, ctx("owner"));
      const [again] = await rows<{ by: string; at: string }>(
        tx,
        sql`update waiting_list_entry set offered_at = now() + interval '1 day' where id = ${e1.id} returning offered_by::text as by, offered_at::text as at`,
      );
      const byDirect = await failure(tx, sql`update waiting_list_entry set offered_by = ${user("owner")} where id = ${e1.id}`);
      const [cleared] = await rows<{ at: string | null; by: string | null }>(
        tx,
        sql`update waiting_list_entry set offered_at = null where id = ${e1.id} returning offered_at::text as at, offered_by::text as by`,
      );
      await tx.execute(sql`update waiting_list_entry set offered_at = now() where id = ${e1.id}`);
      // Withdrawing an offered entry keeps the stamp (history); the offer then never changes.
      const [withdrawn] = await rows<{ status: string; kept: boolean }>(
        tx,
        sql`update waiting_list_entry set status = 'withdrawn' where id = ${e1.id} returning status, offered_at is not null as kept`,
      );
      const clearWithdrawn = await failure(tx, sql`update waiting_list_entry set offered_at = null where id = ${e1.id}`);
      const offerAndPlace = await failure(tx, sql`update waiting_list_entry set offered_at = now(), status = 'placed' where id = ${e2.id}`);
      return { fresh, offered, first, again, byDirect, cleared, withdrawn, clearWithdrawn, offerAndPlace };
    });
    expect(out.fresh).toEqual([{ by: null, none: true, v: 1 }]);
    expect(out.offered).toEqual({ by: user("sales"), recent: true });
    expect(out.again).toEqual({ by: user("sales"), at: out.first.at });
    expect(out.byDirect).toMatchObject({ code: "42501" }); // no UPDATE grant on offered_by
    expect(out.cleared).toEqual({ at: null, by: null });
    expect(out.withdrawn).toEqual({ status: "withdrawn", kept: true });
    expect(out.clearWithdrawn).toMatchObject({ code: "23514", constraint: "waiting_list_entry_offer_not_waiting" });
    expect(out.offerAndPlace).toMatchObject({ code: "23514", constraint: "waiting_list_entry_offer_not_waiting" });
  });

  it("an insert never carries an offer", async () => {
    const out = await rolledBack(ctx("branch_manager"), async (tx) => {
      const cls = await newClass(tx, B1);
      const [s] = await newLeads(tx, B1, 1);
      const [e] = await rows<{ at: string | null; by: string | null }>(
        tx,
        sql`insert into waiting_list_entry (tenant_id, branch_id, class_id, student_id, offered_at, offered_by)
            values (${A.id}, ${B1}, ${cls}, ${s}, now(), ${user("owner")}) returning offered_at::text as at, offered_by::text as by`,
      );
      return { e };
    });
    // The app has no INSERT restriction by column; the guard clears both.
    expect(out.e).toEqual({ at: null, by: null });
  });
});

describe("status moves only from waiting", () => {
  it("placed and withdrawn are final; the student can be added again as a new entry", async () => {
    const out = await rolledBack(ctx("branch_manager"), async (tx) => {
      const cls = await newClass(tx, B1);
      const [s1, s2] = await newLeads(tx, B1, 2);
      const [[e1], [e2]] = [await rows<{ id: string }>(tx, addAll(B1, cls, [s1])), await rows<{ id: string }>(tx, addAll(B1, cls, [s2]))];
      await tx.execute(sql`update waiting_list_entry set status = 'placed' where id = ${e1.id}`);
      await tx.execute(sql`update waiting_list_entry set status = 'withdrawn' where id = ${e2.id}`);
      const placedBack = await failure(tx, sql`update waiting_list_entry set status = 'waiting' where id = ${e1.id}`);
      const placedToWithdrawn = await failure(tx, sql`update waiting_list_entry set status = 'withdrawn' where id = ${e1.id}`);
      const withdrawnBack = await failure(tx, sql`update waiting_list_entry set status = 'waiting' where id = ${e2.id}`);
      const noteOnPlaced = await rows(tx, sql`update waiting_list_entry set note = 'Ghi chú (mẫu)' where id = ${e1.id} returning 1`);
      const again = await rows<{ id: string }>(tx, addAll(B1, cls, [s2]));
      return { placedBack, placedToWithdrawn, withdrawnBack, noteOnPlaced: noteOnPlaced.length, again: again.length };
    });
    expect(out.placedBack).toMatchObject({ code: "23514", constraint: "waiting_list_entry_status_change" });
    expect(out.placedToWithdrawn).toMatchObject({ code: "23514", constraint: "waiting_list_entry_status_change" });
    expect(out.withdrawnBack).toMatchObject({ code: "23514", constraint: "waiting_list_entry_status_change" });
    expect(out.noteOnPlaced).toBe(1);
    expect(out.again).toBe(1);
  });
});

describe("minimum to open reached (AC2)", () => {
  it("branch 1: the branch manager is told once when the owner's add reaches the minimum; nobody else", async () => {
    const out = await rolledBack(ctx("owner"), async (tx) => {
      const cls = await newClass(tx, B1, { min: 3 });
      const [s1, s2, s3, s4] = await newLeads(tx, B1, 4);
      await tx.execute(addAll(B1, cls, [s1, s2]));
      const under = await alertsBy(tx, cls, ALL);
      await setRequestContext(tx, ctx("owner"));
      await tx.execute(addAll(B1, cls, [s3]));
      const reached = await alertsBy(tx, cls, ALL);
      await setRequestContext(tx, ctx("owner"));
      await tx.execute(addAll(B1, cls, [s4]));
      const over = await alertsBy(tx, cls, ALL);
      return { under, reached, over };
    });
    const none = { owner: 0, branch_manager: 0, accountant: 0, hr: 0, sales: 0, teacher: 0 };
    expect(out.under).toEqual(none);
    expect(out.reached).toEqual({ ...none, branch_manager: 1 }); // sales of the seed work at branch 2 only
    expect(out.over).toEqual(out.reached);
  });

  it("branch 2 (no branch manager): sales' batch past the minimum tells the owner once, not the adding sales", async () => {
    const out = await rolledBack(ctx("owner"), async (tx) => {
      const cls = await newClass(tx, B2, { min: 2 });
      const students = await newLeads(tx, B2, 4);
      await setRequestContext(tx, ctx("sales"));
      await tx.execute(addAll(B2, cls, [students[0]]));
      const before = await alertsBy(tx, cls, ALL);
      await setRequestContext(tx, ctx("sales"));
      await tx.execute(addAll(B2, cls, students.slice(1))); // 1 -> 4 in one statement
      const after = await alertsBy(tx, cls, ALL);
      return { before, after };
    });
    const none = { owner: 0, branch_manager: 0, accountant: 0, hr: 0, sales: 0, teacher: 0 };
    expect(out.before).toEqual(none);
    expect(out.after).toEqual({ ...none, owner: 1 });
  });

  it("the owner's add at branch 2 tells sales; no alert for an open class, a class without a minimum, or after a drop and re-add below it", async () => {
    const out = await rolledBack(ctx("owner"), async (tx) => {
      const planned = await newClass(tx, B2, { min: 1 });
      const open = await newClass(tx, B2, { min: 1, status: "open" });
      const noMin = await newClass(tx, B2, { min: null });
      const [s1, s2, s3, s4] = await newLeads(tx, B2, 4);
      await tx.execute(addAll(B2, planned, [s1]));
      await tx.execute(addAll(B2, open, [s2]));
      await tx.execute(addAll(B2, noMin, [s3]));
      const res = {
        planned: await alertsBy(tx, planned, ["owner", "sales"]),
        open: await alertsBy(tx, open, ["owner", "sales"]),
        noMin: await alertsBy(tx, noMin, ["owner", "sales"]),
      };
      // Below the minimum again (withdrawn), then reached again: a second alert (a new crossing).
      await setRequestContext(tx, ctx("owner"));
      await tx.execute(sql`update waiting_list_entry set status = 'withdrawn' where class_id = ${planned}`);
      await tx.execute(addAll(B2, planned, [s4]));
      return { ...res, again: await alertsBy(tx, planned, ["owner", "sales"]) };
    });
    expect(out.planned).toEqual({ owner: 0, sales: 1 });
    expect(out.open).toEqual({ owner: 0, sales: 0 });
    expect(out.noMin).toEqual({ owner: 0, sales: 0 });
    expect(out.again).toEqual({ owner: 0, sales: 2 });
  });

  it("two concurrent adds that together reach the minimum alert exactly once", async () => {
    const owner = ctx("owner");
    // Committed fixture (two connections must see it); removed under tenant context at the end.
    const fx = await withTenant(
      owner,
      async (tx) => {
        const cls = await newClass(tx, B1, { min: 2 });
        const students = await newLeads(tx, B1, 2);
        return { cls, students };
      },
      app.db,
    );
    const a = createDb(process.env.DATABASE_URL!, { max: 1 });
    const b = createDb(process.env.DATABASE_URL!, { max: 1 });
    try {
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let firstInserted!: () => void;
      const inserted = new Promise<void>((r) => (firstInserted = r));
      const t1 = withTenant(
        owner,
        async (tx) => {
          await tx.execute(addAll(B1, fx.cls, [fx.students[0]]));
          firstInserted();
          await gate; // holds the class's advisory lock until the second add is waiting
        },
        a.db,
      );
      await inserted;
      const t2 = withTenant(owner, (tx) => tx.execute(addAll(B1, fx.cls, [fx.students[1]])), b.db);
      await new Promise((r) => setTimeout(r, 300));
      release();
      await Promise.all([t1, t2]);
      const seen = await withTenant(ctx("branch_manager"), (tx) => alertsBy(tx, fx.cls, ["branch_manager"]), app.db);
      expect(seen).toEqual({ branch_manager: 1 });
    } finally {
      await a.close();
      await b.close();
      const pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
      try {
        await pg.begin(async (tx) => {
          await tx`select set_config('app.tenant_id', ${owner.tenantId}, true), set_config('app.actor_type', 'user', true),
                          set_config('app.user_id', ${owner.userId}, true), set_config('app.role', 'owner', true),
                          set_config('app.branch_ids', ${owner.branchIds.join(",")}, true)`;
          await tx`delete from notification where entity_type = 'class' and entity_id = ${fx.cls}`;
          await tx`delete from class where id = ${fx.cls}`; // cascades to its waiting entries
          await tx`delete from student where id = any(${fx.students}::uuid[])`;
        });
      } finally {
        await pg.end({ timeout: 5 });
      }
    }
  });
});

describe("rollback of 0122", () => {
  const state = async (tx: postgres.TransactionSql) =>
    (
      await tx<{ column: boolean; trigger: boolean; action: boolean; kind: boolean; older: boolean; reason: boolean }[]>`
        select exists (select 1 from information_schema.columns where table_name = 'waiting_list_entry' and column_name = 'offered_at') as column,
               exists (select 1 from pg_trigger where tgname = 'waiting_list_entry_minimum_notify') as trigger,
               (select pg_get_constraintdef(oid) like '%''class.opening_confirmed''%' from pg_constraint where conname = 'audit_log_action_check') as action,
               (select pg_get_constraintdef(oid) like '%''waiting_list.minimum_reached''%' from pg_constraint where conname = 'notification_kind_check') as kind,
               (select pg_get_constraintdef(oid) like '%''class.student_moved''%' from pg_constraint where conname = 'audit_log_action_check') as older,
               (select prosrc like '%''waiting_list''%' from pg_proc where proname = 'app_import_used_records') as reason`
    )[0];

  it("refuses while #145 audit entries exist, then removes the alerts and columns; REAPPLY_0122 restores them", async () => {
    const pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    class Done extends Error {}
    let out: Record<string, unknown> | undefined;
    try {
      await pg.begin(async (tx) => {
        const before = await state(tx);
        const o = ctx("owner");
        await tx`select set_config('app.tenant_id', ${o.tenantId}, true), set_config('app.actor_type', 'user', true),
                        set_config('app.user_id', ${o.userId}, true), set_config('app.role', 'owner', true),
                        set_config('app.branch_ids', ${o.branchIds.join(",")}, true)`;
        const [c] = await tx<{ id: string }[]>`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, start_date, max_students, min_students)
          values (${A.id}, ${B1}, ${starters.id}, ${tag()}, 'Lớp Kiểm Thử (Mẫu)', ${T1.id}, '2027-01-04', 12, 1) returning id`;
        const [s] = await tx<{ id: string }[]>`insert into student (tenant_id, branch_id, student_code, full_name, status)
          values (${A.id}, ${B1}, ${tag()}, 'Học Viên Kiểm Thử (Mẫu)', 'lead') returning id`;
        const [w] = await tx<{ id: string }[]>`insert into waiting_list_entry (tenant_id, branch_id, class_id, student_id)
          values (${A.id}, ${B1}, ${c.id}, ${s.id}) returning id`;
        await tx`update waiting_list_entry set offered_at = now() where id = ${w.id}`;
        await tx`alter table notification no force row level security`;
        const [{ alerts }] = await tx<{ alerts: number }[]>`select count(*)::int as alerts from notification where entity_id = ${c.id}`;
        await tx`alter table notification force row level security`;
        await tx`alter table audit_log no force row level security`;
        await tx`insert into audit_log (tenant_id, actor_type, action, entity_type) values (${A.id}, 'system', ${ACTIONS_0122[3]}, 'waiting_list_entry')`;
        await tx`alter table audit_log force row level security`;
        // 0124 (#361) and 0125 (#146) are newer: rolled back first (ROLLBACK_0124 runs 0125's first),
        // as `pnpm db:rollback` would; REAPPLY_0122 brings them back.
        await tx.unsafe(ROLLBACK_0124);
        const refused = await tx
          .savepoint((sp) => sp.unsafe(DOWN_0122))
          .then(() => "ran")
          .catch((err: Error) => (/remove them by hand before rolling back 0122/.test(err.message) ? "refused" : err.message));
        await tx.unsafe(CLEAR_0122);
        await tx.unsafe(DOWN_0122);
        const down = await state(tx);
        await tx`alter table notification no force row level security`;
        const [{ left }] = await tx<{ left: number }[]>`select count(*)::int as left from notification where entity_id = ${c.id}`;
        await tx`alter table notification force row level security`;
        const [{ entry }] = await tx<{ entry: number }[]>`select count(*)::int as entry from waiting_list_entry where id = ${w.id}`;
        await tx.unsafe(REAPPLY_0122);
        const up = await state(tx);
        await tx.unsafe(ROLLBACK_0122);
        await tx.unsafe(REAPPLY_0122);
        out = { before, alerts, refused, down, left, entry, up, last: await state(tx) };
        throw new Done();
      });
    } catch (err) {
      if (!(err instanceof Done)) throw err;
    } finally {
      await pg.end({ timeout: 5 });
    }
    const on = { column: true, trigger: true, action: true, kind: true, older: true, reason: true };
    expect(out!.before).toEqual(on);
    expect(out!.alerts).toBe(1); // the branch-1 manager (the owner added)
    expect(out!.refused).toBe("refused");
    expect(out!.down).toEqual({ column: false, trigger: false, action: false, kind: false, older: true, reason: false });
    expect(out!.left).toBe(0);
    expect(out!.entry).toBe(1); // waiting entries stay
    expect(out!.up).toEqual(on);
    expect(out!.last).toEqual(on);
    // 0124 (#361) is newer: ROLLBACK_0122 runs it first and REAPPLY_0122 re-applies it last.
    // ROLLBACK_0121 (#182) runs 0122 first and REAPPLY_0121 re-applies it last; older chains reach
    // it only through 0121 (no second copy).
    expect(ROLLBACK_0122).toBe(`${ROLLBACK_0124}\n${CLEAR_0122}\n${DOWN_0122}`);
    expect(REAPPLY_0122).toBe(`${UP_0122}\n${REAPPLY_0124}`);
    expect(ROLLBACK_0121.startsWith(`${ROLLBACK_0122}\n`)).toBe(true);
    expect(REAPPLY_0121.endsWith(`\n${REAPPLY_0122}`)).toBe(true);
    expect(ROLLBACK_0120.split(DOWN_0122).length).toBe(2);
    expect(REAPPLY_0120.split(REAPPLY_0122).length).toBe(2);
    expect(ROLLBACK_0120.split(DOWN_0133).length).toBe(2);
    expect(REAPPLY_0120.split(UP_0133).length).toBe(2);
    expect(ROLLBACK_0120.split(DOWN_0132).length).toBe(2);
    expect(REAPPLY_0120.split(UP_0132).length).toBe(2);
  });
});
