// Demo-only decided leave parts (#359), in the throwaway demo database only. The shared seed leaves its leave
// request pending (the tests rely on that) and the demo workflow's `capture-screens --only=leave` step approves
// only one part, so the "Đã xử lý" tab would have no declined part. This script decides the seed teacher's own
// request through the app's service (decideLeavePart, as the owner): the branch 2 part is declined with a note,
// and the branch 1 part is approved only if no part in the database is approved yet. Safe to run again: a part
// that is not pending is skipped.
//
//   NODE_OPTIONS=--conditions=react-server pnpm exec tsx --env-file-if-exists=.env.local scripts/design/demo-leave-decisions.mts
//
// Refuses a database that is not on localhost. Generated seed data only.
import { sql } from "drizzle-orm";
import { createDb } from "../../src/db/client";
import { withTenant } from "../../src/db/tenant";
import { decideLeavePart } from "../../src/features/leave/decisions";
import { SEED_LEAVE_STARTS_ON, SEED_TENANTS } from "../db/seed-data.mts";
import { CENTER } from "./lib.mts";

const dbUrl = process.env.DATABASE_URL;
let host = "";
try {
  host = new URL(dbUrl ?? "").hostname;
} catch {
  // Falls through to the refusal below.
}
if (!["localhost", "127.0.0.1", "[::1]", "::1"].includes(host)) throw new Error("demo-leave-decisions: DATABASE_URL must be a localhost database");

type Part = { id: string; version: number; branch_id: string; status: string };

const { db, close } = createDb(dbUrl!, { max: 1 });
try {
  const tenant = SEED_TENANTS.find((t) => t.subdomain === CENTER)!;
  const owner = tenant.users.find((u) => u.role === "owner")!;
  const ctx = { tenantId: tenant.id, userId: owner.id, role: "owner" as const, branchIds: tenant.branches.map((b) => b.id) };
  const [b1, b2] = tenant.branches.map((b) => b.id);
  const teacherId = tenant.records.schedule.teachers[0].id;
  const done: string[] = [];
  await withTenant(ctx, async (tx) => {
    // The seed's own request: the teacher's earliest one (January 2027), one part per branch.
    const parts = (await tx.execute(sql`
      select p.id::text, p.version, p.branch_id::text, p.status
        from leave_request_part p
        join leave_request r on r.id = p.leave_request_id
       where p.tenant_id = ${tenant.id} and r.teacher_id = ${teacherId}::uuid and r.starts_on = ${SEED_LEAVE_STARTS_ON}::date
       order by p.branch_id`)) as unknown as Part[];
    // Fail loudly if the seed's leave is missing (wrong or unseeded database); decided parts are fine.
    if (parts.length === 0) throw new Error(`demo-leave-decisions: no leave part found for the seed request starting ${SEED_LEAVE_STARTS_ON}; is the database seeded?`);
    const [{ n }] = (await tx.execute(sql`select count(*)::int as n from leave_request_part where tenant_id = ${tenant.id} and status = 'approved'`)) as unknown as { n: number }[];
    const decide = async (p: Part | undefined, decision: "approved" | "declined", note: string) => {
      if (!p || p.status !== "pending") return;
      const r = await decideLeavePart({ tx }, ctx, { id: p.id, version: p.version, decision, note });
      if (!r.ok) throw new Error(`demo-leave-decisions: ${decision} failed: ${JSON.stringify(r)}`);
      done.push(decision);
    };
    await decide(parts.find((p) => p.branch_id === b2), "declined", "Lớp đã có người nhận trước (mẫu)");
    if (n === 0) await decide(parts.find((p) => p.branch_id === b1), "approved", "Đồng ý, nhớ bàn giao lớp (mẫu)");
  }, db);
  console.log(`demo-leave-decisions: ${done.length ? done.join(", ") : "nothing to decide"}`);
} finally {
  await close();
}
process.exit(0);
