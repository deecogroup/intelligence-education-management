// Demo-only data for the AI label on the parent portal (#699, ADR 0031 section 9), in the throwaway demo database
// only. The shared seed (used by the tests) has no marked note, and a marked note that persists makes the rollback
// tests of older migrations refuse. This script, run by the demo workflow before the crawl, marks the seeded note of
// the first taught lesson in each class of the children the demo crawl signs in as (the first rostered student of each
// branch, see eligibleGuardianPhones in lib.mts), so /portal/learning/<session> and /portal/attendance show the label
// under that note and the other lessons show none. Safe to run again.
//
//   pnpm exec tsx --env-file-if-exists=.env.local scripts/design/demo-ai-note.mts
//
// Refuses a database that is not on localhost. Generated seed data only.
import { sql } from "drizzle-orm";
import { createDb } from "../../src/db/client";
import { withTenant } from "../../src/db/tenant";
import { SEED_TENANTS } from "../db/seed-data.mts";
import { CENTER } from "./lib.mts";

const dbUrl = process.env.DATABASE_URL;
let host = "";
try {
  host = new URL(dbUrl ?? "").hostname;
} catch {
  // Falls through to the refusal below.
}
if (!["localhost", "127.0.0.1", "[::1]", "::1"].includes(host)) throw new Error("demo-ai-note: DATABASE_URL must be a localhost database");

const { db, close } = createDb(dbUrl!, { max: 1 });
try {
  const tenant = SEED_TENANTS.find((t) => t.subdomain === CENTER)!;
  const owner = tenant.users.find((u) => u.role === "owner")!;
  const ctx = { tenantId: tenant.id, userId: owner.id, role: "owner" as const, branchIds: tenant.branches.map((b) => b.id) };
  const r = tenant.records;
  const classIds = tenant.branches.flatMap((b) => {
    const ce = r.schedule.classEnrolments.find((x) => x.branchId === b.id && r.students.find((s) => s.id === x.studentId)?.branchId === b.id);
    return ce ? r.schedule.classEnrolments.filter((x) => x.studentId === ce.studentId && x.leftOn === null).map((x) => x.classId) : [];
  });
  let marked = 0;
  if (classIds.length > 0) {
    await withTenant(ctx, async (tx) => {
      const ids = sql.join(classIds.map((c) => sql`${c}::uuid`), sql`, `);
      const rows = (await tx.execute(sql`
        update lesson_report set ai_assisted = true
         where tenant_id = ${tenant.id} and class_id in (${ids}) and btrim(coalesce(teacher_note, '')) <> ''
        returning id`)) as unknown as unknown[];
      marked = rows.length;
    }, db);
  }
  console.log(`AI note demo data: ${marked} seeded notes marked.`);
} finally {
  await close();
}
