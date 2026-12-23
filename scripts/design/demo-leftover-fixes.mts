// Demo-only data for the leftover screen fixes (#311 item 6, #422 item 4), in the throwaway demo database only.
//
//  - #311 item 6: a class whose roster is already over its room. The shared seed's rooms are large and its rosters
//    small, so the clash panel of "Sửa lớp" would never show the new yellow line "Lớp đã có {n} học viên, nhiều hơn sức
//    chứa phòng". This makes the room of the branch 1 class TN1-A hold one fewer than its roster (and adds one student
//    to that roster first when it has a single one).
//  - #422 item 4: a second make-up credit at branch 2, next to the one demo-makeup.mts booked into a separate lesson, so
//    the "Xếp lịch học bù" dialog of that student, tab "Buổi học bù riêng", lists that lesson to join ("Buổi học bù
//    riêng đã có", with the seats left). Skipped (with a note) when demo-makeup.mts booked no separate lesson.
//
//   NODE_OPTIONS=--conditions=react-server pnpm exec tsx --env-file-if-exists=.env.local scripts/design/demo-leftover-fixes.mts
//
// Run after demo-makeup.mts. Refuses a database that is not on localhost. Generated seed data only; safe to run again.
import { sql } from "drizzle-orm";
import { createDb } from "../../src/db/client";
import { withTenant } from "../../src/db/tenant";
import { SEED_TENANTS } from "../db/seed-data.mts";
import { CENTER } from "./lib.mts";

const dbUrl = process.env.DATABASE_URL ?? "";
let host = "";
try {
  host = new URL(dbUrl).hostname;
} catch {
  // Falls through to the refusal below.
}
if (!["localhost", "127.0.0.1", "[::1]"].includes(host)) throw new Error("demo-leftover-fixes: DATABASE_URL must be a localhost database");

const { db, close } = createDb(dbUrl, { max: 1 });
try {
  const tenant = SEED_TENANTS.find((t) => t.subdomain === CENTER)!;
  const owner = tenant.users.find((u) => u.role === "owner")!;
  const ctx = { tenantId: tenant.id, userId: owner.id, role: "owner" as const, branchIds: tenant.branches.map((b) => b.id) };
  const [b1, b2] = tenant.branches;
  const out: string[] = [];
  const rows = async <T,>(tx: Parameters<Parameters<typeof withTenant>[1]>[0], q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];

  // 1. #311 item 6: the room of TN1-A holds one fewer than the roster.
  await withTenant(
    ctx,
    async (tx) => {
      const [cls] = await rows<{ id: string; roomId: string; courseId: string }>(
        tx,
        sql`select id::text, room_id::text as "roomId", course_id::text as "courseId" from class where tenant_id = ${tenant.id}::uuid and branch_id = ${b1.id}::uuid and code = 'TN1-A' and room_id is not null`,
      );
      if (!cls) return void out.push("no class TN1-A with a room");
      const count = async () => (await rows<{ n: number }>(tx, sql`select count(*)::int as n from class_enrolment where class_id = ${cls.id}::uuid and left_on is null and tag = 'regular'`))[0].n;
      if ((await count()) < 2) {
        await tx.execute(sql`
          insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
          select e.tenant_id, c.branch_id, c.id, e.id, e.student_id, c.start_date
            from class c join enrolment e on e.tenant_id = c.tenant_id and e.course_id = c.course_id and e.branch_id = c.branch_id
           where c.id = ${cls.id}::uuid and not exists (select 1 from class_enrolment x where x.class_id = c.id and x.student_id = e.student_id)
           order by e.id limit 1`);
      }
      const n = await count();
      if (n >= 2) {
        await tx.execute(sql`update room set capacity = ${n - 1} where id = ${cls.roomId}::uuid`);
        out.push(`TN1-A roster ${n} over its room (${n - 1} places)`);
      } else out.push("TN1-A has no second student to add");
    },
    db,
  );

  // 2. #422 item 4: a second credit at branch 2 that can join the separate lesson demo-makeup.mts booked.
  await withTenant(
    ctx,
    async (tx) => {
      const [lesson] = await rows<{ id: string }>(
        tx,
        sql`select b.id::text from room_booking b
             where b.tenant_id = ${tenant.id}::uuid and b.branch_id = ${b2.id}::uuid and b.purpose = 'makeup' and b.status = 'booked' and b.starts_at > now() order by b.starts_at limit 1`,
      );
      if (!lesson) return void out.push("no separate make-up lesson at branch 2 to join");
      const [have] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from student where tenant_id = ${tenant.id}::uuid and student_code = 'MAU-HB2'`);
      if (have.n > 0) return void out.push("second branch 2 credit already added");
      const [cls] = await rows<{ id: string; courseId: string }>(
        tx,
        sql`select c.id::text, c.course_id::text as "courseId" from class c
             where c.tenant_id = ${tenant.id}::uuid and c.branch_id = ${b2.id}::uuid and c.status = 'open'
               and exists (select 1 from class_session s where s.class_id = c.id and s.status = 'taught') order by c.code limit 1`,
      );
      if (!cls) return void out.push("no taught class at branch 2 for the second credit");
      const [s] = await rows<{ id: string }>(
        tx,
        sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${tenant.id}::uuid, ${b2.id}::uuid, 'MAU-HB2', 'Học Viên Học Bù Chung (Mẫu)') returning id::text`,
      );
      const [e] = await rows<{ id: string }>(
        tx,
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased)
            values (${tenant.id}::uuid, ${b2.id}::uuid, ${s.id}::uuid, ${cls.courseId}::uuid, (now() - interval '30 days')::date, 24) returning id::text`,
      );
      const [place] = await rows<{ id: string }>(
        tx,
        sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
            values (${tenant.id}::uuid, ${b2.id}::uuid, ${cls.id}::uuid, ${e.id}::uuid, ${s.id}::uuid, (now() - interval '30 days')::date) returning id::text`,
      );
      const [missed] = await rows<{ id: string }>(
        tx,
        sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, status)
            values (${tenant.id}::uuid, ${b2.id}::uuid, ${cls.id}::uuid, (select coalesce(max(sequence_no), 0) + 1 from class_session where class_id = ${cls.id}::uuid),
                    date_trunc('minute', now()) - interval '2 days', date_trunc('minute', now()) - interval '2 days' + interval '90 minutes', 'taught') returning id::text`,
      );
      await tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status)
        values (${tenant.id}::uuid, ${b2.id}::uuid, ${missed.id}::uuid, ${cls.id}::uuid, ${place.id}::uuid, ${s.id}::uuid, 'excused')`);
      await tx.execute(sql`select * from app_makeup_credit_sync_marks(${missed.id}::uuid, array[${s.id}]::uuid[])`);
      out.push("second branch 2 credit added (it can join the separate lesson)");
    },
    db,
  );
  console.log(`Leftover fixes demo data: ${out.join("; ")}.`);
} finally {
  await close();
}
