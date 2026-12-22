// Merging duplicate records (issue #171, drizzle/0153_record_merge.sql; defaults rows 16, 74 and
// 372-376): app_merge_students moves every row of the merged student to the kept one in one
// transaction (parent links, consents, enrolments with their money untouched, class places,
// attendance, credits, renewals, tasks, the lead pipeline, assessments, absences, waiting lists,
// messages, portal accounts) and archives it as `merged`; app_merge_parents moves children, consents,
// the portal account and messages and needs the phone chosen; only the owner and branch managers of
// both records' branches may merge (403 for everyone else and for another center's records); the
// conflict readers; the guards that keep merged records final and the marker unforgeable; rollback.
// Rolled-back transactions on the seeded database as the APP role; fixtures are generated and
// obviously fake.
import { randomInt, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { REAPPLY_0152, ROLLBACK_0152 } from "./rollback-0152";
import { CLEAR_0153, DOWN_0153, REAPPLY_0153, ROLLBACK_0153, UP_0153 } from "./rollback-0153";
import { REAPPLY_0154, ROLLBACK_0154 } from "./rollback-0154";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
type Tenant = (typeof SEED_TENANTS)[number];
const staff = (role: StaffRole, t: Tenant = A): RequestContext => {
  const u = t.users.find((x) => x.role === role)!;
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
};
const system = (t: Tenant = A): RequestContext => ({ tenantId: t.id, actorType: "system", userId: null, role: null, branchIds: t.branches.map((b) => b.id) });

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(
    c,
    async (tx) => {
      out = await fn(tx);
      throw new Rollback();
    },
    app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}
const rows = async <T,>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
const one = async <T,>(tx: Tx, q: ReturnType<typeof sql>) => (await rows<T>(tx, q))[0];
type PgFailure = { code?: string; constraint?: string; message: string; detail?: string };
async function fails(tx: Tx, q: ReturnType<typeof sql>): Promise<PgFailure> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
  } catch (e) {
    const err = e as { message: string; cause?: { message: string; code?: string; constraint_name?: string; detail?: string } };
    const c = (err.cause ?? err) as { message: string; code?: string; constraint_name?: string; detail?: string };
    return { code: c.code, constraint: c.constraint_name, message: c.message, detail: c.detail };
  }
  throw new Error("expected the statement to fail");
}

const fakePhone = () => `09${String(randomInt(0, 100_000_000)).padStart(8, "0")}`;
async function newStudent(tx: Tx, branchId: string, o: { status?: string; name?: string; school?: string } = {}): Promise<string> {
  const id = randomUUID();
  await tx.execute(sql`insert into student (id, tenant_id, branch_id, student_code, status, full_name, school, date_of_birth)
    values (${id}, ${A.id}, ${branchId}, ${"RM-" + id.slice(0, 8)}, ${o.status ?? "enrolled"}, ${o.name ?? "Học viên gộp (FAKE)"},
            ${o.school ?? null}, '2016-05-01')`);
  return id;
}
async function newGuardian(tx: Tx, name = "Phụ huynh gộp (FAKE)"): Promise<{ id: string; phone: string }> {
  const phone = fakePhone();
  const g = await one<{ id: string }>(tx, sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, ${name}, ${phone}) returning id`);
  return { id: g.id, phone };
}
const link = (tx: Tx, studentId: string, guardianId: string, primary: boolean) =>
  tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship, is_primary)
                 values (${A.id}, ${studentId}, ${guardianId}, 'mother', ${primary})`);
const version = async (tx: Tx, table: "student" | "guardian", id: string) =>
  (await one<{ v: number }>(tx, sql`select version as v from ${sql.raw(table)} where id = ${id}`)).v;

type Merged = { merge_id: string; fields_from_merged: string[]; moved: Record<string, number> };
const mergeStudents = async (tx: Tx, keep: string, merge: string, choices: Record<string, string> = {}) =>
  one<Merged>(
    tx,
    sql`select * from app_merge_students(${keep}::uuid, ${merge}::uuid, ${await version(tx, "student", keep)}::int,
                                         ${await version(tx, "student", merge)}::int, ${JSON.stringify(choices)}::jsonb)`,
  );
const mergeStudentsSql = (keep: string, merge: string, kv = 1, mv = 1, choices: Record<string, string> = {}) =>
  sql`select * from app_merge_students(${keep}::uuid, ${merge}::uuid, ${kv}::int, ${mv}::int, ${JSON.stringify(choices)}::jsonb)`;
const mergeParents = async (tx: Tx, keep: string, merge: string, choices: Record<string, string>) =>
  one<Merged>(
    tx,
    sql`select * from app_merge_parents(${keep}::uuid, ${merge}::uuid, ${await version(tx, "guardian", keep)}::int,
                                        ${await version(tx, "guardian", merge)}::int, ${JSON.stringify(choices)}::jsonb)`,
  );

/** Rows still naming a student, per table that has a student_id column. */
const STUDENT_TABLES = [
  "student_guardian",
  "consent_record",
  "enrolment",
  "class_enrolment",
  "attendance",
  "makeup_credit",
  "makeup_credit_withheld",
  "renewal",
  "follow_up_task",
  "lead",
  "lead_stage_event",
  "placement_test",
  "referral",
  "assessment",
  "absence_report",
  "absence_conversation",
  "waiting_list_entry",
  "message",
  "portal_account",
  "portal_account_student",
] as const;
async function countsFor(tx: Tx, studentId: string): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const t of STUDENT_TABLES) {
    out[t] = (await one<{ n: number }>(tx, sql`select count(*)::int as n from ${sql.raw(t)} where student_id = ${studentId}`)).n;
  }
  return out;
}

/** A seeded pair (one branch) with history on the merged side, payments on either, and no blocking conflict. */
async function seededPair(tx: Tx): Promise<{ keep: string; merge: string }> {
  const p = await one<{ keep: string; merge: string }>(
    tx,
    sql`with s as (
          select st.id, (select count(*) from enrolment e where e.student_id = st.id) en,
                 (select count(*) from attendance a where a.student_id = st.id) att,
                 (select count(*) from message m where m.student_id = st.id) msg,
                 (select count(*) from payment p join enrolment e on e.id = p.enrolment_id where e.student_id = st.id) pay
                 , st.branch_id
            from student st where st.status <> 'merged')
        select a.id as keep, b.id as merge
          from s a join s b on a.id <> b.id and a.branch_id = b.branch_id
         where a.en > 0 and b.en > 0 and b.att > 0 and b.msg > 0 and a.pay + b.pay > 0
           and not exists (select 1 from app_student_merge_conflicts(a.id, b.id) c where c.severity = 'block')
         order by b.pay desc, b.att desc, a.pay desc, a.id, b.id limit 1`,
  );
  expect(p, "a seeded pair with history").toBeTruthy();
  return p;
}

/**
 * A seeded branch-2 student with one active enrolment, sent a message at branch 2 (to `guardianId`, linked
 * to the student first), then moved to branch 1 by a branch transfer: the old enrolment (with its
 * payments) and the message stay at branch 2. Run as the owner; leaves the owner's context set.
 */
async function movedFromBranch2(tx: Tx, guardianId: string): Promise<string> {
  const e = await one<{ id: string; course_id: string; student_id: string }>(
    tx,
    sql`select e.id, e.course_id, e.student_id from enrolment e join student s on s.tenant_id = e.tenant_id and s.id = e.student_id
         where s.branch_id = ${B2} and s.status = 'enrolled' and e.branch_id = ${B2} and e.status = 'active'
           and exists (select 1 from course_branch cb where cb.tenant_id = e.tenant_id and cb.course_id = e.course_id and cb.branch_id = ${B1})
           and not exists (select 1 from enrolment o where o.tenant_id = e.tenant_id and o.student_id = e.student_id and o.id <> e.id)
         order by e.id limit 1`,
  );
  expect(e, "a seeded branch-2 student with one active enrolment of a course also offered at branch 1").toBeTruthy();
  await link(tx, e.student_id, guardianId, false);
  await setRequestContext(tx, system());
  await tx.execute(sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id)
                       values (${A.id}, ${B2}, 'consent_request', 'guardian', ${e.student_id}, ${guardianId}, 'student', ${e.student_id})`);
  await setRequestContext(tx, staff("owner"));
  await tx.execute(sql`select * from app_transfer_enrolment(${e.id}::uuid, ${e.course_id}::uuid, ${B1}::uuid, current_date, current_date,
                         null::integer, 1000000::bigint, null::uuid, 0::bigint, 0::bigint, 0::integer, 'Chuyển cơ sở (mẫu)', ${randomUUID()}::uuid)`);
  return e.student_id;
}

describe("app_merge_students (AC1, AC2)", () => {
  it("moves every row of the merged student to the kept one, keeps the money on its enrolments, archives the merged one", async () => {
    const out = await inRollback(staff("owner"), async (tx) => {
      const { keep, merge } = await seededPair(tx);
      const before = { keep: await countsFor(tx, keep), merge: await countsFor(tx, merge) };
      const money = sql`select e.id, e.student_id,
                               (select coalesce(sum(p.amount_vnd), 0)::bigint from payment p where p.enrolment_id = e.id)::text as paid,
                               (select count(*)::int from enrolment_price r where r.enrolment_id = e.id) as revisions,
                               (select r.agreed_price_vnd::text from enrolment_price r where r.enrolment_id = e.id order by r.revision desc limit 1) as agreed
                          from enrolment e where e.student_id in (${keep}, ${merge}) order by e.id`;
      const moneyBefore = await rows<{ id: string; student_id: string; paid: string; revisions: number; agreed: string | null }>(tx, money);
      const k = await one<{ full_name: string; school: string | null; code: string }>(tx, sql`select full_name, school, student_code as code from student where id = ${keep}`);
      const m = await one<{ full_name: string }>(tx, sql`select full_name from student where id = ${merge}`);
      const r = await mergeStudents(tx, keep, merge, { full_name: "merged", school: "kept" });
      const after = { keep: await countsFor(tx, keep), merge: await countsFor(tx, merge) };
      const moneyAfter = await rows<{ id: string; student_id: string; paid: string; revisions: number; agreed: string | null }>(tx, money);
      const merged = await one<{ status: string; merged_into_id: string; merged_at: string | null; portal_access: boolean }>(
        tx,
        sql`select status, merged_into_id, merged_at::text, portal_access from student where id = ${merge}`,
      );
      const kept = await one<{ full_name: string; school: string | null; code: string; status: string }>(
        tx,
        sql`select full_name, school, student_code as code, status from student where id = ${keep}`,
      );
      const log = await one<{ kind: string; kept_student_id: string; merged_student_id: string; branch_id: string; merged_by: string; fields_from_merged: string[] }>(
        tx,
        sql`select kind, kept_student_id, merged_student_id, branch_id, merged_by, fields_from_merged from record_merge where id = ${r.merge_id}`,
      );
      const branch = (await one<{ b: string }>(tx, sql`select branch_id as b from student where id = ${keep}`)).b;
      return { keep, merge, before, after, moneyBefore, moneyAfter, k, m, r, merged, kept, log, branch };
    });
    // Nothing is left on the merged record but its own history (none of these tables).
    for (const t of STUDENT_TABLES) {
      expect(out.after.merge[t], `${t} left on the merged student`).toBe(0);
      if (!["lead", "message", "portal_account", "student_guardian", "portal_account_student"].includes(t)) {
        expect(out.after.keep[t], `${t} on the kept student`).toBe(out.before.keep[t] + out.before.merge[t]);
      }
    }
    expect(out.before.merge.attendance).toBeGreaterThan(0);
    expect(out.r.moved.attendance).toBe(out.before.merge.attendance);
    expect(out.r.moved.enrolment).toBe(out.before.merge.enrolment);
    // Money: same enrolments, same payments and price revisions, now on the kept student.
    expect(out.moneyAfter.map((e) => [e.id, e.paid, e.revisions, e.agreed])).toEqual(out.moneyBefore.map((e) => [e.id, e.paid, e.revisions, e.agreed]));
    expect(new Set(out.moneyAfter.map((e) => e.student_id))).toEqual(new Set([out.keep]));
    // Archived, pointing at the kept record; the kept record has the chosen values and its own code.
    expect(out.merged).toMatchObject({ status: "merged", merged_into_id: out.keep, portal_access: false });
    expect(out.merged.merged_at).not.toBeNull();
    expect(out.kept).toMatchObject({ full_name: out.m.full_name, school: out.k.school, code: out.k.code, status: "enrolled" });
    expect(out.r.fields_from_merged).toEqual(["full_name"]);
    // The log keeps both ids and who merged.
    expect(out.log).toEqual({
      kind: "student",
      kept_student_id: out.keep,
      merged_student_id: out.merge,
      branch_id: out.branch,
      merged_by: staff("owner").userId,
      fields_from_merged: ["full_name"],
    });
  });

  it("keeps the kept student's primary parent, drops a shared link and moves the rest", async () => {
    const out = await inRollback(staff("branch_manager"), async (tx) => {
      const keep = await newStudent(tx, B1);
      const merge = await newStudent(tx, B1);
      const shared = await newGuardian(tx);
      const own = await newGuardian(tx);
      const other = await newGuardian(tx);
      await link(tx, keep, own.id, true);
      await link(tx, keep, shared.id, false);
      await link(tx, merge, shared.id, true);
      await link(tx, merge, other.id, false);
      await tx.execute(sql`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source, recorded_by_user_id)
                           values (${A.id}, ${merge}, ${other.id}, 'messages', 'granted', 'staff', ${staff("branch_manager").userId})`);
      await mergeStudents(tx, keep, merge);
      return {
        links: await rows<{ guardian_id: string; is_primary: boolean }>(
          tx,
          sql`select guardian_id, is_primary from student_guardian where student_id = ${keep} order by is_primary desc, guardian_id`,
        ),
        consent: await rows<{ student_id: string }>(tx, sql`select student_id from consent_record where guardian_id = ${other.id}`),
        own: own.id,
        shared: shared.id,
        other: other.id,
        keep,
      };
    });
    expect(out.links).toEqual(
      [
        { guardian_id: out.own, is_primary: true },
        ...[out.shared, out.other].sort().map((g) => ({ guardian_id: g, is_primary: false })),
      ],
    );
    expect(out.consent).toEqual([{ student_id: out.keep }]);
  });

  it("status: enrolled wins; otherwise the chosen one with its leaving reason", async () => {
    const out = await inRollback(staff("owner"), async (tx) => {
      const a = await newStudent(tx, B1, { status: "lead" });
      const b = await newStudent(tx, B1, { status: "enrolled" });
      const ab = await mergeStudents(tx, a, b, { status: "kept" });
      const c = await newStudent(tx, B1, { status: "lead" });
      const d = await newStudent(tx, B1, { status: "lead" });
      await tx.execute(sql`update student set status = 'left', leaving_reason = 'moved' where id = ${d}`);
      const cd = await mergeStudents(tx, c, d, { status: "merged" });
      const st = async (id: string) => one<{ status: string; leaving_reason: string | null }>(tx, sql`select status, leaving_reason from student where id = ${id}`);
      // The merged student's open leaving row is neither closed nor duplicated by the merge.
      const leaving = await rows<{ student_id: string; returned_at: string | null }>(
        tx,
        sql`select student_id, returned_at::text from student_leaving where student_id in (${c}, ${d}) order by student_id`,
      );
      return { a: await st(a), ab: ab.fields_from_merged, c: await st(c), cd: cd.fields_from_merged, leaving, cId: c, dId: d };
    });
    expect(out.a).toEqual({ status: "enrolled", leaving_reason: null });
    expect(out.ab).toEqual(["status"]);
    expect(out.c).toEqual({ status: "left", leaving_reason: "moved" });
    expect(out.cd).toEqual(["status"]);
    // c became left by the merge: the leaving trigger opened its row; d's own row stays open on d.
    expect(out.leaving.map((l) => [l.student_id, l.returned_at])).toEqual(
      [
        [out.cId, null],
        [out.dId, null],
      ].sort((x, y) => String(x[0]).localeCompare(String(y[0]))),
    );
  });

  it("lead pipeline: both leads (the merged one's history joins the kept lead) and only the merged one (its lead moves)", async () => {
    const out = await inRollback(staff("branch_manager"), async (tx) => {
      const k1 = await newStudent(tx, B1, { status: "lead" });
      const m1 = await newStudent(tx, B1, { status: "lead" });
      for (const s of [k1, m1]) await tx.execute(sql`insert into lead (tenant_id, student_id, branch_id) values (${A.id}, ${s}, ${B1})`);
      const ev = async (s: string) => (await one<{ n: number }>(tx, sql`select count(*)::int as n from lead_stage_event where student_id = ${s}`)).n;
      const before = { k: await ev(k1), m: await ev(m1) };
      const both = await mergeStudents(tx, k1, m1);
      const afterBoth = {
        k: await ev(k1),
        m: await ev(m1),
        leads: (await one<{ n: number }>(tx, sql`select count(*)::int as n from lead where student_id in (${k1}, ${m1})`)).n,
      };
      const k2 = await newStudent(tx, B1, { status: "enrolled" });
      const m2 = await newStudent(tx, B1, { status: "lead" });
      await tx.execute(sql`insert into lead (tenant_id, student_id, branch_id) values (${A.id}, ${m2}, ${B1})`);
      const onlyMerged = await mergeStudents(tx, k2, m2);
      const lead2 = await rows<{ student_id: string }>(tx, sql`select student_id from lead where student_id in (${k2}, ${m2})`);
      return { before, both: both.moved, afterBoth, onlyMerged: onlyMerged.moved, lead2, k2, evK2: await ev(k2) };
    });
    expect(out.before.m).toBeGreaterThan(0);
    expect(out.afterBoth).toEqual({ k: out.before.k + out.before.m, m: 0, leads: 1 });
    expect(out.both).toMatchObject({ lead: 0, lead_stage_event: out.before.m });
    expect(out.onlyMerged).toMatchObject({ lead: 1 });
    expect(out.lead2).toEqual([{ student_id: out.k2 }]);
    expect(out.evK2).toBeGreaterThan(0);
  });

  it("a student's own portal account moves, or is closed when the kept student has one", async () => {
    const out = await inRollback(staff("branch_manager"), async (tx) => {
      const acct = async (s: string) =>
        (await one<{ id: string }>(tx, sql`insert into portal_account (tenant_id, kind, student_id, phone) values (${A.id}, 'student', ${s}, ${fakePhone()}) returning id`)).id;
      const k1 = await newStudent(tx, B1);
      const m1 = await newStudent(tx, B1);
      const a1 = await acct(m1);
      await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${a1}, ${m1})`);
      await mergeStudents(tx, k1, m1);
      const moved = await one<{ student_id: string; status: string; links: string[] }>(
        tx,
        sql`select a.student_id, a.status, array(select l.student_id::text from portal_account_student l where l.portal_account_id = a.id) as links
              from portal_account a where a.id = ${a1}`,
      );
      const k2 = await newStudent(tx, B1);
      const m2 = await newStudent(tx, B1);
      await acct(k2);
      const a2 = await acct(m2);
      await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${a2}, ${m2})`);
      const notice = await rows<{ code: string; severity: string; ref_id: string }>(tx, sql`select * from app_student_merge_conflicts(${k2}, ${m2})`);
      await mergeStudents(tx, k2, m2);
      const closed = await one<{ student_id: string; status: string; phone: string | null; links: number }>(
        tx,
        sql`select a.student_id, a.status, a.phone, (select count(*)::int from portal_account_student l where l.portal_account_id = a.id) as links
              from portal_account a where a.id = ${a2}`,
      );
      return { k1, moved, notice, a2, m2, closed };
    });
    expect(out.moved).toEqual({ student_id: out.k1, status: "active", links: [out.k1] });
    expect(out.notice).toEqual([{ code: "both_portal_accounts", severity: "notice", ref_id: out.a2 }]);
    expect(out.closed).toEqual({ student_id: out.m2, status: "disabled", phone: null, links: 0 });
  });
});

describe("conflicts that block a student merge", () => {
  it("two places in the same class at the same time: refused with the class", async () => {
    const out = await inRollback(staff("owner"), async (tx) => {
      const p = await one<{ a: string; b: string; class_id: string }>(
        tx,
        sql`select x.student_id as a, y.student_id as b, x.class_id from class_enrolment x
              join class_enrolment y on y.class_id = x.class_id and y.student_id > x.student_id
               and x.joined_on <= coalesce(y.left_on, 'infinity'::date) and y.joined_on <= coalesce(x.left_on, 'infinity'::date)
             order by x.class_id, x.student_id, y.student_id limit 1`,
      );
      expect(p, "a seeded class with two students").toBeTruthy();
      const listed = await rows<{ code: string; severity: string; ref_id: string }>(
        tx,
        sql`select * from app_student_merge_conflicts(${p.a}, ${p.b}) where severity = 'block'`,
      );
      const f = await fails(tx, mergeStudentsSql(p.a, p.b, await version(tx, "student", p.a), await version(tx, "student", p.b)));
      return { p, listed, f };
    });
    expect(out.listed).toContainEqual({ code: "same_class", severity: "block", ref_id: out.p.class_id });
    expect(out.f).toMatchObject({ code: "23514", constraint: "student_merge_same_class" });
    expect(out.f.detail).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("students at two branches (transfer one first), already merged, stale versions and unknown choices", async () => {
    const out = await inRollback(staff("owner"), async (tx) => {
      const a = await newStudent(tx, B1);
      const b = await newStudent(tx, B2);
      const branch = await fails(tx, mergeStudentsSql(a, b));
      const c = await newStudent(tx, B1);
      const stale = await fails(tx, mergeStudentsSql(a, c, 1, 2));
      const input = await fails(tx, mergeStudentsSql(a, c, 1, 1, { student_code: "merged" }));
      const value = await fails(tx, mergeStudentsSql(a, c, 1, 1, { full_name: "both" }));
      const self = await fails(tx, mergeStudentsSql(a, a));
      await mergeStudents(tx, a, c);
      const d = await newStudent(tx, B1);
      const again = await fails(tx, mergeStudentsSql(d, c, 1, await version(tx, "student", c)));
      return { branch, stale, input, value, self, again };
    });
    expect(out.branch).toMatchObject({ code: "23514", constraint: "student_merge_branch_mismatch" });
    expect(out.stale).toMatchObject({ code: "40001", constraint: "record_merge_stale" });
    expect(out.input).toMatchObject({ code: "22023", constraint: "record_merge_input" });
    expect(out.value).toMatchObject({ code: "22023", constraint: "record_merge_input" });
    expect(out.self).toMatchObject({ code: "22023", constraint: "record_merge_input" });
    expect(out.again).toMatchObject({ code: "23514", constraint: "student_merge_already_merged" });
  });

  it("a duplicate waiting entry for the same class is withdrawn, not doubled", async () => {
    const out = await inRollback(staff("branch_manager"), async (tx) => {
      const cls = await one<{ id: string }>(tx, sql`select id from class where branch_id = ${B1} order by id limit 1`);
      const k = await newStudent(tx, B1, { status: "lead" });
      const m = await newStudent(tx, B1, { status: "lead" });
      for (const s of [k, m]) {
        await tx.execute(sql`insert into waiting_list_entry (tenant_id, branch_id, class_id, student_id) values (${A.id}, ${B1}, ${cls.id}, ${s})`);
      }
      const notice = await rows<{ code: string }>(tx, sql`select code from app_student_merge_conflicts(${k}, ${m})`);
      await mergeStudents(tx, k, m);
      const entries = await rows<{ status: string }>(tx, sql`select status from waiting_list_entry where student_id = ${k} order by status`);
      return { notice, entries };
    });
    expect(out.notice).toEqual([{ code: "waiting_list_duplicate" }]);
    expect(out.entries).toEqual([{ status: "waiting" }, { status: "withdrawn" }]);
  });
});

describe("who may merge (AC4)", () => {
  it.each(["sales", "accountant", "hr", "teacher"] as const)("%s: refused before anything is read (42501 record_merge_role)", async (role) => {
    const out = await inRollback(staff("owner"), async (tx) => {
      const a = await newStudent(tx, B1);
      const b = await newStudent(tx, B1);
      await setRequestContext(tx, staff(role));
      const f = await fails(tx, mergeStudentsSql(a, b));
      const g = await fails(tx, sql`select * from app_merge_parents(${randomUUID()}::uuid, ${randomUUID()}::uuid, 1, 1, '{"phone":"kept"}'::jsonb)`);
      return { f, g };
    });
    expect(out.f).toMatchObject({ code: "42501", constraint: "record_merge_role" });
    expect(out.g).toMatchObject({ code: "42501", constraint: "record_merge_role" });
  });

  it("a branch manager cannot merge records of a branch they do not manage; the owner can merge at any branch", async () => {
    const out = await inRollback(staff("owner"), async (tx) => {
      const a = await newStudent(tx, B2);
      const b = await newStudent(tx, B2);
      const c = await newStudent(tx, B1);
      await setRequestContext(tx, staff("branch_manager"));
      const otherBranch = await fails(tx, mergeStudentsSql(a, b));
      const mixed = await fails(tx, mergeStudentsSql(c, a));
      await setRequestContext(tx, staff("owner"));
      const byOwner = await mergeStudents(tx, a, b);
      return { otherBranch, mixed, byOwner: !!byOwner.merge_id };
    });
    expect(staff("branch_manager").branchIds).not.toContain(B2);
    expect(out.otherBranch).toMatchObject({ code: "42501", constraint: "record_merge_forbidden" });
    expect(out.mixed).toMatchObject({ code: "42501", constraint: "record_merge_forbidden" });
    expect(out.byOwner).toBe(true);
  });

  it("a branch manager cannot merge a student with an enrolment and a message left at another branch; nothing moves; the owner can", async () => {
    const out = await inRollback(staff("owner"), async (tx) => {
      // A student moved from branch 2 to branch 1 by a branch transfer: the old enrolment (with its
      // payments) and a message stay at branch 2.
      const merge = await movedFromBranch2(tx, (await newGuardian(tx)).id);
      const keep = await newStudent(tx, B1);
      const owned = async () => ({
        branch: (await one<{ b: string }>(tx, sql`select branch_id as b from student where id = ${merge}`)).b,
        status: (await one<{ s: string }>(tx, sql`select status as s from student where id = ${merge}`)).s,
        atB2: (await one<{ n: number }>(tx, sql`select (select count(*) from enrolment where student_id = ${merge} and branch_id = ${B2})
                                                       + (select count(*) from message where student_id = ${merge} and branch_id = ${B2}) as n`)).n,
        all: await countsFor(tx, merge),
      });
      const before = await owned();
      await setRequestContext(tx, staff("branch_manager"));
      const conflicts = await rows<{ code: string; severity: string; ref_id: string | null }>(
        tx,
        sql`select * from app_student_merge_conflicts(${keep}, ${merge}) where severity = 'block'`,
      );
      const refused = await fails(tx, mergeStudentsSql(keep, merge, await version(tx, "student", keep), await version(tx, "student", merge)));
      await setRequestContext(tx, staff("owner"));
      const after = await owned();
      const ownerConflicts = await rows<{ code: string }>(tx, sql`select code from app_student_merge_conflicts(${keep}, ${merge}) where severity = 'block'`);
      const r = await mergeStudents(tx, keep, merge);
      const left = await countsFor(tx, merge);
      return { before, conflicts, refused, after, ownerConflicts, moved: r.moved, left };
    });
    expect(staff("branch_manager").branchIds).toEqual([B1]);
    expect(out.before.branch).toBe(B1);
    expect(Number(out.before.atB2)).toBeGreaterThanOrEqual(2);
    expect(out.conflicts).toEqual([{ code: "other_branch_rows", severity: "block", ref_id: null }]);
    expect(out.refused).toMatchObject({ code: "23514", constraint: "student_merge_other_branch_rows" });
    // Nothing moved, nothing archived.
    expect(out.after).toEqual(out.before);
    expect(out.after.status).not.toBe("merged");
    // The owner holds every branch: the same merge goes through and leaves nothing behind.
    expect(out.ownerConflicts).toEqual([]);
    expect(out.moved.enrolment).toBe(out.before.all.enrolment);
    expect(out.before.all.enrolment).toBe(2);
    for (const t of STUDENT_TABLES) expect(out.left[t], `${t} left on the merged student`).toBe(0);
  });

  it("another center's records: refused like another branch; the merge log is not visible to another center", async () => {
    const out = await inRollback(staff("owner"), async (tx) => {
      const k = await newStudent(tx, B1);
      const m = await newStudent(tx, B1);
      const r = await mergeStudents(tx, k, m);
      const seenHere = (await one<{ n: number }>(tx, sql`select count(*)::int as n from record_merge where id = ${r.merge_id}`)).n;
      await setRequestContext(tx, staff("owner", B));
      // B's own seeded merge is visible there; nothing of A's is.
      const seenThere = (
        await one<{ n: number }>(tx, sql`select count(*)::int as n from record_merge where id = ${r.merge_id} or tenant_id <> ${B.id}`)
      ).n;
      const kInB = (await one<{ n: number }>(tx, sql`select count(*)::int as n from student where id in (${k}, ${m})`)).n;
      const bStudents = await rows<{ id: string }>(tx, sql`select id from student order by id limit 2`);
      await setRequestContext(tx, staff("owner"));
      const crossTenant = await fails(tx, mergeStudentsSql(bStudents[0].id, bStudents[1].id));
      const mixedTenant = await fails(tx, mergeStudentsSql(k, bStudents[0].id, 2, 1));
      return { seenHere, seenThere, kInB, crossTenant, mixedTenant };
    });
    expect(out).toMatchObject({ seenHere: 1, seenThere: 0, kInB: 0 });
    expect(out.crossTenant).toMatchObject({ code: "42501", constraint: "record_merge_forbidden" });
    expect(out.mixedTenant).toMatchObject({ code: "42501", constraint: "record_merge_forbidden" });
  });

  it("the merge log: student-records roles of the branch read it; teachers do not; the app never writes it", async () => {
    const out = await inRollback(staff("branch_manager"), async (tx) => {
      const k = await newStudent(tx, B1);
      const m = await newStudent(tx, B1);
      const r = await mergeStudents(tx, k, m);
      const count = async (role: StaffRole) => {
        await setRequestContext(tx, staff(role));
        return (await one<{ n: number }>(tx, sql`select count(*)::int as n from record_merge where id = ${r.merge_id}`)).n;
      };
      const seen = { accountant: await count("accountant"), teacher: await count("teacher") };
      await setRequestContext(tx, staff("owner"));
      const insert = await fails(
        tx,
        sql`insert into record_merge (tenant_id, kind, branch_id, kept_student_id, merged_student_id, merged_by, merge_xact)
            values (${A.id}, 'student', ${B1}, ${k}, ${m}, ${staff("owner").userId}, pg_current_xact_id())`,
      );
      const update = await fails(tx, sql`update record_merge set moved = '{}'::jsonb where id = ${r.merge_id}`);
      return { seen, insert, update };
    });
    expect(out.seen).toEqual({ accountant: 1, teacher: 0 });
    expect(out.insert.code).toBe("42501");
    expect(out.update.code).toBe("42501");
  });
});

describe("merged records stay archived; the marker cannot be forged", () => {
  it("the app cannot mark a record merged; a merged record never changes and takes no new enrolment or parent link", async () => {
    const out = await inRollback(staff("branch_manager"), async (tx) => {
      const k = await newStudent(tx, B1);
      const m = await newStudent(tx, B1);
      const direct = await fails(tx, sql`update student set status = 'merged', merged_into_id = ${k}, merged_at = now() where id = ${m}`);
      const g1 = await newGuardian(tx);
      const g2 = await newGuardian(tx);
      const directParent = await fails(tx, sql`update guardian set merged_into_id = ${g1.id}, merged_at = now(), phone = null where id = ${g2.id}`);
      const insertMerged = await fails(
        tx,
        sql`insert into student (tenant_id, branch_id, student_code, status, full_name, merged_into_id, merged_at)
            values (${A.id}, ${B1}, ${"RM-" + randomUUID().slice(0, 8)}, 'merged', 'Học viên (FAKE)', ${k}, now())`,
      );
      await mergeStudents(tx, k, m);
      const edit = await fails(tx, sql`update student set school = 'Trường mẫu (FAKE)' where id = ${m}`);
      const course = A.records.courses.find((c) => c.branchIds.includes(B1))!;
      const enrol = await fails(
        tx,
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, status)
            values (${A.id}, ${B1}, ${m}, ${course.id}, '2027-03-01', 24, 'active')`,
      );
      const linkMerged = await fails(
        tx,
        sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship) values (${A.id}, ${m}, ${g1.id}, 'father')`,
      );
      return { direct, directParent, insertMerged, edit, enrol, linkMerged };
    });
    expect(out.direct).toMatchObject({ code: "42501", constraint: "student_merge_only_by_merge" });
    expect(out.directParent).toMatchObject({ code: "42501", constraint: "guardian_merge_only_by_merge" });
    expect(out.insertMerged).toMatchObject({ code: "42501", constraint: "student_merge_only_by_merge" });
    expect(out.edit).toMatchObject({ code: "23514", constraint: "student_merged_final" });
    expect(out.enrol).toMatchObject({ code: "23514", constraint: "student_merged_target" });
    expect(out.linkMerged).toMatchObject({ code: "23514", constraint: "student_merged_target" });
  });

  it("the marker works only inside the merge definer: the app role cannot re-point a row, even in the merging transaction", async () => {
    const out = await inRollback(staff("branch_manager"), async (tx) => {
      const k = await newStudent(tx, B1);
      const m = await newStudent(tx, B1);
      const cls = await one<{ id: string }>(tx, sql`select id from class where branch_id = ${B1} order by id limit 1`);
      const w = await one<{ id: string }>(
        tx,
        sql`insert into waiting_list_entry (tenant_id, branch_id, class_id, student_id) values (${A.id}, ${B1}, ${cls.id}, ${m}) returning id`,
      );
      // One message each for the same occasion: the merged student's copy stays on the merged record
      // (0159 refuses adding a new row there), so there is a real row to re-point afterwards.
      const g = await newGuardian(tx);
      for (const s of [k, m]) await link(tx, s, g.id, true);
      await setRequestContext(tx, system());
      for (const s of [k, m]) {
        await tx.execute(sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id)
                             values (${A.id}, ${B1}, 'consent_request', 'guardian', ${s}, ${g.id}, 'student', ${k})`);
      }
      await setRequestContext(tx, staff("branch_manager"));
      const r = await mergeStudents(tx, k, m);
      // The record_merge row for m -> k exists in this transaction; an app statement still gets no bypass.
      const moves = await one<{ ok: boolean }>(
        tx,
        sql`select app_record_merge_moves(jsonb_build_object('tenant_id', ${A.id}::text, 'student_id', ${m}::text),
                                          jsonb_build_object('tenant_id', ${A.id}::text, 'student_id', ${k}::text), 'student_id', 'student') as ok`,
      );
      const left = await one<{ n: number }>(tx, sql`select count(*)::int as n from message where student_id = ${m}`);
      // No column grant to begin with (and the guard would refuse: the marker needs the owner role).
      const repoint = await fails(tx, sql`update waiting_list_entry set student_id = ${m} where id = ${w.id}`);
      const message = await fails(tx, sql`update message set student_id = ${k} where student_id = ${m}`);
      return { merged: !!r.merge_id, moves: moves.ok, left: left.n, repoint: repoint.code, message: message.code };
    });
    expect(out.merged).toBe(true);
    expect(out.moves).toBe(false);
    expect(out).toMatchObject({ left: 1, repoint: "42501", message: "42501" });
  });
});

describe("app_merge_parents (AC3)", () => {
  async function family(tx: Tx) {
    const s1 = await newStudent(tx, B1);
    const s2 = await newStudent(tx, B1);
    const keep = await newGuardian(tx, "Phụ huynh giữ lại (FAKE)");
    const merge = await newGuardian(tx, "Phụ huynh trùng (FAKE)");
    await link(tx, s1, keep.id, false);
    await link(tx, s1, merge.id, true);
    await link(tx, s2, merge.id, true);
    await tx.execute(sql`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source, recorded_by_user_id)
                         values (${A.id}, ${s2}, ${merge.id}, 'messages', 'granted', 'staff', ${staff("branch_manager").userId})`);
    return { s1, s2, keep, merge };
  }

  it("the phone must be chosen before confirming; then children, consents, the portal account and messages move", async () => {
    const out = await inRollback(staff("branch_manager"), async (tx) => {
      const f = await family(tx);
      const acct = async (g: { id: string; phone: string }, kids: string[]) => {
        const a = await one<{ id: string }>(tx, sql`insert into portal_account (tenant_id, kind, guardian_id, phone) values (${A.id}, 'guardian', ${g.id}, ${g.phone}) returning id`);
        for (const s of kids) await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${a.id}, ${s})`);
        return a.id;
      };
      const keepAcct = await acct(f.keep, [f.s1]);
      const mergeAcct = await acct(f.merge, [f.s1, f.s2]);
      // The same consent request for s1 to both parents (the log's one-per-occasion key), and one to the merged parent for s2.
      await setRequestContext(tx, system());
      const msg = async (s: string, g: string) =>
        (await one<{ id: string }>(
          tx,
          sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id)
              values (${A.id}, ${B1}, 'consent_request', 'guardian', ${s}, ${g}, 'student', ${s}) returning id`,
        )).id;
      const mKeep = await msg(f.s1, f.keep.id);
      const mDup = await msg(f.s1, f.merge.id);
      const mMove = await msg(f.s2, f.merge.id);
      await setRequestContext(tx, staff("branch_manager"));
      const conflicts = await rows<{ code: string; severity: string; ref_id: string | null }>(
        tx,
        sql`select * from app_guardian_merge_conflicts(${f.keep.id}, ${f.merge.id}) order by code`,
      );
      const noPhone = await fails(
        tx,
        sql`select * from app_merge_parents(${f.keep.id}::uuid, ${f.merge.id}::uuid, 1, 1, '{"full_name":"kept"}'::jsonb)`,
      );
      const r = await mergeParents(tx, f.keep.id, f.merge.id, { phone: "merged", full_name: "kept" });
      const kept = await one<{ phone: string; full_name: string }>(tx, sql`select phone, full_name from guardian where id = ${f.keep.id}`);
      const merged = await one<{ phone: string | null; merged_into_id: string }>(tx, sql`select phone, merged_into_id from guardian where id = ${f.merge.id}`);
      const links = await rows<{ student_id: string; guardian_id: string; is_primary: boolean }>(
        tx,
        sql`select student_id, guardian_id, is_primary from student_guardian where student_id in (${f.s1}, ${f.s2}) order by student_id`,
      );
      const consent = await rows<{ guardian_id: string }>(tx, sql`select guardian_id from consent_record where student_id = ${f.s2}`);
      const accounts = await rows<{ id: string; status: string; phone: string | null; links: string[] }>(
        tx,
        sql`select a.id, a.status, a.phone, array(select l.student_id::text from portal_account_student l where l.portal_account_id = a.id order by 1) as links
              from portal_account a where a.id in (${keepAcct}, ${mergeAcct}) order by a.id`,
      );
      const messages = await rows<{ id: string; guardian_id: string }>(tx, sql`select id, guardian_id from message where id in (${mKeep}, ${mDup}, ${mMove})`);
      return { f, conflicts, noPhone, r, kept, merged, links, consent, accounts, messages, keepAcct, mergeAcct, mKeep, mDup, mMove };
    });
    const { f } = out;
    expect(out.conflicts).toEqual([
      { code: "both_portal_accounts", severity: "notice", ref_id: out.mergeAcct },
      { code: "phone", severity: "choose", ref_id: null },
      { code: "shared_child", severity: "notice", ref_id: f.s1 },
    ]);
    expect(out.noPhone).toMatchObject({ code: "23514", constraint: "guardian_merge_phone_choice" });
    expect(out.r.fields_from_merged).toEqual(["phone"]);
    expect(out.kept).toEqual({ phone: f.merge.phone, full_name: "Phụ huynh giữ lại (FAKE)" });
    expect(out.merged).toEqual({ phone: null, merged_into_id: f.keep.id });
    // s1: one link (the kept parent's), primary because the merged link was; s2: moved, still primary.
    expect(out.links).toEqual(
      [
        { student_id: f.s1, guardian_id: f.keep.id, is_primary: true },
        { student_id: f.s2, guardian_id: f.keep.id, is_primary: true },
      ].sort((a, b) => a.student_id.localeCompare(b.student_id)),
    );
    expect(out.consent).toEqual([{ guardian_id: f.keep.id }]);
    // Both had a portal account: the merged one is closed and its children are on the kept one.
    const byId = Object.fromEntries(out.accounts.map((a) => [a.id, a]));
    expect(byId[out.keepAcct]).toMatchObject({ status: "active", links: [f.s1, f.s2].sort() });
    expect(byId[out.mergeAcct]).toEqual({ id: out.mergeAcct, status: "disabled", phone: null, links: [] });
    // The duplicate consent request stays on the merged parent; the other one moves.
    const msgs = Object.fromEntries(out.messages.map((m) => [m.id, m.guardian_id]));
    expect(msgs).toEqual({ [out.mKeep]: f.keep.id, [out.mDup]: f.merge.id, [out.mMove]: f.keep.id });
    expect(out.r.moved).toMatchObject({ student_guardian: 1, consent_record: 1, message: 1, portal_account: 0 });
  });

  it("the merged parent's phone is free and no longer finds anyone; a lone portal account moves to the kept parent", async () => {
    const out = await inRollback(staff("owner"), async (tx) => {
      const f = await family(tx);
      const a = await one<{ id: string }>(tx, sql`insert into portal_account (tenant_id, kind, guardian_id, phone) values (${A.id}, 'guardian', ${f.merge.id}, ${f.merge.phone}) returning id`);
      await mergeParents(tx, f.keep.id, f.merge.id, { phone: "kept" });
      const byPhone = await rows<{ id: string }>(tx, sql`select id from guardian where phone = ${f.merge.phone}`);
      const acct = await one<{ guardian_id: string; status: string }>(tx, sql`select guardian_id, status from portal_account where id = ${a.id}`);
      return { f, byPhone, acct };
    });
    expect(out.byPhone).toEqual([]);
    expect(out.acct).toEqual({ guardian_id: out.f.keep.id, status: "active" });
  });

  it("a branch manager cannot merge parents with a child at a branch they do not manage", async () => {
    const out = await inRollback(staff("owner"), async (tx) => {
      const f = await family(tx);
      const elsewhere = await newStudent(tx, B2);
      await link(tx, elsewhere, f.merge.id, false);
      await setRequestContext(tx, staff("branch_manager"));
      return fails(tx, sql`select * from app_merge_parents(${f.keep.id}::uuid, ${f.merge.id}::uuid, 1, 1, '{"phone":"kept"}'::jsonb)`);
    });
    expect(out).toMatchObject({ code: "42501", constraint: "record_merge_forbidden" });
  });

  it("a branch manager cannot merge a parent with a message at a branch they do not manage; nothing moves; the owner can", async () => {
    const out = await inRollback(staff("owner"), async (tx) => {
      const f = await family(tx);
      // A third child of the merged parent, moved from branch 2: a message to the parent stays at branch 2.
      const moved = await movedFromBranch2(tx, f.merge.id);
      const msg = await one<{ id: string }>(tx, sql`select id from message where guardian_id = ${f.merge.id} and branch_id = ${B2}`);
      await setRequestContext(tx, staff("branch_manager"));
      const conflicts = await rows<{ code: string; severity: string; ref_id: string | null }>(
        tx,
        sql`select * from app_guardian_merge_conflicts(${f.keep.id}, ${f.merge.id}) where severity = 'block'`,
      );
      const refused = await fails(
        tx,
        sql`select * from app_merge_parents(${f.keep.id}::uuid, ${f.merge.id}::uuid, 1, 1, '{"phone":"kept"}'::jsonb)`,
      );
      // The manager's context is unchanged after the check (no widening left behind).
      const ctx = await one<{ role: string; branches: string }>(tx, sql`select current_setting('app.role') as role, current_setting('app.branch_ids') as branches`);
      await setRequestContext(tx, staff("owner"));
      const state = async () => ({
        merged: (await one<{ m: string | null }>(tx, sql`select merged_into_id as m from guardian where id = ${f.merge.id}`)).m,
        links: (await one<{ n: number }>(tx, sql`select count(*)::int as n from student_guardian where guardian_id = ${f.merge.id}`)).n,
        msg: (await one<{ g: string }>(tx, sql`select guardian_id as g from message where id = ${msg.id}`)).g,
      });
      const after = await state();
      const ownerConflicts = await rows<{ code: string }>(tx, sql`select code from app_guardian_merge_conflicts(${f.keep.id}, ${f.merge.id}) where severity = 'block'`);
      await mergeParents(tx, f.keep.id, f.merge.id, { phone: "kept" });
      const byOwner = await state();
      return { f, moved, conflicts, refused, ctx, after, ownerConflicts, byOwner };
    });
    expect(out.conflicts).toEqual([{ code: "other_branch_rows", severity: "block", ref_id: null }]);
    expect(out.refused).toMatchObject({ code: "23514", constraint: "guardian_merge_other_branch_rows" });
    expect(out.ctx).toEqual({ role: "branch_manager", branches: staff("branch_manager").branchIds.join(",") });
    expect(out.after).toEqual({ merged: null, links: 3, msg: out.f.merge.id });
    expect(out.ownerConflicts).toEqual([]);
    expect(out.byOwner).toEqual({ merged: out.f.keep.id, links: 0, msg: out.f.keep.id });
  });

  it("app_merge_rows_elsewhere says nothing about a parent the branch manager cannot see; the preview and the merge refuse it as not visible", async () => {
    const out = await inRollback(staff("owner"), async (tx) => {
      const f = await family(tx);
      // A parent whose only child is at branch 2, with a message there: invisible to the branch-1 manager.
      const hidden = await newGuardian(tx, "Phụ huynh cơ sở khác (FAKE)");
      const child = await newStudent(tx, B2);
      await link(tx, child, hidden.id, true);
      await setRequestContext(tx, system());
      await tx.execute(sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id)
                           values (${A.id}, ${B2}, 'consent_request', 'guardian', ${child}, ${hidden.id}, 'student', ${child})`);
      await setRequestContext(tx, staff("owner"));
      const forOwner = (await one<{ r: boolean }>(tx, sql`select app_merge_rows_elsewhere('guardian', ${hidden.id}::uuid) as r`)).r;
      await setRequestContext(tx, staff("branch_manager"));
      const visible = (await one<{ n: number }>(tx, sql`select count(*)::int as n from guardian where id = ${hidden.id}`)).n;
      const elsewhere = (await one<{ r: boolean }>(tx, sql`select app_merge_rows_elsewhere('guardian', ${hidden.id}::uuid) as r`)).r;
      const conflicts = await rows<{ code: string; severity: string; ref_id: string | null }>(
        tx,
        sql`select * from app_guardian_merge_conflicts(${f.keep.id}, ${hidden.id})`,
      );
      const refused = await fails(
        tx,
        sql`select * from app_merge_parents(${f.keep.id}::uuid, ${hidden.id}::uuid, 1, 1, '{"phone":"kept"}'::jsonb)`,
      );
      const ctx = await one<{ role: string; branches: string }>(tx, sql`select current_setting('app.role') as role, current_setting('app.branch_ids') as branches`);
      return { forOwner, visible, elsewhere, conflicts, refused, ctx };
    });
    // The owner sees the parent and every row of it: nothing elsewhere.
    expect(out.forOwner).toBe(false);
    expect(out.visible).toBe(0);
    expect(out.elsewhere).toBe(false);
    expect(out.conflicts).toEqual([{ code: "not_found", severity: "block", ref_id: null }]);
    // 42501 is a 403 in the service (mapMergeError), before any other_branch_rows answer.
    expect(out.refused).toMatchObject({ code: "42501", constraint: "record_merge_forbidden" });
    expect(out.ctx).toEqual({ role: "branch_manager", branches: staff("branch_manager").branchIds.join(",") });
  });

  it("already merged parents are refused", async () => {
    const out = await inRollback(staff("branch_manager"), async (tx) => {
      const f = await family(tx);
      await mergeParents(tx, f.keep.id, f.merge.id, { phone: "kept" });
      const other = await newGuardian(tx);
      return fails(tx, sql`select * from app_merge_parents(${other.id}::uuid, ${f.merge.id}::uuid, 1, ${await version(tx, "guardian", f.merge.id)}::int, '{"phone":"kept"}'::jsonb)`);
    });
    // Unlinked after the merge, the merged parent is still visible to the caller and refused as merged.
    expect(out).toMatchObject({ code: "23514", constraint: "guardian_merge_already_merged" });
  });
});

describe("rollback of 0153", () => {
  it("refuses once a merge was made; otherwise ROLLBACK_0153 removes it and REAPPLY_0153 restores it; 0152's chain goes through it", async () => {
    const owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    let out: Record<string, unknown> = {};
    class Done extends Error {}
    const state = async (tx: postgres.TransactionSql) =>
      (
        await tx.unsafe(`select to_regclass('public.record_merge') is not null as log,
                                exists (select 1 from pg_proc where proname = 'app_merge_students') as fn,
                                (select attnotnull from pg_attribute where attrelid = 'public.guardian'::regclass and attname = 'phone') as phone_required,
                                (select condeferrable from pg_constraint where conname = 'class_enrolment_enrolment_fk') as deferrable,
                                pg_get_functiondef('public.renewal_guard'::regproc) like '%0153%' as guard`)
      )[0];
    try {
      await owner.begin(async (tx) => {
        const before = await state(tx);
        await tx.unsafe(ROLLBACK_0153);
        const down = await state(tx);
        await tx.unsafe(REAPPLY_0153);
        const up = await state(tx);
        await tx.unsafe(ROLLBACK_0152);
        const at0151 = await state(tx);
        await tx.unsafe(REAPPLY_0152);
        const last = await state(tx);
        // A merge (as the owner user of A, in this transaction), then the down script refuses.
        await tx.unsafe(`select set_config('app.tenant_id', '${A.id}', true), set_config('app.actor_type', 'user', true),
                                set_config('app.user_id', '${staff("owner").userId}', true), set_config('app.role', 'owner', true),
                                set_config('app.branch_ids', '${A.branches.map((b) => b.id).join(",")}', true)`);
        const ids = [randomUUID(), randomUUID()];
        for (const id of ids) {
          await tx.unsafe(`insert into student (id, tenant_id, branch_id, student_code, status, full_name)
                           values ('${id}', '${A.id}', '${B1}', 'RB-${id.slice(0, 8)}', 'enrolled', 'Học viên (FAKE)')`);
        }
        await tx.unsafe(`select * from app_merge_students('${ids[0]}', '${ids[1]}', 1, 1, '{}'::jsonb)`);
        const refused = await tx
          .savepoint((sp) => sp.unsafe(DOWN_0153))
          .then(() => "ran")
          .catch((err: Error) => (/a merge cannot be rolled back/.test(err.message) ? "refused" : err.message));
        out = { before, down, up, at0151, last, refused };
        throw new Done();
      });
    } catch (err) {
      if (!(err instanceof Done)) throw err;
    } finally {
      await owner.end({ timeout: 5 });
    }
    const on = { log: true, fn: true, phone_required: false, deferrable: true, guard: true };
    const off = { log: false, fn: false, phone_required: true, deferrable: false, guard: false };
    expect(out).toEqual({ before: on, down: off, up: on, at0151: off, last: on, refused: "refused" });
    // 0154 (consent withdrawal, #175, idx 120) is newer: rolled back first, re-applied last.
    expect(ROLLBACK_0153).toBe(`${ROLLBACK_0154}\n${CLEAR_0153}\n${DOWN_0153}`);
    expect(REAPPLY_0153).toBe(`${UP_0153}\n${REAPPLY_0154}`);
  });
});
