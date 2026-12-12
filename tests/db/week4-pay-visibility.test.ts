// Issue #155 AC4, database side: who reads which pay statements and lines. Runs as the APP role (iem_app) against the
// seeded fake data: two statement periods far in the past (2020-01 approved, 2020-02 draft) with statements and lines at
// both branches for three teachers (see makePay in scripts/db/seed-data.mts). Rows are read straight from the tables
// (row-level security decides) and, for the teacher, through app_my_pay_statements / app_my_pay_statement_lines.
//   * owner, accountant and HR (both branches) read every statement and line, drafts included;
//   * HR limited to one branch reads that branch only;
//   * a branch manager reads their own branch's statements and lines only (drafts included);
//   * a teacher reads nothing from the tables and, through the functions, only their own APPROVED parts;
//   * sales read nothing, and another center's owner reads nothing.
// Nothing is written; every case rolls back.
import { sql, type SQL } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const seedUser = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, branchIds?: string[]): RequestContext => ({
  tenantId: A.id,
  userId: seedUser(role).id,
  role,
  branchIds: branchIds ?? (role === "owner" ? [B1, B2] : seedUser(role).branchIds),
});
const OWNER_B: RequestContext = { tenantId: B.id, userId: B.users.find((u) => u.role === "owner")!.id, role: "owner", branchIds: B.branches.map((b) => b.id) };

const P = A.records.pay;
const [APPROVED_PERIOD, DRAFT_PERIOD] = P.periods.map((p) => p.id);
const [T1] = A.records.schedule.teachers.map((t) => t.id);
const SEED_STATEMENTS = P.statements.map((s) => s.id);
const SEED_LINES = P.lines.map((l) => l.id);
const idsOf = (list: { id: string }[]) => list.map((r) => r.id).sort();
const sorted = (ids: string[]) => [...ids].sort();
const statementsAt = (branchIds: string[]) => sorted(P.statements.filter((s) => branchIds.includes(s.branchId)).map((s) => s.id));
const linesAt = (branchIds: string[]) => sorted(P.lines.filter((l) => branchIds.includes(l.branchId)).map((l) => l.id));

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
async function rows<T = Record<string, unknown>>(tx: Tx, q: SQL): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}

/** The seeded statements and lines the caller can read straight from the tables. */
async function readable(c: RequestContext) {
  return inRollback(c, async (tx) => ({
    statements: await rows<{ id: string }>(tx, sql`select id from pay_statement where id in ${SEED_STATEMENTS}`),
    lines: await rows<{ id: string }>(tx, sql`select id from pay_statement_line where id in ${SEED_LINES}`),
  }));
}

describe("the seed has what the matrix needs", () => {
  it("six statements and six lines over both branches, approved and draft", () => {
    expect(P.statements).toHaveLength(6);
    expect(P.lines).toHaveLength(6);
    expect(new Set(P.statements.map((s) => s.branchId))).toEqual(new Set([B1, B2]));
    expect(P.statements.filter((s) => s.approve)).toHaveLength(4);
    expect(P.statements.filter((s) => !s.approve)).toHaveLength(2);
    expect(statementsAt([B1])).not.toEqual(statementsAt([B2]));
  });
});

describe("tables: pay statements and lines by role (#155 AC4)", () => {
  for (const role of ["owner", "accountant", "hr"] as const) {
    it(`${role} reads every statement (approved and draft) and every line at both branches`, async () => {
      const r = await readable(ctx(role));
      expect(idsOf(r.statements)).toEqual(sorted(SEED_STATEMENTS));
      expect(idsOf(r.lines)).toEqual(sorted(SEED_LINES));
    });
  }

  it("HR and the accountant limited to one branch read that branch only", async () => {
    for (const role of ["hr", "accountant"] as const) {
      for (const branch of [B1, B2]) {
        const r = await readable(ctx(role, [branch]));
        expect(idsOf(r.statements), `${role} ${branch}`).toEqual(statementsAt([branch]));
        expect(idsOf(r.lines), `${role} ${branch}`).toEqual(linesAt([branch]));
        expect(r.statements.length, `${role} ${branch}`).toBeGreaterThan(0);
      }
    }
  });

  it("a branch manager reads their own branch's statements and lines (drafts included) and nothing of the other branch", async () => {
    const bm = ctx("branch_manager");
    expect(bm.branchIds).toEqual([B1]);
    const r = await readable(bm);
    expect(idsOf(r.statements)).toEqual(statementsAt([B1]));
    expect(idsOf(r.lines)).toEqual(linesAt([B1]));
    const draftAtB1 = P.statements.find((s) => !s.approve && s.branchId === B1)!;
    expect(r.statements.map((s) => s.id)).toContain(draftAtB1.id);
    for (const s of P.statements.filter((x) => x.branchId === B2)) expect(r.statements.map((x) => x.id)).not.toContain(s.id);
    for (const l of P.lines.filter((x) => x.branchId === B2)) expect(r.lines.map((x) => x.id)).not.toContain(l.id);
  });

  it("a branch manager cannot read the other branch by naming its id or a statement id", async () => {
    const other = P.statements.find((s) => s.branchId === B2)!;
    const r = await inRollback(ctx("branch_manager"), async (tx) => ({
      byBranch: await rows(tx, sql`select id from pay_statement where branch_id = ${B2} and id in ${SEED_STATEMENTS}`),
      byId: await rows(tx, sql`select id from pay_statement where id = ${other.id}`),
      linesById: await rows(tx, sql`select id from pay_statement_line where statement_id = ${other.id}`),
    }));
    expect(r).toEqual({ byBranch: [], byId: [], linesById: [] });
  });

  it("sales read no statement and no line", async () => {
    const r = await readable(ctx("sales"));
    expect(r).toEqual({ statements: [], lines: [] });
  });

  it("a teacher reads straight from the tables only their own approved statements and those lines, never a draft or another teacher's", async () => {
    const own = P.statements.filter((s) => s.teacherId === T1 && s.approve);
    expect(own.length).toBe(2);
    expect(P.statements.some((s) => s.teacherId === T1 && !s.approve)).toBe(true);
    const r = await readable(ctx("teacher"));
    expect(idsOf(r.statements)).toEqual(sorted(own.map((s) => s.id)));
    expect(idsOf(r.lines)).toEqual(sorted(P.lines.filter((l) => own.some((s) => s.id === l.statementId)).map((l) => l.id)));
  });

  it("another center's owner reads none of this center's statements or lines, by list or by id", async () => {
    const r = await inRollback(OWNER_B, async (tx) => ({
      all: await rows(tx, sql`select id from pay_statement where id in ${SEED_STATEMENTS}`),
      lines: await rows(tx, sql`select id from pay_statement_line where id in ${SEED_LINES}`),
      forged: await rows(tx, sql`select id from pay_statement where tenant_id = ${A.id}`),
    }));
    expect(r).toEqual({ all: [], lines: [], forged: [] });
  });
});

describe("a teacher through app_my_pay_statements (#155 AC4)", () => {
  const mine = P.statements.filter((s) => s.teacherId === T1);

  it("sees only their own approved parts (one per branch) with their own lines, never a draft or another teacher's", async () => {
    const r = await inRollback(ctx("teacher"), async (tx) => ({
      parts: await rows<{ statement_id: string; branch_id: string; period_id: string }>(tx, sql`select statement_id, branch_id, period_id from app_my_pay_statements()`),
      lines: await rows<{ statement_id: string; branch_id: string }>(tx, sql`select statement_id, branch_id from app_my_pay_statement_lines(${APPROVED_PERIOD}::uuid)`),
      draftLines: await rows(tx, sql`select statement_id from app_my_pay_statement_lines(${DRAFT_PERIOD}::uuid)`),
    }));
    const approvedMine = mine.filter((s) => s.approve && s.periodId === APPROVED_PERIOD);
    expect(approvedMine.map((s) => s.branchId).sort()).toEqual([B1, B2].sort());
    const seeded = r.parts.filter((p) => SEED_STATEMENTS.includes(p.statement_id));
    expect(sorted(seeded.map((p) => p.statement_id))).toEqual(sorted(approvedMine.map((s) => s.id)));
    // Not the draft period, not a statement of another teacher.
    expect(r.parts.some((p) => p.period_id === DRAFT_PERIOD)).toBe(false);
    const others = P.statements.filter((s) => s.teacherId !== T1).map((s) => s.id);
    for (const id of others) expect(r.parts.map((p) => p.statement_id)).not.toContain(id);
    // Lines: those of their approved parts only.
    const ownLines = P.lines.filter((l) => approvedMine.some((s) => s.id === l.statementId)).map((l) => l.statementId);
    expect(ownLines.length).toBeGreaterThan(0);
    expect(sorted(r.lines.map((l) => l.statement_id))).toEqual(sorted(ownLines));
    expect(r.draftLines).toEqual([]);
  });

  it("a login that is not a teacher is refused by both functions (42501 pay_own_teacher_only)", async () => {
    const refusal = async (c: RequestContext, q: SQL) =>
      inRollback(c, async (tx) => {
        try {
          await rows(tx, q);
          return null;
        } catch (e) {
          const err = e as { code?: string; constraint_name?: string; cause?: { code?: string; constraint_name?: string } };
          const c2 = err.cause ?? err;
          return { code: c2.code, constraint: c2.constraint_name };
        }
      });
    for (const role of ["sales", "owner", "hr", "accountant", "branch_manager"] as const) {
      const parts = await refusal(ctx(role), sql`select statement_id from app_my_pay_statements()`);
      const lines = await refusal(ctx(role), sql`select statement_id from app_my_pay_statement_lines(${APPROVED_PERIOD}::uuid)`);
      expect(parts, role).toEqual({ code: "42501", constraint: "pay_own_teacher_only" });
      expect(lines, role).toEqual({ code: "42501", constraint: "pay_own_teacher_only" });
    }
  });
});
