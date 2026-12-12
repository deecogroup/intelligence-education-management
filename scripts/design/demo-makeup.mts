// Demo-only data for make-up scheduling (#126), in the throwaway demo database only. The shared seed has
// one unused make-up credit per branch and no booking, so the clickable demo would show neither the booked
// state on the student profile, the "Học bù" chip on a class roster, nor the teacher's "Buổi học bù riêng"
// list and "Điểm danh học bù" sheet. This script, run by the demo workflow before the crawl, books the branch 1
// credit into a session of another class and the branch 2 credit into a separate lesson taught by the seed
// teacher, through the same service the screens use (so every rule applies). No message is queued.
//
//   NODE_OPTIONS=--conditions=react-server pnpm exec tsx --env-file-if-exists=.env.local scripts/design/demo-makeup.mts
//
// (The service modules import `server-only`; the `react-server` condition makes that import a no-op outside Next.js.)
//
// Refuses a database that is not on localhost. Generated seed data only; a second run books nothing new.
import { sql } from "drizzle-orm";
import { createDb } from "../../src/db/client";
import { withTenant } from "../../src/db/tenant";
import {
  getMakeupOptions,
  getSeparateMakeupOptions,
  scheduleMakeup,
} from "../../src/features/makeup-credits/scheduling";
import { SEED_TENANTS } from "../db/seed-data.mts";
import { CENTER } from "./lib.mts";

const dbUrl = process.env.DATABASE_URL ?? "";
let host = "";
try {
  host = new URL(dbUrl).hostname;
} catch {
  // Falls through to the refusal below.
}
if (!["localhost", "127.0.0.1", "[::1]", "::1"].includes(host)) throw new Error("demo-makeup: DATABASE_URL must be a localhost database");

const { db, close } = createDb(dbUrl, { max: 1 });
try {
  const tenant = SEED_TENANTS.find((t) => t.subdomain === CENTER)!;
  const owner = tenant.users.find((u) => u.role === "owner")!;
  const teacher = tenant.records.schedule.teachers[0]; // the seed teacher login, who teaches at both branches
  const ctx = {
    tenantId: tenant.id,
    userId: owner.id,
    role: "owner" as const,
    branchIds: tenant.branches.map((b) => b.id),
  };
  const [b1, b2] = tenant.branches;
  const out: string[] = [];

  const creditOf = (branchId: string) =>
    withTenant(
      ctx,
      async (tx) => {
        const rows = (await tx.execute(
          sql`select id::text as id from makeup_credit where tenant_id = ${tenant.id}::uuid and branch_id = ${branchId}::uuid and status = 'available' order by created_at, id limit 1`,
        )) as unknown as { id: string }[];
        return rows[0]?.id ?? null;
      },
      db,
    );

  // 0. The seed has one class per course at branch 1, and a student is already on that class's roster, so there
  // would be no other class to book into. Add GT-C, a second class of the same course as GT-B1 (whose student holds the credit), with the
  // sessions of GT-B1 two hours later in the other branch 1 room and with the seed teacher (demo database only).
  await withTenant(
    ctx,
    async (tx) => {
      const made = await tx.execute(sql`
      insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, room_id, start_date, planned_end_date, max_students, min_students, status)
      select a.tenant_id, a.branch_id, a.course_id, 'GT-C', 'Giao tiếp B1 tối muộn (mẫu)', ${teacher.id}::uuid, ${tenant.records.schedule.rooms[0].id}::uuid,
             a.start_date, a.planned_end_date, a.max_students, a.min_students, 'open'
        from class a where a.tenant_id = ${tenant.id}::uuid and a.code = 'GT-B1'
         and not exists (select 1 from class x where x.tenant_id = a.tenant_id and x.code = 'GT-C')
      returning id`);
      if (made.length === 0) return;
      await tx.execute(sql`
      insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id, teacher_id, syllabus_lesson_id, status)
      select s.tenant_id, s.branch_id, ${made[0].id}::uuid, s.sequence_no, s.starts_at + interval '2 hours', s.ends_at + interval '2 hours',
             ${tenant.records.schedule.rooms[0].id}::uuid, ${teacher.id}::uuid, s.syllabus_lesson_id, 'scheduled'
        from class_session s join class a on a.id = s.class_id
       where a.tenant_id = ${tenant.id}::uuid and a.code = 'GT-B1' and s.status = 'scheduled' and s.starts_at > now()`);
      out.push("class GT-C added");
    },
    db,
  );

  // 1. The branch 1 credit into a session of another class (the first eligible one).
  const first = await creditOf(b1.id);
  if (first) {
    await withTenant(
      ctx,
      async (tx) => {
        const opts = await getMakeupOptions(tx, ctx, { creditId: first });
        if (!opts.ok) throw new Error(`options: ${opts.error.code}`);
        const pick = opts.data.sessions.find((s) => s.count < s.limit);
        if (!pick)
          return void out.push(
            `no session to book the branch 1 credit into (${opts.data.credit.courseName}, ${opts.data.sessions.length} options in ${opts.data.window.from}..${opts.data.window.to})`,
          );
        const res = await scheduleMakeup({ tx }, ctx, {
          creditId: first,
          version: opts.data.credit.version,
          target: { kind: "session", classSessionId: pick.classSessionId },
          sendConfirmation: false,
        });
        out.push(
          res.ok
            ? `branch 1 credit booked into session ${pick.classSessionId}`
            : `branch 1 credit not booked: ${res.error.code}`,
        );
      },
      db,
    );
  }

  // 2. The branch 2 credit into a separate lesson taught by the seed teacher, in the first hour from now (between
  // 08:00 and 20:00 local, within two days) with a free room, so it falls in the teacher's current week.
  const second = await creditOf(b2.id);
  if (second) {
    const hour = 3600_000;
    const firstHour = Math.ceil((Date.now() + hour) / hour) * hour;
    let booked = false;
    // First pass: the teacher is available, within two days. Second pass: the teacher is only not busy (the seed
    // availability leaves weekends and evenings out), so the lesson is in the teacher's current week.
    for (const [strict, hours] of [
      [true, 48],
      [false, 24 * 6],
    ] as const) {
      for (let i = 0; i < hours && !booked; i++) {
        const start = new Date(firstHour + i * hour);
        const localHour = (start.getUTCHours() + 7) % 24;
        if (localHour < 8 || localHour > 20) continue;
        const args = {
          creditId: second,
          startsAt: start.toISOString(),
          endsAt: new Date(start.getTime() + hour).toISOString(),
        };
        booked = await withTenant(
          ctx,
          async (tx) => {
            const opts = await getSeparateMakeupOptions(tx, ctx, args);
            if (!opts.ok) return false;
            const t = opts.data.teachers.find(
              (x) =>
                x.id === teacher.id && !x.busy && !(strict && x.unavailable),
            );
            const room = opts.data.rooms[0];
            const cur = await getMakeupOptions(tx, ctx, { creditId: second });
            if (!t || !room || !cur.ok) return false;
            const res = await scheduleMakeup({ tx }, ctx, {
              creditId: second,
              version: cur.data.credit.version,
              target: {
                kind: "separate",
                roomId: room.id,
                teacherId: t.id,
                startsAt: args.startsAt,
                endsAt: args.endsAt,
                note: "Học bù riêng (mẫu)",
              },
              sendConfirmation: false,
            });
            if (res.ok)
              out.push(
                `branch 2 credit booked into a separate lesson on ${args.startsAt}`,
              );
            return res.ok;
          },
          db,
        );
      }
    }
    if (!booked) out.push("no free slot for the branch 2 separate lesson");
  }
  console.log(
    `Make-up demo data: ${out.join("; ") || "nothing to book (no available credits)"}.`,
  );
} finally {
  await close();
}
