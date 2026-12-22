// Load-time check of the owner overview reads (issue #501) against the data of scripts/db/perf-seed.mts.
// LOCAL, NON-PRODUCTION DATABASES ONLY (same refusal as the seed). Connects as the app role (DATABASE_URL),
// so row-level security applies exactly as in the pages; writes nothing.
//
// What it times: the reads each page runs in parallel inside the server component (money page: earned months,
// cash/discount/overdue flows, branch list; students page: earned months, student activity and report, renewal
// outcomes, leads by source and sales trend), as the owner (all branches) and as a branch manager (one branch).
// That is the database and service time of the page, without Next.js rendering, auth and the network.
// Then EXPLAIN (ANALYZE, BUFFERS) of the three queries named in the issue.
//
// Usage: pnpm db:perf-measure [--runs=5]
import { PgDialect } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { withTenant } from "../../src/db/tenant";
import { getOverviewEarned, getOverviewGrowth, getOverviewStudents } from "../../src/features/owner-overview/students-service";
import { getOverviewFlows } from "../../src/features/owner-overview/money-service";
import { getLeadSourceMonths } from "../../src/features/leads/source-months";
import { getStudentActivityMonths } from "../../src/features/student-reports/service";
import { getRenewalOutcomeMonths } from "../../src/features/renewals/outcomes";
import { branch } from "../../src/db/schema";
import type { StaffContext } from "../../src/lib/auth/session";
import { overviewMonths } from "../../src/features/owner-overview/params";
import { assertLocalOnly, PERF_TENANT } from "./perf-common.mts";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set (app role, see .env.example)");
assertLocalOnly(url);

const runs = Number(process.argv.find((a) => a.startsWith("--runs="))?.slice(7) ?? 5);
const t = PERF_TENANT;
const allBranches = t.branches.map((b) => b.id);
const owner: StaffContext = { actorType: "user", tenantId: t.id, userId: t.owner.id, role: "owner", branchIds: allBranches };
const manager: StaffContext = { actorType: "user", tenantId: t.id, userId: t.manager.id, role: "branch_manager", branchIds: [allBranches[0]] };

const [{ month }] = (await withTenant(owner, (tx) => tx.execute(sql`select to_char(now() at time zone 'Asia/Ho_Chi_Minh', 'YYYY-MM') as month`))) as unknown as { month: string }[];
const months = overviewMonths(month);
const range = (ids: string[]) => ({ branchIds: ids, from: months[0], to: month });

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const fmt = (ms: number) => `${(ms / 1000).toFixed(2)} s`;

async function time(label: string, fn: () => Promise<unknown>): Promise<void> {
  const first = performance.now();
  await fn();
  const cold = performance.now() - first;
  const xs: number[] = [];
  for (let i = 0; i < runs; i++) {
    const s = performance.now();
    await fn();
    xs.push(performance.now() - s);
  }
  console.log(`| ${label} | ${fmt(cold)} | ${fmt(median(xs))} | ${fmt(Math.min(...xs))} | ${fmt(Math.max(...xs))} |`);
}

const pageReads = {
  money: (ctx: StaffContext, ids: string[]) => () =>
    Promise.all([
      withTenant(ctx, (tx) => tx.select({ id: branch.id, name: branch.name }).from(branch)),
      withTenant(ctx, (tx) => getOverviewEarned(tx, ctx, { branchIds: ids, month })),
      withTenant(ctx, (tx) => getOverviewFlows(tx, ctx, { branchIds: ids, month })),
    ]),
  students: (ctx: StaffContext, ids: string[]) => () =>
    Promise.all([
      withTenant(ctx, (tx) => getOverviewEarned(tx, ctx, { branchIds: ids, month })),
      withTenant(ctx, (tx) => getOverviewStudents(tx, ctx, { branchIds: ids, month })),
      withTenant(ctx, (tx) => getOverviewGrowth(tx, ctx, { branchIds: ids, month })),
    ]),
};

console.log(`Tenant ${t.subdomain}, month ${month}, window ${months[0]}..${month}, ${runs} timed runs after one cold run.\n`);
console.log("| Read | First run | Median | Min | Max |\n|---|---|---|---|---|");
for (const [who, ctx, ids] of [["owner, 3 branches", owner, allBranches], ["branch manager, 1 branch", manager, [allBranches[0]]]] as const) {
  await time(`money page reads, ${who}`, pageReads.money(ctx, [...ids]));
  await time(`students page reads, ${who}`, pageReads.students(ctx, [...ids]));
}
console.log("\nParts of the students page (owner, 3 branches), one at a time:\n\n| Read | First run | Median | Min | Max |\n|---|---|---|---|---|");
await time("getOverviewEarned", () => withTenant(owner, (tx) => getOverviewEarned(tx, owner, { branchIds: allBranches, month })));
await time("getOverviewFlows (money)", () => withTenant(owner, (tx) => getOverviewFlows(tx, owner, { branchIds: allBranches, month })));
await time("getOverviewStudents", () => withTenant(owner, (tx) => getOverviewStudents(tx, owner, { branchIds: allBranches, month })));
await time("getOverviewGrowth", () => withTenant(owner, (tx) => getOverviewGrowth(tx, owner, { branchIds: allBranches, month })));
await time("getLeadSourceMonths", () => withTenant(owner, (tx) => getLeadSourceMonths(tx, owner, range(allBranches))));
await time("getStudentActivityMonths", () => withTenant(owner, (tx) => getStudentActivityMonths(tx, owner, range(allBranches))));
await time("getRenewalOutcomeMonths", () => withTenant(owner, (tx) => getRenewalOutcomeMonths(tx, owner, range(allBranches))));

// EXPLAIN (ANALYZE, BUFFERS): capture the SQL each function sends (rendered with its parameters inlined as literals) and explain it
// inside the same tenant context, as the app role.
const dialect = new PgDialect();
const literal = (v: unknown) => (v === null || v === undefined ? "null" : `'${String(v).replace(/'/g, "''")}'`);
function render(q: Parameters<PgDialect["sqlToQuery"]>[0]): string {
  const { sql: text, params } = dialect.sqlToQuery(q);
  return text.replace(/\$(\d+)/g, (_m, n) => literal(params[Number(n) - 1]));
}
type Captured = string[];
async function explainOf(label: string, ctx: StaffContext, call: (tx: Parameters<Parameters<typeof withTenant>[1]>[0]) => Promise<unknown>) {
  await withTenant(ctx, async (tx) => {
    const captured: Captured = [];
    const spy = new Proxy(tx, {
      get(target, prop, receiver) {
        if (prop === "execute") return (q: never) => (captured.push(render(q)), (target as never as { execute: (q: never) => unknown }).execute(q));
        const v = Reflect.get(target, prop, receiver);
        return typeof v === "function" ? v.bind(target) : v;
      },
    });
    await call(spy as typeof tx);
    for (const [i, text] of captured.entries()) {
      const plan = (await tx.execute(sql.raw(`explain (analyze, buffers) ${text}`))) as unknown as { "QUERY PLAN": string }[];
      console.log(`\n=== EXPLAIN (ANALYZE, BUFFERS): ${label}, query ${i + 1} of ${captured.length}, ${ctx.role}\n${plan.map((r) => r["QUERY PLAN"]).join("\n")}`);
    }
  });
}
if (process.argv.includes("--no-explain")) process.exit(0);
await explainOf("getLeadSourceMonths", owner, (tx) => getLeadSourceMonths(tx, owner, range(allBranches)));
await explainOf("getStudentActivityMonths", owner, (tx) => getStudentActivityMonths(tx, owner, range(allBranches)));
await explainOf("getRenewalOutcomeMonths", owner, (tx) => getRenewalOutcomeMonths(tx, owner, range(allBranches)));
process.exit(0);
