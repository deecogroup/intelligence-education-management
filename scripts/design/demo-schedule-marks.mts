// Demo-only data for the change marks on the parent portal timetable (#139), in the throwaway demo
// database only. The shared seed (used by the tests) has no changed sessions, so the clickable demo
// would show an unmarked list. This script, run by the demo workflow before the crawl, gives the
// children the demo crawl signs in as (the first rostered student of each branch, see
// eligibleGuardianPhones in lib.mts) upcoming changes among the first sessions of their timetable:
// one moved, one with another room than planned, one taught by a substitute and one added. They are
// written the way the app's services write them (the session row plus a schedule_change log row;
// the first log row of a session is the plan). Safe to run again: a child that has changes is skipped.
// The parent messages about these changes are made by demo-schedule-messages.mts, which runs next.
//
//   pnpm exec tsx --env-file-if-exists=.env.local scripts/design/demo-schedule-marks.mts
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
if (!["localhost", "127.0.0.1", "[::1]", "::1"].includes(host)) throw new Error("demo-schedule-marks: DATABASE_URL must be a localhost database");

type Session = {
  id: string;
  branch_id: string;
  class_id: string;
  room_id: string | null;
  teacher_id: string | null;
  starts_at: string;
  ends_at: string;
};

const { db, close } = createDb(dbUrl!, { max: 1 });
try {
  const tenant = SEED_TENANTS.find((t) => t.subdomain === CENTER)!;
  const owner = tenant.users.find((u) => u.role === "owner")!;
  const ctx = { tenantId: tenant.id, userId: owner.id, role: "owner" as const, branchIds: tenant.branches.map((b) => b.id) };
  const r = tenant.records;
  // The same children as the demo guardian preference in lib.mts (first rostered student of each branch).
  const students = tenant.branches.flatMap((b) => {
    const ce = r.schedule.classEnrolments.find((x) => x.branchId === b.id && r.students.find((s) => s.id === x.studentId)?.branchId === b.id);
    return ce ? [ce.studentId] : [];
  });
  let marked = 0;
  await withTenant(ctx, async (tx) => {
    for (const studentId of students) {
      const classIds = r.schedule.classEnrolments.filter((ce) => ce.studentId === studentId && ce.leftOn === null).map((ce) => ce.classId);
      if (classIds.length === 0) continue;
      const ids = sql.join(classIds.map((c) => sql`${c}::uuid`), sql`, `);
      // Run again on the same database: the child already has changes, add none.
      const had = (await tx.execute(sql`select 1 from schedule_change where tenant_id = ${tenant.id} and class_id in (${ids}) limit 1`)) as unknown as unknown[];
      if (had.length > 0) continue;
      // The child's next sessions, as the portal lists them, skipping a session already changed.
      const next = (await tx.execute(sql`
        select s.id, s.branch_id, s.class_id, s.room_id, s.teacher_id, s.starts_at, s.ends_at
        from class_session s
        where s.tenant_id = ${tenant.id} and s.class_id in (${ids}) and s.status = 'scheduled'
          and s.starts_at > now() + interval '1 day'
          and not exists (select 1 from schedule_change c where c.class_session_id = s.id)
        order by s.starts_at limit 5`)) as unknown as Session[];
      if (next.length < 4) continue;
      const [mv, room, sub, add] = next;
      const iso = (v: string | Date) => new Date(v).toISOString();
      const log = (s: Session, kind: string, cols: ReturnType<typeof sql>, vals: ReturnType<typeof sql>) =>
        tx.execute(sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind, ${cols})
                       values (${tenant.id}, ${s.branch_id}, ${s.class_id}, ${s.id}, ${kind}, ${vals})`);
      // Moved two hours later.
      const mvStart = new Date(new Date(mv.starts_at).getTime() + 2 * 3_600_000).toISOString();
      const mvEnd = new Date(new Date(mv.ends_at).getTime() + 2 * 3_600_000).toISOString();
      await tx.execute(sql`update class_session set status = 'moved', starts_at = ${mvStart}, ends_at = ${mvEnd} where id = ${mv.id}`);
      await log(
        mv,
        "moved",
        sql`previous_starts_at, previous_ends_at, previous_room_id, previous_teacher_id, starts_at, ends_at, room_id, teacher_id`,
        sql`${iso(mv.starts_at)}, ${iso(mv.ends_at)}, ${mv.room_id}, ${mv.teacher_id}, ${mvStart}, ${mvEnd}, ${mv.room_id}, ${mv.teacher_id}`,
      );
      // Same time, another room than the plan's (the plan's room is a snapshot id: no foreign key).
      await tx.execute(sql`update class_session set status = 'moved' where id = ${room.id}`);
      await log(
        room,
        "moved",
        sql`previous_starts_at, previous_ends_at, previous_room_id, previous_teacher_id, starts_at, ends_at, room_id, teacher_id`,
        sql`${iso(room.starts_at)}, ${iso(room.ends_at)}, gen_random_uuid(), ${room.teacher_id}, ${iso(room.starts_at)}, ${iso(room.ends_at)}, ${room.room_id}, ${room.teacher_id}`,
      );
      // A substitute teacher (fake, one per branch) teaches the third.
      const subs = (await tx.execute(sql`
        insert into teacher (tenant_id, full_name, display_name, home_branch_id, employment_type)
        values (${tenant.id}, 'Giáo Viên Dạy Thay (Mẫu)', 'Thầy Thay Mẫu', ${sub.branch_id}, 'part_time') returning id`)) as unknown as { id: string }[];
      await tx.execute(sql`insert into teacher_branch (tenant_id, teacher_id, branch_id) values (${tenant.id}, ${subs[0].id}, ${sub.branch_id})`);
      await tx.execute(sql`update class_session set substitute_teacher_id = ${subs[0].id} where id = ${sub.id}`);
      await log(sub, "substitute", sql`starts_at, ends_at, room_id, teacher_id`, sql`${iso(sub.starts_at)}, ${iso(sub.ends_at)}, ${sub.room_id}, ${subs[0].id}`);
      // The fourth was added to the schedule (its first log row is "added").
      await log(add, "added", sql`starts_at, ends_at, room_id, teacher_id`, sql`${iso(add.starts_at)}, ${iso(add.ends_at)}, ${add.room_id}, ${add.teacher_id}`);
      marked += 1;
    }
  }, db);
  console.log(`Schedule marks demo data: changes added to the next sessions of ${marked} demo children.`);
} finally {
  await close();
}
