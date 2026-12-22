// Pilot-size fake data for load-time checks (issue #501): one obviously fake tenant with 3 branches,
// about 2,000 students with enrolments (3,000 enrolments, renewals and leavers), 5,000 leads over the
// 13 months of the owner overview, tuition prices, payments, classes, sessions and attendance.
// LOCAL, NON-PRODUCTION DATABASES ONLY: it refuses any host but localhost, 127.0.0.1, ::1, the compose
// service `db` or a Unix socket, and (unlike `pnpm seed`) ignores ALLOW_FAKE_SEED. Re-running replaces
// the tenant (and only it). Runs as the migration owner role; writes no schema, only rows.
//
// Usage: pnpm db:perf-seed [--seed=<number or text>]    (needs DATABASE_OWNER_URL, see .env.example)
// Then:  pnpm db:perf-measure
import { hash } from "@node-rs/argon2";
import { sql } from "drizzle-orm";
import { createDb } from "../../src/db/client";
import { anonymousContext } from "../../src/db/context";
import { withTenant } from "../../src/db/tenant";
import { appUser, branch, tenant, tenantDomain, tenantSetting, userBranch, userCredential } from "../../src/db/schema";
import { fakeName } from "../../src/lib/fake/names";
import { createRng, DEFAULT_SEED, parseSeed } from "../../src/lib/fake/random";
import { FAKE_MARK, SEED_PASSWORD, SEED_SETTINGS } from "./seed-data.mts";
import { assertLocalOnly, PERF_SIZES, PERF_TENANT } from "./perf-common.mts";
import { SEED_ARGON2_OPTIONS } from "./seed-lib.mts";
import { ownerUrl, seedArg } from "./shared.mts";

const t = PERF_TENANT;
const B = t.branches.map((b) => b.id);

async function main() {
  const url = ownerUrl();
  assertLocalOnly(url);
  const seed = parseSeed(seedArg(), DEFAULT_SEED);
  const rng = createRng(seed);
  const total = PERF_SIZES.leads + PERF_SIZES.legacyStudents;
  const names = Array.from({ length: total }, () => `${fakeName(rng).fullName} ${FAKE_MARK}`);
  const { db, close } = createDb(url, { max: 1 });
  const t0 = Date.now();
  const lap = (what: string) => console.log(`  ${what} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  try {
    const passwordHash = await hash(SEED_PASSWORD, SEED_ARGON2_OPTIONS);
    await withTenant(anonymousContext(t.id), async (tx) => {
      await tx.delete(tenant).where(sql`${tenant.id} = ${t.id}`);
      await tx.insert(tenant).values({ id: t.id, name: t.name });
      await tx.insert(tenantDomain).values({ subdomain: t.subdomain, tenantId: t.id });
      await tx.insert(branch).values(t.branches.map((b) => ({ ...b, tenantId: t.id })));
      await tx.insert(appUser).values([
        { id: t.owner.id, tenantId: t.id, email: t.owner.email, fullName: t.owner.fullName, role: "owner" },
        { id: t.manager.id, tenantId: t.id, email: t.manager.email, fullName: t.manager.fullName, role: "branch_manager" },
      ]);
      await tx.insert(userCredential).values([t.owner.id, t.manager.id].map((userId) => ({ tenantId: t.id, userId, passwordHash })));
      await tx.insert(userBranch).values([...B.map((branchId) => ({ tenantId: t.id, userId: t.owner.id, branchId })), { tenantId: t.id, userId: t.manager.id, branchId: B[0] }]);
      await tx.insert(tenantSetting).values(Object.entries(SEED_SETTINGS).map(([key, value]) => ({ tenantId: t.id, key, value })));
    }, db);
    lap("tenant, branches, owner and branch manager");

    const owner = { tenantId: t.id, userId: t.owner.id, role: "owner" as const, branchIds: [...B] };
    const T = sql`${t.id}::uuid`;
    const run = (tx: Parameters<Parameters<typeof withTenant>[1]>[0], q: ReturnType<typeof sql>) => tx.execute(q);

    // Dates: the 13 months of the overview end with the current month; "today" is the date this runs.
    const [{ anchor }] = (await db.execute(sql`select (now() at time zone 'Asia/Ho_Chi_Minh')::date::text as anchor`)) as unknown as { anchor: string }[];
    const winStart = `${anchor.slice(0, 7)}-01`;
    const A = sql`${anchor}::date`;
    const W = sql`(${winStart}::date - interval '12 months')::date`;

    // Everything below is one transaction with temp tables (dropped at commit), so a failed run leaves no half data.
    await withTenant(owner, async (tx) => {
      await run(tx, sql`select setseed(0.501)`);
      const TZ = sql`'Asia/Ho_Chi_Minh'`;

      // 1. Catalogue: six courses, fees at every branch.
      // The seven system lead sources are created with the tenant.
      await run(tx, sql`insert into course (tenant_id, name, level, billing_unit, session_count, month_count, session_minutes)
        select ${T}, n, l, u, sc, mc, 90 from (values
          ('Tiếng Anh thiếu nhi A1 (Mẫu)', 'A1', 'sessions', 48, null::int),
          ('Tiếng Anh thiếu nhi A2 (Mẫu)', 'A2', 'sessions', 48, null),
          ('Tiếng Anh thiếu niên B1 (Mẫu)', 'B1', 'sessions', 36, null),
          ('Luyện thi IELTS 5.5 (Mẫu)', 'IELTS', 'months', null, 3),
          ('Luyện thi IELTS 6.5 (Mẫu)', 'IELTS', 'months', null, 6),
          ('Giao tiếp người lớn (Mẫu)', 'GT', 'months', null, 3)) v(n, l, u, sc, mc)`);
      await run(tx, sql`insert into course_branch (tenant_id, course_id, branch_id) select ${T}, c.id, b.id from course c cross join branch b where c.tenant_id = ${T}`);
      await run(tx, sql`insert into course_fee (tenant_id, course_id, branch_id, fee_vnd)
        select ${T}, c.id, b.id, (case c.name when 'Luyện thi IELTS 6.5 (Mẫu)' then 18000000 when 'Luyện thi IELTS 5.5 (Mẫu)' then 9000000
                                  when 'Giao tiếp người lớn (Mẫu)' then 6000000 else 7200000 end)::bigint
          from course c cross join branch b where c.tenant_id = ${T}`);
      lap("courses and fees");

      // 2. Leads over 13 months (each lead is a student row) and legacy students from before the window.
      await run(tx, sql`create temp table pf_people as
        select n, gen_random_uuid() as id,
               (array[${B[0]}, ${B[1]}, ${B[2]}]::uuid[])[case when r < 0.45 then 1 when r < 0.8 then 2 else 3 end] as branch_id,
               case when n <= ${PERF_SIZES.leads} then 'lead' else 'legacy' end as kind,
               (case when n <= ${PERF_SIZES.leads} then ${W}::timestamp + random() * (${A}::timestamp - ${W}::timestamp)
                     else ${W}::timestamp - interval '9 months' + random() * interval '8 months' end) at time zone ${TZ} as created_at,
               random() as r_stage, random() as r_src, random() as r_conv, random() as r_loss, nm
          from (select n, random() as r, nm from jsonb_array_elements_text(${JSON.stringify(names)}::jsonb) with ordinality as x(nm, n)) q`);
      await run(tx, sql`create temp table pf_lead as
        select p.*, case when p.kind = 'legacy' then 'enrolled'
                         when p.r_conv < ${PERF_SIZES.leadConversion} and p.created_at < ((${A}::timestamp - interval '20 days') at time zone ${TZ}) then 'enrolled'
                         when p.created_at < ((${A}::timestamp - interval '30 days') at time zone ${TZ}) and p.r_stage < 0.55 then 'lost'
                         else (array['enquiry','placement_test','trial','trial_done'])[1 + floor(p.r_stage * 3.99)::int] end as stage
          from pf_people p`);
      await run(tx, sql`insert into student (id, tenant_id, branch_id, student_code, status, full_name, created_at, updated_at)
        select id, ${T}, branch_id, 'PF' || lpad(n::text, 6, '0'), case when stage = 'enrolled' then 'enrolled' else 'lead' end, nm, created_at, created_at from pf_lead`);
      await run(tx, sql`insert into lead (tenant_id, student_id, branch_id, stage, lost_reason, lead_source_id, stage_changed_at, created_at, updated_at)
        select ${T}, l.id, l.branch_id, 'enquiry', null,
               (select s.id from lead_source s where s.tenant_id = ${T} order by s.sort_order offset floor(l.r_src * 6.99)::int limit 1),
               l.created_at, l.created_at, l.created_at
          from pf_lead l where l.kind = 'lead'`);
      // A new lead must start at the first stage (lead_guard); the later stages are set afterwards.
      await run(tx, sql`update lead ld set stage = l.stage,
               lost_reason = case when l.stage = 'lost' then (array['price','schedule','location','competitor','no_response','not_ready','other'])[1 + floor(l.r_loss * 6.99)::int] end
          from pf_lead l where ld.tenant_id = ${T} and ld.student_id = l.id and l.stage <> 'enquiry'`);
      lap("students and leads");

      // 3. Enrolments: one per enrolled student, then a renewal enrolment for most that finished.
      const dur = sql`(case when c.billing_unit = 'sessions' then c.session_count * 7 / 2 else c.month_count * 30 end)::int`;
      await run(tx, sql`create temp table pf_e1 as
        select x.*, case when x.cancelled then 'cancelled' when x.planned_end < ${A} then 'finished' else 'active' end as status,
               case when x.cancelled then x.start_date when x.planned_end < ${A} then x.planned_end end as end_date
          from (select gen_random_uuid() as id, l.id as student_id, l.branch_id, c.id as course_id, c.billing_unit, c.session_count,
                       s.start_date, s.start_date + ${dur} as planned_end, random() < 0.02 as cancelled
                  from pf_lead l
                  cross join lateral (select * from course where tenant_id = ${T} order by id offset floor(random() * 5.99)::int + (l.n * 0) limit 1) c
                  cross join lateral (select least(${A}, case when l.kind = 'legacy' then ${W} - 270 + floor(random() * 240)::int
                                                              else (l.created_at at time zone ${TZ})::date + 3 + floor(random() * 25)::int end) as start_date) s
                 where l.stage = 'enrolled') x`);
      await run(tx, sql`create temp table pf_e2 as
        select x.*, case when x.planned_end < ${A} then 'finished' else 'active' end as status,
               case when x.planned_end < ${A} then x.planned_end end as end_date
          from (select gen_random_uuid() as id, e.student_id, e.branch_id, c.id as course_id, c.billing_unit, c.session_count, e.id as prev_id,
                       s.start_date, s.start_date + ${dur} as planned_end
                  from pf_e1 e
                  cross join lateral (select * from course where tenant_id = ${T} order by id offset floor(random() * 5.99)::int + (length(e.id::text) * 0) limit 1) c
                  cross join lateral (select e.end_date + 1 + floor(random() * 14)::int as start_date) s
                 where e.status = 'finished' and random() < ${PERF_SIZES.renewalShare} and e.end_date + 15 <= ${A}) x`);
      await run(tx, sql`create temp table pf_enr as
        select id, student_id, branch_id, course_id, billing_unit, session_count, start_date, status, end_date, null::uuid as prev_id, 1 as gen from pf_e1
        union all select id, student_id, branch_id, course_id, billing_unit, session_count, start_date, status, end_date, prev_id, 2 from pf_e2`);
      await run(tx, sql`insert into enrolment (id, tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, status, end_date, created_at, updated_at)
        select id, ${T}, branch_id, student_id, course_id, start_date, session_count, 'active', null::date,
               (start_date::timestamp - interval '1 day') at time zone ${TZ}, (start_date::timestamp - interval '1 day') at time zone ${TZ}
          from pf_enr order by gen, start_date`);
      await run(tx, sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd, created_at)
        select ${T}, e.branch_id, e.id, 1, f.fee_vnd, f.fee_vnd, (e.start_date::timestamp - interval '1 day') at time zone ${TZ}
          from pf_enr e join course_fee f on f.tenant_id = ${T} and f.course_id = e.course_id and f.branch_id = e.branch_id`);
      lap("enrolments and prices");

      // 4. Payment schedules and payments: 1 to 3 instalments, about 7 percent unpaid and 5 percent half paid (overdue).
      await run(tx, sql`create temp table pf_sched as
        select ${T}::uuid as tenant_id, e.branch_id, e.id as enrolment_id, i as sequence, (e.start_date + (i - 1) * 45) as due_date,
               case when i < k.n then (f.fee_vnd / k.n / 1000) * 1000 else f.fee_vnd - ((f.fee_vnd / k.n / 1000) * 1000) * (k.n - 1) end as amount_vnd,
               gen_random_uuid() as id, random() as r
          from pf_enr e
          join course_fee f on f.tenant_id = ${T} and f.course_id = e.course_id and f.branch_id = e.branch_id
          cross join lateral (select case when f.fee_vnd >= 9000000 then 1 + (abs(hashtext(e.id::text)) % 3) else 1 end as n) k
          cross join lateral generate_series(1, k.n) i
         where e.status <> 'cancelled'`);
      // The writer flag app_replace_payment_schedule() sets for the transaction (payment_schedule_guard); the trigger stamps created_by and created_at.
      // eslint-disable-next-line no-restricted-syntax -- a writer flag, not request context; local fake data only (the guard above refuses other hosts)
      await run(tx, sql`select set_config('app.payment_schedule_replace', 'on', true)`);
      await run(tx, sql`insert into payment_schedule (id, tenant_id, branch_id, enrolment_id, sequence, due_date, amount_vnd, created_by, created_at)
        select id, tenant_id, branch_id, enrolment_id, sequence, due_date, amount_vnd, ${t.owner.id}::uuid, (due_date::timestamp - interval '30 days') at time zone ${TZ} from pf_sched`);
      await run(tx, sql`insert into payment (tenant_id, branch_id, enrolment_id, payment_schedule_id, amount_vnd, method, paid_at, recorded_by, idempotency_key, created_at)
        select tenant_id, branch_id, enrolment_id, id, case when r > 0.93 - 0.05 and r <= 0.93 then (amount_vnd / 2 / 1000) * 1000 else amount_vnd end,
               (array['cash','bank_transfer','card','other'])[1 + floor(random() * 3.99)::int],
               least(((due_date + floor(random() * 5)::int)::timestamp + interval '10 hours') at time zone ${TZ}, now() - interval '1 minute'),
               ${t.owner.id}::uuid, gen_random_uuid(), now() - interval '1 minute'
          from pf_sched where due_date <= ${A} and r <= 0.93`);
      lap("payment schedules and payments");

      // 5. Classes (one per branch and course), twice-weekly sessions, class rosters and attendance.
      await run(tx, sql`insert into class (tenant_id, branch_id, course_id, code, name, start_date, max_students, status)
        select ${T}, b.id, c.id, b.code || '-' || substr(md5(c.id::text), 1, 4), 'Lớp ' || c.name || ' - ' || b.name, ${W} - 270, 60, 'open'
          from branch b cross join course c where b.tenant_id = ${T} and c.tenant_id = ${T}`);
      await run(tx, sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, status, taught_at)
        select ${T}, c.branch_id, c.id, row_number() over (partition by c.id order by d)::int,
               (d::timestamp + interval '18 hours') at time zone ${TZ}, (d::timestamp + interval '19 hours 30 minutes') at time zone ${TZ},
               case when d < ${A} then 'taught' else 'scheduled' end,
               case when d < ${A} then (d::timestamp + interval '20 hours') at time zone ${TZ} end
          from class c cross join lateral generate_series(c.start_date, ${A} + 14, interval '1 day') g(d)
         where c.tenant_id = ${T} and extract(dow from d) in (2, 4)`);
      await run(tx, sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on)
        select ${T}, e.branch_id, c.id, e.id, e.student_id, e.start_date, case when e.status <> 'active' then e.end_date end
          from pf_enr e join class c on c.tenant_id = ${T} and c.branch_id = e.branch_id and c.course_id = e.course_id
         where e.status <> 'cancelled'`);
      await run(tx, sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status, recorded_at)
        select ${T}, x.branch_id, x.session_id, x.class_id, x.ce_id, x.student_id,
               case when x.r < 0.85 then 'present' when x.r < 0.92 then 'absent' when x.r < 0.95 then 'late' else 'excused' end, x.starts_at + interval '2 hours'
          from (select ce.branch_id, s.id as session_id, ce.class_id, ce.id as ce_id, ce.student_id, s.starts_at, random() as r,
                       row_number() over (partition by ce.id order by s.starts_at) as k, coalesce(c.session_count, 40) as cap
                  from class_enrolment ce
                  join pf_enr e on e.id = ce.enrolment_id
                  left join course c on c.tenant_id = ${T} and c.id = e.course_id and c.billing_unit = 'sessions'
                  join class_session s on s.tenant_id = ${T} and s.class_id = ce.class_id and s.status = 'taught'
                   and (s.starts_at at time zone ${TZ})::date between ce.joined_on and coalesce(ce.left_on, ${A})
                 where ce.tenant_id = ${T}) x
         where x.k <= x.cap`);
      lap("classes, sessions, attendance");

      // Finish and cancel enrolments only now: a class roster takes active enrolments only (class_enrolment_course_guard).
      await run(tx, sql`update enrolment e set status = p.status, end_date = p.end_date
          from pf_enr p where e.tenant_id = ${T} and e.id = p.id and p.status <> 'active'`);
      lap("enrolment end dates");

      // 6. Renewals of finished enrolments: renewed (a later enrolment exists), open (ended recently) or lost.
      await run(tx, sql`insert into renewal (tenant_id, branch_id, enrolment_id, student_id, due_on, due_reason, status, reminders_sent, last_reminded_at,
                                              renewed_enrolment_id, renewed_at, lost_reason, lost_at, created_at)
        select ${T}, e.branch_id, e.id, e.student_id, e.end_date - 14, 'days_before_end',
               case when n.id is not null then 'renewed' when e.end_date > ${A} - 21 then (case when random() < 0.5 then 'due' else 'reminded' end) else 'lost' end,
               case when n.id is null and e.end_date > ${A} - 21 and random() < 0.5 then 1 else 0 end,
               case when n.id is null and e.end_date > ${A} - 21 and random() < 0.5 then (e.end_date - 7)::timestamp at time zone ${TZ} end,
               n.id, case when n.id is not null then n.start_date::timestamp at time zone ${TZ} end,
               case when n.id is null and e.end_date <= ${A} - 21 then (array['finished','moved','unhappy','price','schedule'])[1 + floor(random() * 4.99)::int] end,
               case when n.id is null and e.end_date <= ${A} - 21 then (e.end_date + 7)::timestamp at time zone ${TZ} end,
               (e.end_date - 14)::timestamp at time zone ${TZ}
          from pf_enr e left join pf_e2 n on n.prev_id = e.id
         where e.status = 'finished'`);
      await run(tx, sql`update renewal set last_reminded_at = null, reminders_sent = 0 where tenant_id = ${T} and status = 'due'`);
      lap("renewals");

      // 7. Leavers: students whose last enrolment ended inside the window and who did not renew.
      await run(tx, sql`create temp table pf_leave as
        select s.student_id, s.last_end, (array['finished','moved','unhappy','price','schedule'])[1 + floor(random() * 4.99)::int] as reason,
               least(s.last_end + 1 + floor(random() * 20)::int, ${A} - 1) as left_on
          from (select student_id, max(end_date) as last_end, bool_and(status = 'finished') as all_done from pf_enr group by student_id) s
         where s.all_done and s.last_end >= ${W} and s.last_end < ${A} - 10
         order by random() limit ${PERF_SIZES.leavers}`);
      await run(tx, sql`update student st set status = 'left', leaving_reason = l.reason from pf_leave l where st.tenant_id = ${T} and st.id = l.student_id`);
      await run(tx, sql`update student_leaving sl set left_at = l.left_on::timestamp at time zone ${TZ} from pf_leave l where sl.tenant_id = ${T} and sl.student_id = l.student_id`);
      lap("leavers");

    }, db);

    // Planner statistics, as autovacuum would have them after a day of use.
    await db.execute(sql`analyze`);
    const [counts] = (await withTenant(owner, (tx) => tx.execute(sql`select
      (select count(*) from branch) as branches, (select count(*) from student) as students, (select count(*) from lead) as leads,
      (select count(*) from enrolment) as enrolments, (select count(distinct student_id) from enrolment) as enrolled_students,
      (select count(*) from renewal) as renewals, (select count(*) from student_leaving) as leavers,
      (select count(*) from payment) as payments, (select count(*) from attendance) as attendance`), db)) as unknown as Record<string, string>[];
    console.log("Rows:", JSON.stringify(counts));
    lap("analyze");
  } finally {
    await close();
  }
}

await main();
