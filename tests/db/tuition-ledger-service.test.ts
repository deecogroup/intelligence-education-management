// Tuition ledger entry-point helpers (issue #89), against the seeded database as the APP role.
// Every test runs in a rolled-back transaction.
// * AC4: the export file is built and `ledger.exported` written once per exported branch, in the same transaction.
// * AC5: "all branches" resolves to the user's own branches only; a role keeps only branches where it reads tuition.
// * AC6: HR and teachers have no tuition read right (the entry points answer 403 before any lookup).
// * Filter options (course, salesperson) come from the center's data.
import { strFromU8, unzipSync } from "fflate";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { ledgerFilter, parseLedgerParams } from "@/features/tuition-ledger/params";
import { buildLedgerExportFile, ledgerBranchIds, listLedgerFilterOptions } from "@/features/tuition-ledger/service";
import { makeLedgerExportLabels } from "@/features/tuition-ledger/labels";
import { can, type PermissionContext } from "@/lib/permissions/map";
import vi from "../../messages/vi.json";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const userId = (role: StaffRole) => A.users.find((u) => u.role === role)!.id;
const pctx = (role: StaffRole, branchIds = [B1, B2]): PermissionContext => ({ tenantId: A.id, userId: userId(role), role, branchIds });
const ctx = (role: StaffRole, branchIds = [B1, B2]): RequestContext => ({ tenantId: A.id, userId: userId(role), role, branchIds });

const labels = makeLedgerExportLabels((key, values) => {
  let v: unknown = vi.tuitionLedger;
  for (const k of key.split(".")) v = (v as Record<string, unknown>)[k];
  return String(v).replace(/\{(\w+)(?:, number)?\}/g, (_, n: string) => String(values?.[n] ?? ""));
});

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

describe("ledgerBranchIds (AC5, AC6)", () => {
  it("all branches = only the user's; a named branch stays within what the role reads", () => {
    expect(ledgerBranchIds(pctx("accountant", [B1]), null, [B1])).toEqual([B1]);
    expect(ledgerBranchIds(pctx("owner"), null, [B1, B2])).toEqual([B1, B2]);
    expect(ledgerBranchIds(pctx("owner"), B2, [B1, B2])).toEqual([B2]);
    // A branch outside the user's list is dropped even if a caller forgot to authorise it.
    expect(ledgerBranchIds(pctx("sales", [B2]), B1, [B2])).toEqual([]);
  });

  it("HR and teachers cannot read tuition, so the entry points refuse them before any lookup", () => {
    for (const role of ["hr", "teacher"] as const) expect(can(pctx(role), "read", "tuition")).toBe(false);
    for (const role of ["owner", "branch_manager", "accountant", "sales"] as const) expect(can(pctx(role), "read", "tuition")).toBe(true);
  });
});

describe("buildLedgerExportFile (AC4)", () => {
  it("writes the Excel file with Vietnamese headers and ledger.exported once per exported branch", async () => {
    const filter = ledgerFilter(parseLedgerParams({ enrolment: "all" }), [B1, B2]);
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const file = await buildLedgerExportFile(tx, A.id, filter, labels, undefined, new Date("2026-12-07T10:00:00Z"));
      const entries = (await tx.execute(
        sql`select branch_id::text as branch_id, data from audit_log where action = 'ledger.exported' order by branch_id`,
      )) as unknown as { branch_id: string | null; data: { rows: number } & Record<string, unknown> }[];
      return { file, entries };
    });
    expect(r.file.fileName).toBe("so-hoc-phi-20261207.xlsx");
    expect(r.file.rows).toBeGreaterThan(0);
    expect(r.entries.map((e) => e.branch_id)).toEqual([B1, B2].sort());
    for (const e of r.entries) expect(e.data).toMatchObject({ truncated: false, branchCount: 2 });
    expect(r.entries.reduce((n, e) => n + e.data.rows, 0)).toBe(r.file.rows);
    const files = unzipSync(r.file.bytes);
    expect(strFromU8(files["xl/sharedStrings.xml"])).toContain("Học phí áp dụng");
    expect(strFromU8(files["xl/sharedStrings.xml"])).toContain("Tổng cộng");
  });

  it("an empty branch list exports an empty file and writes no entry (no branch to file it under; never a no-branch entry)", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const file = await buildLedgerExportFile(tx, A.id, ledgerFilter(parseLedgerParams({}), []), labels);
      const n = (await tx.execute(sql`select count(*)::int as n from audit_log where action = 'ledger.exported'`)) as unknown as { n: number }[];
      return { file, n: n[0].n };
    });
    expect(r.file.rows).toBe(0);
    expect(r.n).toBe(0);
  });
});

describe("listLedgerFilterOptions", () => {
  it("lists the center's courses and the salespeople who have enrolments", async () => {
    const r = await inRollback(ctx("owner"), (tx) => listLedgerFilterOptions(tx));
    expect(r.courses.length).toBe(A.records.courses.length);
    expect(r.salespeople.map((s) => s.id)).toContain(userId("sales"));
  });
});
