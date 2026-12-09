// Lead pipeline schema (issue #108, drizzle/0059_lead_pipeline.sql): lead.note with
// lead_note_check and its column grant, the lead.* audit actions, the permission map's `leads`
// entry against the lead policies for all six roles, and the rollback. Runs as the APP role
// (iem_app) against the seed (scripts/db/seed-data.mts): tenant A, the branch manager works at
// branch 1, sales at branch 2, accountant, HR and teacher at both; one seed lead per branch.
// Every case rolls back.
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { UserContext } from "@/db/context";
import { LEAD_NOTE_MAX, STAFF_ROLES, type StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { writeAudit } from "@/lib/audit";
import { can } from "@/lib/permissions";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { ROLLBACK_0057 } from "./rollback-0057";
import { DOWN_0059, UP_0059 } from "./rollback-0059";
import { DOWN_0060, UP_0060 } from "./rollback-0060";
import { DOWN_0061, UP_0061 } from "./rollback-0061";
import { CLEAR_0066, DOWN_0066 } from "./rollback-0066";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const g = A.records.growth;
const seedUser = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole): UserContext => ({
  tenantId: A.id,
  userId: seedUser(role).id,
  role,
  branchIds: role === "owner" ? [B1, B2] : seedUser(role).branchIds,
});
/** A branch the role holds: sales work at branch 2 only, everyone else holds branch 1. */
const homeBranch = (role: StaffRole) => (role === "sales" ? B2 : B1);
const seedLead = (branchId: string) => g.leads.find((l) => l.branchId === branchId)!.studentId;
/** Enrolled students without a lead row: new leads in these tests. */
const plain = (branchId: string) =>
  A.records.students.filter((s) => s.branchId === branchId && s.status === "enrolled" && s.importJobId === null)[0].id;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: UserContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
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
async function rows<T = Record<string, unknown>>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
type PgFailure = { code?: string; constraint?: string; message: string };
/** Runs `q` in a savepoint; returns "ok" or the Postgres error. */
async function attempt(tx: Tx, q: ReturnType<typeof sql>): Promise<"ok" | PgFailure> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
    return "ok";
  } catch (e) {
    const err = e as { message: string; code?: string; constraint_name?: string; cause?: { message: string; code?: string; constraint_name?: string } };
    const c = err.cause ?? err;
    return { code: c.code, constraint: c.constraint_name, message: c.message };
  }
}
const insertLead = (studentId: string, branchId: string, note: string | null) =>
  sql`insert into lead (tenant_id, student_id, branch_id, note) values (${A.id}, ${studentId}, ${branchId}, ${note})`;

describe("lead.note (0059)", () => {
  it("is null or 1..1000 characters after trimming (lead_note_check)", async () => {
    const out = await inRollback(ctx("sales"), async (tx) => {
      const s = plain(B2);
      const blank = await attempt(tx, insertLead(s, B2, "   "));
      const tooLong = await attempt(tx, insertLead(s, B2, "x".repeat(LEAD_NOTE_MAX + 1)));
      const max = await attempt(tx, insertLead(s, B2, "y".repeat(LEAD_NOTE_MAX)));
      const empty = await attempt(tx, sql`update lead set note = '' where student_id = ${s}`);
      const cleared = await attempt(tx, sql`update lead set note = null where student_id = ${s}`);
      const [row] = await rows<{ note: string | null }>(tx, sql`select note from lead where student_id = ${s}`);
      return { blank, tooLong, max, empty, cleared, note: row.note };
    });
    const check = { code: "23514", constraint: "lead_note_check" };
    expect(out.blank).toMatchObject(check);
    expect(out.tooLong).toMatchObject(check);
    expect(out.max).toBe("ok");
    expect(out.empty).toMatchObject(check);
    expect(out.cleared).toBe("ok");
    expect(out.note).toBeNull();
  });

  it("the app role may update the note column (and still not the stage, reason or salesperson)", async () => {
    const out = await inRollback(ctx("branch_manager"), async (tx) => {
      const [priv] = await rows<Record<string, boolean>>(
        tx,
        sql`select has_column_privilege('iem_app', 'lead', 'note', 'UPDATE') as note,
                   has_column_privilege('iem_app', 'lead', 'note', 'INSERT') as note_insert,
                   has_column_privilege('iem_app', 'lead', 'stage', 'UPDATE') as stage,
                   has_column_privilege('iem_app', 'lead', 'lost_reason', 'UPDATE') as lost_reason,
                   has_column_privilege('iem_app', 'lead', 'assigned_user_id', 'UPDATE') as assigned`,
      );
      const [upd] = await rows<{ note: string }>(
        tx,
        sql`update lead set note = 'Gọi lại sau 18 giờ (mẫu)' where student_id = ${seedLead(B1)} returning note`,
      );
      return { priv, note: upd?.note };
    });
    expect(out.priv).toEqual({ note: true, note_insert: true, stage: false, lost_reason: false, assigned: false });
    expect(out.note).toBe("Gọi lại sau 18 giờ (mẫu)");
  });
});

describe("lead audit actions (0059)", () => {
  it("the database accepts lead.created, lead.moved and lead.list_viewed, unrestricted", async () => {
    const out = await inRollback(ctx("sales"), async (tx) => {
      const id = seedLead(B2);
      await writeAudit(tx, {
        action: "lead.created",
        entityType: "student",
        entityId: id,
        branchId: B2,
        metadata: { stage: "enquiry", sourceId: null, assignedUserId: ctx("sales").userId, followUpSet: false, memoSet: true },
      });
      await writeAudit(tx, {
        action: "lead.moved",
        entityType: "student",
        entityId: id,
        branchId: B2,
        metadata: { eventId: crypto.randomUUID(), fromStage: "enquiry", toStage: "lost", lostReason: "price", automatic: false, memoSet: false, followUpChanged: true },
      });
      await writeAudit(tx, { action: "lead.list_viewed", entityType: "branch", entityId: B2, branchId: B2, metadata: { rows: 1, view: "board", filtered: false } });
      const written = await rows<{ action: string; data: Record<string, unknown> }>(
        tx,
        sql`select action, data from audit_log where action like 'lead.%' and entity_id in (${id}, ${B2}) order by action`,
      );
      const [cat] = await rows<{ c: string | null; m: string | null; l: string | null }>(
        tx,
        sql`select app_audit_action_category('lead.created') as c, app_audit_action_category('lead.moved') as m,
                   app_audit_action_category('lead.list_viewed') as l`,
      );
      return { written, cat };
    });
    expect(out.written.map((w) => w.action)).toEqual(["lead.created", "lead.list_viewed", "lead.moved"]);
    expect(out.written[0].data).toEqual({ stage: "enquiry", sourceId: null, assignedUserId: ctx("sales").userId, followUpSet: false, memoSet: true });
    expect(out.cat).toEqual({ c: null, m: null, l: null });
  });
});

describe("permission map `leads` and the lead policies agree for all six roles (#108 AC5, AC6)", () => {
  it.each(STAFF_ROLES)("%s", async (role) => {
    const c = ctx(role);
    const branch = homeBranch(role);
    const out = await inRollback(c, async (tx) => {
      const [seen] = await rows<{ n: number; b: string[] }>(
        tx,
        sql`select count(*)::int as n, coalesce(array_agg(distinct branch_id::text), '{}') as b from lead`,
      );
      const created = await attempt(tx, insertLead(plain(branch), branch, "Muốn học buổi tối (mẫu)"));
      const target = created === "ok" ? plain(branch) : seedLead(branch);
      const noted = await rows<{ x: number }>(tx, sql`update lead set note = 'Đã gọi (mẫu)' where student_id = ${target} returning 1 as x`);
      const moved = await attempt(tx, sql`select app_lead_move(${target}::uuid, 'trial', null::text, null::text)`);
      return { seen, created, noted: noted.length, moved };
    });
    const read = can(c, "read", "leads", branch);
    const write = can(c, "write", "leads", branch);
    // Read: every lead of the role's branches, or none.
    if (read) {
      expect(out.seen.n, `${role} reads leads`).toBeGreaterThan(0);
      expect(out.seen.b.every((b) => can(c, "read", "leads", b)), `${role} reads only branches the map allows`).toBe(true);
    } else {
      expect(out.seen.n, `${role} reads no lead`).toBe(0);
    }
    // Write: create (lead_insert), edit the note (lead_update) and move (app_lead_move).
    if (write) {
      expect(out.created, `${role} creates`).toBe("ok");
      expect(out.noted, `${role} edits the note`).toBe(1);
      expect(out.moved, `${role} moves`).toBe("ok");
    } else {
      expect(out.created, `${role} create refused`).toMatchObject({ code: "42501" });
      expect(out.noted, `${role} note edit hits no row`).toBe(0);
      expect(out.moved, `${role} move refused`).toMatchObject({ code: expect.stringMatching(/^(42501|P0002)$/) });
    }
  });

  it("a role never reads or writes a lead of a branch it does not hold (branch manager at branch 2)", async () => {
    const c = ctx("branch_manager");
    expect(can(c, "read", "leads", B2)).toBe(false);
    const out = await inRollback(c, async (tx) => {
      const [seen] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from lead where branch_id = ${B2}`);
      const created = await attempt(tx, insertLead(plain(B2), B2, null));
      const moved = await attempt(tx, sql`select app_lead_move(${seedLead(B2)}::uuid, 'trial', null::text, null::text)`);
      return { seen: seen.n, created, moved };
    });
    expect(out.seen).toBe(0);
    expect(out.created).toMatchObject({ code: "42501" });
    expect(out.moved).toMatchObject({ code: "P0002" });
  });
});

// ===== Rollback ==================================================================================

describe("rollback of 0059 (drizzle/down/0059_lead_pipeline.sql)", () => {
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
  /** Lift FORCE RLS for the owner inside the rolled-back transaction, and clear what 0059's down refuses on. */
  const CLEAR = `ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY; DELETE FROM audit_log WHERE action LIKE 'lead.%';
                 ALTER TABLE lead NO FORCE ROW LEVEL SECURITY; UPDATE lead SET note = NULL;`;
  const state = async (tx: postgres.TransactionSql) =>
    (
      await tx<{ col: number; chk: number; granted: boolean | null; actions: string }[]>`
        select (select count(*)::int from information_schema.columns where table_name = 'lead' and column_name = 'note') as col,
               (select count(*)::int from pg_constraint where conname = 'lead_note_check') as chk,
               (select bool_or(privilege_type = 'UPDATE') from information_schema.column_privileges
                 where table_name = 'lead' and column_name = 'note' and grantee = 'iem_app') as granted,
               (select pg_get_constraintdef(oid) from pg_constraint where conname = 'audit_log_action_check') as actions`
    )[0];

  it("refuses while a lead audit entry exists", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await tx.unsafe(CLEAR);
      await tx`insert into audit_log (tenant_id, branch_id, actor_type, action, entity_type, entity_id)
               values (${A.id}, ${B1}, 'system', 'lead.moved', 'student', ${seedLead(B1)})`;
      await tx.unsafe(DOWN_0060); // newest first, as `pnpm db:rollback` would: 0060, then 0059
      await tx.unsafe(DOWN_0059);
      return "ran";
    });
    expect((err as Error).message).toMatch(/audit_log has lead entries; remove them by hand before rolling back 0059/);
  });

  it("refuses while a lead has a note", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await tx.unsafe(CLEAR);
      await tx`update lead set note = 'Ghi chú mẫu' where student_id = ${seedLead(B1)}`;
      await tx.unsafe(DOWN_0060); // newest first, as `pnpm db:rollback` would: 0060, then 0059
      await tx.unsafe(DOWN_0059);
      return "ran";
    });
    expect((err as Error).message).toMatch(/leads have notes; clear them by hand before rolling back 0059/);
  });

  it("drops the column, check and grant, restores 0057's action list, and the up file restores them", async () => {
    const out = await ownerRolledBack(async (tx) => {
      await tx.unsafe(CLEAR); // lead.% includes 0061's lead.assigned
      await tx.unsafe(CLEAR_0066); // newest first, as `pnpm db:rollback` would: 0066 (a later action list), 0061, 0060, then 0059
      await tx.unsafe(DOWN_0066);
      const before = await state(tx);
      await tx.unsafe(DOWN_0061);
      await tx.unsafe(DOWN_0060);
      await tx.unsafe(DOWN_0059);
      const down = await state(tx);
      await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY`); // reach the CHECK, not the tenant policy
      const refused = await tx
        .savepoint((sp) => sp`insert into audit_log (tenant_id, actor_type, action, entity_type, entity_id)
                              values (${A.id}, 'system', 'lead.created', 'student', ${seedLead(B1)})`)
        .then(() => "inserted")
        .catch((e: { constraint_name?: string }) => e.constraint_name);
      await tx.unsafe(UP_0059);
      await tx.unsafe(UP_0060);
      await tx.unsafe(UP_0061);
      const up = await state(tx);
      return { before, down, refused, up };
    });
    if (out instanceof Error) throw out;
    expect(out.before).toMatchObject({ col: 1, chk: 1, granted: true });
    expect(out.before.actions).toContain("'lead.list_viewed'");
    expect(out.down).toMatchObject({ col: 0, chk: 0, granted: null });
    expect(out.down.actions).not.toContain("lead.");
    expect(out.down.actions).toContain("'commission_rule.deleted'");
    expect(out.refused).toBe("audit_log_action_check");
    expect(out.up).toEqual(out.before);
  });

  it("rolling back 0057 rolls 0059 back first (ROLLBACK_0057)", async () => {
    const out = await ownerRolledBack(async (tx) => {
      await tx.unsafe(ROLLBACK_0057);
      return state(tx);
    });
    if (out instanceof Error) throw out;
    expect(out).toMatchObject({ col: 0, chk: 0 });
    expect(out.actions).not.toContain("commission_rule.");
  });
});
