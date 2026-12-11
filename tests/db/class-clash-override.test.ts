// Clash override audit action (issue #100, migration 0092; defaults rows 24 and 222): the
// class.clash_overridden entry is accepted, keeps only codes, counts, ids and instants, is a
// general entry (no restricted family: audit_log_select is tenant-wide for general entries, the
// audit screen applies the branch rule);
// the rollback refuses while such an entry exists and restores 0090's action list. Runs as the APP
// role; the rollback cases run as the owner role. The clash rules themselves are TypeScript
// (src/features/clashes) and tested there and in the service tests.
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import type { RequestContext, UserContext } from "@/db/context";
import { writeAudit } from "@/lib/audit";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { dropAuditRowsOutside } from "./audit-rollback";
import { REAPPLY_0086, ROLLBACK_0086 } from "./rollback-0086";
import { REAPPLY_0089, ROLLBACK_0089 } from "./rollback-0089";
import { CLEAR_0090, DOWN_0090, REAPPLY_0090, ROLLBACK_0090, UP_0090 } from "./rollback-0090";
import { CLEAR_0092, DOWN_0092, REAPPLY_0092, ROLLBACK_0092, UP_0092 } from "./rollback-0092";
import { REAPPLY_0093, ROLLBACK_0093 } from "./rollback-0093";

const [A] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
function ctx(role: StaffRole, branchIds?: string[]): UserContext {
  const u = user(role);
  return { tenantId: A.id, userId: u.id, role, branchIds: branchIds ?? (role === "owner" ? A.branches.map((b) => b.id) : u.branchIds) };
}

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

async function rows<T>(db: Db | Tx, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}
class Rollback extends Error {}
async function inRolledBack<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let result: T | undefined;
  try {
    await withTenant(
      c,
      async (tx) => {
        result = await fn(tx);
        throw new Rollback();
      },
      app.db,
    );
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result as T;
}

const sc = A.records.schedule;
const C1 = sc.classes.find((c) => c.code === "TN1-A")!; // branch 1
const [T1] = sc.teachers;

describe("class.clash_overridden (#100 AC4)", () => {
  it("is stored as a general entry at the class's branch with codes, counts, ids and instants only", async () => {
    const r = await inRolledBack(ctx("branch_manager", [B1]), async (tx) => {
      await writeAudit(tx, {
        action: "class.clash_overridden",
        entityType: "class",
        entityId: C1.id,
        branchId: C1.branchId,
        metadata: {
          reasonCode: "teacher_agreed",
          via: "class_created",
          kinds: ["teacher", "student"],
          clashCount: 3,
          teacherIds: [T1.id],
          studentIds: [],
          firstStartsAt: "2027-03-01T10:00:00.000Z",
          lastStartsAt: "2027-03-15T10:00:00.000Z",
        },
      });
      return rows<{ branch: string; data: Record<string, unknown>; category: string | null }>(
        tx,
        sql`select branch_id::text as branch, data, app_audit_action_category(action) as category from audit_log
             where action = 'class.clash_overridden' and entity_id = ${C1.id}`,
      );
    });
    expect(r).toHaveLength(1);
    expect(r[0].branch).toBe(B1);
    expect(r[0].category).toBeNull();
    expect(r[0].data).toMatchObject({ reasonCode: "teacher_agreed", via: "class_created", kinds: ["teacher", "student"], clashCount: 3, teacherIds: [T1.id] });
    expect(Object.keys(r[0].data).sort()).toEqual(
      ["clashCount", "firstStartsAt", "kinds", "lastStartsAt", "reasonCode", "studentIds", "teacherIds", "via"].sort(),
    );
  });

  it("refuses metadata outside the allowlist (a class name, another class's id)", async () => {
    const err = await inRolledBack(ctx("owner"), async (tx) =>
      writeAudit(tx, {
        action: "class.clash_overridden",
        entityType: "class",
        entityId: C1.id,
        branchId: C1.branchId,
        metadata: {
          reasonCode: "other",
          via: "class_created",
          kinds: ["teacher"],
          clashCount: 1,
          teacherIds: [T1.id],
          studentIds: [],
          firstStartsAt: "2027-03-01T10:00:00.000Z",
          lastStartsAt: "2027-03-01T10:00:00.000Z",
          className: "Lớp mẫu",
          otherClassId: crypto.randomUUID(),
        },
      }).then(
        () => null,
        (e: Error) => e.message,
      ),
    );
    expect(err).toMatch(/not allowed: className, otherClassId/);
  });
});

// ===== Rollback ====================================================================================

describe("rollback of 0092 (drizzle/down/0092_class_clash_override.sql)", () => {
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
  const state = async (tx: postgres.TransactionSql) =>
    (
      await tx<{ clash: boolean; booking: boolean }[]>`
        select (select pg_get_constraintdef(oid) like '%class.clash_overridden%' from pg_constraint where conname = 'audit_log_action_check') as clash,
               (select pg_get_constraintdef(oid) like '%room_booking.created%' from pg_constraint where conname = 'audit_log_action_check') as booking`
    )[0];
  const entry = (tx: postgres.TransactionSql) => tx`
    insert into audit_log (tenant_id, branch_id, actor_type, action, entity_type, entity_id)
    values (${A.id}, ${B1}, 'system', 'class.clash_overridden', 'class', ${C1.id})`;

  it("refuses while a clash override entry exists", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await tx`alter table audit_log no force row level security`;
      await entry(tx);
      await tx`alter table audit_log force row level security`;
      await tx.unsafe(DOWN_0092);
      return "ran";
    });
    expect((err as Error).message).toMatch(/remove them by hand before rolling back 0092/);
  });

  it("restores 0090's action list; the up file adds the action again", async () => {
    const out = await ownerRolledBack(async (tx) => {
      const before = await state(tx);
      // 0093 (#142) and 0094 (#154) are newer: rolled back first (ROLLBACK_0093 runs ROLLBACK_0094
      // first), re-applied last.
      await tx.unsafe(ROLLBACK_0093);
      await tx.unsafe(CLEAR_0092);
      // Any other audit row 0090's list (restored here) does not allow.
      await dropAuditRowsOutside(tx, DOWN_0092);
      await tx.unsafe(DOWN_0092);
      const down = await state(tx);
      await tx.unsafe(UP_0092);
      await tx.unsafe(REAPPLY_0093);
      return { before, down, up: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.before).toEqual({ clash: true, booking: true });
    expect(out.down).toEqual({ clash: false, booking: true });
    expect(out.up).toEqual(out.before);
  });

  it("ROLLBACK_0090 / ROLLBACK_0089 / ROLLBACK_0086 roll 0092 back first and the REAPPLY chains re-apply it last", async () => {
    const out = await ownerRolledBack(async (tx) => {
      await tx`alter table audit_log no force row level security`;
      await entry(tx);
      await tx`alter table audit_log force row level security`;
      const before = await state(tx);
      await tx.unsafe(ROLLBACK_0092);
      const at0090 = await state(tx);
      await tx.unsafe(REAPPLY_0092);
      const again = await state(tx);
      await tx.unsafe(ROLLBACK_0090);
      const at0089 = await state(tx);
      await tx.unsafe(REAPPLY_0090);
      const again0 = await state(tx);
      await tx.unsafe(ROLLBACK_0089);
      const at0087 = await state(tx);
      await tx.unsafe(REAPPLY_0089);
      return { before, at0090, again, at0089, again0, at0087, up: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.before).toEqual({ clash: true, booking: true });
    expect(out.at0090).toEqual({ clash: false, booking: true });
    expect(out.again).toEqual(out.before);
    expect(out.at0089).toEqual({ clash: false, booking: false });
    expect(out.again0).toEqual(out.before);
    expect(out.at0087).toEqual({ clash: false, booking: false });
    expect(out.up).toEqual(out.before);
  });

  it("is chained newest first: ROLLBACK_0090 starts with ROLLBACK_0092 and REAPPLY_0090 ends with REAPPLY_0092", () => {
    expect(ROLLBACK_0092).toBe(`${ROLLBACK_0093}\n${CLEAR_0092}\n${DOWN_0092}`);
    expect(REAPPLY_0092).toBe(`${UP_0092}\n${REAPPLY_0093}`);
    expect(ROLLBACK_0090).toBe(`${ROLLBACK_0092}\n${CLEAR_0090}\n${DOWN_0090}`);
    expect(REAPPLY_0090).toBe(`${UP_0090}\n${REAPPLY_0092}`);
    expect(ROLLBACK_0089.startsWith(`${ROLLBACK_0092}\n`)).toBe(true);
    expect(REAPPLY_0089.endsWith(`\n${REAPPLY_0092}`)).toBe(true);
    expect(ROLLBACK_0086.startsWith(`${ROLLBACK_0092}\n`)).toBe(true);
    expect(REAPPLY_0086.endsWith(`\n${REAPPLY_0092}`)).toBe(true);
  });
});
