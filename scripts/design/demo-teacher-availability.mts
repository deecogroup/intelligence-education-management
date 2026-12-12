// Demo-only teacher availability (#369), in the throwaway demo database only. The shared seed (used by
// the tests) gives every teacher only "Tuesday 08:00-12:00", so each preview row of the closure re-plan
// (and every clash check) read "Giáo viên không rảnh". This script, run by the demo workflow before the
// crawl, adds what a real teacher would have entered: the hours of the teacher's own classes (with a
// margin) plus a typical evening and weekend slot. The seed class TN1-B (teacher 1 at branch 2, Friday) is
// left uncovered on purpose, so the demo also shows one real conflict. Safe to run again: a row with the
// same window is skipped.
//
//   pnpm exec tsx --env-file-if-exists=.env.local scripts/design/demo-teacher-availability.mts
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
if (!["localhost", "127.0.0.1", "[::1]", "::1"].includes(host)) throw new Error("demo-teacher-availability: DATABASE_URL must be a localhost database");

/** The class left uncovered so the demo shows one real conflict. */
const UNCOVERED_CLASS = "TN1-B";

const toMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
const toHhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

const { db, close } = createDb(dbUrl!, { max: 1 });
try {
  const tenant = SEED_TENANTS.find((t) => t.subdomain === CENTER)!;
  const owner = tenant.users.find((u) => u.role === "owner")!;
  const ctx = { tenantId: tenant.id, userId: owner.id, role: "owner" as const, branchIds: tenant.branches.map((b) => b.id) };
  const sc = tenant.records.schedule;
  // Wanted windows per teacher, branch and weekday; classes widen them, extras add typical slots.
  const wanted = new Map<string, { teacherId: string; branchId: string; weekday: number; start: number; end: number }>();
  const want = (teacherId: string, branchId: string, weekday: number, start: number, end: number) => {
    const key = `${teacherId}|${branchId}|${weekday}`;
    const w = wanted.get(key);
    if (w) {
      w.start = Math.min(w.start, start);
      w.end = Math.max(w.end, end);
    } else wanted.set(key, { teacherId, branchId, weekday, start, end });
  };
  for (const c of sc.classes) {
    if (c.code === UNCOVERED_CLASS) continue;
    for (const p of c.patterns) want(c.teacherId, c.branchId, p.weekday, toMin(p.startTime) - 30, toMin(p.endTime) + 30);
  }
  // Typical extra slots: a weekday evening for teachers who teach in the evening, and a weekend slot.
  const [t1, t2, t3] = sc.teachers;
  const [b1, b2] = tenant.branches.map((b) => b.id);
  // Tuesday: teacher 1 teaches only Mon/Wed at branch 1 and Fri at branch 2, so this overlaps no class.
  want(t1.id, b1, 2, toMin("18:00"), toMin("21:00"));
  want(t2.id, b1, 6, toMin("08:00"), toMin("12:00"));
  want(t2.id, b1, 1, toMin("18:00"), toMin("21:00"));
  want(t1.id, b2, 6, toMin("13:00"), toMin("17:00"));
  want(t3.id, b2, 6, toMin("07:30"), toMin("12:00"));

  let added = 0;
  await withTenant(ctx, async (tx) => {
    for (const w of wanted.values()) {
      const had = (await tx.execute(sql`select 1 from teacher_availability where tenant_id = ${tenant.id} and teacher_id = ${w.teacherId}::uuid and branch_id = ${w.branchId}::uuid and weekday = ${w.weekday} and kind = 'available' and start_time = ${toHhmm(w.start)}::time and end_time = ${toHhmm(w.end)}::time limit 1`)) as unknown as unknown[];
      if (had.length > 0) continue;
      // Deliberate, demo-only: a direct insert skips saveAvailabilityWeek (cross-branch and travel-buffer checks, audit
      // log). Never copy this into app code; the app must always go through saveAvailabilityWeek.
      await tx.execute(sql`insert into teacher_availability (tenant_id, teacher_id, branch_id, weekday, kind, start_time, end_time, valid_from, valid_to)
        values (${tenant.id}, ${w.teacherId}, ${w.branchId}, ${w.weekday}, 'available', ${toHhmm(w.start)}, ${toHhmm(w.end)}, '2026-11-01', null)`);
      added++;
    }
  }, db);
  console.log(`demo-teacher-availability: ${added} availability row(s) added`);
} finally {
  await close();
}
process.exit(0);
