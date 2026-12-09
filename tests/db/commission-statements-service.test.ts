// Monthly commission statements, service level (issue #153): build, list, detail, discard, approve, the
// approvals list and the exports, as the APP role against the seed (tenant A, and tenant B for isolation).
// The database layer (build totals, tier, late lines, lock, policies) is in commission-statements.test.ts;
// here: what the service answers and audits per role. The accrual job runs as the system actor. Every case
// rolls back.
import { createTranslator } from "next-intl";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import messages from "../../messages/vi.json";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { makeStatementExportLabels } from "@/features/commission-statements/labels";
import {
  type BuiltStatement,
  approveCommissionStatement,
  buildCommissionStatements,
  discardCommissionStatement,
  exportCommissionMonth,
  exportCommissionStatement,
  getCommissionStatement,
  listCommissionStatements,
  listStatementApprovals,
} from "@/features/commission-statements/service";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

type Ctx = PermissionContext & { branchIds: string[] };
const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole): Ctx => ({ tenantId: A.id, userId: user(role).id, role, branchIds: role === "owner" ? [B1, B2] : user(role).branchIds });
const SYSTEM: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] };
const SALES = user("sales").id;
const OWNER_ID = user("owner").id;
const OWNER = ctx("owner");
const ZONE = "Asia/Ho_Chi_Minh";
const labels = makeStatementExportLabels((k, v) => createTranslator({ locale: "vi", messages, namespace: "commissionStatements" })(k as never, v as never));

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: Ctx, fn: (tx: Tx) => Promise<T>): Promise<T> {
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
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);
async function refused(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
  } catch (e) {
    return e;
  }
  return null;
}
const data = <T,>(r: { ok: boolean; data?: T; error?: unknown }): T => {
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r.data as T;
};

/** `YYYY-MM` of this month and the previous one in the center's time zone. */
async function monthsOf(tx: Tx): Promise<{ THIS: string; PREV: string }> {
  const [r] = await rows<{ m: string; p: string }>(
    tx,
    sql`select to_char(date_trunc('month', now() at time zone ${ZONE}), 'YYYY-MM') as m,
               to_char(date_trunc('month', now() at time zone ${ZONE}) - interval '1 month', 'YYYY-MM') as p`,
  );
  return { THIS: r.m, PREV: r.p };
}
const clearDrafts = (tx: Tx) => tx.execute(sql`delete from commission_statement where status = 'draft'`);

async function newEnrolment(tx: Tx, branchId: string, salesperson: string): Promise<string> {
  const [s] = await rows<{ id: string }>(
    tx,
    sql`insert into student (tenant_id, branch_id, student_code, full_name)
        values (${A.id}, ${branchId}, ${`BH-${crypto.randomUUID().slice(0, 8)}`}, 'Học Viên Bảng Hoa Hồng (Mẫu)') returning id`,
  );
  const course = A.records.courses.find((c) => c.branchIds.includes(branchId))!;
  const [e] = await rows<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, salesperson_user_id)
        values (${A.id}, ${branchId}, ${s.id}, ${course.id}, current_date, ${course.sessionCount}, ${salesperson}) returning id`,
  );
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                       select ${A.id}, ${branchId}, ${e.id}, 1, f.fee_vnd, 10000000
                         from enrolment en left join course_fee f
                           on f.tenant_id = en.tenant_id and f.course_id = en.course_id and f.branch_id = en.branch_id
                        where en.id = ${e.id}`);
  return e.id;
}
async function pay(tx: Tx, enrolmentId: string, amount: number, paidAt?: string): Promise<void> {
  await tx.execute(
    sql`select payment_id from app_record_payment(${enrolmentId}::uuid, ${amount}::bigint, 'cash',
          ${paidAt ?? new Date(Date.now() - 3600_000).toISOString()}::timestamptz, ${paidAt ? "Thu muộn (mẫu)" : null}::text, true,
          ${crypto.randomUUID()}::uuid)`,
  );
}
async function accrue(tx: Tx, back: RequestContext): Promise<void> {
  await as(tx, SYSTEM);
  await tx.execute(sql`select * from app_commission_accrue_pending(200::integer)`);
  await as(tx, back);
}
const midMonth = (month: string) => `${month}-15T05:00:00Z`;

/** As the owner: one salesperson's payment in last month, accrued; returns the enrolment. */
async function lastMonthLine(tx: Tx, salesperson = SALES, amount = 2_000_000): Promise<{ e: string; PREV: string; THIS: string }> {
  const { PREV, THIS } = await monthsOf(tx);
  await clearDrafts(tx);
  const e = await newEnrolment(tx, B2, salesperson);
  await pay(tx, e, amount, midMonth(PREV));
  await accrue(tx, OWNER);
  return { e, PREV, THIS };
}
const mine = (built: { statements: BuiltStatement[] }, who = SALES) => built.statements.find((s) => s.salesUserId === who)!;

describe("build (AC1)", () => {
  it("builds one draft per salesperson, audits each with the allowlisted metadata, and lists the totals", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const { PREV } = await lastMonthLine(tx);
      await as(tx, ctx("accountant"));
      const built = data(await buildCommissionStatements({ tx }, ctx("accountant"), { month: PREV, branchId: B2 }));
      const list = data(await listCommissionStatements({ tx }, ctx("accountant"), { month: PREV }));
      const entries = await rows<{ action: string; metadata: Record<string, unknown>; entity_id: string; branch_id: string }>(
        tx,
        sql`select action, data as metadata, entity_id, branch_id from audit_log where action = 'commission_statement.built' order by id`,
      );
      const rebuilt = data(await buildCommissionStatements({ tx }, ctx("accountant"), { month: PREV, branchId: B2 }));
      return { built, list, entries, rebuilt, PREV };
    });
    const b = mine(r.built);
    expect(r.built.statements.length).toBeGreaterThan(0);
    const summary = r.list.statements.find((s) => s.id === b.statementId)!;
    expect(summary).toMatchObject({ status: "draft", month: r.PREV, branchId: B2, salesUserId: SALES, version: 2 });
    expect(summary.totalVnd).toBe(summary.linesTotalVnd + summary.tierBonusVnd);
    expect(r.list.buildableBranchIds).toEqual(expect.arrayContaining([B1, B2]));
    // One `.built` entry per statement, with exactly the allowlisted keys.
    expect(r.entries).toHaveLength(r.built.statements.length);
    const entry = r.entries.find((e) => e.entity_id === b.statementId)!;
    expect(entry.branch_id).toBe(B2);
    expect(Object.keys(entry.metadata).sort()).toEqual(
      ["addedLineCount", "created", "lineCount", "periodMonth", "revenueVnd", "linesTotalVnd", "salesUserId", "tierBonusVnd", "tierRuleId", "totalVnd", "version"].sort(),
    );
    expect(entry.metadata).toMatchObject({ periodMonth: `${r.PREV}-01`, salesUserId: SALES, created: true, lineCount: b.lineCount, totalVnd: b.totalVnd });
    // A rebuild is the same draft, not created, with the version bumped.
    expect(mine(r.rebuilt)).toMatchObject({ statementId: b.statementId, created: false });
    expect(mine(r.rebuilt).version).toBe(b.version + 1);
  });

  it("answers the database's refusals: a future month, an earlier draft; a bad month; a bad branch is 403", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const { PREV, THIS } = await lastMonthLine(tx);
      const future = await buildCommissionStatements({ tx }, OWNER, { month: "2999-01", branchId: B2 });
      data(await buildCommissionStatements({ tx }, OWNER, { month: PREV, branchId: B2 }));
      const earlier = await buildCommissionStatements({ tx }, OWNER, { month: THIS, branchId: B2 });
      const badMonth = await buildCommissionStatements({ tx }, OWNER, { month: "2026-13", branchId: B2 });
      const otherBranch = await refused(() => buildCommissionStatements({ tx }, ctx("accountant"), { month: PREV, branchId: crypto.randomUUID() }));
      return { future, earlier, badMonth, otherBranch };
    });
    expect(r.future).toMatchObject({ ok: false, error: { code: "commission_statement.month_future" } });
    expect(r.earlier).toMatchObject({ ok: false, error: { code: "commission_statement.earlier_draft" } });
    expect(r.badMonth).toMatchObject({ ok: false, error: { code: "commission.month_invalid" } });
    expect(r.otherBranch).toBeInstanceOf(ForbiddenError);
  });
});

describe("build: a skipped month (row 178)", () => {
  it("answers earlier_month_unbuilt with the month to build first; the Vietnamese text names it", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const { PREV, THIS } = await lastMonthLine(tx);
      const skipped = await buildCommissionStatements({ tx }, ctx("accountant"), { month: THIS, branchId: B2 });
      // Built and approved, the month is no longer skipped.
      const built = mine(data(await buildCommissionStatements({ tx }, OWNER, { month: PREV, branchId: B2 })));
      data(await approveCommissionStatement({ tx }, OWNER, { statementId: built.statementId, version: built.version }));
      const after = await buildCommissionStatements({ tx }, OWNER, { month: THIS, branchId: B2 });
      return { PREV, skipped, after };
    });
    const [year, month] = r.PREV.split("-");
    expect(r.skipped).toEqual({ ok: false, error: { code: "commission_statement.earlier_month_unbuilt", meta: { month, year } } });
    const te = createTranslator({ locale: "vi", messages, namespace: "errors" });
    expect(te("commission_statement.earlier_month_unbuilt", { month, year })).toContain(`tháng ${month}/${year}`);
    expect(r.after.ok).toBe(true);
  });
});

describe("approve (AC2)", () => {
  it("the owner approves: locked, version bumped, audited; the salesperson then sees it; a second approval is locked", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const { PREV } = await lastMonthLine(tx);
      const built = mine(data(await buildCommissionStatements({ tx }, OWNER, { month: PREV, branchId: B2 })));
      const before = data(await getCommissionStatement({ tx }, OWNER, { statementId: built.statementId }));
      const approved = data(await approveCommissionStatement({ tx }, OWNER, { statementId: built.statementId, version: built.version }));
      const entry = await rows<{ metadata: Record<string, unknown>; branch_id: string }>(
        tx,
        sql`select data as metadata, branch_id from audit_log where action = 'commission_statement.approved' and entity_id = ${built.statementId}`,
      );
      const again = await approveCommissionStatement({ tx }, OWNER, { statementId: built.statementId, version: built.version + 1 });
      const discard = await discardCommissionStatement({ tx }, OWNER, { statementId: built.statementId, version: built.version + 1 });
      const rebuild = await buildCommissionStatements({ tx }, OWNER, { month: PREV, branchId: B2 });
      await as(tx, ctx("sales"));
      const sales = ctx("sales");
      const detail = data(await getCommissionStatement({ tx }, sales, { statementId: built.statementId }));
      const list = data(await listCommissionStatements({ tx }, sales, { month: PREV }));
      return { built, before, approved, entry, again, discard, rebuild, detail, list };
    });
    expect(r.before.canApprove).toBe(true);
    expect(r.approved).toMatchObject({ status: "approved", version: r.built.version + 1, totalVnd: r.before.totalVnd });
    expect(r.approved.approvedAt).not.toBeNull();
    expect(r.entry).toHaveLength(1);
    expect(r.entry[0].branch_id).toBe(B2);
    expect(r.entry[0].metadata).toMatchObject({ salesUserId: SALES, version: r.built.version, totalVnd: r.before.totalVnd, lineCount: r.before.lineCount });
    expect(r.again).toMatchObject({ ok: false, error: { code: "commission_statement.locked" } });
    expect(r.discard).toMatchObject({ ok: false, error: { code: "commission_statement.locked" } });
    // The approved statement is not rebuilt: the build returns nothing for this salesperson.
    expect(r.rebuild.ok && r.rebuild.data.statements.some((s) => s.salesUserId === SALES)).toBe(false);
    expect(r.detail.status).toBe("approved");
    expect(r.detail.canApprove).toBe(false);
    expect(r.detail.unfiledSinceBuild).toBe(0);
    expect(r.list.statements.map((s) => s.id)).toContain(r.built.statementId);
    expect(r.list.statements.every((s) => s.salesUserId === SALES && s.status === "approved")).toBe(true);
  });

  it("a wrong version is stale; the month still open is month_open; a line filed since the build is tier_stale until rebuilt", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const { PREV, THIS, e } = await lastMonthLine(tx);
      // A tier rule so a new line changes the bonus.
      await tx.execute(sql`insert into commission_rule (tenant_id, branch_id, kind, threshold_vnd, percent_bp, from_month)
                           values (${A.id}, ${B2}, 'tier_bonus', 1, 100, ${`${PREV}-01`}::date)`);
      const built = mine(data(await buildCommissionStatements({ tx }, OWNER, { month: PREV, branchId: B2 })));
      const stale = await approveCommissionStatement({ tx }, OWNER, { statementId: built.statementId, version: built.version + 5 });
      // The tier is stale after another line is filed on the draft by hand.
      await pay(tx, e, 1_000_000, midMonth(PREV));
      await accrue(tx, OWNER);
      await tx.execute(sql`update commission_line set statement_id = ${built.statementId}
                            where branch_id = ${B2} and sales_user_id = ${SALES} and statement_id is null and earned_on < ${`${THIS}-01`}::date`);
      const tierStale = await approveCommissionStatement({ tx }, OWNER, { statementId: built.statementId, version: built.version });
      return { stale, tierStale };
    });
    expect(r.stale).toMatchObject({ ok: false, error: { code: "commission_statement.stale" } });
    expect(r.tierStale).toMatchObject({ ok: false, error: { code: "commission_statement.tier_stale" } });
  });

  it("refuses to approve a statement of a month that has not ended", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const { THIS } = await monthsOf(tx);
      await clearDrafts(tx);
      const e = await newEnrolment(tx, B2, SALES);
      await pay(tx, e, 1_000_000);
      await accrue(tx, OWNER);
      const built = mine(data(await buildCommissionStatements({ tx }, OWNER, { month: THIS, branchId: B2 })));
      const detail = data(await getCommissionStatement({ tx }, OWNER, { statementId: built.statementId }));
      const approve = await approveCommissionStatement({ tx }, OWNER, { statementId: built.statementId, version: built.version });
      return { detail, approve };
    });
    expect(r.detail).toMatchObject({ monthEnded: false, canApprove: false });
    expect(r.approve).toMatchObject({ ok: false, error: { code: "commission_statement.month_open" } });
  });

  it("the accountant, branch manager, sales, HR and teacher cannot approve (403)", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const { PREV } = await lastMonthLine(tx);
      const built = mine(data(await buildCommissionStatements({ tx }, OWNER, { month: PREV, branchId: B2 })));
      const out: Record<string, unknown> = {};
      for (const role of ["accountant", "branch_manager", "sales", "hr", "teacher"] as const) {
        await as(tx, ctx(role));
        out[role] = await refused(() => approveCommissionStatement({ tx }, ctx(role), { statementId: built.statementId, version: built.version }));
      }
      return out;
    });
    for (const role of ["accountant", "branch_manager", "sales", "hr", "teacher"]) expect(r[role], role).toBeInstanceOf(ForbiddenError);
  });
});

describe("approvals list", () => {
  it("lists drafts of ended months for the owner, oldest first, and refuses everyone else", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const { PREV } = await lastMonthLine(tx);
      const built = mine(data(await buildCommissionStatements({ tx }, OWNER, { month: PREV, branchId: B2 })));
      const list = data(await listStatementApprovals({ tx }, OWNER, {}));
      const other: Record<string, unknown> = {};
      for (const role of ["accountant", "branch_manager", "sales", "hr", "teacher"] as const) {
        await as(tx, ctx(role));
        other[role] = await refused(() => listStatementApprovals({ tx }, ctx(role), {}));
      }
      return { built, list, other };
    });
    expect(r.list.statements.map((s) => s.id)).toContain(r.built.statementId);
    const months = r.list.statements.map((s) => s.month);
    expect(months).toEqual([...months].sort());
    expect(r.list.statements.every((s) => s.status === "draft")).toBe(true);
    for (const role of ["accountant", "branch_manager", "sales", "hr", "teacher"]) expect(r.other[role], role).toBeInstanceOf(ForbiddenError);
  });
});

describe("discard", () => {
  it("releases the lines, writes the entry, and is stale on a wrong version; the accountant may, a branch manager may not", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const { PREV } = await lastMonthLine(tx);
      const built = mine(data(await buildCommissionStatements({ tx }, ctx("accountant"), { month: PREV, branchId: B2 })));
      await as(tx, ctx("accountant"));
      const bm = await refused(() => discardCommissionStatement({ tx }, ctx("branch_manager"), { statementId: built.statementId, version: built.version }));
      const stale = await discardCommissionStatement({ tx }, ctx("accountant"), { statementId: built.statementId, version: built.version + 1 });
      const done = data(await discardCommissionStatement({ tx }, ctx("accountant"), { statementId: built.statementId, version: built.version }));
      const left = await rows<{ n: number }>(tx, sql`select count(*)::int as n from commission_statement where id = ${built.statementId}`);
      const unfiled = await rows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from commission_line where branch_id = ${B2} and sales_user_id = ${SALES} and statement_id is null`,
      );
      const entry = await rows<{ metadata: Record<string, unknown> }>(
        tx,
        sql`select data as metadata from audit_log where action = 'commission_statement.discarded' and entity_id = ${built.statementId}`,
      );
      const gone = await getCommissionStatement({ tx }, ctx("accountant"), { statementId: built.statementId });
      return { built, bm, stale, done, left, unfiled, entry, gone };
    });
    expect(r.bm).toBeInstanceOf(ForbiddenError);
    expect(r.stale).toMatchObject({ ok: false, error: { code: "commission_statement.stale" } });
    expect(r.done.releasedLineCount).toBe(r.built.lineCount);
    expect(r.left[0].n).toBe(0);
    expect(r.unfiled[0].n).toBeGreaterThanOrEqual(r.built.lineCount);
    expect(r.entry).toHaveLength(1);
    expect(Object.keys(r.entry[0].metadata).sort()).toEqual(["lineCount", "periodMonth", "salesUserId", "totalVnd"]);
    expect(r.entry[0].metadata).toMatchObject({ lineCount: r.built.lineCount, totalVnd: r.built.totalVnd });
    expect(r.gone).toMatchObject({ ok: false, error: { code: "commission_statement.not_found" } });
  });
});

describe("detail and new lines since the last build", () => {
  it("counts lines accrued since the build, marks late lines carried over, hides rule columns from sales until the setting", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const { PREV, THIS, e } = await lastMonthLine(tx);
      const built = mine(data(await buildCommissionStatements({ tx }, OWNER, { month: PREV, branchId: B2 })));
      await pay(tx, e, 500_000, midMonth(PREV));
      await accrue(tx, OWNER);
      const draft = data(await getCommissionStatement({ tx }, OWNER, { statementId: built.statementId }));
      const bm = await getCommissionStatement({ tx }, ctx("branch_manager"), { statementId: built.statementId });
      const accountant = data(await getCommissionStatement({ tx }, ctx("accountant"), { statementId: built.statementId }));
      // Approve, then a late line of the approved month lands in the next month's statement as carried over.
      data(await approveCommissionStatement({ tx }, OWNER, { statementId: built.statementId, version: built.version }));
      await pay(tx, e, 400_000, midMonth(PREV));
      await accrue(tx, OWNER);
      const next = mine(data(await buildCommissionStatements({ tx, now: () => new Date() }, OWNER, { month: THIS, branchId: B2 })));
      const nextDetail = data(await getCommissionStatement({ tx }, OWNER, { statementId: next.statementId }));
      await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'commission.sales_see_rules', 'false'::jsonb)
                           on conflict (tenant_id, key) do update set value = excluded.value`);
      await as(tx, ctx("sales"));
      const approved = data(await getCommissionStatement({ tx }, ctx("sales"), { statementId: built.statementId }));
      await as(tx, OWNER);
      await tx.execute(sql`update tenant_setting set value = 'true'::jsonb where tenant_id = ${A.id} and key = 'commission.sales_see_rules'`);
      await as(tx, ctx("sales"));
      const shown = data(await getCommissionStatement({ tx }, ctx("sales"), { statementId: built.statementId }));
      return { built, draft, bm, accountant, nextDetail, approved, shown };
    });
    expect(r.draft.unfiledSinceBuild).toBeGreaterThan(0);
    expect(r.draft.canRebuild && r.draft.canDiscard).toBe(true);
    expect(r.draft.lines.map((l) => l.earnedOn)).toEqual([...r.draft.lines.map((l) => l.earnedOn)].sort());
    expect(r.draft.lines.some((l) => l.percentBp !== null)).toBe(true);
    // A branch manager of branch 1 does not hold branch 2: 404-shaped, not 403.
    expect(r.bm).toMatchObject({ ok: false, error: { code: "commission_statement.not_found" } });
    expect(r.accountant.canApprove).toBe(false);
    expect(r.nextDetail.lines.some((l) => l.carriedOver)).toBe(true);
    for (const l of r.approved.lines) expect([l.percentBp, l.fixedVnd]).toEqual([null, null]);
    expect(r.approved.unfiledSinceBuild).toBe(0);
    expect(r.shown.lines.some((l) => l.percentBp !== null)).toBe(true);
  });
});

describe("tier rule visibility", () => {
  it("sales get the tier bonus of their approved statement, but its rule (id, threshold, rate) only when the setting shows rules", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const { PREV } = await monthsOf(tx);
      const [rule] = await rows<{ id: string }>(
        tx,
        sql`insert into commission_rule (tenant_id, branch_id, kind, threshold_vnd, amount_vnd, from_month)
            values (${A.id}, ${B2}, 'tier_bonus', 1, 250000, ${`${PREV}-01`}::date) returning id`,
      );
      await lastMonthLine(tx);
      const built = mine(data(await buildCommissionStatements({ tx }, OWNER, { month: PREV, branchId: B2 })));
      data(await approveCommissionStatement({ tx }, OWNER, { statementId: built.statementId, version: built.version }));
      const setRules = (on: boolean) =>
        tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'commission.sales_see_rules', ${JSON.stringify(on)}::jsonb)
                       on conflict (tenant_id, key) do update set value = excluded.value`);
      await setRules(false);
      const owner = data(await getCommissionStatement({ tx }, OWNER, { statementId: built.statementId }));
      await as(tx, ctx("sales"));
      const hidden = data(await getCommissionStatement({ tx }, ctx("sales"), { statementId: built.statementId }));
      await as(tx, OWNER);
      await setRules(true);
      await as(tx, ctx("sales"));
      const shown = data(await getCommissionStatement({ tx }, ctx("sales"), { statementId: built.statementId }));
      return { rule: rule.id, owner, hidden, shown };
    });
    expect(r.owner.tier).toEqual({ ruleId: r.rule, thresholdVnd: 1, percentBp: null, amountVnd: 250000 });
    expect(r.hidden.tier).toEqual({ ruleId: null, thresholdVnd: null, percentBp: null, amountVnd: null });
    expect(r.hidden.tierBonusVnd).toBe(250000);
    expect(r.shown.tier).toEqual(r.owner.tier);
  });
});

describe("who sees what (AC3, AC4)", () => {
  it("sales: a draft or someone else's statement is not_found, like a missing id; the list holds only their own approved ones", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const { PREV } = await lastMonthLine(tx);
      // The owner is credited on a second enrolment, so there is a statement that is not the salesperson's.
      const eo = await newEnrolment(tx, B2, OWNER_ID);
      await pay(tx, eo, 1_000_000, midMonth(PREV));
      await accrue(tx, OWNER);
      const built = data(await buildCommissionStatements({ tx }, OWNER, { month: PREV, branchId: B2 }));
      const draftMine = mine(built).statementId;
      const others = mine(built, OWNER_ID).statementId;
      for (const s of built.statements) {
        // Approve everything but the salesperson's own draft.
        if (s.statementId !== draftMine) data(await approveCommissionStatement({ tx }, OWNER, { statementId: s.statementId, version: s.version }));
      }
      const sales = ctx("sales");
      await as(tx, sales);
      return {
        draftMine,
        others,
        draft: await getCommissionStatement({ tx }, sales, { statementId: draftMine }),
        theirs: await getCommissionStatement({ tx }, sales, { statementId: others }),
        missing: await getCommissionStatement({ tx }, sales, { statementId: crypto.randomUUID() }),
        list: data(await listCommissionStatements({ tx }, sales, { month: PREV })),
        branch: await refused(() => listCommissionStatements({ tx }, sales, { month: PREV, branchId: B1 })),
        exportDraft: await exportCommissionStatement({ tx }, sales, { statementId: draftMine, format: "pdf" }, labels),
        exportTheirs: await exportCommissionStatement({ tx }, sales, { statementId: others, format: "xlsx" }, labels),
        month: await refused(() => exportCommissionMonth({ tx }, sales, { month: PREV, branchId: B2 }, labels)),
        build: await refused(() => buildCommissionStatements({ tx }, sales, { month: PREV, branchId: B2 })),
      };
    });
    for (const x of [r.draft, r.theirs, r.missing, r.exportDraft, r.exportTheirs]) expect(x).toMatchObject({ ok: false, error: { code: "commission_statement.not_found" } });
    expect(r.list.statements).toEqual([]);
    expect(r.branch).toBeInstanceOf(ForbiddenError);
    expect(r.month).toBeInstanceOf(ForbiddenError);
    expect(r.build).toBeInstanceOf(ForbiddenError);
  });

  it("a branch manager reads the draft of their branch but cannot build, discard or approve; the other branch is not_found", async () => {
    const bm = ctx("branch_manager");
    const r = await inRollback(OWNER, async (tx) => {
      const { PREV } = await lastMonthLine(tx); // branch 2: not the manager's
      const e1 = await newEnrolment(tx, B1, SALES);
      await pay(tx, e1, 1_000_000, midMonth(PREV));
      await accrue(tx, OWNER);
      const b1 = data(await buildCommissionStatements({ tx }, OWNER, { month: PREV, branchId: B1 }));
      const b2 = data(await buildCommissionStatements({ tx }, OWNER, { month: PREV, branchId: B2 }));
      await as(tx, bm);
      const seen = await getCommissionStatement({ tx }, bm, { statementId: mine(b1).statementId });
      return {
        seen,
        otherBranch: await getCommissionStatement({ tx }, bm, { statementId: mine(b2).statementId }),
        list: data(await listCommissionStatements({ tx }, bm, { month: PREV })),
        listOther: await refused(() => listCommissionStatements({ tx }, bm, { month: PREV, branchId: B2 })),
        build: await refused(() => buildCommissionStatements({ tx }, bm, { month: PREV, branchId: B1 })),
        discard: await refused(() => discardCommissionStatement({ tx }, bm, { statementId: mine(b1).statementId, version: 2 })),
        exported: await exportCommissionStatement({ tx }, bm, { statementId: mine(b1).statementId, format: "xlsx" }, labels),
      };
    });
    const seen = data(r.seen);
    expect(seen).toMatchObject({ status: "draft", branchId: B1, canRebuild: false, canDiscard: false, canApprove: false });
    expect(r.otherBranch).toMatchObject({ ok: false, error: { code: "commission_statement.not_found" } });
    expect(r.list.statements.length).toBeGreaterThan(0);
    expect(r.list.statements.every((s) => s.branchId === B1)).toBe(true);
    expect(r.list.buildableBranchIds).toEqual([]);
    for (const x of [r.listOther, r.build, r.discard]) expect(x).toBeInstanceOf(ForbiddenError);
    expect(data(r.exported).filename).toMatch(/^hoa-hong-\d{4}-\d{2}-[0-9a-f]{8}\.xlsx$/);
  });

  it("HR and teachers get 403 from every entry point", async () => {
    for (const role of ["hr", "teacher"] as const) {
      const c = ctx(role);
      const id = crypto.randomUUID();
      const out = await inRollback(c, async (tx) => [
        await refused(() => listCommissionStatements({ tx }, c, {})),
        await refused(() => getCommissionStatement({ tx }, c, { statementId: id })),
        await refused(() => buildCommissionStatements({ tx }, c, { month: "2026-11", branchId: B1 })),
        await refused(() => discardCommissionStatement({ tx }, c, { statementId: id, version: 1 })),
        await refused(() => approveCommissionStatement({ tx }, c, { statementId: id, version: 1 })),
        await refused(() => listStatementApprovals({ tx }, c, {})),
        await refused(() => exportCommissionStatement({ tx }, c, { statementId: id, format: "pdf" }, labels)),
        await refused(() => exportCommissionMonth({ tx }, c, { month: "2026-11", branchId: B1 }, labels)),
      ]);
      for (const e of out) expect(e, role).toBeInstanceOf(ForbiddenError);
    }
  });

  it("another center sees nothing of ours: its owner gets not_found for our statement and a list of its own rows only", async () => {
    const bOwner: Ctx = { tenantId: B.id, userId: B.users.find((u) => u.role === "owner")!.id, role: "owner", branchIds: B.branches.map((b) => b.id) };
    const real = await inRollback(OWNER, async (tx) => {
      const { PREV } = await lastMonthLine(tx);
      const s = mine(data(await buildCommissionStatements({ tx }, OWNER, { month: PREV, branchId: B2 }))).statementId;
      // Same transaction, tenant B's context: row-level security hides it.
      await as(tx, bOwner);
      return {
        get: await getCommissionStatement({ tx }, bOwner, { statementId: s }),
        approve: await approveCommissionStatement({ tx }, bOwner, { statementId: s, version: 2 }),
        discard: await discardCommissionStatement({ tx }, bOwner, { statementId: s, version: 2 }),
        exported: await exportCommissionStatement({ tx }, bOwner, { statementId: s, format: "xlsx" }, labels),
        list: data(await listCommissionStatements({ tx }, bOwner, {})),
      };
    });
    for (const x of [real.get, real.approve, real.discard, real.exported]) expect(x).toMatchObject({ ok: false, error: { code: "commission_statement.not_found" } });
    // Center B's own seeded statements only: none of ours (ids and branches).
    for (const st of real.list.statements) expect(B.branches.map((b) => b.id)).toContain(st.branchId);
  });
});

describe("export (AC2)", () => {
  it("writes the exported entry before the bytes, for xlsx and pdf, and refuses another format; the month file includes drafts", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const { PREV } = await lastMonthLine(tx);
      const built = mine(data(await buildCommissionStatements({ tx }, OWNER, { month: PREV, branchId: B2 })));
      const xlsx = data(await exportCommissionStatement({ tx }, OWNER, { statementId: built.statementId, format: "xlsx" }, labels));
      const pdf = data(await exportCommissionStatement({ tx }, ctx("accountant"), { statementId: built.statementId, format: "pdf" }, labels));
      const bad = await exportCommissionStatement({ tx }, OWNER, { statementId: built.statementId, format: "docx" }, labels);
      const month = data(await exportCommissionMonth({ tx }, OWNER, { month: PREV, branchId: B2 }, labels));
      const entries = await rows<{ entity_type: string; entity_id: string; metadata: Record<string, unknown> }>(
        tx,
        sql`select entity_type, entity_id, data as metadata from audit_log where action = 'commission_statement.exported' order by id`,
      );
      return { built, xlsx, pdf, bad, month, entries, PREV };
    });
    expect(r.xlsx.contentType).toContain("spreadsheetml");
    expect(Buffer.from(r.xlsx.bytes.slice(0, 2)).toString()).toBe("PK");
    expect(r.pdf.contentType).toBe("application/pdf");
    expect(Buffer.from(r.pdf.bytes.slice(0, 5)).toString()).toBe("%PDF-");
    expect(r.xlsx.filename).toBe(`hoa-hong-${r.PREV}-${r.built.statementId.slice(0, 8)}.xlsx`);
    expect(r.bad).toMatchObject({ ok: false, error: { code: "commission_statement.format_invalid" } });
    expect(r.month.filename).toBe(`hoa-hong-${r.PREV}-${B2.slice(0, 8)}.xlsx`);
    expect(r.entries).toHaveLength(3);
    expect(r.entries[0]).toMatchObject({ entity_type: "commission_statement", entity_id: r.built.statementId });
    expect(r.entries[0].metadata).toEqual({ format: "xlsx", scope: "statement", periodMonth: `${r.PREV}-01`, statementCount: 1, salesUserId: SALES, includesDraft: true });
    expect(r.entries[1].metadata).toMatchObject({ format: "pdf" });
    expect(r.entries[2]).toMatchObject({ entity_type: "branch", entity_id: B2 });
    expect(r.entries[2].metadata).toMatchObject({ scope: "month", salesUserId: null, includesDraft: true });
    expect((r.entries[2].metadata as { statementCount: number }).statementCount).toBeGreaterThan(0);
  });

  it("sales export their own approved statement as xlsx and pdf", async () => {
    const r = await inRollback(OWNER, async (tx) => {
      const { PREV } = await lastMonthLine(tx);
      const built = mine(data(await buildCommissionStatements({ tx }, OWNER, { month: PREV, branchId: B2 })));
      data(await approveCommissionStatement({ tx }, OWNER, { statementId: built.statementId, version: built.version }));
      const sales = ctx("sales");
      await as(tx, sales);
      return {
        pdf: data(await exportCommissionStatement({ tx }, sales, { statementId: built.statementId, format: "pdf" }, labels)),
        xlsx: data(await exportCommissionStatement({ tx }, sales, { statementId: built.statementId, format: "xlsx" }, labels)),
      };
    });
    expect(Buffer.from(r.pdf.bytes.slice(0, 5)).toString()).toBe("%PDF-");
    expect(r.xlsx.bytes.length).toBeGreaterThan(100);
  });
});
