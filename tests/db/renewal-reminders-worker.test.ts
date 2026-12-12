// The renewal reminder job and its worker branch (issue #128, ADR 0011 §3h): the daily job files one
// student request per due renewal (occasion from the database, no params, nothing twice), and the
// worker computes the next course, the amount and the offer dates at pickup with the price rules of
// the enrol form (never stored, never a sibling's name). Rolled-back transactions as the APP role.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import { setRequestContext, withTenant } from "@/db/tenant";
import { renewalRemindersTenant } from "@/jobs/renewal-reminders";
import { renewalOffer } from "@/features/renewals/offer";
import { readRenewalOfferInputs, readRoundingRule } from "@/features/renewals/offer-read";
import { todayIn } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { createFakeQueueChannel, type QueueChannel } from "@/lib/messaging/queue/channels";
import { deliverMessage, type DeliverDeps } from "@/lib/messaging/queue/deliver";
import type { JobSender } from "@/lib/messaging/queue/jobs";
import { previewRenewalReminder } from "@/features/renewals/reminder-preview";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [, B2] = A.branches.map((b) => b.id);
const rec = A.records;
const owner = (): RequestContext => ({ tenantId: A.id, userId: A.users.find((u) => u.role === "owner")!.id, role: "owner", branchIds: A.branches.map((b) => b.id) });
const system = (): RequestContext => ({ actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: A.branches.map((b) => b.id) });
const MONTHS = rec.courses.find((c) => c.billingUnit === "months" && c.branchIds.includes(B2))!;
const NEXT = rec.courses.find((c) => c.billingUnit === "sessions" && c.branchIds.includes(B2))!;
const TODAY = todayIn("Asia/Ho_Chi_Minh");
const day = (n: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});
class Rollback extends Error {}
async function inRollback<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(owner(), async (tx) => {
    out = await fn(tx);
    throw new Rollback();
  }, app.db).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}
type Q = ReturnType<typeof sql>;
const rows = async <T>(tx: Tx, q: Q) => (await tx.execute(q)) as unknown as T[];
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);
const sent: string[] = [];
const jobs = { sendDeliver: async (_tx: Tx, p: { messageId: string }) => void sent.push(p.messageId) } as unknown as JobSender;

/** A month enrolment at branch 2 of a seeded student with a guardian, ending in 14 days, renewal due now. */
async function dueRenewal(tx: Tx, window: number | null) {
  await as(tx, owner());
  const [g] = await rows<{ student_id: string; guardian_id: string }>(
    tx,
    sql`select s.id as student_id, sg.guardian_id from student s
          join student_guardian sg on sg.student_id = s.id join guardian g on g.id = sg.guardian_id and g.phone is not null
         where s.branch_id = ${B2} order by 1, 2 limit 1`,
  );
  await tx.execute(sql`insert into renewal_rule (tenant_id, branch_id, course_id, days_before_end, next_course_id)
                       values (${A.id}, ${B2}, ${MONTHS.id}, 30, ${NEXT.id})
                       on conflict (tenant_id, course_id, branch_id) do update set days_before_end = 30, sessions_left_threshold = null, next_course_id = ${NEXT.id}`);
  const [e] = await rows<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, end_date, salesperson_user_id)
        values (${A.id}, ${B2}, ${g.student_id}, ${MONTHS.id}, ${day(-20)}::date, ${day(14)}::date, ${owner().userId}) returning id`,
  );
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, list_price_vnd, agreed_price_vnd, created_by)
                       select ${A.id}, ${B2}, ${e.id}, f.fee_vnd, f.fee_vnd, ${owner().userId} from course_fee f where f.course_id = ${MONTHS.id} and f.branch_id = ${B2}`);
  if (window !== null) {
    const [p] = await rows<{ id: string }>(
      tx,
      sql`insert into promotion (tenant_id, name, kind, renewal_window_days, discount_type, amount_vnd, valid_from, combinable, status, all_courses)
          values (${A.id}, 'Gia hạn sớm (mẫu)', 'early_renewal', ${window}, 'amount', 150000, '2026-01-01', true, 'active', true) returning id`,
    );
    await tx.execute(sql`insert into promotion_branch (tenant_id, promotion_id, branch_id) values (${A.id}, ${p.id}, ${B2})`);
  }
  await as(tx, system());
  await tx.execute(sql`select * from app_renewal_sync(${TODAY}::date)`);
  await as(tx, owner());
  return { enrolmentId: e.id, studentId: g.student_id, guardianId: g.guardian_id };
}

function deps(tx: Tx, channel: QueueChannel): DeliverDeps {
  return {
    channels: [channel],
    jobs: { sendDeliver: async () => {} } as unknown as JobSender,
    now: () => new Date(`${day(2)}T03:00:00Z`), // outside quiet hours, after any send_after
    rootDomain: () => "example.test",
    db: tx as unknown as Db,
  };
}

describe("renewal.reminders job and worker (#128)", () => {
  it("files one student request per due renewal with the database's occasion and no params, nothing the second time", async () => {
    const r = await inRollback(async (tx) => {
      const s = await dueRenewal(tx, null);
      const first = await renewalRemindersTenant(A.id, { jobs, db: tx as unknown as Db });
      const second = await renewalRemindersTenant(A.id, { jobs, db: tx as unknown as Db });
      await as(tx, system());
      const m = await rows<{ occasion: string; recipient_kind: string; params: unknown; branch_id: string }>(
        tx,
        sql`select occasion, recipient_kind, params, branch_id from message where related_id = ${s.enrolmentId} and message_type = 'renewal_reminder'`,
      );
      return { first, second, m };
    });
    expect(r.first.filed).toBeGreaterThanOrEqual(1);
    expect(r.second.filed).toBe(0);
    expect(r.m).toEqual([{ occasion: "d14", recipient_kind: "student", params: {}, branch_id: B2 }]);
  });

  it.each([
    { name: "with the early price while the window is open", window: 20, opensLater: false },
    { name: "with the early price before the window opens", window: 10, opensLater: true },
    { name: "at the plain price without an early-renewal offer", window: null, opensLater: false },
  ])("the worker sends the next course, the amount and the offer period $name", async ({ window, opensLater }) => {
    const r = await inRollback(async (tx) => {
      const s = await dueRenewal(tx, window);
      await as(tx, system());
      const [msg] = await rows<{ id: string }>(
        tx,
        sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id, occasion)
            values (${A.id}, ${B2}, 'renewal_reminder', 'guardian', ${s.studentId}, ${s.guardianId}, 'enrolment', ${s.enrolmentId}, 'd14') returning id`,
      );
      await as(tx, owner());
      await tx.execute(sql`insert into consent_record (tenant_id, student_id, scope, decision, source, wording_version, recorded_by_user_id)
                           values (${A.id}, ${s.studentId}, 'messages', 'granted', 'staff', 'test-128', ${owner().userId})`);
      const inputs = (await (async () => {
        await as(tx, system());
        const i = await readRenewalOfferInputs(tx, s.enrolmentId);
        await as(tx, owner());
        return i;
      })())!;
      const expected = renewalOffer(inputs, await readRoundingRule(tx))!;
      const ch = createFakeQueueChannel("zalo");
      const texts: string[] = [];
      const spy: QueueChannel = { ...ch, send: async (m) => (texts.push(m.text), ch.send(m)) };
      const outcome = await deliverMessage({ tenantId: A.id, messageId: msg.id }, deps(tx, spy));
      await as(tx, system());
      const [row] = await rows<{ status: string; params: unknown; rendered_text: string | null }>(tx, sql`select status, params, rendered_text from message where id = ${msg.id}`);
      return { outcome, row, texts, expected };
    });
    expect(r.outcome).toBe("sent");
    expect(r.row.params).toEqual({});
    // The renderer may swap the no-break space of formatVnd for a plain one; compare ignoring that.
    const text = r.row.rendered_text!.replace(/\s/g, " ");
    expect(text).toContain(`Khóa học tiếp theo: ${NEXT.name}`);
    expect(text).toContain(formatVnd(r.expected.amountVnd).replace(/\s/g, " "));
    expect(text).toContain("kết thúc ngày");
    if (window === null) {
      expect(r.expected.amountVnd).toBe(r.expected.listPriceVnd);
      expect(text).toContain("theo bảng học phí hiện hành");
    } else {
      expect(r.expected.amountVnd).toBe(r.expected.listPriceVnd - 150000);
      expect(r.expected.opensLater).toBe(opensLater);
      expect(text).toContain(opensLater ? "áp dụng từ" : "áp dụng đến hết ngày");
    }
    // No portal account for this guardian: the link is the plain portal address, never a token.
    expect(r.texts[0]).toContain("https://mau-a.example.test/portal");
  });
});

describe("staff preview of the renewal reminder (#128 AC3)", () => {
  const staff = (role: string, branchIds?: string[]): RequestContext => {
    const u = A.users.find((x) => x.role === role)!;
    return { tenantId: A.id, userId: u.id, role: role as never, branchIds: branchIds ?? (role === "owner" ? A.branches.map((b) => b.id) : u.branchIds) };
  };
  const approval = async (tx: Tx) => {
    await as(tx, owner());
    await tx.execute(sql`insert into message_setting (tenant_id, message_type, sending_mode, enabled, updated_by) values (${A.id}, 'renewal_reminder', 'staff_approval', true, ${owner().userId})
                         on conflict (tenant_id, message_type) do update set sending_mode = 'staff_approval', enabled = true, updated_by = ${owner().userId}`);
  };
  const deps = (tx: Tx) => ({ tx, origin: "https://mau-a.example.test" });
  const renewalOf = async (tx: Tx, enrolmentId: string) => (await rows<{ id: string }>(tx, sql`select id from renewal where enrolment_id = ${enrolmentId}`))[0].id;

  it("renders the text, writes one audit entry and inserts no message; automatic sending refuses", async () => {
    const r = await inRollback(async (tx) => {
      const s = await dueRenewal(tx, 20);
      const renewalId = await renewalOf(tx, s.enrolmentId);
      const count = async () => (await rows<{ n: number }>(tx, sql`select count(*)::int as n from message where student_id = ${s.studentId}`))[0].n;
      const before = await count();
      await as(tx, staff("sales"));
      const automatic = await previewRenewalReminder(deps(tx), staff("sales") as unknown as PermissionContext, { renewalId });
      await approval(tx);
      await as(tx, staff("owner"));
      const owner = await previewRenewalReminder(deps(tx), staff("owner") as unknown as PermissionContext, { renewalId });
      const bad = await previewRenewalReminder(deps(tx), staff("owner") as unknown as PermissionContext, { renewalId: "x" });
      const audit = await rows<{ data: Record<string, unknown> }>(tx, sql`select data from audit_log where action = 'renewal.reminder_previewed' and entity_id = ${renewalId}`);
      return { automatic, owner, bad, audit, inserted: (await count()) - before, s };
    });
    expect(r.automatic).toMatchObject({ ok: false, error: { code: "renewals.preview_not_needed" } });
    expect(r.owner).toMatchObject({ ok: true });
    if (r.owner.ok) {
      expect(r.owner.data.text).toContain(`Khóa học tiếp theo: ${NEXT.name}`);
      expect(r.owner.data.text).toContain("áp dụng đến hết ngày");
      expect(r.owner.data.text).toContain("https://mau-a.example.test/l/");
    }
    expect(r.bad).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    expect(r.audit).toHaveLength(1);
    expect(r.audit[0].data).toMatchObject({ enrolmentId: r.s.enrolmentId, offerCourseId: NEXT.id, approvalMode: true });
    expect(r.inserted).toBe(0);
  });

  it("is refused for the accountant, HR and teachers; sales of another branch find nothing", async () => {
    const r = await inRollback(async (tx) => {
      const s = await dueRenewal(tx, null);
      const renewalId = await renewalOf(tx, s.enrolmentId);
      await approval(tx);
      const out: Record<string, string> = {};
      for (const role of ["accountant", "hr", "teacher"]) {
        await as(tx, staff(role));
        try {
          await previewRenewalReminder(deps(tx), staff(role) as unknown as PermissionContext, { renewalId });
          out[role] = "allowed";
        } catch (e) {
          out[role] = e instanceof ForbiddenError ? "forbidden" : "other";
        }
      }
      const other = A.branches.map((b) => b.id).filter((b) => b !== B2);
      await as(tx, staff("sales", other));
      const elsewhere = await previewRenewalReminder(deps(tx), staff("sales", other) as unknown as PermissionContext, { renewalId });
      return { out, elsewhere };
    });
    expect(r.out).toEqual({ accountant: "forbidden", hr: "forbidden", teacher: "forbidden" });
    expect(r.elsewhere).toMatchObject({ ok: false });
  });
});
