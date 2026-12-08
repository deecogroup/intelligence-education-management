// Migration 0020_portal_consent (issue #45): app_portal_consent_status() and
// app_portal_record_consent() for a parent signed in to the portal, the narrowed owner-role
// insert policy on consent_record, the `consent.recorded` audit entry written as the anonymous
// actor, and the rollback. Runs as the APP role; fixtures are written inside rolled-back
// transactions, so the seed stays intact.
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext, type UserContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { writeAudit } from "@/lib/audit/write";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
function ctx(role: StaffRole, t = A): UserContext {
  const u = t.users.find((x) => x.role === role)!;
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
}
const anon = (t = A) => anonymousContext(t.id);
const portal = A.records.portalAccount;
const child = portal.studentIds[0];
const guardianId = portal.guardianId;
/** A tenant-A student not linked to the portal account's guardian. */
const unlinked = A.records.students.find(
  (s) => !A.records.studentGuardians.some((l) => l.studentId === s.id && l.guardianId === guardianId),
)!;
const otherTenantChild = B.records.portalAccount.studentIds[0];

let app: { db: Db; close: () => Promise<void> };
let ownerDb: { db: Db; close: () => Promise<void> };
let owner: postgres.Sql;
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
  ownerDb = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
  owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
});
afterAll(async () => {
  await app?.close();
  await ownerDb?.close();
  await owner?.end({ timeout: 5 });
});

type Q = ReturnType<typeof sql>;
async function rows<T>(db: Db | Tx, query: Q): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}
type PgErr = { code?: string; message: string; cause?: { code?: string; message?: string } };
async function pgError(p: Promise<unknown>): Promise<{ code: string; message: string }> {
  try {
    await p;
  } catch (e) {
    const err = e as PgErr;
    return { code: err.cause?.code ?? err.code ?? "", message: err.cause?.message ?? err.message };
  }
  throw new Error("expected the query to fail");
}
class Rollback extends Error {}
async function inRolledBack<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>, db: Db = app.db): Promise<T> {
  let result: T | undefined;
  try {
    await withTenant(
      c,
      async (tx) => {
        result = await fn(tx);
        throw new Rollback();
      },
      db,
    );
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result as T;
}
/** The error of one statement inside a transaction that goes on afterwards. */
async function failsHere(tx: Tx, q: Q) {
  await tx.execute(sql`savepoint s`);
  const err = await pgError(tx.execute(q));
  await tx.execute(sql`rollback to savepoint s`);
  return err;
}

const status = (accountId: string) => sql`select * from app_portal_consent_status(${accountId})`;
const record = (accountId: string, students: string[], scopes: string[], decisions: string[], wording: string | null = "mau-1") =>
  sql`select * from app_portal_record_consent(${accountId}, ${`{${students.join(",")}}`}::uuid[],
        ${`{${scopes.join(",")}}`}::text[], ${`{${decisions.join(",")}}`}::text[], ${wording})`;
const SCOPES = ["messages", "portal", "data_use"];
/** Portal rows in tenant A, counted as the owner (the anonymous context reads none), then back to anonymous. */
async function portalConsentCount(tx: Tx): Promise<number> {
  await setRequestContext(tx, ctx("owner"));
  const [r] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from consent_record where source = 'portal'`);
  await setRequestContext(tx, anon());
  return r.n;
}

/** Latest seeded decision per scope for a student (seed rows share occurred_at; latest id wins). */
function seededDecision(studentId: string, scope: string): string | null {
  const mine = A.records.consents.filter((c) => c.studentId === studentId && c.scope === scope);
  return mine.length === 0 ? null : mine[mine.length - 1].decision;
}

type StatusRow = {
  student_id: string;
  full_name: string;
  messages_decision: string | null;
  portal_decision: string | null;
  data_use_decision: string | null;
};
type Written = { consent_record_id: string; student_id: string; scope: string; decision: string; guardian_id: string; occurred_at: Date };

describe("app_portal_consent_status (#45 AC1, AC6)", () => {
  it("lists the guardian's children with the latest decision per scope, NULL when none", async () => {
    const r = await withTenant(anon(), (tx) => rows<StatusRow>(tx, status(portal.id)), app.db);
    const expected = portal.studentIds
      .map((id) => A.records.students.find((s) => s.id === id)!)
      .map((s) => ({
        student_id: s.id,
        full_name: s.fullName,
        messages_decision: seededDecision(s.id, "messages"),
        portal_decision: seededDecision(s.id, "portal"),
        data_use_decision: seededDecision(s.id, "data_use"),
      }));
    expect([...r].sort((x, y) => x.student_id.localeCompare(y.student_id))).toEqual(
      expected.sort((x, y) => x.student_id.localeCompare(y.student_id)),
    );
    // The seed never records portal consent: the screen is shown (AC1).
    expect(r.every((x) => x.portal_decision === null)).toBe(true);
  });

  it("is empty for another tenant's account, an unknown account and a disabled one", async () => {
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      await setRequestContext(tx, anon());
      const other = await rows(tx, status(B.records.portalAccount.id));
      const unknown = await rows(tx, sql`select * from app_portal_consent_status(gen_random_uuid())`);
      await setRequestContext(tx, ctx("owner"));
      await tx.execute(sql`update portal_account set status = 'disabled' where id = ${portal.id}`);
      await setRequestContext(tx, anon());
      const disabled = await rows(tx, status(portal.id));
      return { other, unknown, disabled };
    });
    expect(r).toEqual({ other: [], unknown: [], disabled: [] });
  });
});

describe("app_portal_record_consent (#45 AC3, AC4, AC5, AC7)", () => {
  it("writes one portal row per child and scope for the account's guardian, and the screen is no longer needed", async () => {
    const r = await inRolledBack(anon(), async (tx) => {
      const written = await rows<Written>(tx, record(portal.id, [child, child, child], SCOPES, ["granted", "granted", "granted"]));
      // The app's anonymous context itself still reads no consent rows.
      const direct = await rows(tx, sql`select 1 from consent_record`);
      const after = await rows<StatusRow>(tx, status(portal.id));
      await setRequestContext(tx, ctx("owner"));
      const stored = await rows<Record<string, unknown>>(
        tx,
        sql`select student_id, guardian_id, scope, decision, source, wording_version, recorded_by_user_id,
                   recorded_by_portal_account_id, occurred_at = now() as now
              from consent_record where source = 'portal' order by id`,
      );
      return { written, direct, stored, after };
    });
    expect(r.written.map((w) => [w.student_id, w.scope, w.decision, w.guardian_id])).toEqual(
      SCOPES.map((s) => [child, s, "granted", guardianId]),
    );
    expect(r.direct).toEqual([]);
    expect(r.stored).toEqual(
      SCOPES.map((scope) => ({
        student_id: child,
        guardian_id: guardianId,
        scope,
        decision: "granted",
        source: "portal",
        wording_version: "mau-1",
        recorded_by_user_id: null,
        recorded_by_portal_account_id: portal.id,
        now: true,
      })),
    );
    const mine = r.after.find((x) => x.student_id === child)!;
    expect(mine).toMatchObject({ messages_decision: "granted", portal_decision: "granted", data_use_decision: "granted" });
  });

  it("the app writes consent.recorded as the anonymous actor in the same transaction", async () => {
    const r = await inRolledBack(anon(), async (tx) => {
      const [w] = await rows<Written>(tx, record(portal.id, [child], ["portal"], ["granted"]));
      await writeAudit(tx, {
        action: "consent.recorded",
        entityType: "student",
        entityId: w.student_id,
        metadata: { scope: w.scope, decision: w.decision, source: "portal", guardianId: w.guardian_id },
      });
      return rows<{ actor_type: string; data: Record<string, unknown> }>(
        tx,
        sql`select actor_type, data from audit_log where action = 'consent.recorded' and entity_id = ${child}
            order by occurred_at desc limit 1`,
      );
    });
    expect(r).toEqual([{ actor_type: "anonymous", data: { scope: "portal", decision: "granted", source: "portal", guardianId } }]);
  });

  it("declining portal ends the child's portal access; declining messages only keeps it (AC4, AC5)", async () => {
    const r = await inRolledBack(anon(), async (tx) => {
      const before = await rows<{ ids: string[] }>(tx, sql`select app_portal_account_student_ids(${portal.id}) as ids`);
      await tx.execute(record(portal.id, [child, child, child], SCOPES, ["withdrawn", "granted", "granted"]));
      const messagesOnly = await rows<{ ids: string[] }>(tx, sql`select app_portal_account_student_ids(${portal.id}) as ids`);
      const msg = (await rows<StatusRow>(tx, status(portal.id))).find((x) => x.student_id === child)!;
      await tx.execute(record(portal.id, [child], ["portal"], ["withdrawn"]));
      const declined = await rows<{ ids: string[] }>(tx, sql`select app_portal_account_student_ids(${portal.id}) as ids`);
      const listed = (await rows<StatusRow>(tx, status(portal.id))).map((x) => x.student_id);
      // A child the account no longer sees cannot be consented for again in the portal.
      const again = await failsHere(tx, record(portal.id, [child], ["portal"], ["granted"]));
      return { before: before[0].ids, messagesOnly: messagesOnly[0].ids, msg, declined: declined[0].ids, listed, again };
    });
    expect(r.before).toContain(child);
    expect(r.messagesOnly).toContain(child);
    expect(r.msg).toMatchObject({ messages_decision: "withdrawn", portal_decision: "granted" });
    expect(r.declined).not.toContain(child);
    expect(r.listed).not.toContain(child);
    expect(r.again.code).toBe("P0002");
  });

  it("refuses an unlinked child, another tenant's child or account, and writes nothing (P0002, AC7)", async () => {
    const r = await inRolledBack(anon(), async (tx) => {
      const out = [
        await failsHere(tx, record(portal.id, [unlinked.id], ["portal"], ["granted"])),
        // All or nothing: one linked and one unlinked child.
        await failsHere(tx, record(portal.id, [child, unlinked.id], ["portal", "portal"], ["granted", "granted"])),
        await failsHere(tx, record(portal.id, [otherTenantChild], ["portal"], ["granted"])),
        await failsHere(tx, record(B.records.portalAccount.id, [otherTenantChild], ["portal"], ["granted"])),
        await failsHere(tx, sql`select * from app_portal_record_consent(gen_random_uuid(), ${`{${child}}`}::uuid[],
                                  '{portal}'::text[], '{granted}'::text[], null)`),
      ];
      return { codes: out.map((e) => e.code), written: await portalConsentCount(tx) };
    });
    expect(r.codes).toEqual(["P0002", "P0002", "P0002", "P0002", "P0002"]);
    expect(r.written).toBe(0);
  });

  it("refuses a disabled account (P0002)", async () => {
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      await tx.execute(sql`update portal_account set status = 'disabled' where id = ${portal.id}`);
      await setRequestContext(tx, anon());
      return failsHere(tx, record(portal.id, [child], ["portal"], ["granted"]));
    });
    expect(r.code).toBe("P0002");
  });

  it("a student account has nothing pending and cannot consent (defaults row 27)", async () => {
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      // An adult student with portal access and their own phone: eligible on their own.
      await tx.execute(sql`update student set phone = '0999000123', portal_access = true, date_of_birth = '2000-01-01'
                           where id = ${unlinked.id}`);
      const [acc] = await rows<{ id: string }>(
        tx,
        sql`insert into portal_account (tenant_id, kind, student_id, phone)
            values (${A.id}, 'student', ${unlinked.id}, '0999000123') returning id`,
      );
      await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id)
                           values (${A.id}, ${acc.id}, ${unlinked.id})`);
      await setRequestContext(tx, anon());
      const ids = await rows<{ ids: string[] }>(tx, sql`select app_portal_account_student_ids(${acc.id}) as ids`);
      const st = await rows(tx, status(acc.id));
      const err = await failsHere(tx, record(acc.id, [unlinked.id], ["portal"], ["granted"]));
      return { ids: ids[0].ids, st, err: err.code, written: await portalConsentCount(tx) };
    });
    expect(r.ids).toEqual([unlinked.id]);
    expect(r.st).toEqual([]);
    expect(r.err).toBe("P0002");
    expect(r.written).toBe(0);
  });

  it("rejects malformed batches with 22023", async () => {
    const r = await inRolledBack(anon(), async (tx) => {
      const bad = [
        record(portal.id, [child, child], ["portal"], ["granted"]), // lengths differ
        record(portal.id, [child, child], ["portal", "portal"], ["granted", "withdrawn"]), // repeat
        record(portal.id, [child], ["marketing"], ["granted"]), // unknown scope
        record(portal.id, [child], ["portal"], ["maybe"]), // unknown decision
        record(portal.id, [child], ["portal"], ["granted"], "x".repeat(65)), // wording label too long
        sql`select * from app_portal_record_consent(${portal.id}, '{}'::uuid[], '{}'::text[], '{}'::text[], null)`,
        sql`select * from app_portal_record_consent(${portal.id}, ${`{${child},NULL}`}::uuid[],
              '{portal,messages}'::text[], '{granted,granted}'::text[], null)`,
      ];
      const codes: string[] = [];
      for (const q of bad) codes.push((await failsHere(tx, q)).code);
      return { codes, written: await portalConsentCount(tx) };
    });
    expect(r.codes).toEqual(Array(7).fill("22023"));
    expect(r.written).toBe(0);
  });

  it("staff contexts cannot call either function (42501)", async () => {
    for (const role of ["owner", "branch_manager", "sales", "accountant", "teacher"] as const) {
      for (const q of [status(portal.id), record(portal.id, [child], ["portal"], ["granted"])]) {
        const err = await pgError(inRolledBack(ctx(role), (tx) => tx.execute(q)));
        expect(err.code, role).toBe("42501");
        expect(err.message).toMatch(/anonymous actor/);
      }
    }
  });
});

describe("consent_record insert rules after 0020", () => {
  const insertPortalRow = (accountId: string, guardian: string | null, studentId = child) =>
    sql`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source, recorded_by_portal_account_id)
        values (${A.id}, ${studentId}, ${guardian}, 'portal', 'granted', 'portal', ${accountId})`;

  it("the app's anonymous context still cannot insert consent directly", async () => {
    const err = await pgError(inRolledBack(anon(), (tx) => tx.execute(insertPortalRow(portal.id, guardianId))));
    expect(err.message).toMatch(/row-level security/);
  });

  it("the owner role inserts anonymously only a portal row of an active guardian account for its own guardian", async () => {
    const otherGuardian = A.records.guardians.find((g) => g.id !== guardianId)!.id;
    const r = await inRolledBack(
      anon(),
      async (tx) => {
        const ok = (await rows(tx, sql`${insertPortalRow(portal.id, guardianId)} returning id`)).length;
        const wrongGuardian = await failsHere(tx, insertPortalRow(portal.id, otherGuardian));
        const noGuardian = await failsHere(tx, insertPortalRow(portal.id, null));
        const staffSource = await failsHere(
          tx,
          sql`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source, recorded_by_user_id)
              values (${A.id}, ${child}, ${guardianId}, 'portal', 'granted', 'staff', ${ctx("owner").userId})`,
        );
        return { ok, wrong: [wrongGuardian, noGuardian, staffSource].map((e) => e.message) };
      },
      ownerDb.db,
    );
    expect(r.ok).toBe(1);
    for (const m of r.wrong) expect(m).toMatch(/row-level security/);
  });

  it("the owner role inserts staff rows with a role that writes student records, not the accountant", async () => {
    const staffRow = (role: StaffRole) =>
      sql`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source, recorded_by_user_id)
          values (${A.id}, ${child}, ${guardianId}, 'messages', 'granted', 'staff', ${ctx(role).userId}) returning id`;
    const ok = await inRolledBack(ctx("owner"), (tx) => rows(tx, staffRow("owner")), ownerDb.db);
    expect(ok).toHaveLength(1);
    const err = await pgError(inRolledBack(ctx("accountant"), (tx) => tx.execute(staffRow("accountant")), ownerDb.db));
    expect(err.message).toMatch(/row-level security/);
  });
});

describe("rollback of 0020", () => {
  const DIR = path.resolve(import.meta.dirname, "../../drizzle");
  const upSql = readFileSync(path.join(DIR, "0020_portal_consent.sql"), "utf8");
  const downSql = readFileSync(path.join(DIR, "down", "0020_portal_consent.sql"), "utf8");

  it("runs down and up again cleanly (inside one rolled-back transaction), keeping portal rows", async () => {
    const seen: Record<string, unknown> = {};
    const state = async (tx: postgres.TransactionSql) => ({
      functions: (await tx`select count(*)::int as n from pg_proc
                           where proname in ('app_portal_consent_status', 'app_portal_record_consent')`)[0].n,
      policy: (await tx`select with_check from pg_policies where tablename = 'consent_record'
                        and policyname = 'consent_record_owner_insert'`)[0].with_check as string,
      portalRows: (await tx`select count(*)::int as n from consent_record where source = 'portal'`)[0].n,
    });
    try {
      await owner.begin(async (tx) => {
        await tx`select set_config('app.tenant_id', ${A.id}, true)`;
        await tx`alter table consent_record no force row level security`;
        await tx`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source, recorded_by_portal_account_id)
                 values (${A.id}, ${child}, ${guardianId}, 'portal', 'granted', 'portal', ${portal.id})`;
        // RLS stays lifted for the counts below (the whole transaction rolls back).
        await tx.unsafe(downSql);
        seen.down = await state(tx);
        await tx.unsafe(upSql);
        seen.up = await state(tx);
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
    expect(seen.down).toMatchObject({ functions: 0, portalRows: 1 });
    expect((seen.down as { policy: string }).policy).toBe("app_can_see_student_records()");
    expect(seen.up).toMatchObject({ functions: 2, portalRows: 1 });
    expect((seen.up as { policy: string }).policy).toMatch(/app_can_write_student_records\(\)/);
    expect((seen.up as { policy: string }).policy).toMatch(/anonymous/);
  });
});
