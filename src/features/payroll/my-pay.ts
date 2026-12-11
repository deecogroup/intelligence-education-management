// A teacher's own approved pay statements (issue #143 AC3; defaults row 210: every branch they were paid at, including
// ones they no longer work at). The rows come only from the two definers of migration 0087, `app_my_pay_statements()`
// and `app_my_pay_statement_lines(period)`: the caller's own teacher profile, approved statements only, never a draft
// and never another teacher's. Nothing here is audited (own data). Day, time and class of a session line are read
// afterwards as the teacher: row security returns their own sessions at their current branches; a line of a former
// branch has none and is shown without them (expected).
import { sql } from "drizzle-orm";
import type { PayRateUnit } from "@/db";
import { fail, ok, type Result } from "@/lib/errors";
import { todayIn } from "@/lib/format/date";
import type { PermissionContext } from "@/lib/permissions/map";
import { tenantToday } from "@/lib/tenancy/today";
import { authorizeOwnPay } from "./access";
import { adjustmentKindOf } from "./form";
import { inUuids, namesOf, refuser, pgError, type PayrollDeps } from "./service";
import { z } from "zod";

export type MyPayPart = {
  statementId: string;
  branchId: string;
  branchName: string;
  approvedAt: string;
  lineCount: number;
  totalVnd: number;
};

export type MyPayPeriod = {
  periodId: string;
  startsOn: string;
  endsOn: string;
  parts: MyPayPart[];
  /** Sum of the parts' totals (nothing stored, nothing rounded). */
  totalVnd: number;
};

export type MyPayLine = {
  id: string;
  kind: "session" | "adjustment";
  /** Session lines of a branch the teacher still works at: day and time (tenant time zone) and class; else null. */
  sessionDay: string | null;
  startTime: string | null;
  endTime: string | null;
  className: string | null;
  unit: PayRateUnit | null;
  /** Sessions (per_session) or minutes (per_hour). */
  quantity: number | null;
  rateVnd: number | null;
  amountVnd: number;
  /** Adjustments: bonus or deduction, with the note that says why. */
  adjustmentKind: "bonus" | "deduction" | null;
  note: string | null;
};

export type MyPayStatementPart = MyPayPart & { lines: MyPayLine[] };

export type MyPayStatement = {
  period: { id: string; startsOn: string; endsOn: string };
  parts: MyPayStatementPart[];
  totalVnd: number;
  timeZone: string;
};

const hhmm = (d: Date, timeZone: string): string => new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);

type PartRow = { statement_id: string; period_id: string; starts_on: string; ends_on: string; branch_id: string; approved_at: Date | string; line_count: number; total_vnd: string };

async function myParts(tx: PayrollDeps["tx"]): Promise<PartRow[]> {
  const rows = await tx.execute<PartRow>(sql`
    select statement_id, period_id, starts_on::text as starts_on, ends_on::text as ends_on, branch_id, approved_at, line_count, total_vnd::text as total_vnd
    from app_my_pay_statements()`);
  return [...rows];
}

const wrap = async <T>(ctx: PermissionContext, run: () => Promise<Result<T>>): Promise<Result<T>> => {
  try {
    return await run();
  } catch (err) {
    // "Not a teacher" (42501 pay_own_teacher_only): the same refusal as any other role without own pay.
    if (pgError(err).code === "42501") throw refuser(ctx, "read", null)();
    throw err;
  }
};

/** The teacher's approved months, newest first, with the part per branch and the month's total. */
export async function listMyPayStatements(deps: PayrollDeps, ctx: PermissionContext): Promise<Result<{ periods: MyPayPeriod[] }>> {
  authorizeOwnPay(ctx);
  return wrap(ctx, async () => {
    const rows = await myParts(deps.tx);
    const names = await namesOf(deps.tx, [], rows.map((r) => r.branch_id));
    const byPeriod = new Map<string, MyPayPeriod>();
    for (const r of rows) {
      const part: MyPayPart = {
        statementId: r.statement_id,
        branchId: r.branch_id,
        branchName: names.branches.get(r.branch_id) ?? "",
        approvedAt: new Date(r.approved_at).toISOString(),
        lineCount: r.line_count,
        totalVnd: Number(r.total_vnd),
      };
      const period = byPeriod.get(r.period_id) ?? { periodId: r.period_id, startsOn: r.starts_on, endsOn: r.ends_on, parts: [], totalVnd: 0 };
      period.parts.push(part);
      period.totalVnd += part.totalVnd;
      byPeriod.set(r.period_id, period);
    }
    // The definer already orders newest period first.
    return ok({ periods: [...byPeriod.values()] });
  });
}

type MyLineRow = {
  line_id: string;
  statement_id: string;
  branch_id: string;
  kind: "session" | "adjustment";
  class_session_id: string | null;
  unit: PayRateUnit | null;
  quantity: number | null;
  rate_vnd: string | null;
  amount_vnd: string | null;
  note: string | null;
};

/** One month of the teacher's own approved pay: parts by branch with their lines (sessions by time, adjustments last). */
export async function getMyPayStatement(deps: PayrollDeps, ctx: PermissionContext, raw: unknown): Promise<Result<MyPayStatement>> {
  authorizeOwnPay(ctx);
  const parsed = z.strictObject({ periodId: z.uuid() }).safeParse(raw);
  // A malformed id and a month that is not theirs (or still a draft) are the same answer.
  if (!parsed.success) return fail("pay_statement.not_found");
  const periodId = parsed.data.periodId.toLowerCase();
  return wrap(ctx, async () => {
    const { tx } = deps;
    const parts = (await myParts(tx)).filter((r) => r.period_id === periodId);
    if (parts.length === 0) return fail("pay_statement.not_found");
    const lineRows = [
      ...(await tx.execute<MyLineRow>(sql`
        select line_id, statement_id, branch_id, kind, class_session_id, unit, quantity, rate_vnd::text as rate_vnd, amount_vnd::text as amount_vnd, note
        from app_my_pay_statement_lines(${periodId}::uuid)`)),
    ];
    const sessionIds = [...new Set(lineRows.flatMap((l) => (l.class_session_id ? [l.class_session_id] : [])))];
    const { timeZone } = await tenantToday(deps, ctx.tenantId);
    const sessions = new Map<string, { startsAt: Date; endsAt: Date; className: string }>();
    if (sessionIds.length > 0) {
      const found = await tx.execute<{ id: string; starts_at: Date | string; ends_at: Date | string; name: string }>(sql`
        select cs.id, cs.starts_at, cs.ends_at, c.name
        from class_session cs join class c on c.tenant_id = cs.tenant_id and c.id = cs.class_id
        where cs.id in (${inUuids(sessionIds)})`);
      for (const f of found) sessions.set(f.id, { startsAt: new Date(f.starts_at), endsAt: new Date(f.ends_at), className: f.name });
    }
    const names = await namesOf(tx, [], parts.map((r) => r.branch_id));
    const mapped = lineRows.map((r) => {
      const session = r.class_session_id ? sessions.get(r.class_session_id) : undefined;
      const amountVnd = r.amount_vnd === null ? 0 : Number(r.amount_vnd);
      const line: MyPayLine = {
        id: r.line_id,
        kind: r.kind,
        sessionDay: session ? todayIn(timeZone, session.startsAt) : null,
        startTime: session ? hhmm(session.startsAt, timeZone) : null,
        endTime: session ? hhmm(session.endsAt, timeZone) : null,
        className: session?.className ?? null,
        unit: r.unit,
        quantity: r.quantity,
        rateVnd: r.rate_vnd === null ? null : Number(r.rate_vnd),
        amountVnd,
        adjustmentKind: r.kind === "adjustment" ? adjustmentKindOf(amountVnd) : null,
        note: r.note,
      };
      return { statementId: r.statement_id, line, at: session?.startsAt.getTime() ?? Number.POSITIVE_INFINITY };
    });
    const out: MyPayStatementPart[] = parts.map((p) => {
      // Sessions by start time (a line without a session after those of known time), adjustments last; stable otherwise.
      const own = mapped
        .filter((m) => m.statementId === p.statement_id)
        .sort((a, b) => Number(a.line.kind === "adjustment") - Number(b.line.kind === "adjustment") || (a.at === b.at ? 0 : a.at < b.at ? -1 : 1))
        .map((m) => m.line);
      return {
        statementId: p.statement_id,
        branchId: p.branch_id,
        branchName: names.branches.get(p.branch_id) ?? "",
        approvedAt: new Date(p.approved_at).toISOString(),
        lineCount: p.line_count,
        totalVnd: own.reduce((n, l) => n + l.amountVnd, 0),
        lines: own,
      };
    });
    out.sort((a, b) => a.branchName.localeCompare(b.branchName, "vi") || a.statementId.localeCompare(b.statementId));
    return ok({
      period: { id: periodId, startsOn: parts[0].starts_on, endsOn: parts[0].ends_on },
      parts: out,
      totalVnd: out.reduce((n, p) => n + p.totalVnd, 0),
      timeZone,
    });
  });
}

/**
 * Sessions taught per approved month for the dashboard tiles (issue #391): the session lines of the given periods
 * (at most the latest two, so two definer calls and never one per month). Counted from the same approved lines the
 * statement page shows, so a draft or another teacher's session can never be counted.
 */
export async function countMyTaughtSessions(deps: PayrollDeps, ctx: PermissionContext, periodIds: readonly string[]): Promise<Map<string, number>> {
  authorizeOwnPay(ctx);
  const counts = new Map<string, number>();
  await wrap(ctx, async () => {
    for (const id of periodIds) {
      const rows = await deps.tx.execute<{ n: number }>(sql`select count(*)::int as n from app_my_pay_statement_lines(${id}::uuid) where kind = 'session'`);
      counts.set(id, [...rows][0]?.n ?? 0);
    }
    return ok(null);
  });
  return counts;
}
