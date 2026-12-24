// Pay statement review, approval, exports and the teacher's own view (issue #143): addPayAdjustment,
// removePayAdjustment, approvePayStatements, setPayrollPeriodStatus ('approved'), listMyPayStatements, getMyPayStatement,
// exportPayrollPeriodXlsx and exportPayStatementPdf against the seeded database as the APP role. Every test runs in a
// transaction that is rolled back. The database side (guard, definer, row security) is in pay-approve.test.ts; here: who
// may do what (403 before anything is looked up, hidden rows 404), the audit entries and their metadata, the version
// checks, all-or-nothing approval, the error mapping, the branch manager's files and the teacher's view.
// Seed (see payroll-service.test.ts): November 2026 has taught sessions; calculated: teacher 1 at branch 1 (8 lines,
// 2.000.000) and branch 2 (4 lines, 1.000.000), teacher 2 at branch 1 (7 lines at 270.000), teacher 3 at branch 2
// (2 lines, no rate: unpriced). The seeded login teacher is teacher 1.
import { strFromU8, unzipSync } from "fflate";
import { sql, type SQL } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { exportPayrollPeriodXlsx, exportPayStatementPdf } from "@/features/payroll/export-service";
import { makePayrollExportLabels } from "@/features/payroll/labels";
import { getMyPayStatement, listMyPayStatements } from "@/features/payroll/my-pay";
import { addPayAdjustment, approvePayStatements, listCorrectableLines, removePayAdjustment } from "@/features/payroll/review";
import { calculatePayrollPeriod, createPayrollPeriod, getPayStatement, listPayStatements, mapPayrollError, setPayrollPeriodStatus } from "@/features/payroll/service";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import messages from "../../messages/vi.json";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const B2_NAME = A.branches[1].name;
type Ctx = PermissionContext & { branchIds: string[] };
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, branchIds?: string[]): Ctx => ({
  tenantId: A.id,
  userId: user(role).id,
  role,
  branchIds: branchIds ?? (role === "owner" ? A.branches.map((b) => b.id) : user(role).branchIds),
});
const OWNER_B: Ctx = { tenantId: B.id, userId: B.users.find((u) => u.role === "owner")!.id, role: "owner", branchIds: B.branches.map((b) => b.id) };
const [T1, T2, T3] = A.records.schedule.teachers.map((t) => t.id);
const [PERIOD_APPROVED, PERIOD_OPEN] = A.records.pay.periods.map((p) => p.id);
const T1_RATE_B1 = A.records.pay.rates[0].id;
const TZ = "Asia/Ho_Chi_Minh";
const NOV = { startsOn: "2026-11-01", endsOn: "2026-11-30" };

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
const as = (tx: Tx, c: Ctx) => setRequestContext(tx, c);
async function rows<T>(tx: Tx, q: SQL): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
async function refused(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
  } catch (e) {
    return e;
  }
  return null;
}
const isForbidden = (e: unknown) => e instanceof ForbiddenError;
const okData = <T,>(r: { ok: boolean; data?: T; error?: unknown }): T => {
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r.data as T;
};
const err = (r: { ok: boolean; error?: { code: string; meta?: Record<string, unknown>; fields?: Record<string, string> } }) => {
  expect(r.ok).toBe(false);
  return r.error!;
};
const errCode = (r: { ok: boolean; error?: { code: string } }) => err(r).code;
const audits = (tx: Tx, action: string) =>
  rows<{ branch_id: string | null; entity_id: string; entity_type: string; metadata: Record<string, unknown> }>(tx, sql`select branch_id, entity_id, entity_type, data as metadata from audit_log where action = ${action} order by id`);

const labels = makePayrollExportLabels((k, v) => {
  let text = k.split(".").reduce<unknown>((o, p) => (o as Record<string, unknown>)[p], (messages as unknown as { payroll: { export: unknown } }).payroll.export) as string;
  for (const [name, value] of Object.entries(v ?? {})) text = text.replace(`{${name}}`, String(value));
  return text;
});

const HR = ctx("hr");
const OWNER = ctx("owner");
const BM = ctx("branch_manager");
const TEACHER = ctx("teacher");
const SALES = ctx("sales");
const ACCOUNTANT = ctx("accountant");

type Built = { periodId: string; part: (teacher: string, branch: string) => { statementId: string; version: number; totalVnd: number } };
/** A November period, calculated by HR; the caller keeps the HR context. */
async function built(tx: Tx): Promise<Built> {
  const periodId = okData(await createPayrollPeriod({ tx }, HR, NOV)).periodId;
  const calc = okData(await calculatePayrollPeriod({ tx }, HR, { periodId }));
  return { periodId, part: (t, b) => calc.parts.find((p) => p.teacherId === t && p.branchId === b)! };
}
const bonus = (b: Built, over: Record<string, unknown> = {}) => ({
  periodId: b.periodId,
  teacherId: T1,
  branchId: B1,
  statementVersion: b.part(T1, B1).version,
  kind: "bonus",
  amountVnd: 500_000,
  note: "Thưởng chuyên cần (mẫu)",
  ...over,
});

describe("who may adjust, approve and export (AC5)", () => {
  it("sales, teachers and branch managers are refused (403) by the write services; hidden rows are not found", async () => {
    const b = await inRollback(HR, built);
    for (const c of [SALES, TEACHER, BM]) {
      const r = await inRollback(c, async (tx) => ({
        add: await refused(() => addPayAdjustment({ tx }, c, bonus(b, { statementVersion: 1 }))),
        remove: await refused(() => removePayAdjustment({ tx }, c, { lineId: A.records.pay.lines[0].id, statementVersion: 1 })),
        approve: await refused(() => approvePayStatements({ tx }, c, { parts: [{ statementId: A.records.pay.statements[4].id, version: 1 }] })),
        period: await refused(() => setPayrollPeriodStatus({ tx }, c, { periodId: PERIOD_OPEN, version: 1, status: "in_review" })),
      }));
      for (const [name, e] of Object.entries(r)) expect(isForbidden(e), `${c.role} ${name}`).toBe(true);
    }
  });

  it("sales and teachers are refused by both exports before anything is looked up; a branch manager may read", async () => {
    for (const c of [SALES, TEACHER]) {
      const r = await inRollback(c, async (tx) => ({
        xlsx: await refused(() => exportPayrollPeriodXlsx({ tx }, c, { periodId: PERIOD_OPEN }, labels)),
        pdf: await refused(() => exportPayStatementPdf({ tx }, c, { periodId: PERIOD_OPEN, teacherId: T1 }, labels)),
      }));
      expect(isForbidden(r.xlsx), `${c.role} xlsx`).toBe(true);
      expect(isForbidden(r.pdf), `${c.role} pdf`).toBe(true);
    }
    const r = await inRollback(BM, async (tx) => ({
      xlsx: await exportPayrollPeriodXlsx({ tx }, BM, { periodId: PERIOD_OPEN }, labels),
      pdf: await exportPayStatementPdf({ tx }, BM, { periodId: PERIOD_OPEN, teacherId: T1 }, labels),
    }));
    expect(r.xlsx.ok).toBe(true);
    expect(r.pdf.ok).toBe(true);
  });

  it("an HR user who holds one branch cannot adjust or approve at the other (403 / not found)", async () => {
    const hr1 = ctx("hr", [B1]);
    const r = await inRollback(HR, async (tx) => {
      const b = await built(tx);
      await as(tx, hr1);
      return {
        b,
        add: await refused(() => addPayAdjustment({ tx }, hr1, bonus(b, { branchId: B2, statementVersion: null }))),
        approveOther: await approvePayStatements({ tx }, hr1, { parts: [{ statementId: b.part(T1, B2).statementId, version: b.part(T1, B2).version }] }),
        approveOwn: await approvePayStatements({ tx }, hr1, { parts: [{ statementId: b.part(T1, B1).statementId, version: b.part(T1, B1).version }] }),
      };
    });
    expect(isForbidden(r.add)).toBe(true);
    expect(errCode(r.approveOther)).toBe("pay_statement.not_found");
    expect(okData(r.approveOwn).approved.map((a) => a.branchId)).toEqual([B1]);
  });

  it("another center's period, teacher, line and statement are not found", async () => {
    const b = await inRollback(HR, built);
    const r = await inRollback(OWNER_B, async (tx) => ({
      add: await addPayAdjustment({ tx }, OWNER_B, bonus(b, { branchId: B.branches[0].id, statementVersion: null })),
      remove: await removePayAdjustment({ tx }, OWNER_B, { lineId: A.records.pay.lines[0].id, statementVersion: 1 }),
      approve: await approvePayStatements({ tx }, OWNER_B, { parts: [{ statementId: A.records.pay.statements[4].id, version: 1 }] }),
      xlsx: await exportPayrollPeriodXlsx({ tx }, OWNER_B, { periodId: PERIOD_OPEN }, labels),
      pdf: await exportPayStatementPdf({ tx }, OWNER_B, { periodId: PERIOD_OPEN, teacherId: T1 }, labels),
    }));
    expect(errCode(r.add)).toBe("payroll.period_not_found");
    expect(errCode(r.remove)).toBe("pay_statement.not_found");
    expect(errCode(r.approve)).toBe("pay_statement.not_found");
    expect(errCode(r.xlsx)).toBe("payroll.period_not_found");
    expect(errCode(r.pdf)).toBe("payroll.period_not_found");
  });
});

describe("addPayAdjustment (AC1)", () => {
  it("adds a signed line to a draft part, bumps its version and audits it without the note", async () => {
    const r = await inRollback(HR, async (tx) => {
      const b = await built(tx);
      const bonusAdded = await addPayAdjustment({ tx, request: { requestId: "req-adj" } }, HR, bonus(b));
      const deductionAdded = await addPayAdjustment({ tx }, HR, bonus(b, { statementVersion: b.part(T1, B1).version + 1, kind: "deduction", amountVnd: 120_000, note: "  Đi muộn (mẫu)  " }));
      const lines = await rows<{ amount_vnd: string; note: string; kind: string }>(tx, sql`select amount_vnd::text, note, kind from pay_statement_line where statement_id = ${b.part(T1, B1).statementId} and kind = 'adjustment' order by amount_vnd desc`);
      const detail = okData(await getPayStatement({ tx }, HR, { periodId: b.periodId, teacherId: T1 }));
      return { b, bonusAdded, deductionAdded, lines, detail, added: await audits(tx, "pay_statement.adjustment_added") };
    });
    const first = okData(r.bonusAdded);
    expect(first).toMatchObject({ statementId: r.b.part(T1, B1).statementId, version: 3, statementCreated: false });
    expect(okData(r.deductionAdded)).toMatchObject({ version: 4 });
    expect(r.lines).toEqual([
      { amount_vnd: "500000", note: "Thưởng chuyên cần (mẫu)", kind: "adjustment" },
      { amount_vnd: "-120000", note: "Đi muộn (mẫu)", kind: "adjustment" },
    ]);
    const part = r.detail.parts.find((p) => p.branchId === B1)!;
    expect(part).toMatchObject({ version: 4, totalVnd: 2_000_000 + 500_000 - 120_000, adjustmentLineCount: 2, canWrite: true });
    // (Both lines share the transaction's timestamp here, so their order is not asserted.)
    expect(part.lines.filter((l) => l.kind === "adjustment").map((l) => l.amountVnd).sort((a, b) => b! - a!)).toEqual([500_000, -120_000]);
    expect(r.detail.adjustmentBranches).toEqual([
      { id: B1, name: expect.any(String), statementVersion: 4 },
      { id: B2, name: expect.any(String), statementVersion: 2 },
    ]);
    expect(r.added).toHaveLength(2);
    expect(r.added[0]).toMatchObject({ branch_id: B1, entity_id: r.b.part(T1, B1).statementId, entity_type: "pay_statement" });
    expect(r.added[0].metadata).toEqual({ periodId: r.b.periodId, teacherId: T1, lineId: first.lineId, kind: "bonus", amountVnd: 500_000, correctsLineId: null, statementCreated: false, statementDiscarded: false, version: 3 });
    expect(r.added[1].metadata).toMatchObject({ kind: "deduction", amountVnd: -120_000, version: 4 });
    // The note is never in the audit trail.
    expect(JSON.stringify(r.added)).not.toContain("chuyên cần");
  });

  it("creates the draft part when the branch has none (version null); a version for a part that does not exist is stale", async () => {
    const r = await inRollback(HR, async (tx) => {
      const b = await built(tx);
      const stale = await addPayAdjustment({ tx }, HR, bonus(b, { teacherId: T2, branchId: B2, statementVersion: 1 }));
      const created = await addPayAdjustment({ tx }, HR, bonus(b, { teacherId: T2, branchId: B2, statementVersion: null }));
      const again = await addPayAdjustment({ tx }, HR, bonus(b, { teacherId: T2, branchId: B2, statementVersion: null }));
      const [row] = await rows<{ status: string; version: number }>(tx, sql`select status, version from pay_statement where period_id = ${b.periodId} and teacher_id = ${T2} and branch_id = ${B2}`);
      return { stale, created, again, row, added: await audits(tx, "pay_statement.adjustment_added") };
    });
    expect(errCode(r.stale)).toBe("conflict.stale");
    expect(okData(r.created)).toMatchObject({ version: 2, statementCreated: true });
    expect(errCode(r.again)).toBe("conflict.stale");
    expect(r.row).toEqual({ status: "draft", version: 2 });
    expect(r.added).toHaveLength(1);
    expect(r.added[0].metadata).toMatchObject({ statementCreated: true, version: 2 });
    expect(r.added[0].branch_id).toBe(B2);
  });

  it("refuses a stale version, an approved part, a missing note, a bad amount, an unknown teacher, branch or period, and an approved period", async () => {
    const r = await inRollback(HR, async (tx) => {
      const b = await built(tx);
      const stale = await addPayAdjustment({ tx }, HR, bonus(b, { statementVersion: 99 }));
      const noNote = await addPayAdjustment({ tx }, HR, bonus(b, { note: "   " }));
      const zero = await addPayAdjustment({ tx }, HR, bonus(b, { amountVnd: 0 }));
      const fraction = await addPayAdjustment({ tx }, HR, bonus(b, { amountVnd: 10.5 }));
      const noTeacher = await addPayAdjustment({ tx }, HR, bonus(b, { teacherId: "00000000-0000-4000-8000-0000000000fe" }));
      const noBranch = await refused(() => addPayAdjustment({ tx }, HR, bonus(b, { branchId: "00000000-0000-4000-8000-0000000000fd" })));
      const noPeriod = await addPayAdjustment({ tx }, HR, bonus(b, { periodId: "00000000-0000-4000-8000-0000000000fc" }));
      const inApprovedPeriod = await addPayAdjustment({ tx }, HR, bonus(b, { periodId: PERIOD_APPROVED }));
      await tx.execute(sql`update pay_statement set status = 'approved', version = version + 1 where id = ${b.part(T2, B1).statementId}`);
      const approvedPart = await addPayAdjustment({ tx }, HR, bonus(b, { teacherId: T2, statementVersion: 2 }));
      return { stale, noNote, zero, fraction, noTeacher, noBranch, noPeriod, inApprovedPeriod, approvedPart, added: await audits(tx, "pay_statement.adjustment_added") };
    });
    expect(errCode(r.stale)).toBe("conflict.stale");
    expect(errCode(r.noNote)).toBe("validation.invalid");
    expect(err(r.noNote).fields).toEqual({ note: "validation.required" });
    expect(errCode(r.zero)).toBe("validation.invalid");
    expect(errCode(r.fraction)).toBe("validation.invalid");
    expect(errCode(r.noTeacher)).toBe("not_found");
    // A branch outside the caller's own is a 403, not an answer about whether it exists.
    expect(isForbidden(r.noBranch)).toBe(true);
    expect(errCode(r.noPeriod)).toBe("payroll.period_not_found");
    expect(errCode(r.inApprovedPeriod)).toBe("payroll.period_locked");
    expect(errCode(r.approvedPart)).toBe("pay_statement.locked");
    expect(r.added).toEqual([]);
  });
});

describe("corrections that name the line they correct (#317 AC3, defaults row 212)", () => {
  // November built and teacher 1's part at branch 1 approved; February is the later period.
  const twoMonths = async (tx: Tx) => {
    const b = await built(tx);
    const [wrong] = await rows<{ id: string }>(tx, sql`select id from pay_statement_line where statement_id = ${b.part(T1, B1).statementId} order by id limit 1`);
    const [draft] = await rows<{ id: string }>(tx, sql`select id from pay_statement_line where statement_id = ${b.part(T1, B2).statementId} order by id limit 1`);
    const [other] = await rows<{ id: string }>(tx, sql`select id from pay_statement_line where statement_id = ${b.part(T2, B1).statementId} order by id limit 1`);
    okData(await approvePayStatements({ tx }, HR, { parts: [b.part(T1, B1), b.part(T2, B1)].map((p) => ({ statementId: p.statementId, version: p.version })) }));
    const february = okData(await createPayrollPeriod({ tx }, HR, { startsOn: "2027-02-01", endsOn: "2027-02-28" })).periodId;
    const fix = (over: Record<string, unknown>) =>
      addPayAdjustment({ tx }, HR, { periodId: february, teacherId: T1, branchId: B1, statementVersion: null, kind: "deduction", amountVnd: 50_000, note: "Tính nhầm buổi dạy (mẫu)", ...over });
    return { b, wrong: wrong.id, draft: draft.id, other: other.id, february, fix };
  };

  it("stores and audits the corrected line; removing the correction names it too", async () => {
    const r = await inRollback(HR, async (tx) => {
      const m = await twoMonths(tx);
      const made = okData(await m.fix({ correctsLineId: m.wrong.toUpperCase() }));
      const [line] = await rows<{ corrects_line_id: string; amount_vnd: string }>(tx, sql`select corrects_line_id, amount_vnd::text from pay_statement_line where id = ${made.lineId}`);
      const plain = okData(await m.fix({ statementVersion: made.version }));
      okData(await removePayAdjustment({ tx }, HR, { lineId: made.lineId, statementVersion: plain.version }));
      return { m, line, added: await audits(tx, "pay_statement.adjustment_added"), removed: await audits(tx, "pay_statement.adjustment_removed") };
    });
    expect(r.line).toEqual({ corrects_line_id: r.m.wrong, amount_vnd: "-50000" });
    expect(r.added.map((a) => a.metadata.correctsLineId)).toEqual([r.m.wrong, null]);
    expect(r.removed.map((a) => a.metadata.correctsLineId)).toEqual([r.m.wrong]);
  });

  it("refuses a line of a draft, of another branch or teacher, of the same period, of another center or unknown, with one answer and nothing written", async () => {
    const r = await inRollback(HR, async (tx) => {
      const m = await twoMonths(tx);
      const out = {
        draft: await m.fix({ correctsLineId: m.draft, branchId: B2 }),
        otherBranch: await m.fix({ correctsLineId: m.wrong, branchId: B2 }),
        otherTeacher: await m.fix({ correctsLineId: m.other }),
        samePeriod: await m.fix({ correctsLineId: m.wrong, periodId: m.b.periodId, statementVersion: 3 }),
        otherCenter: await m.fix({ correctsLineId: B.records.pay.lines[0].id }),
        unknown: await m.fix({ correctsLineId: "00000000-0000-4000-8000-0000000000fb" }),
      };
      const [left] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from pay_statement where period_id = ${m.february}`);
      return { out, left, added: await audits(tx, "pay_statement.adjustment_added") };
    });
    for (const [k, v] of Object.entries(r.out)) expect(errCode(v), k).toBe("pay_statement.correction_invalid");
    expect(r.left.n).toBe(0);
    expect(r.added).toEqual([]);
  });
});

describe("listCorrectableLines: the lines the correction control offers (#317 AC3 screen)", () => {
  const twoMonths = async (tx: Tx) => {
    const b = await built(tx);
    const lines = async (t: string, b2: string) => (await rows<{ id: string }>(tx, sql`select id from pay_statement_line where statement_id = ${b.part(t, b2).statementId} order by id`)).map((l) => l.id);
    const wrong = await lines(T1, B1);
    const draft = await lines(T1, B2);
    const other = await lines(T2, B1);
    okData(await approvePayStatements({ tx }, HR, { parts: [b.part(T1, B1), b.part(T2, B1)].map((p) => ({ statementId: p.statementId, version: p.version })) }));
    const february = okData(await createPayrollPeriod({ tx }, HR, { startsOn: "2027-02-01", endsOn: "2027-02-28" })).periodId;
    return { b, wrong, draft, other, february };
  };

  it("lists the teacher's approved lines of earlier periods at the writable branches, newest period first, and nothing else", async () => {
    const r = await inRollback(HR, async (tx) => {
      const m = await twoMonths(tx);
      const feb = okData(await listCorrectableLines({ tx }, HR, { periodId: m.february, teacherId: T1 }));
      const nov = okData(await listCorrectableLines({ tx }, HR, { periodId: m.b.periodId, teacherId: T1 }));
      // Whatever is listed is accepted by the service that stays the authority.
      const accepted = await addPayAdjustment({ tx }, HR, { periodId: m.february, teacherId: T1, branchId: B1, statementVersion: null, kind: "deduction", amountVnd: 1_000, note: "Sửa (mẫu)", correctsLineId: feb.lines[0].id });
      return { m, feb, nov, accepted };
    });
    const ids = r.feb.lines.map((l) => l.id);
    // The seed has an approved statement of an earlier period too: it is listed along with the November lines.
    for (const id of r.m.wrong) expect(ids).toContain(id);
    expect(r.feb.lines.filter((l) => l.periodId !== r.m.b.periodId).every((l) => l.periodStartsOn < NOV.startsOn)).toBe(true);
    expect(r.feb.lines.map((l) => l.periodStartsOn)).toEqual([...r.feb.lines.map((l) => l.periodStartsOn)].sort().reverse());
    for (const id of [...r.m.draft, ...r.m.other]) expect(ids).not.toContain(id);
    expect(r.feb.lines.every((l) => l.branchId === B1 || l.branchId === B2)).toBe(true);
    expect(r.feb.lines.filter((l) => l.periodId === r.m.b.periodId).every((l) => l.branchId === B1 && l.periodStartsOn === NOV.startsOn)).toBe(true);
    expect(r.feb.lines.some((l) => l.kind === "session" && l.sessionDay && l.className)).toBe(true);
    // The period itself and anything later lists nothing from itself.
    expect(r.nov.lines.map((l) => l.id)).not.toContain(r.m.wrong[0]);
    okData(r.accepted);
  });

  it("is limited to the branches the caller writes pay at, and refused for roles without write access", async () => {
    const hrB2 = ctx("hr", [B2]);
    const [onlyB2, owner, accountant] = await inRollback(HR, async (tx) => {
      const m = await twoMonths(tx);
      const input = { periodId: m.february, teacherId: T1 };
      await as(tx, hrB2);
      const a = okData(await listCorrectableLines({ tx }, hrB2, input));
      await as(tx, OWNER);
      const o = okData(await listCorrectableLines({ tx }, OWNER, input));
      await as(tx, ACCOUNTANT);
      const c = okData(await listCorrectableLines({ tx }, ACCOUNTANT, input));
      return [a.lines, o.lines, c.lines];
    });
    expect(onlyB2.filter((l) => l.branchId === B1)).toEqual([]);
    expect(owner.length).toBeGreaterThan(0);
    expect(accountant.length).toBeGreaterThan(0);
    for (const c of [SALES, TEACHER, BM]) {
      const e = await inRollback(c, (tx) => refused(() => listCorrectableLines({ tx }, c, { periodId: PERIOD_OPEN, teacherId: T1 })));
      expect(isForbidden(e), c.role).toBe(true);
    }
  });

  it("never shows another center's lines or periods", async () => {
    const r = await inRollback(OWNER_B, async (tx) => listCorrectableLines({ tx }, OWNER_B, { periodId: PERIOD_OPEN, teacherId: T1 }));
    expect(errCode(r)).toBe("payroll.period_not_found");
    const own = await inRollback(OWNER_B, async (tx) => listCorrectableLines({ tx }, OWNER_B, { periodId: B.records.pay.periods[0].id, teacherId: T1 }));
    if (own.ok) expect(own.data.lines).toEqual([]);
  });
});

describe("removePayAdjustment (AC1)", () => {
  it("removes a line (version bump, audited); removing the last line of a part created for it discards the part", async () => {
    const r = await inRollback(HR, async (tx) => {
      const b = await built(tx);
      const first = okData(await addPayAdjustment({ tx }, HR, bonus(b)));
      const created = okData(await addPayAdjustment({ tx }, HR, bonus(b, { teacherId: T2, branchId: B2, statementVersion: null, kind: "deduction", amountVnd: 70_000 })));
      const stale = await removePayAdjustment({ tx }, HR, { lineId: first.lineId, statementVersion: 1 });
      const removed = await removePayAdjustment({ tx, request: { requestId: "req-rm" } }, HR, { lineId: first.lineId, statementVersion: first.version });
      const again = await removePayAdjustment({ tx }, HR, { lineId: first.lineId, statementVersion: first.version + 1 });
      const discarded = await removePayAdjustment({ tx }, HR, { lineId: created.lineId, statementVersion: created.version });
      const left = await rows<{ n: number }>(tx, sql`select count(*)::int as n from pay_statement where id = ${created.statementId}`);
      return { b, first, created, stale, removed, again, discarded, left, removedAudit: await audits(tx, "pay_statement.adjustment_removed"), discardedAudit: await audits(tx, "pay_statement.discarded") };
    });
    expect(errCode(r.stale)).toBe("conflict.stale");
    expect(okData(r.removed)).toEqual({ statementId: r.first.statementId, version: 4, statementDiscarded: false });
    expect(errCode(r.again)).toBe("pay_statement.not_found");
    expect(okData(r.discarded)).toEqual({ statementId: r.created.statementId, version: null, statementDiscarded: true });
    expect(r.left[0].n).toBe(0);
    expect(r.removedAudit).toHaveLength(2);
    expect(r.removedAudit[0].metadata).toEqual({ periodId: r.b.periodId, teacherId: T1, lineId: r.first.lineId, kind: "bonus", amountVnd: 500_000, correctsLineId: null, statementCreated: false, statementDiscarded: false, version: 4 });
    expect(r.removedAudit[1].metadata).toEqual({ periodId: r.b.periodId, teacherId: T2, lineId: r.created.lineId, kind: "deduction", amountVnd: -70_000, correctsLineId: null, statementCreated: false, statementDiscarded: true });
    expect(r.discardedAudit).toEqual([{ branch_id: B2, entity_id: r.created.statementId, entity_type: "pay_statement", metadata: { periodId: r.b.periodId, teacherId: T2, reason: "empty", lineCount: 0, totalVnd: 0 } }]);
  });

  it("refuses a session line (not found), an approved part's line (locked) and an unknown line", async () => {
    const r = await inRollback(HR, async (tx) => {
      const b = await built(tx);
      const [session] = await rows<{ id: string }>(tx, sql`select id from pay_statement_line where statement_id = ${b.part(T1, B1).statementId} and kind = 'session' limit 1`);
      const sessionLine = await removePayAdjustment({ tx }, HR, { lineId: session.id, statementVersion: 1 });
      const [seeded] = A.records.pay.lines;
      const approvedLine = await removePayAdjustment({ tx }, HR, { lineId: seeded.id, statementVersion: 1 });
      const unknown = await removePayAdjustment({ tx }, HR, { lineId: "00000000-0000-4000-8000-0000000000fb", statementVersion: 1 });
      return { sessionLine, approvedLine, unknown };
    });
    expect(errCode(r.sessionLine)).toBe("pay_statement.not_found");
    expect(errCode(r.approvedLine)).toBe("pay_statement.locked");
    expect(errCode(r.unknown)).toBe("pay_statement.not_found");
  });
});

describe("approvePayStatements (AC2)", () => {
  it("approves the given parts in one transaction and writes one audit entry each", async () => {
    const r = await inRollback(HR, async (tx) => {
      const b = await built(tx);
      await addPayAdjustment({ tx }, HR, bonus(b));
      const p1 = b.part(T1, B1);
      const p2 = b.part(T2, B1);
      const approved = await approvePayStatements({ tx, request: { requestId: "req-ap" } }, HR, {
        parts: [
          { statementId: p1.statementId, version: p1.version + 1 },
          { statementId: p2.statementId, version: p2.version },
        ],
      });
      const status = await rows<{ id: string; status: string; version: number; approved_by: string }>(tx, sql`select id, status, version, approved_by from pay_statement where id in (${p1.statementId}, ${p2.statementId}) order by id`);
      const again = await approvePayStatements({ tx }, HR, { parts: [{ statementId: p1.statementId, version: p1.version + 2 }] });
      const add = await addPayAdjustment({ tx }, HR, bonus(b, { statementVersion: p1.version + 2 }));
      return { b, p1, p2, approved, status, again, add, audit: await audits(tx, "pay_statement.approved") };
    });
    const out = okData(r.approved).approved;
    expect(out.map((a) => [a.statementId, a.totalVnd, a.version]).sort()).toEqual(
      [
        [r.p1.statementId, 2_500_000, 4],
        [r.p2.statementId, 7 * 270_000, 3],
      ].sort(),
    );
    expect(r.status.every((s) => s.status === "approved" && s.approved_by === user("hr").id)).toBe(true);
    expect(r.audit).toHaveLength(2);
    const a1 = r.audit.find((a) => a.entity_id === r.p1.statementId)!;
    expect(a1).toMatchObject({ branch_id: B1, entity_type: "pay_statement" });
    expect(a1.metadata).toEqual({ periodId: r.b.periodId, teacherId: T1, lineCount: 9, taughtLineCount: 8, adjustmentLineCount: 1, totalVnd: 2_500_000, version: 4 });
    expect(errCode(r.again)).toBe("pay_statement.locked");
    expect(errCode(r.add)).toBe("pay_statement.locked");
  });

  it("is all or nothing: a stale version, an unpriced part or an approved part approves none of them", async () => {
    const r = await inRollback(HR, async (tx) => {
      const b = await built(tx);
      const p1 = b.part(T1, B1);
      const p3 = b.part(T3, B2);
      const staleVersion = await approvePayStatements({ tx }, HR, { parts: [{ statementId: p1.statementId, version: p1.version }, { statementId: b.part(T2, B1).statementId, version: 9 }] });
      const unpriced = await approvePayStatements({ tx }, HR, { parts: [{ statementId: p1.statementId, version: p1.version }, { statementId: p3.statementId, version: p3.version }] });
      const drafts = await rows<{ n: number }>(tx, sql`select count(*)::int as n from pay_statement where period_id = ${b.periodId} and status = 'draft'`);
      const approvedAudit = await audits(tx, "pay_statement.approved");
      return { b, staleVersion, unpriced, drafts, approvedAudit };
    });
    expect(errCode(r.staleVersion)).toBe("conflict.stale");
    expect(err(r.unpriced)).toMatchObject({ code: "pay_statement.unpriced", meta: { branchId: B2 } });
    expect(r.drafts[0].n).toBe(4);
    expect(r.approvedAudit).toEqual([]);
  });

  it("a rate changed since the calculation asks for a recalculation, naming the branch; recalculating then approves", async () => {
    const r = await inRollback(HR, async (tx) => {
      const b = await built(tx);
      const p1 = b.part(T1, B1);
      await as(tx, OWNER);
      await tx.execute(sql`update pay_rate set amount_vnd = amount_vnd + 10000 where id = ${T1_RATE_B1}`);
      await as(tx, HR);
      const stale = await approvePayStatements({ tx }, HR, { parts: [{ statementId: p1.statementId, version: p1.version }] });
      const calc = okData(await calculatePayrollPeriod({ tx }, HR, { periodId: b.periodId, teacherId: T1 }));
      const fresh = calc.parts.find((p) => p.branchId === B1)!;
      const approved = await approvePayStatements({ tx }, HR, { parts: [{ statementId: fresh.statementId, version: fresh.version }] });
      return { stale, fresh, approved };
    });
    expect(err(r.stale)).toMatchObject({ code: "pay_statement.needs_recalculation", meta: { branchId: B1 } });
    expect(okData(r.approved).approved[0].totalVnd).toBe(8 * 260_000);
  });

  it("a negative total can be approved (defaults row 239); an unknown part is not found; duplicates and an empty list are invalid", async () => {
    const r = await inRollback(HR, async (tx) => {
      const b = await built(tx);
      const made = okData(await addPayAdjustment({ tx }, HR, bonus(b, { teacherId: T2, branchId: B2, statementVersion: null, kind: "deduction", amountVnd: 90_000 })));
      const negative = await approvePayStatements({ tx }, HR, { parts: [{ statementId: made.statementId, version: made.version }] });
      const unknown = await approvePayStatements({ tx }, HR, { parts: [{ statementId: "00000000-0000-4000-8000-0000000000fa", version: 1 }] });
      const duplicate = await approvePayStatements({ tx }, HR, { parts: [{ statementId: b.part(T1, B1).statementId, version: 1 }, { statementId: b.part(T1, B1).statementId, version: 1 }] });
      const empty = await approvePayStatements({ tx }, HR, { parts: [] });
      return { negative, unknown, duplicate, empty, audit: await audits(tx, "pay_statement.approved") };
    });
    expect(okData(r.negative).approved[0].totalVnd).toBe(-90_000);
    expect(r.audit[0].metadata).toMatchObject({ totalVnd: -90_000, lineCount: 1, taughtLineCount: 0, adjustmentLineCount: 1 });
    expect(errCode(r.unknown)).toBe("pay_statement.not_found");
    expect(errCode(r.duplicate)).toBe("validation.invalid");
    expect(errCode(r.empty)).toBe("validation.invalid");
  });
});

describe("period approval (AC2)", () => {
  it("approves the period from review once every statement is approved, by someone holding every branch", async () => {
    const r = await inRollback(HR, async (tx) => {
      const b = await built(tx);
      const notReview = await setPayrollPeriodStatus({ tx }, HR, { periodId: b.periodId, version: 2, status: "approved" });
      const review = okData(await setPayrollPeriodStatus({ tx }, HR, { periodId: b.periodId, version: 1, status: "in_review" }));
      const drafts = await setPayrollPeriodStatus({ tx }, HR, { periodId: b.periodId, version: review.version, status: "approved" });
      const listDrafts = okData(await listPayStatements({ tx }, HR, { periodId: b.periodId }));
      // Teacher 3's sessions are cancelled (nothing to pay), then everything left is approved.
      await as(tx, OWNER);
      await tx.execute(sql`update class_session set status = 'cancelled' where status = 'taught' and coalesce(substitute_teacher_id, teacher_id) = ${T3} and (starts_at at time zone ${TZ})::date between '2026-11-01' and '2026-11-30'`);
      await as(tx, HR);
      const calc = okData(await calculatePayrollPeriod({ tx }, HR, { periodId: b.periodId }));
      const rest = calc.parts.filter((p) => p.outcome !== "discarded");
      okData(await approvePayStatements({ tx }, HR, { parts: rest.map((p) => ({ statementId: p.statementId, version: p.version })) }));
      const hr1 = ctx("hr", [B1]);
      await as(tx, hr1);
      const scope = await setPayrollPeriodStatus({ tx }, hr1, { periodId: b.periodId, version: review.version, status: "approved" });
      await as(tx, HR);
      const listReady = okData(await listPayStatements({ tx }, HR, { periodId: b.periodId }));
      const done = await setPayrollPeriodStatus({ tx }, HR, { periodId: b.periodId, version: review.version, status: "approved" });
      const after = {
        add: await addPayAdjustment({ tx }, HR, bonus(b)),
        calc: await calculatePayrollPeriod({ tx }, HR, { periodId: b.periodId }),
        back: await setPayrollPeriodStatus({ tx }, HR, { periodId: b.periodId, version: review.version + 1, status: "open" }),
      };
      const [row] = await rows<{ status: string; approved_by: string | null }>(tx, sql`select status, approved_by from payroll_period where id = ${b.periodId}`);
      return { b, notReview, review, drafts, listDrafts, scope, listReady, done, after, row, audit: await audits(tx, "payroll_period.status_changed") };
    });
    expect(errCode(r.notReview)).toBe("conflict.stale");
    expect(errCode(r.drafts)).toBe("payroll.period_has_drafts");
    expect(r.listDrafts).toMatchObject({ draftPartCount: 4, canApprovePeriod: true });
    expect(errCode(r.scope)).toBe("payroll.period_approve_scope");
    expect(r.listReady).toMatchObject({ draftPartCount: 0, canApprovePeriod: true });
    expect(okData(r.done)).toMatchObject({ status: "approved" });
    expect(r.row).toEqual({ status: "approved", approved_by: user("hr").id });
    expect(errCode(r.after.add)).toBe("payroll.period_locked");
    expect(errCode(r.after.calc)).toBe("payroll.period_locked");
    expect(errCode(r.after.back)).toBe("payroll.period_locked");
    expect(r.audit.at(-1)!.metadata).toEqual({ ...NOV, previousStatus: "in_review", status: "approved" });
  });

  it("only a period in review can be approved; one holding one branch cannot see 'approve period'", async () => {
    const hr1 = ctx("hr", [B1]);
    const r = await inRollback(HR, async (tx) => {
      const b = await built(tx);
      const open = await setPayrollPeriodStatus({ tx }, HR, { periodId: b.periodId, version: 1, status: "approved" });
      await setPayrollPeriodStatus({ tx }, HR, { periodId: b.periodId, version: 1, status: "in_review" });
      await as(tx, hr1);
      const list = okData(await listPayStatements({ tx }, hr1, { periodId: b.periodId }));
      return { open, list };
    });
    expect(errCode(r.open)).toBe("payroll.period_not_in_review");
    expect(r.list.canApprovePeriod).toBe(false);
    expect(r.list.limitedToOwnBranches).toBe(true);
  });
});

describe("the teacher's own pay (AC3)", () => {
  it("shows approved months only, with lines per branch, totals and the adjustment's note; never a draft", async () => {
    const r = await inRollback(HR, async (tx) => {
      const b = await built(tx);
      await as(tx, TEACHER);
      const before = okData(await listMyPayStatements({ tx }, TEACHER));
      const draftMonth = await getMyPayStatement({ tx }, TEACHER, { periodId: b.periodId });
      await as(tx, HR);
      const added = okData(await addPayAdjustment({ tx }, HR, bonus(b, { note: "Thưởng chuyên cần (mẫu)" })));
      const p1 = b.part(T1, B1);
      const p2 = b.part(T1, B2);
      okData(await approvePayStatements({ tx }, HR, { parts: [{ statementId: p1.statementId, version: added.version }, { statementId: p2.statementId, version: p2.version }, { statementId: b.part(T2, B1).statementId, version: b.part(T2, B1).version }] }));
      await as(tx, TEACHER);
      const list = okData(await listMyPayStatements({ tx }, TEACHER));
      const month = okData(await getMyPayStatement({ tx }, TEACHER, { periodId: b.periodId }));
      const seeded = okData(await getMyPayStatement({ tx }, TEACHER, { periodId: PERIOD_APPROVED }));
      const openPeriod = await getMyPayStatement({ tx }, TEACHER, { periodId: PERIOD_OPEN });
      const malformed = await getMyPayStatement({ tx }, TEACHER, { periodId: "nope" });
      return { b, before, draftMonth, list, month, seeded, openPeriod, malformed };
    });
    expect(r.before.periods.map((p) => p.startsOn)).toEqual(["2020-01-01"]);
    expect(errCode(r.draftMonth)).toBe("pay_statement.not_found");
    expect(r.list.periods.map((p) => p.startsOn)).toEqual(["2026-11-01", "2020-01-01"]);
    const nov = r.list.periods[0];
    // Teacher 2's approved part is not in this teacher's month: 2.500.000 at branch 1 plus 1.000.000 at branch 2.
    expect(nov.parts.map((p) => [p.branchId, p.totalVnd]).sort()).toEqual([[B1, 2_500_000], [B2, 1_000_000]].sort());
    expect(nov.totalVnd).toBe(3_500_000);
    expect(r.month.parts).toHaveLength(2);
    expect(r.month.totalVnd).toBe(3_500_000);
    const part1 = r.month.parts.find((p) => p.branchId === B1)!;
    expect(part1.totalVnd).toBe(2_500_000);
    const sessions = part1.lines.filter((l) => l.kind === "session");
    expect(sessions).toHaveLength(8);
    // Sessions at a branch the teacher works at show their day, time and class; times are in the center's time zone.
    expect(sessions.every((l) => l.sessionDay !== null && /^\d\d:\d\d$/.test(l.startTime!) && l.className)).toBe(true);
    expect(sessions.map((l) => l.sessionDay)).toEqual([...sessions.map((l) => l.sessionDay)].sort());
    // Adjustments last, with their note.
    const adj = part1.lines.at(-1)!;
    expect(adj).toMatchObject({ kind: "adjustment", adjustmentKind: "bonus", amountVnd: 500_000, note: "Thưởng chuyên cần (mẫu)" });
    // Seeded approved month: two parts of the seed teacher, each with its adjustment line.
    expect(r.seeded.parts.map((p) => p.branchId).sort()).toEqual([B1, B2].sort());
    expect(errCode(r.openPeriod)).toBe("pay_statement.not_found");
    expect(errCode(r.malformed)).toBe("pay_statement.not_found");
  });

  it("a line of a branch the teacher no longer works at shows without day and class", async () => {
    const r = await inRollback(HR, async (tx) => {
      const b = await built(tx);
      const p2 = b.part(T1, B2);
      okData(await approvePayStatements({ tx }, HR, { parts: [{ statementId: p2.statementId, version: p2.version }] }));
      await as(tx, OWNER);
      await tx.execute(sql`delete from user_branch where user_id = ${user("teacher").id} and branch_id = ${B2}`);
      const gone = { ...TEACHER, branchIds: [B1] };
      await as(tx, gone);
      return okData(await getMyPayStatement({ tx }, gone, { periodId: b.periodId }));
    });
    const part = r.parts.find((p) => p.branchId === B2)!;
    expect(part.totalVnd).toBe(1_000_000);
    expect(part.lines).toHaveLength(4);
    expect(part.lines.every((l) => l.sessionDay === null && l.className === null && l.amountVnd === 250_000)).toBe(true);
  });

  it("other roles get no pay of their own: sales are refused (403); the owner and staff pay roles are refused too", async () => {
    for (const c of [SALES, OWNER, HR, ACCOUNTANT, BM]) {
      // One transaction each: the definer's refusal (42501) aborts the one it ran in.
      const list = await inRollback(c, (tx) => refused(() => listMyPayStatements({ tx }, c)));
      const one = await inRollback(c, (tx) => refused(() => getMyPayStatement({ tx }, c, { periodId: PERIOD_APPROVED })));
      expect(isForbidden(list), `${c.role} list`).toBe(true);
      expect(isForbidden(one), `${c.role} one`).toBe(true);
    }
  });

  it("a teacher cannot reach the staff statement or the exports", async () => {
    const r = await inRollback(TEACHER, async (tx) => ({
      detail: await refused(() => getPayStatement({ tx }, TEACHER, { periodId: PERIOD_APPROVED, teacherId: T1 })),
      list: await refused(() => listPayStatements({ tx }, TEACHER, { periodId: PERIOD_APPROVED })),
      pdf: await refused(() => exportPayStatementPdf({ tx }, TEACHER, { periodId: PERIOD_APPROVED, teacherId: T1 }, labels)),
    }));
    for (const [k, e] of Object.entries(r)) expect(isForbidden(e), k).toBe(true);
  });
});

describe("exports (AC4)", () => {
  const sheet = (bytes: Uint8Array) => {
    const files = unzipSync(bytes);
    return { strings: strFromU8(files["xl/sharedStrings.xml"]), summary: strFromU8(files["xl/worksheets/sheet1.xml"]), detail: strFromU8(files["xl/worksheets/sheet2.xml"]) };
  };

  it("the owner's Excel holds every part, drafts marked, with one audit entry per branch", async () => {
    const r = await inRollback(HR, async (tx) => {
      const b = await built(tx);
      await addPayAdjustment({ tx }, HR, bonus(b, { kind: "deduction", amountVnd: 100_000 }));
      await as(tx, OWNER);
      const file = await exportPayrollPeriodXlsx({ tx, request: { requestId: "req-x" } }, OWNER, { periodId: b.periodId }, labels);
      return { b, file, audit: await audits(tx, "pay_statement.exported") };
    });
    const file = okData(r.file);
    expect(file.filename).toBe("bang-luong-2026-11-01_2026-11-30.xlsx");
    expect(file.contentType).toContain("spreadsheetml");
    const x = sheet(file.bytes);
    expect(x.strings).toContain("Nháp");
    expect(x.strings).toContain(B2_NAME);
    expect(x.strings).toContain("Chưa có đơn giá");
    expect(x.summary).toContain('s="2"><v>1900000</v>');
    expect(x.detail).toContain('s="2"><v>-100000</v>');
    expect(r.audit).toHaveLength(2);
    expect(r.audit.map((a) => [a.branch_id, a.entity_type, a.entity_id]).sort()).toEqual([[B1, "payroll_period", r.b.periodId], [B2, "payroll_period", r.b.periodId]].sort());
    const b1 = r.audit.find((a) => a.branch_id === B1)!;
    expect(b1.metadata).toEqual({ format: "xlsx", scope: "period", periodId: r.b.periodId, teacherId: null, statementCount: 2, lineCount: 8 + 1 + 7, includesDraft: true, branchCount: 2 });
    expect(r.audit.find((a) => a.branch_id === B2)!.metadata).toMatchObject({ statementCount: 2, lineCount: 4 + 2, branchCount: 2 });
  });

  it("a branch manager's Excel holds only their branch's parts and lines; one audit entry for their branch", async () => {
    const r = await inRollback(HR, async (tx) => {
      const b = await built(tx);
      await as(tx, BM);
      const file = await exportPayrollPeriodXlsx({ tx }, BM, { periodId: b.periodId }, labels);
      return { b, file, audit: await audits(tx, "pay_statement.exported") };
    });
    const x = sheet(okData(r.file).bytes);
    expect(x.strings).not.toContain(B2_NAME);
    expect(x.strings).not.toContain("Chưa có đơn giá");
    expect(x.summary).not.toContain("<v>3000000</v>");
    // Teacher 1 at branch 1 only (2.000.000), teacher 2 (1.890.000); header plus 15 lines.
    expect(x.summary).toContain('s="2"><v>2000000</v>');
    expect(x.detail.match(/<row /g)).toHaveLength(1 + 8 + 7);
    expect(r.audit).toHaveLength(1);
    expect(r.audit[0]).toMatchObject({ branch_id: B1 });
    expect(r.audit[0].metadata).toMatchObject({ statementCount: 2, lineCount: 15, branchCount: 1 });
  });

  it("an approved-only file carries no draft mark; a period with nothing the caller reads is not found and writes no audit entry", async () => {
    const r = await inRollback(HR, async (tx) => {
      const approvedFile = await exportPayrollPeriodXlsx({ tx }, HR, { periodId: PERIOD_APPROVED }, labels);
      const empty = okData(await createPayrollPeriod({ tx }, HR, NOV)).periodId;
      const nothing = await exportPayrollPeriodXlsx({ tx }, HR, { periodId: empty }, labels);
      const malformed = await exportPayrollPeriodXlsx({ tx }, HR, { periodId: "nope" }, labels);
      const missing = await exportPayrollPeriodXlsx({ tx }, HR, { periodId: "00000000-0000-4000-8000-0000000000fc" }, labels);
      return { approvedFile, nothing, malformed, missing, audit: await audits(tx, "pay_statement.exported") };
    });
    const x = sheet(okData(r.approvedFile).bytes);
    expect(x.strings).not.toContain("Nháp");
    expect(x.strings).toContain("Đã duyệt");
    expect(errCode(r.nothing)).toBe("pay_statement.not_found");
    expect(errCode(r.malformed)).toBe("validation.invalid");
    expect(errCode(r.missing)).toBe("payroll.period_not_found");
    expect(r.audit).toHaveLength(2);
  });

  it("a statement PDF lists the caller's parts and writes one audit entry per part; a branch manager gets only their branch", async () => {
    const r = await inRollback(HR, async (tx) => {
      const b = await built(tx);
      const p1 = b.part(T1, B1);
      okData(await approvePayStatements({ tx }, HR, { parts: [{ statementId: p1.statementId, version: p1.version }] }));
      const owner = await exportPayStatementPdf({ tx, request: { requestId: "req-p" } }, HR, { periodId: b.periodId, teacherId: T1 }, labels);
      const ownerAudit = await audits(tx, "pay_statement.exported");
      await as(tx, BM);
      const bm = await exportPayStatementPdf({ tx }, BM, { periodId: b.periodId, teacherId: T1 }, labels);
      const hidden = await exportPayStatementPdf({ tx }, BM, { periodId: b.periodId, teacherId: T3 }, labels);
      const all = await audits(tx, "pay_statement.exported");
      return { b, p1, owner, ownerAudit, bm, hidden, all };
    });
    const file = okData(r.owner);
    expect(file.filename).toBe("phieu-luong-2026-11-01_2026-11-30.pdf");
    expect(file.contentType).toBe("application/pdf");
    expect(Buffer.from(file.bytes.slice(0, 5)).toString()).toBe("%PDF-");
    expect(r.ownerAudit).toHaveLength(2);
    const approved = r.ownerAudit.find((a) => a.entity_id === r.p1.statementId)!;
    expect(approved).toMatchObject({ branch_id: B1, entity_type: "pay_statement" });
    expect(approved.metadata).toEqual({ format: "pdf", scope: "statement", periodId: r.b.periodId, teacherId: T1, statementCount: 1, lineCount: 8, includesDraft: false, branchCount: 2 });
    expect(r.ownerAudit.find((a) => a.branch_id === B2)!.metadata).toMatchObject({ includesDraft: true, lineCount: 4 });
    expect(okData(r.bm).filename).toBe("phieu-luong-2026-11-01_2026-11-30.pdf");
    // The branch manager reads the entries of branch 1 only: the owner's and their own.
    expect(r.all).toHaveLength(2);
    expect(r.all.every((a) => a.branch_id === B1)).toBe(true);
    expect(errCode(r.hidden)).toBe("pay_statement.not_found");
  });
});

describe("error mapping", () => {
  const refuse = () => new ForbiddenError({ ctx: HR, action: "write", resource: "teacher_pay", branchId: null, reason: "role" });
  const pg = (code: string, constraint: string) => ({ cause: { code, constraint_name: constraint } });
  it.each([
    ["23514", "pay_statement_locked", "pay_statement.locked"],
    ["23514", "pay_statement_line_locked", "pay_statement.locked"],
    ["23514", "pay_statement_line_shape_check", "pay_statement.adjustment_invalid"],
    ["23514", "pay_statement_line_note_check", "pay_statement.adjustment_invalid"],
    ["23514", "pay_statement_line_correction", "pay_statement.correction_invalid"],
    ["23514", "pay_statement_unpriced", "pay_statement.unpriced"],
    ["23514", "pay_statement_rate_stale", "pay_statement.needs_recalculation"],
    ["23514", "pay_statement_session_stale", "pay_statement.needs_recalculation"],
    ["55000", "pay_statement_period_locked", "payroll.period_locked"],
    ["40001", "pay_statement_version_stale", "conflict.stale"],
    ["P0002", "pay_statement_not_found", "pay_statement.not_found"],
    ["55000", "payroll_period_not_in_review", "payroll.period_not_in_review"],
    ["55000", "payroll_period_draft_statements", "payroll.period_has_drafts"],
    ["42501", "payroll_period_approve_scope", "payroll.period_approve_scope"],
    ["22023", "pay_statement_approve_args", "validation.invalid"],
  ])("%s %s is %s", (code, constraint, expected) => {
    const mapped = mapPayrollError(pg(code, constraint), refuse);
    expect(mapped && !mapped.ok && mapped.error.code).toBe(expected);
  });

  it("a role refusal from the database is a ForbiddenError", () => {
    expect(() => mapPayrollError(pg("42501", "pay_statement_approve_role"), refuse)).toThrow(ForbiddenError);
  });
});
