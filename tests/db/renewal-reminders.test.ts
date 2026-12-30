// Renewal reminders (issue #128, drizzle/0139_renewal_reminders.sql, ADR 0011 §3h): the job's list
// (app_renewal_reminders_due) with its reminder days, two-day catch-up and go-live rule, the price
// inputs of a renewal (app_renewal_offer_inputs) for the worker and the staff preview, when a
// reminder is no longer due (app_message_render_values), the count of sent reminders on the
// renewal, roles, tenant isolation and the rollback. Rolled-back transactions on the seeded
// database as the APP role (the rollback as the owner role).
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { todayIn } from "@/lib/format/date";
import { enqueueMessage } from "@/lib/messaging/queue/enqueue";
import type { JobSender } from "@/lib/messaging/queue/jobs";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { DOWN_0138, REAPPLY_0138, ROLLBACK_0138, UP_0138 } from "./rollback-0138";
import { CLEAR_0139, DOWN_0139, REAPPLY_0139, ROLLBACK_0139, UP_0139 } from "./rollback-0139";
import { REAPPLY_0140, ROLLBACK_0140 } from "./rollback-0140";
import { REAPPLY_0137, ROLLBACK_0137 } from "./rollback-0137";
import { REAPPLY_0133, ROLLBACK_0133 } from "./rollback-0133";
import { keepClassSessionsAhead } from "./session-time";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const rec = A.records;
type Tenant = (typeof SEED_TENANTS)[number];
const user = (role: StaffRole, t: Tenant = A) => t.users.find((u) => u.role === role)!;
const staff = (role: StaffRole, t: Tenant = A): RequestContext => ({
  actorType: "user",
  tenantId: t.id,
  userId: user(role, t).id,
  role,
  branchIds: role === "owner" ? t.branches.map((b) => b.id) : user(role, t).branchIds,
});
const system = (t: Tenant = A): RequestContext => ({ actorType: "system", tenantId: t.id, userId: null, role: null, branchIds: t.branches.map((b) => b.id) });
// The month course (branch 2 only) and the sessions course offered at both branches.
const MONTHS = rec.courses.find((c) => c.billingUnit === "months" && c.branchIds.includes(B2))!;
const STARTERS = rec.courses.find((c) => c.billingUnit === "sessions" && c.branchIds.includes(B1) && c.branchIds.includes(B2))!;
const STARTERS_CLASS_B1 = rec.schedule.classes.find((c) => c.courseId === STARTERS.id && c.branchId === B1)!;
const TODAY = todayIn("Asia/Ho_Chi_Minh");
const day = (n: number, from = TODAY) => new Date(Date.parse(`${from}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
// The month enrolment of the fixtures ends on END; its rule opens the renewal 30 days before.
const END = day(60);
const before = (n: number) => day(-n, END);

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
type Q = ReturnType<typeof sql>;
const rows = async <T>(tx: Tx, q: Q) => (await tx.execute(q)) as unknown as T[];
const one = async <T>(tx: Tx, q: Q) => (await rows<T>(tx, q))[0];
async function sqlstate(tx: Tx, q: Q): Promise<string | null> {
  try {
    await tx.transaction(async (sp) => sp.execute(q));
    return null;
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    return err.cause?.code ?? err.code ?? "?";
  }
}
const noJobs: JobSender = { sendDeliver: async () => {} } as unknown as JobSender;
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);

let seq = 0;
/** As the owner: a new student of `branchId` with an enrolment (price included); context stays owner. */
async function enrol(tx: Tx, branchId: string, courseId: string, o: { start?: string; end?: string | null; sessions?: number | null; studentId?: string } = {}) {
  await as(tx, staff("owner"));
  seq++;
  let sid = o.studentId;
  if (!sid) {
    const code = `RR-${seq}-${Date.now().toString(36)}`;
    sid = (await one<{ id: string }>(tx, sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${A.id}, ${branchId}, ${code}, ${`Học Viên Nhắc Gia Hạn ${code} (Mẫu)`}) returning id`)).id;
  }
  const e = await one<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, end_date, sessions_purchased, salesperson_user_id)
        values (${A.id}, ${branchId}, ${sid}, ${courseId}, ${o.start ?? day(-10)}::date, ${o.end ?? null}::date, ${o.sessions ?? null}, ${user("owner").id}) returning id`,
  );
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, list_price_vnd, agreed_price_vnd, created_by)
                       values (${A.id}, ${branchId}, ${e.id}, (select f.fee_vnd from course_fee f where f.course_id = ${courseId} and f.branch_id = ${branchId}),
                               (select f.fee_vnd from course_fee f where f.course_id = ${courseId} and f.branch_id = ${branchId}), ${user("owner").id})`);
  return { enrolmentId: e.id, studentId: sid };
}
async function rule(tx: Tx, branchId: string, courseId: string, r: { days?: number | null; left?: number | null; next?: string | null }) {
  await as(tx, staff("owner"));
  await tx.execute(sql`insert into renewal_rule (tenant_id, branch_id, course_id, days_before_end, sessions_left_threshold, next_course_id)
                       values (${A.id}, ${branchId}, ${courseId}, ${r.days ?? null}, ${r.left ?? null}, ${r.next ?? null})
                       on conflict (tenant_id, course_id, branch_id) do update
                         set days_before_end = excluded.days_before_end, sessions_left_threshold = excluded.sessions_left_threshold,
                             next_course_id = excluded.next_course_id`);
}
async function sync(tx: Tx, asOf: string) {
  await as(tx, system());
  await tx.execute(sql`select * from app_renewal_sync(${asOf}::date)`);
  await as(tx, staff("owner"));
}
/** A month enrolment at branch 2 ending on END whose renewal (next course STARTERS) opened 30 days before. */
async function monthRenewal(tx: Tx) {
  await rule(tx, B2, MONTHS.id, { days: 30, next: STARTERS.id });
  const s = await enrol(tx, B2, MONTHS.id, { end: END });
  await sync(tx, before(30));
  const r = await one<{ id: string; status: string; due_on: string }>(tx, sql`select id, status, due_on::text from renewal where enrolment_id = ${s.enrolmentId}`);
  return { ...s, renewalId: r.id, renewal: r };
}
type Due = { renewal_id: string; enrolment_id: string; branch_id: string; student_id: string; occasion: string };
async function due(tx: Tx, asOf: string | null, t: Tenant = A): Promise<Due[]> {
  await as(tx, system(t));
  const r = await rows<Due>(tx, sql`select * from app_renewal_reminders_due(${asOf}::date)`);
  await as(tx, staff("owner", t));
  return r;
}
const occasionsOf = (r: Due[], enrolmentId: string) => r.filter((x) => x.enrolment_id === enrolmentId).map((x) => x.occasion);
async function file(tx: Tx, s: { enrolmentId: string; studentId: string }, occasion: string, branchId = B2) {
  await as(tx, system());
  const id = (await enqueueMessage(tx, system(), { type: "renewal_reminder", branchId, studentId: s.studentId, recipient: { kind: "student" }, relatedId: s.enrolmentId, occasion }, noJobs))!;
  await as(tx, staff("owner"));
  return id;
}
async function setting(tx: Tx, key: string, value: unknown) {
  await as(tx, staff("owner"));
  await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                       on conflict (tenant_id, key) do update set value = excluded.value`);
}
type Rendered = { related_ok: boolean; course_name: string | null; cancelled: boolean };
async function render(tx: Tx, messageId: string): Promise<Rendered> {
  await as(tx, system());
  const v = await one<Rendered>(tx, sql`select related_ok, course_name, cancelled from app_message_render_values(${messageId})`);
  await as(tx, staff("owner"));
  return v;
}
type Offer = {
  renewal_id: string;
  renewal_status: string;
  branch_id: string;
  as_of: string;
  current_course_id: string;
  ends_on: string | null;
  ends_on_estimated: boolean;
  sessions_left: number | null;
  offer_course_id: string;
  list_price_vnd: string | null;
  condition_enrolment_id: string | null;
  condition_ends_on: string | null;
  promotions: { promotion_id: string; kind: string; amount_vnd: number | null; renewal_window_days: number | null }[];
};
const offer = (tx: Tx, enrolmentId: string, asOf: string | null = null) =>
  rows<Offer>(
    tx,
    sql`select renewal_id, renewal_status, branch_id, as_of::text, current_course_id, ends_on::text, ends_on_estimated, sessions_left,
               offer_course_id, list_price_vnd::text, condition_enrolment_id, condition_ends_on::text, promotions
          from app_renewal_offer_inputs(${enrolmentId}::uuid, ${asOf}::date)`,
  );

describe("app_renewal_reminders_due: reminder days (#128 AC1; defaults rows 3, 342, 343)", () => {
  it("lists the latest reminder day reached, up to two days late, before the last day only", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const s = await monthRenewal(tx);
      const at = async (n: number) => occasionsOf(await due(tx, before(n)), s.enrolmentId);
      const out: Record<string, string[]> = {};
      for (const n of [31, 15, 14, 13, 12, 11, 8, 7, 5, 4, 3, 1, 0, -1]) out[`e${n}`] = await at(n);
      return { renewal: s.renewal, out };
    });
    expect(r.renewal.status).toBe("due");
    expect(r.out).toEqual({
      e31: [], // the renewal is not due yet
      e15: [],
      e14: ["d14"],
      e13: ["d14"], // a missed run still sends, up to two days late
      e12: ["d14"],
      e11: [], // three days late: never (go-live, a center switching on)
      e8: [],
      e7: ["d7"],
      e5: ["d7"],
      e4: [],
      e3: ["d3"],
      e1: ["d3"],
      e0: [], // nothing on or after the last day
      "e-1": [],
    });
  });

  it("files nothing twice, and a later reminder day already filed blocks an earlier one", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const s = await monthRenewal(tx);
      const first = occasionsOf(await due(tx, before(7)), s.enrolmentId);
      await file(tx, s, "d7");
      const again = occasionsOf(await due(tx, before(7)), s.enrolmentId);
      // d7 filed: an estimated last day moving later never brings d14 back.
      const d14Back = occasionsOf(await due(tx, before(14)), s.enrolmentId);
      const next = occasionsOf(await due(tx, before(3)), s.enrolmentId);
      return { first, again, d14Back, next };
    });
    expect(r).toEqual({ first: ["d7"], again: [], d14Back: [], next: ["d3"] });
  });

  it("follows the tenant setting; an empty list or the type switched off lists nothing; a bad value is 22023", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const s = await monthRenewal(tx);
      await setting(tx, "messaging.renewal_reminder_days_before", [10, 2]);
      const custom = { e10: occasionsOf(await due(tx, before(10)), s.enrolmentId), e7: occasionsOf(await due(tx, before(7)), s.enrolmentId), e2: occasionsOf(await due(tx, before(2)), s.enrolmentId) };
      await setting(tx, "messaging.renewal_reminder_days_before", []);
      const empty = occasionsOf(await due(tx, before(10)), s.enrolmentId);
      await setting(tx, "messaging.renewal_reminder_days_before", [0]);
      await as(tx, system());
      const bad = await sqlstate(tx, sql`select * from app_renewal_reminders_due(${before(10)}::date)`);
      await setting(tx, "messaging.renewal_reminder_days_before", null);
      await tx.execute(sql`insert into message_setting (tenant_id, message_type, enabled, updated_by) values (${A.id}, 'renewal_reminder', false, ${user("owner").id})`);
      const off = occasionsOf(await due(tx, before(7)), s.enrolmentId);
      return { custom, empty, bad, off };
    });
    expect(r).toEqual({ custom: { e10: ["d10"], e7: [], e2: ["d2"] }, empty: [], bad: "22023", off: [] });
  });

  it("lists nothing for a lost renewal, a paused or cancelled enrolment, a paid new enrolment or an offer without a price", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const out: Record<string, string[]> = {};
      // Marked lost.
      const lost = await monthRenewal(tx);
      await tx.execute(sql`update renewal set status = 'lost', lost_reason = 'moved' where id = ${lost.renewalId}`);
      out.lost = occasionsOf(await due(tx, before(7)), lost.enrolmentId);
      // Paused over the day.
      const paused = await enrol(tx, B2, MONTHS.id, { end: END });
      await sync(tx, before(30));
      await tx.execute(sql`insert into pause (tenant_id, branch_id, enrolment_id, starts_on, ends_on, reason) values (${A.id}, ${B2}, ${paused.enrolmentId}, ${before(9)}, ${before(6)}, 'Nghỉ ốm (mẫu)')`);
      out.paused = occasionsOf(await due(tx, before(7)), paused.enrolmentId);
      // 0180 (#653): the 4 paused days move the last day; 3 days before the original end is 7 before the new one.
      out.afterPause = occasionsOf(await due(tx, before(3)), paused.enrolmentId);
      // A new enrolment of another course than the next one, created since the renewal opened, with a payment.
      const paid = await enrol(tx, B2, MONTHS.id, { end: END });
      await sync(tx, before(30));
      const newer = await enrol(tx, B2, MONTHS.id, { start: day(1, END), end: day(90, END), studentId: paid.studentId });
      await tx.execute(sql`set constraints enrolment_renewal_match immediate`);
      out.unpaidNew = occasionsOf(await due(tx, before(7)), paid.enrolmentId);
      await tx.execute(sql`select * from app_record_payment(${newer.enrolmentId}::uuid, 100000::bigint, 'cash', now(), null::text, false, ${randomUUID()}::uuid)`);
      out.paidNew = occasionsOf(await due(tx, before(7)), paid.enrolmentId);
      // The next course has no list price at the branch.
      const noFee = await monthRenewal(tx);
      await tx.execute(sql`delete from course_fee where course_id = ${STARTERS.id} and branch_id = ${B2}`);
      out.noFee = occasionsOf(await due(tx, before(7)), noFee.enrolmentId);
      return out;
    });
    expect(r).toEqual({ lost: [], paused: [], afterPause: ["d7"], unpaidNew: ["d7"], paidNew: [], noFee: [] });
  });

  it("is the system's only: staff get 42501; another tenant's job lists none of this tenant's renewals", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const s = await monthRenewal(tx);
      const refused: Record<string, string | null> = {};
      for (const role of ["owner", "branch_manager", "sales", "accountant"] as const) {
        await as(tx, staff(role));
        refused[role] = await sqlstate(tx, sql`select * from app_renewal_reminders_due(null)`);
      }
      const other = (await due(tx, before(7), B)).filter((x) => x.enrolment_id === s.enrolmentId);
      return { refused, other };
    });
    expect(r.refused).toEqual({ owner: "42501", branch_manager: "42501", sales: "42501", accountant: "42501" });
    expect(r.other).toEqual([]);
  });
});

describe("app_renewal_reminder_ends_on: courses sold by sessions without an end date (defaults row 343)", () => {
  it("estimates the last day from the sessions still to come in the student's class", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      await rule(tx, B1, STARTERS.id, { left: 3 });
      const s = await enrol(tx, B1, STARTERS.id, { start: TODAY, sessions: 3 });
      await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
                           values (${A.id}, ${B1}, ${STARTERS_CLASS_B1.id}, ${s.enrolmentId}, ${s.studentId}, ${TODAY}::date)`);
      await keepClassSessionsAhead(tx, STARTERS_CLASS_B1.id, 1); // the seed's sessions run out as the calendar moves on
      const third = await one<{ d: string }>(
        tx,
        sql`select (starts_at at time zone 'Asia/Ho_Chi_Minh')::date::text as d from class_session
             where class_id = ${STARTERS_CLASS_B1.id} and status <> 'cancelled' and (starts_at at time zone 'Asia/Ho_Chi_Minh')::date >= ${TODAY}::date
             order by starts_at offset 2 limit 1`,
      );
      await sync(tx, TODAY);
      await as(tx, system());
      const [o] = await offer(tx, s.enrolmentId);
      await as(tx, staff("owner"));
      const reminders = occasionsOf(await due(tx, day(-3, third.d)), s.enrolmentId);
      return { third: third.d, o, reminders };
    });
    expect(r.o).toMatchObject({ ends_on: r.third, ends_on_estimated: true, sessions_left: 3, offer_course_id: STARTERS.id, renewal_status: "due" });
    expect(r.reminders).toEqual(r.third > day(3) ? ["d3"] : []);
  });
});

describe("app_renewal_offer_inputs: the price inputs of a renewal (#128 AC1, AC3)", () => {
  it("returns the next course's list price at the renewal's branch, the early-renewal condition and the applicable promotions", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const s = await monthRenewal(tx);
      const promo = await one<{ id: string }>(
        tx,
        sql`insert into promotion (tenant_id, name, kind, renewal_window_days, discount_type, amount_vnd, valid_from, combinable, status, all_courses)
            values (${A.id}, 'Gia hạn sớm (mẫu)', 'early_renewal', 20, 'amount', 150000, '2026-01-01', true, 'active', true) returning id`,
      );
      await tx.execute(sql`insert into promotion_branch (tenant_id, promotion_id, branch_id) values (${A.id}, ${promo.id}, ${B2})`);
      const fee = await one<{ fee: string }>(tx, sql`select fee_vnd::text as fee from course_fee where course_id = ${STARTERS.id} and branch_id = ${B2}`);
      await as(tx, system());
      const [sys] = await offer(tx, s.enrolmentId, before(14));
      await as(tx, staff("sales"));
      const [sales] = await offer(tx, s.enrolmentId, before(14));
      await as(tx, staff("owner"));
      return { s, promo: promo.id, fee: fee.fee, sys, sales };
    });
    expect(r.sys).toMatchObject({
      renewal_id: r.s.renewalId,
      renewal_status: "due",
      branch_id: B2,
      as_of: before(14),
      current_course_id: MONTHS.id,
      ends_on: END,
      ends_on_estimated: false,
      sessions_left: null,
      offer_course_id: STARTERS.id,
      list_price_vnd: r.fee,
      condition_enrolment_id: r.s.enrolmentId,
      condition_ends_on: END,
    });
    expect(r.sys.promotions).toEqual(expect.arrayContaining([expect.objectContaining({ promotion_id: r.promo, kind: "early_renewal", amount_vnd: 150000, renewal_window_days: 20 })]));
    // A salesperson of the branch gets the same inputs (the preview prices like the worker).
    expect(r.sales).toEqual(r.sys);
  });

  it("refuses the accountant, HR and teachers (42501); other branches and centers see no row", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const s = await monthRenewal(tx);
      const out: Record<string, string | number | null> = {};
      for (const role of ["accountant", "hr", "teacher"] as const) {
        await as(tx, staff(role));
        out[role] = await sqlstate(tx, sql`select * from app_renewal_offer_inputs(${s.enrolmentId}::uuid)`);
      }
      await as(tx, staff("branch_manager")); // branch 1 only
      out.otherBranch = (await offer(tx, s.enrolmentId)).length;
      await as(tx, system(B));
      out.otherTenant = (await offer(tx, s.enrolmentId)).length;
      await as(tx, staff("owner", B));
      out.otherTenantOwner = (await offer(tx, s.enrolmentId)).length;
      await as(tx, { actorType: "anonymous", tenantId: A.id, userId: null, role: null, branchIds: [] });
      out.anonymous = await sqlstate(tx, sql`select * from app_renewal_offer_inputs(${s.enrolmentId}::uuid)`);
      return out;
    });
    expect(r).toEqual({ accountant: "42501", hr: "42501", teacher: "42501", otherBranch: 0, otherTenant: 0, otherTenantOwner: 0, anonymous: "42501" });
  });

  it("the system actor still reads no fee or promotion through the app role", async () => {
    const r = await inRollback(system(), async (tx) => ({
      fees: (await one<{ n: number }>(tx, sql`select count(*)::int as n from course_fee`)).n,
      promotions: (await one<{ n: number }>(tx, sql`select count(*)::int as n from promotion`)).n,
      branches: (await one<{ n: number }>(tx, sql`select count(*)::int as n from promotion_branch`)).n,
    }));
    expect(r).toEqual({ fees: 0, promotions: 0, branches: 0 });
  });
});

describe("app_message_render_values: renewal reminders no longer due are cancelled (#128 AC2)", () => {
  it("cancels when the renewal is lost or renewed, or a payment is recorded for a new enrolment", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const out: Record<string, boolean> = {};
      const a = await monthRenewal(tx);
      const m1 = await file(tx, a, "d7");
      out.open = (await render(tx, m1)).cancelled;
      await tx.execute(sql`update renewal set status = 'lost', lost_reason = 'price' where id = ${a.renewalId}`);
      out.lost = (await render(tx, m1)).cancelled;

      const b = await monthRenewal(tx);
      const m2 = await file(tx, b, "d7");
      await enrol(tx, B2, STARTERS.id, { start: day(1, END), sessions: 24, studentId: b.studentId }); // the next course: renews it
      await tx.execute(sql`set constraints enrolment_renewal_match immediate`);
      out.renewed = (await render(tx, m2)).cancelled;

      const c = await monthRenewal(tx);
      const m3 = await file(tx, c, "d7");
      const other = await enrol(tx, B2, MONTHS.id, { start: day(1, END), end: day(90, END), studentId: c.studentId }); // not the next course
      await tx.execute(sql`set constraints enrolment_renewal_match immediate`);
      out.unpaid = (await render(tx, m3)).cancelled;
      await tx.execute(sql`select * from app_record_payment(${other.enrolmentId}::uuid, 100000::bigint, 'cash', now(), null::text, false, ${randomUUID()}::uuid)`);
      out.paid = (await render(tx, m3)).cancelled;
      return out;
    });
    expect(r).toEqual({ open: false, lost: true, renewed: true, unpaid: false, paid: true });
  });
});

describe("message_renewal_reminder_sent: reminders that went out are counted on the renewal", () => {
  it("counts distinct sent occasions; the renewal becomes `reminded`", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const s = await monthRenewal(tx);
      const sent = async (id: string) => {
        await as(tx, system());
        await tx.execute(sql`update message set status = 'sending', channel = 'fake', attempts = 1, last_attempt_at = now() where id = ${id}`);
        await tx.execute(sql`update message set status = 'sent', sent_at = now(), rendered_text = 'x', cost_vnd = 0 where id = ${id}`);
        await as(tx, staff("owner"));
        return one<{ status: string; reminders_sent: number; reminded: boolean }>(
          tx,
          sql`select status, reminders_sent, last_reminded_at is not null as reminded from renewal where id = ${s.renewalId}`,
        );
      };
      const first = await sent(await file(tx, s, "d14"));
      const second = await sent(await file(tx, s, "d7"));
      return { first, second };
    });
    expect(r.first).toEqual({ status: "reminded", reminders_sent: 1, reminded: true });
    expect(r.second).toEqual({ status: "reminded", reminders_sent: 2, reminded: true });
  });
});

describe("rollback of 0139 (drizzle/down/0139_renewal_reminders.sql)", () => {
  it("refuses while a renewal.reminder_previewed entry exists; restores the previous state; REAPPLY_0139 restores it", async () => {
    const pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    const state = async (tx: postgres.TransactionSql) =>
      (
        await tx<Record<string, boolean>[]>`
          select exists (select 1 from pg_proc where proname = 'app_renewal_offer_inputs') as fn,
                 exists (select 1 from pg_trigger where tgname = 'message_renewal_reminder_sent') as trigger,
                 exists (select 1 from pg_indexes where indexname = 'renewal_tenant_open_idx') as idx,
                 exists (select 1 from pg_policies where tablename = 'course_fee' and policyname = 'restricted_tuition_owner_select') as twin,
                 (select roles::text = '{public}' from pg_policies where tablename = 'promotion' and policyname = 'restricted_promotion_select') as "promotionPublic",
                 (select pg_get_constraintdef(oid) like '%''renewal.reminder_previewed''%' from pg_constraint where conname = 'audit_log_action_check') as action,
                 (select prosrc like '%app_renewal_reminder_obsolete%' from pg_proc where proname = 'app_message_render_values') as render,
                 (select prosrc like '%''renewal_reminder''%' from pg_proc where proname = 'app_portal_link_create') as link,
                 (select prosrc like '%renewal.reminder_previewed%' from pg_proc where proname = 'app_audit_action_category') as category`
      )[0];
    class Done extends Error {}
    let out: Record<string, unknown> | undefined;
    try {
      await pg.begin(async (tx) => {
        const before = await state(tx);
        await tx`alter table audit_log no force row level security`;
        await tx`insert into audit_log (tenant_id, actor_type, action, entity_type) values (${A.id}, 'system', 'renewal.reminder_previewed', 'renewal')`;
        await tx`alter table audit_log force row level security`;
        const refused = await tx
          .savepoint((sp) => sp.unsafe(DOWN_0139))
          .then(() => "ran")
          .catch((err: Error) => (/remove them by hand before rolling back 0139/.test(err.message) ? "refused" : err.message));
        await tx.unsafe(ROLLBACK_0139);
        const down = await state(tx);
        await tx.unsafe(REAPPLY_0139);
        const up = await state(tx);
        out = { before, refused, down, up };
        throw new Done();
      });
    } catch (err) {
      if (!(err instanceof Done)) throw err;
    } finally {
      await pg.end({ timeout: 5 });
    }
    const on = { fn: true, trigger: true, idx: true, twin: true, promotionPublic: false, action: true, render: true, link: true, category: true };
    expect(out!.before).toEqual(on);
    expect(out!.refused).toBe("refused");
    expect(out!.down).toEqual({ fn: false, trigger: false, idx: false, twin: false, promotionPublic: true, action: false, render: false, link: false, category: false });
    expect(out!.up).toEqual(on);
  });

  it("is chained: 0140 rolled back first and re-applied last; ROLLBACK_0138 runs it first, REAPPLY_0138 re-applies it last, and older chains reach it once", () => {
    // 0140 (#450 item 1, idx 109) is newer: ROLLBACK_0139 runs it first and REAPPLY_0139 re-applies it last.
    expect(ROLLBACK_0139).toBe(`${ROLLBACK_0140}\n${CLEAR_0139}\n${DOWN_0139}`);
    expect(REAPPLY_0139).toBe(`${UP_0139}\n${REAPPLY_0140}`);
    expect(ROLLBACK_0138).toBe(`${ROLLBACK_0139}\n${DOWN_0138}`);
    expect(REAPPLY_0138).toBe(`${UP_0138}\n${REAPPLY_0139}`);
    for (const chain of [ROLLBACK_0138, ROLLBACK_0137, ROLLBACK_0133]) {
      expect(chain.split(DOWN_0139).length).toBe(2);
      expect(chain.indexOf(DOWN_0139)).toBeLessThan(chain.indexOf(DOWN_0138));
    }
    for (const chain of [REAPPLY_0138, REAPPLY_0137, REAPPLY_0133]) {
      expect(chain.split(UP_0139).length).toBe(2);
      expect(chain.indexOf(UP_0139)).toBeGreaterThan(chain.indexOf(UP_0138));
    }
  });
});
