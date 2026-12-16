// Demo-only data for placement tests (#165), in the throwaway demo database only. The shared seed has
// one placement test per branch, in the past and without a teacher or a result, so the teacher's page
// /teacher/placement-tests would be empty and the lead profile would show no result. This script, run
// by the demo workflow before the crawl, adds two fake leads to the first branch and uses the app's own
// service as the owner to book them into a room in the coming days, both led by the seed teacher: one waits
// for its result, the other has one with the level "Starters" (a course level of the seed, so the
// enrol screen shows a matching course first).
//
//   NODE_OPTIONS=--conditions=react-server pnpm exec tsx --env-file-if-exists=.env.local scripts/design/demo-placement-tests.mts
//
// Refuses a database that is not on localhost. Generated seed data only. Run it again and it adds
// two more leads and tests (the room and time are searched for a free slot).
import { sql } from "drizzle-orm";
import { createDb } from "../../src/db/client";
import { withTenant } from "../../src/db/tenant";
import { bookPlacementTest, recordPlacementResult } from "../../src/features/placement-tests/service";
import { SEED_TENANTS } from "../db/seed-data.mts";
import { CENTER } from "./lib.mts";

const dbUrl = process.env.DATABASE_URL ?? "";
let host = "";
try {
  host = new URL(dbUrl).hostname;
} catch {
  // Falls through to the refusal below.
}
if (!["localhost", "127.0.0.1", "[::1]"].includes(host)) throw new Error("demo-placement-tests: DATABASE_URL must be a localhost database");

const { db, close } = createDb(dbUrl, { max: 1 });
try {
  const tenant = SEED_TENANTS.find((t) => t.subdomain === CENTER)!;
  const owner = tenant.users.find((u) => u.role === "owner")!;
  const [b1] = tenant.branches.map((b) => b.id);
  const ctx = { tenantId: tenant.id, userId: owner.id, role: "owner" as const, branchIds: tenant.branches.map((b) => b.id) };
  const teacher = tenant.records.schedule.teachers.find((t) => t.appUserId !== null && t.branchIds.includes(b1))!;
  const rooms = tenant.records.schedule.rooms.filter((r) => r.branchId === b1);
  const hour = 3_600_000;
  // The evening of tomorrow and the day after (local 19:00 = 12:00Z), so no daytime class is in the way.
  const slot = (days: number) => new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate() + days, 12, 0, 0));

  let booked = 0;
  await withTenant(
    ctx,
    async (tx) => {
      const stamp = Date.now().toString(36);
      for (const i of [0, 1]) {
        const [lead] = (await tx.execute(
          sql`insert into student (tenant_id, branch_id, student_code, full_name, status)
              values (${tenant.id}, ${b1}, ${`MAU-KT-${stamp}${i}`}, ${`Học viên mẫu kiểm tra ${i + 1}`}, 'lead') returning id::text as "studentId"`,
        )) as unknown as { studentId: string }[];
        await tx.execute(sql`insert into lead (tenant_id, student_id, branch_id) values (${tenant.id}, ${lead.studentId}, ${b1})`);
        let placementTestId: string | null = null;
        // Try a few days and rooms until the booking is free of clashes.
        search: for (let days = 1 + i; days <= 12; days++) {
          for (const room of rooms) {
            const startsAt = slot(days);
            const r = await bookPlacementTest({ tx }, ctx, {
              studentId: lead.studentId,
              roomId: room.id,
              startsAt: startsAt.toISOString(),
              endsAt: new Date(startsAt.getTime() + hour).toISOString(),
              teacherId: teacher.id,
            });
            if (r.ok) {
              placementTestId = r.data.placementTestId;
              break search;
            }
          }
        }
        if (!placementTestId) continue;
        booked++;
        if (i === 1) {
          const saved = await recordPlacementResult({ tx }, ctx, {
            placementTestId,
            assessedOn: new Date().toISOString().slice(0, 10),
            score: "7,5",
            maxScore: "10",
            scale: "Thang điểm 10 (mẫu)",
            level: "Starters",
            comment: "Nghe tốt, cần luyện viết (mẫu).",
          });
          if (!saved.ok) throw new Error(`demo-placement-tests: ${saved.error.code}`);
        }
      }
    },
    db,
  );
  console.log(`Placement test demo data: ${booked} tests booked for the seed teacher, one with a result.`);
} finally {
  await close();
}
