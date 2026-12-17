// Demo-only data for merging duplicate records (#171), in the throwaway demo database only. The shared seed has
// no duplicate pair, so the merge screens ("Gộp hồ sơ" on a student, "Gộp phụ huynh" on a parent card) would
// have nothing to compare. This script, run by the demo workflow before the crawl, adds two fake duplicate
// students at the first branch with fixed ids (so scripts/design/demo-routes.mts can name them): a kept record
// and its duplicate, each with its own parent. The students differ in school and phone; the parents differ in
// phone, so the parent merge shows the phone conflict that must be chosen before confirming.
//
//   NODE_OPTIONS=--conditions=react-server pnpm exec tsx --env-file-if-exists=.env.local scripts/design/demo-record-merge.mts
//
// Refuses a database that is not on localhost. Generated, obviously fake data only (phones in the 0100 range).
import { sql } from "drizzle-orm";
import { createDb } from "../../src/db/client";
import { withTenant } from "../../src/db/tenant";
import { SEED_TENANTS } from "../db/seed-data.mts";
import { CENTER } from "./lib.mts";

/** The fixed ids the demo routes use. */
export const DEMO_MERGE = {
  keptStudent: "00000000-0000-4000-8171-000000000001",
  duplicateStudent: "00000000-0000-4000-8171-000000000002",
  keptGuardian: "00000000-0000-4000-8171-000000000011",
  duplicateGuardian: "00000000-0000-4000-8171-000000000012",
} as const;

const dbUrl = process.env.DATABASE_URL ?? "";
let host = "";
try {
  host = new URL(dbUrl).hostname;
} catch {
  // Falls through to the refusal below.
}
if (!["localhost", "127.0.0.1", "[::1]"].includes(host)) throw new Error("demo-record-merge: DATABASE_URL must be a localhost database");

const { db, close } = createDb(dbUrl, { max: 1 });
try {
  const tenant = SEED_TENANTS.find((t) => t.subdomain === CENTER)!;
  const [b1] = tenant.branches.map((b) => b.id);
  const owner = { tenantId: tenant.id, userId: tenant.users.find((x) => x.role === "owner")!.id, role: "owner" as const, branchIds: tenant.branches.map((b) => b.id) };
  await withTenant(
    owner,
    async (tx) => {
      const student = (id: string, code: string, name: string, school: string) =>
        tx.execute(sql`insert into student (id, tenant_id, branch_id, student_code, status, full_name, date_of_birth, school, grade)
          values (${id}, ${tenant.id}, ${b1}, ${code}, 'enrolled', ${name}, '2016-05-01', ${school}, '4') on conflict (id) do nothing`);
      const guardian = (id: string, name: string, phone: string) =>
        tx.execute(sql`insert into guardian (id, tenant_id, full_name, phone) values (${id}, ${tenant.id}, ${name}, ${phone}) on conflict (id) do nothing`);
      const link = (studentId: string, guardianId: string) =>
        tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship, is_primary)
          values (${tenant.id}, ${studentId}, ${guardianId}, 'mother', true) on conflict do nothing`);
      await student(DEMO_MERGE.keptStudent, "HV-MAU-171A", "Học viên mẫu trùng hồ sơ", "Trường Tiểu học mẫu A");
      await student(DEMO_MERGE.duplicateStudent, "HV-MAU-171B", "Học viên mẫu trùng hồ sơ", "Trường Tiểu học mẫu B");
      await guardian(DEMO_MERGE.keptGuardian, "Phụ huynh mẫu trùng hồ sơ", "0100171001");
      await guardian(DEMO_MERGE.duplicateGuardian, "Phụ huynh mẫu trùng hồ sơ", "0100171002");
      await link(DEMO_MERGE.keptStudent, DEMO_MERGE.keptGuardian);
      await link(DEMO_MERGE.duplicateStudent, DEMO_MERGE.duplicateGuardian);
    },
    db,
  );
  console.log("Record merge demo data: a kept student and its duplicate at the first branch, each with its own parent (different phones).");
} finally {
  await close();
}
