// Pay and commission report service and export (issue #170), as the APP role with the seed (pay:
// 2020-01 approved parts, 2020-02 drafts). Every case rolls back.
// * Who (AC2, AC3): sales and teachers ForbiddenError before any read; HR gets the pay section and
//   `commission: null`; branch managers and single-branch accountants only their branches.
// * Figures (AC1): approved and draft per month and branch equal the seed; unpriced lines counted
//   (a taught session with no rate, built through app_pay_build_statements).
// * Export (AC4): one sheet per visible section; one audit entry per branch per section, no amounts.
import { strFromU8, unzipSync } from "fflate";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { makePayCommissionExportLabels } from "@/features/finance-reports/pay-commission-labels";
import { PayCommissionFilterError, buildPayCommissionFile, getPayCommissionReport } from "@/features/finance-reports/pay-commission-service";
import type { StaffContext } from "@/lib/auth/session";
import { ForbiddenError } from "@/lib/permissions/map";
import vi from "../../messages/vi.json";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, branchIds?: string[]): StaffContext => ({
  actorType: "user",
  tenantId: A.id,
  userId: user(role).id,
  role,
  branchIds: branchIds ?? (role === "owner" ? [B1, B2] : user(role).branchIds),
});
const P = A.records.pay;

const labels = makePayCommissionExportLabels((key, values) => {
  let v: unknown = vi.payCommissionReport;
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
async function inRollback<T>(c: StaffContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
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
const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
const q = (branchIds: string[], from = "2020-01", to = "2020-02") => ({ branchIds, from, to });
const cell = <C extends { branchId: string; month: string }>(list: C[], branchId: string, month: string) => list.find((r) => r.branchId === branchId && r.month === month)!;

/** The seed's pay per branch and month, from the seed data. */
function seedPay(branchId: string, month: string) {
  const period = P.periods.find((p) => p.startsOn.startsWith(month));
  const parts = P.statements.filter((s) => s.branchId === branchId && s.periodId === period?.id);
  const sumOf = (approve: boolean) => P.lines.filter((l) => parts.some((s) => s.id === l.statementId && s.approve === approve)).reduce((a, l) => a + l.amountVnd, 0);
  return { approved: sumOf(true), draft: sumOf(false), approvedCount: parts.filter((s) => s.approve).length, draftCount: parts.filter((s) => !s.approve).length };
}

describe("who reads the report (AC2, AC3)", () => {
  it("sales and teachers are refused before any read, with or without branches", async () => {
    for (const role of ["sales", "teacher"] as const)
      for (const branchIds of [[B1], []])
        await inRollback(ctx(role), async (tx) => {
          await expect(getPayCommissionReport(tx, ctx(role), q(branchIds))).rejects.toBeInstanceOf(ForbiddenError);
          await expect(buildPayCommissionFile(tx, ctx(role), q(branchIds), labels)).rejects.toBeInstanceOf(ForbiddenError);
        });
  });

  it("HR gets the pay section and no commission part at all", async () => {
    const c = ctx("hr");
    const r = await inRollback(c, (tx) => getPayCommissionReport(tx, c, q(c.branchIds)));
    expect(r.commission).toBeNull();
    expect(JSON.stringify(r)).not.toContain("unfiled");
    expect(r.pay.rows.length).toBe(r.months.length * c.branchIds.length);
  });

  it("owner and accountant get both sections", async () => {
    for (const role of ["owner", "accountant"] as const) {
      const c = ctx(role);
      const r = await inRollback(c, (tx) => getPayCommissionReport(tx, c, q(c.branchIds)));
      expect(r.commission, role).not.toBeNull();
    }
  });

  it("a branch manager reads their branches only and is refused another", async () => {
    const c = ctx("branch_manager");
    const other = [B1, B2].find((b) => !c.branchIds.includes(b));
    const r = await inRollback(c, (tx) => getPayCommissionReport(tx, c, q(c.branchIds)));
    expect([...new Set(r.pay.rows.map((x) => x.branchId))].sort()).toEqual([...c.branchIds].sort());
    if (other) await inRollback(c, async (tx) => expect(getPayCommissionReport(tx, c, q([other]))).rejects.toBeInstanceOf(ForbiddenError));
  });

  it("an accountant assigned to one branch sees that branch only (defaults row 34)", async () => {
    const c = ctx("accountant", [B1]);
    await inRollback(c, async (tx) => {
      const r = await getPayCommissionReport(tx, c, q([B1]));
      expect(r.branches.map((b) => b.id)).toEqual([B1]);
      expect(r.commission).not.toBeNull();
      await expect(getPayCommissionReport(tx, c, q([B2]))).rejects.toBeInstanceOf(ForbiddenError);
    });
  });
});

describe("figures (AC1)", () => {
  it("approved and provisional pay per month and branch equal the seed, drafts never in approved", async () => {
    const c = ctx("owner");
    const r = await inRollback(c, (tx) => getPayCommissionReport(tx, c, q([B1, B2])));
    for (const b of [B1, B2])
      for (const month of ["2020-01", "2020-02"]) {
        const want = seedPay(b, month);
        expect(cell(r.pay.rows, b, month), `${b} ${month}`).toMatchObject({
          approvedVnd: want.approved,
          draftVnd: want.draft,
          approvedStatementCount: want.approvedCount,
          draftStatementCount: want.draftCount,
          provisional: want.draftCount > 0,
        });
      }
    expect(r.pay.total.approvedVnd).toBe([B1, B2].reduce((a, b) => a + seedPay(b, "2020-01").approved + seedPay(b, "2020-02").approved, 0));
    expect(r.pay.byMonth["2020-01"].provisional).toBe(false);
    expect(r.pay.byMonth["2020-02"].provisional).toBe(true);
  });

  it("counts unpriced lines of a taught session without a rate as provisional", async () => {
    const c = ctx("accountant");
    const r = await inRollback(c, async (tx) => {
      const [p] = await rows<{ id: string }>(tx, sql`insert into payroll_period (tenant_id, starts_on, ends_on) values (${A.id}, '2026-11-01', '2026-11-30') returning id`);
      await tx.execute(sql`select * from app_pay_build_statements(${p.id}::uuid, null::uuid)`);
      return getPayCommissionReport(tx, c, q([B1, B2], "2026-11", "2026-11"));
    });
    // Seed: a branch 2 teacher has taught two November sessions with no matching rate.
    expect(cell(r.pay.rows, B2, "2026-11")).toMatchObject({ unpricedLineCount: 2, provisional: true });
    expect(r.pay.total.unpricedLineCount).toBeGreaterThanOrEqual(2);
    expect(cell(r.pay.rows, B2, "2026-11").approvedVnd).toBe(0);
  });

  it("a reversed range or a bad month is a filter error (validation.invalid), not a refusal", async () => {
    const c = ctx("owner");
    await inRollback(c, async (tx) => {
      await expect(getPayCommissionReport(tx, c, q([B1], "2020-02", "2020-01"))).rejects.toBeInstanceOf(PayCommissionFilterError);
      await expect(getPayCommissionReport(tx, c, q([B1], "2020-13", "2020-14"))).rejects.toBeInstanceOf(PayCommissionFilterError);
    });
  });
});

describe("export (AC4)", () => {
  const sheetNames = (bytes: Uint8Array) => [...strFromU8(unzipSync(bytes)["xl/workbook.xml"]).matchAll(/<sheet [^>]*name="([^"]+)"/g)].map((m) => m[1]);
  const exported = (tx: Tx) => rows<{ action: string; branch_id: string; data: Record<string, unknown> }>(tx, sql`select action, branch_id::text as branch_id, data from audit_log where action in ('pay_report.exported', 'commission_report.exported') order by action, branch_id`);

  it("the owner's file has both sheets and one audit entry per branch per section, without amounts", async () => {
    const c = ctx("owner");
    const r = await inRollback(c, async (tx) => {
      const file = await buildPayCommissionFile(tx, c, q([B1, B2]), labels, undefined, new Date("2026-12-07T10:00:00Z"));
      return { file, entries: await exported(tx) };
    });
    expect(r.file.fileName).toBe("luong-hoa-hong-2020-01_2020-02-2026-12-07.xlsx");
    expect(sheetNames(r.file.bytes)).toEqual(["Lương giáo viên", "Hoa hồng"]);
    expect(r.entries.map((e) => `${e.action}@${e.branch_id}`).sort()).toEqual(
      ["commission_report.exported", "pay_report.exported"].flatMap((a) => [B1, B2].map((b) => `${a}@${b}`)).sort(),
    );
    for (const e of r.entries) {
      expect(e.data).toMatchObject({ month: "2020-01", toMonth: "2020-02", branchCount: 2 });
      expect(Object.keys(e.data).some((k) => /vnd|amount/i.test(k))).toBe(false);
    }
    const pay = r.entries.filter((e) => e.action === "pay_report.exported");
    for (const e of pay) expect(e.data).toMatchObject({ rows: 2, includesDraft: true });
  });

  it("HR's file has the pay sheet only and writes pay_report.exported only", async () => {
    const c = ctx("hr");
    const r = await inRollback(c, async (tx) => {
      const file = await buildPayCommissionFile(tx, c, q(c.branchIds), labels);
      await setRequestContext(tx, ctx("owner"));
      return { file, entries: await exported(tx) };
    });
    expect(sheetNames(r.file.bytes)).toEqual(["Lương giáo viên"]);
    expect(strFromU8(unzipSync(r.file.bytes)["xl/sharedStrings.xml"])).not.toContain("Hoa hồng");
    expect(r.entries.length).toBe(c.branchIds.length);
    expect(r.entries.every((e) => e.action === "pay_report.exported")).toBe(true);
  });

  it("a refused export writes nothing", async () => {
    await inRollback(ctx("sales"), async (tx) => {
      await expect(buildPayCommissionFile(tx, ctx("sales"), q([B1]), labels)).rejects.toBeInstanceOf(ForbiddenError);
      await setRequestContext(tx, ctx("owner"));
      expect(await exported(tx)).toEqual([]);
    });
  });
});
