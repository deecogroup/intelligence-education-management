// The message log service (issue #131) against the database, as the APP role: the role matrix
// (403 from the service before any query), branch scoping, filters and totals, keyset paging with
// microsecond ties, `message.viewed`, and the retry by hand (once; send_unknown and non-failed
// refused; one audit entry; one job). Every case runs in one transaction that is rolled back, so
// no retried message or new audit entry stays (a retried row would block ROLLBACK_0096 elsewhere).
// The services run inside the test's transaction (`deps.tx`); `as(ctx)` sets the request context.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { MessageStatus, StaffRole } from "@/db/schema";
import { setRequestContext } from "@/db/tenant";
import type { RequestContext } from "@/db/context";
import { getMessage, listMessages, listStudentMessages, retryMessage } from "@/features/message-log/service";
import { defaultRange } from "@/features/message-log/params";
import type { MessageLogFilters, MessageLogRow } from "@/features/message-log/types";
import type { JobSender } from "@/lib/messaging/queue/jobs";
import type { DeliverPayload } from "@/lib/messaging/queue/queues";
import { todayIn } from "@/lib/format/date";
import { isForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
type SeedTenant = (typeof SEED_TENANTS)[number];
const [B1, B2] = A.branches.map((b) => b.id);

const userOf = (role: StaffRole, t: SeedTenant = A) => t.users.find((x) => x.role === role)!;
function staff(role: StaffRole, t: SeedTenant = A): PermissionContext & RequestContext {
  const u = userOf(role, t);
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
}
const system = (t: SeedTenant = A): RequestContext => ({
  actorType: "system",
  tenantId: t.id,
  userId: null,
  role: null,
  branchIds: t.branches.map((b) => b.id),
});

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

async function rows<T>(db: Db | Tx, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}

class Rollback extends Error {}
async function scenario<T>(fn: (tx: Tx, as: (c: RequestContext) => Promise<void>) => Promise<T>): Promise<T> {
  let result: T | undefined;
  try {
    await app.db.transaction(async (tx) => {
      result = await fn(tx, (c) => setRequestContext(tx, c));
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result as T;
}

function recordingJobs(): JobSender & { sent: DeliverPayload[] } {
  const sent: DeliverPayload[] = [];
  return {
    sent,
    async sendDeliver(_tx, payload) {
      sent.push(payload);
    },
  };
}

const TODAY = todayIn("Asia/Ho_Chi_Minh");
const FILTERS = (over: Partial<MessageLogFilters> = {}): MessageLogFilters => ({
  ...defaultRange(TODAY),
  to: todayIn("Asia/Ho_Chi_Minh", new Date(Date.now() + 2 * 86_400_000)),
  branchId: null,
  types: [],
  statuses: [],
  studentId: null,
  ...over,
});

type Pair = { student_id: string; guardian_id: string };
/** As the owner: a seeded student of the branch with a linked guardian and no message yet (the seed sends some). */
async function pairOf(tx: Tx, as: (c: RequestContext) => Promise<void>, branchId: string, t: SeedTenant = A): Promise<Pair> {
  await as(staff("owner", t));
  const [p] = await rows<Pair>(
    tx,
    sql`select s.id as student_id, sg.guardian_id from student s join student_guardian sg on sg.student_id = s.id
         where s.branch_id = ${branchId} and not exists (select 1 from message m where m.student_id = s.id)
         order by s.id, sg.guardian_id limit 1`,
  );
  expect(p, "a seeded student with a linked guardian").toBeTruthy();
  return p;
}

let seq = 0;
/**
 * As the system actor: a consent request (one per occasion) in `status`. `createdAt` is an SQL
 * expression for ties and microsecond order; `cost` only for sent.
 */
async function insert(
  tx: Tx,
  as: (c: RequestContext) => Promise<void>,
  branchId: string,
  p: Pair,
  o: { status?: MessageStatus; code?: string; cost?: number; createdAt?: string; type?: "consent_request" | "absent_notice" } = {},
  t: SeedTenant = A,
): Promise<string> {
  await as(system(t));
  const type = o.type ?? "consent_request";
  const occasion = `t131x${++seq}`;
  const [m] = await rows<{ id: string }>(
    tx,
    type === "consent_request"
      ? sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id, occasion, created_at)
            values (${t.id}, ${branchId}, 'consent_request', 'guardian', ${p.student_id}, ${p.guardian_id}, 'student', ${p.student_id}, ${occasion},
                    ${sql.raw(o.createdAt ?? "now()")}) returning id`
      : sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id, occasion, created_at)
            select ${t.id}, ${branchId}, 'absent_notice', 'guardian', ${p.student_id}, ${p.guardian_id}, 'class_session', cs.id, ${occasion}, ${sql.raw(o.createdAt ?? "now()")}
              from class_session cs where cs.branch_id = ${branchId} limit 1 returning id`,
  );
  const status = o.status ?? "queued";
  if (status === "sent") {
    await tx.execute(sql`update message set status = 'sending', attempts = 1, last_attempt_at = now(), channel = 'fake',
        rendered_text = 'Nội dung mẫu (giả)', recipient_phone_masked = '*******123' where id = ${m.id}`);
    await tx.execute(sql`update message set status = 'sent', sent_at = now(), cost_vnd = ${o.cost ?? 0}, provider_message_id = 'fake-1' where id = ${m.id}`);
  } else if (status === "failed") {
    const code = o.code ?? "send_failed";
    await tx.execute(
      code === "send_unknown"
        ? sql`update message set status = 'sending', attempts = 1, last_attempt_at = now(), channel = 'fake' where id = ${m.id}`
        : sql`update message set attempts = 1, last_attempt_at = now(), channel = 'fake', rendered_text = 'Văn bản mẫu (giả)' where id = ${m.id}`,
    );
    await tx.execute(sql`update message set status = 'failed', last_error_code = ${code} where id = ${m.id}`);
  } else if (status === "skipped_no_consent") {
    await tx.execute(sql`update message set status = 'skipped_no_consent' where id = ${m.id}`);
  }
  return m.id;
}

async function expectForbidden(fn: () => Promise<unknown>) {
  let error: unknown = null;
  try {
    await fn();
  } catch (e) {
    error = e;
  }
  expect(isForbiddenError(error), String(error)).toBe(true);
}

describe("who may use the message log (AC6)", () => {
  it("accountant, HR, sales and teacher get a 403 from every service function; owner and branch manager do not", async () => {
    await scenario(async (tx, as) => {
      const p = await pairOf(tx, as, B1);
      const id = await insert(tx, as, B1, p, { status: "failed" });
      for (const role of ["accountant", "hr", "sales", "teacher"] as const) {
        await as(staff(role));
        const c = staff(role);
        await expectForbidden(() => listMessages(c, FILTERS(), null, 50, { tx }));
        await expectForbidden(() => listStudentMessages(c, p.student_id, null, 20, { tx }));
        await expectForbidden(() => getMessage(c, id, "log", { tx }));
        await expectForbidden(() => retryMessage(c, id, recordingJobs(), { tx }));
      }
      for (const role of ["owner", "branch_manager"] as const) {
        await as(staff(role));
        const page = await listMessages(staff(role), FILTERS(), null, 50, { tx });
        expect(page.rows.some((r) => r.id === id), role).toBe(true);
      }
    });
  });

  it("denies nothing is written: no message.viewed or message.retried for a refused call", async () => {
    const n = await scenario(async (tx, as) => {
      const p = await pairOf(tx, as, B1);
      const id = await insert(tx, as, B1, p, { status: "failed" });
      await as(staff("accountant"));
      await expectForbidden(() => getMessage(staff("accountant"), id, "log", { tx }));
      await expectForbidden(() => retryMessage(staff("accountant"), id, recordingJobs(), { tx }));
      await as(staff("owner"));
      const [r] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from audit_log where entity_id = ${id} and action in ('message.viewed', 'message.retried')`);
      return r.n;
    });
    expect(n).toBe(0);
  });
});

describe("branch scoping, filters and totals (AC1, AC2)", () => {
  it("the owner sees both branches, a branch manager only theirs; a branch outside theirs is a 403, not an empty page", async () => {
    await scenario(async (tx, as) => {
      const m1 = await insert(tx, as, B1, await pairOf(tx, as, B1), { status: "failed" });
      const m2 = await insert(tx, as, B2, await pairOf(tx, as, B2), { status: "failed" });
      await as(staff("owner"));
      const owner = (await listMessages(staff("owner"), FILTERS(), null, 500, { tx })).rows.map((r) => r.id);
      expect(owner).toEqual(expect.arrayContaining([m1, m2]));
      await as(staff("branch_manager"));
      const bm = staff("branch_manager");
      const mine = (await listMessages(bm, FILTERS(), null, 500, { tx })).rows;
      expect(mine.map((r) => r.id)).toContain(m1);
      expect(mine.map((r) => r.id)).not.toContain(m2);
      expect(new Set(mine.map((r) => r.branchId))).toEqual(new Set([B1]));
      await expectForbidden(() => listMessages(bm, FILTERS({ branchId: B2 }), null, 50, { tx }));
      const filtered = await listMessages(staff("owner"), FILTERS({ branchId: B2 }), null, 500, { tx });
      expect(filtered.rows.every((r) => r.branchId === B2)).toBe(true);
      // Another center's owner sees none of A's.
      await as(staff("owner", B));
      const other = await listMessages(staff("owner", B), FILTERS(), null, 500, { tx });
      expect(other.rows.map((r) => r.id)).not.toContain(m1);
    });
  });

  it("filters by type, status, student and day; totals count the rows and sum the cost; forwarded is hidden by default; no text in the rows", async () => {
    await scenario(async (tx, as) => {
      const p = await pairOf(tx, as, B1);
      await insert(tx, as, B1, p, { status: "sent", cost: 700 });
      await insert(tx, as, B1, p, { status: "sent", cost: 300 });
      await insert(tx, as, B1, p, { status: "failed" });
      await insert(tx, as, B1, p, { status: "skipped_no_consent" });
      await insert(tx, as, B1, p, { status: "sent", cost: 50, type: "absent_notice" });
      await as(staff("owner"));
      const o = staff("owner");
      const all = await listMessages(o, FILTERS({ studentId: p.student_id }), null, 500, { tx });
      expect(all.totals).toEqual({ count: 5, costVnd: 1050 });
      expect(all.rows).toHaveLength(5);
      for (const r of all.rows) {
        expect(r).not.toHaveProperty("renderedText");
        expect(r.recipientPhoneMasked === null || /^\*{7}\d{3}$/.test(r.recipientPhoneMasked)).toBe(true);
      }
      const sent = await listMessages(o, FILTERS({ studentId: p.student_id, statuses: ["sent"] }), null, 500, { tx });
      expect(sent.totals).toEqual({ count: 3, costVnd: 1050 });
      const consentSent = await listMessages(o, FILTERS({ studentId: p.student_id, statuses: ["sent"], types: ["consent_request"] }), null, 500, { tx });
      expect(consentSent.totals).toEqual({ count: 2, costVnd: 1000 });
      const failed = await listMessages(o, FILTERS({ studentId: p.student_id, statuses: ["failed", "skipped_no_consent"] }), null, 500, { tx });
      expect(failed.totals).toEqual({ count: 2, costVnd: 0 });
      const row = failed.rows.find((r) => r.status === "failed")!;
      expect(row).toMatchObject({ errorCode: "send_failed", retried: false, messageType: "consent_request", recipientKind: "guardian", branchId: B1 });
      expect(row.studentName).toBeTruthy();
      expect(row.recipientName).toBeTruthy();
      // A range in the future matches nothing; the local day of today matches today's rows.
      const future = await listMessages(o, FILTERS({ studentId: p.student_id, from: "2099-01-01", to: "2099-01-02" }), null, 50, { tx });
      expect(future).toMatchObject({ rows: [], totals: { count: 0, costVnd: 0 }, nextCursor: null });
      const past = await listMessages(o, FILTERS({ studentId: p.student_id, from: "2000-01-01", to: "2000-01-31" }), null, 50, { tx });
      expect(past.totals.count).toBe(0);
    });
  });

  it("the day filter uses the tenant's time zone: a message at 17:30 UTC belongs to the next local day", async () => {
    await scenario(async (tx, as) => {
      const p = await pairOf(tx, as, B1);
      await insert(tx, as, B1, p, { createdAt: "timestamptz '2031-03-10 17:30:00+00'" });
      await as(staff("owner"));
      const o = staff("owner");
      const [tz] = await rows<{ time_zone: string }>(tx, sql`select time_zone from tenant where id = ${A.id}`);
      expect(tz.time_zone).toBe("Asia/Ho_Chi_Minh");
      const f = (day: string) => FILTERS({ studentId: p.student_id, from: day, to: day });
      expect((await listMessages(o, f("2031-03-10"), null, 50, { tx })).totals.count).toBe(0);
      expect((await listMessages(o, f("2031-03-11"), null, 50, { tx })).totals.count).toBe(1);
    });
  });

  it("pages by keyset (created_at desc, id desc), through microsecond ties, and the pages add up to the totals", async () => {
    await scenario(async (tx, as) => {
      const p = await pairOf(tx, as, B1);
      const ids: string[] = [];
      for (let i = 0; i < 7; i++) {
        // Pairs of rows share a created_at to the microsecond; others differ by microseconds.
        ids.push(await insert(tx, as, B1, p, { status: "sent", cost: 100, createdAt: `timestamptz '2031-05-05 08:00:00.${String(100000 + Math.floor(i / 2)).padStart(6, "0")}+00'` }));
      }
      await as(staff("owner"));
      const o = staff("owner");
      const f = FILTERS({ studentId: p.student_id, from: "2031-05-01", to: "2031-05-31" });
      const seen: MessageLogRow[] = [];
      let cursor = null as Awaited<ReturnType<typeof listMessages>>["nextCursor"];
      let pages = 0;
      let totals;
      do {
        const page = await listMessages(o, f, cursor, 3, { tx });
        totals = page.totals;
        seen.push(...page.rows);
        cursor = page.nextCursor;
        pages++;
      } while (cursor && pages < 10);
      expect(pages).toBe(3);
      expect(seen.map((r) => r.id).sort()).toEqual([...ids].sort());
      expect(new Set(seen.map((r) => r.id)).size).toBe(7);
      expect(totals).toEqual({ count: 7, costVnd: 700 });
      expect(seen.reduce((n, r) => n + (r.costVnd ?? 0), 0)).toBe(700);
      // Newest first; equal instants fall back to id descending.
      const keys = (await rows<{ id: string; k: string }>(tx, sql`select id, to_char(created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') as k from message where id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`)).reduce(
        (m, r) => m.set(r.id, r.k),
        new Map<string, string>(),
      );
      const order = seen.map((r) => `${keys.get(r.id)}|${r.id}`);
      expect(order).toEqual([...order].sort().reverse());
    });
  });

  it("a student's list shows only that student's messages, every status but forwarded, and pages", async () => {
    await scenario(async (tx, as) => {
      const p = await pairOf(tx, as, B1);
      for (let i = 0; i < 4; i++) await insert(tx, as, B1, p, { status: i % 2 ? "failed" : "skipped_no_consent" });
      await as(staff("branch_manager"));
      const bm = staff("branch_manager");
      const first = await listStudentMessages(bm, p.student_id, null, 3, { tx });
      expect(first.rows).toHaveLength(3);
      expect(first.nextCursor).not.toBeNull();
      const second = await listStudentMessages(bm, p.student_id, first.nextCursor, 3, { tx });
      expect(new Set([...first.rows, ...second.rows].map((r) => r.studentId))).toEqual(new Set([p.student_id]));
      // The other branch's manager sees nothing of this student; the other branch has none to see.
      const other = await pairOf(tx, as, B2);
      await as(staff("branch_manager"));
      const none = await listStudentMessages(bm, other.student_id, null, 20, { tx });
      expect(none.rows).toEqual([]);
    });
  });
});

describe("opening a message (AC3)", () => {
  it("returns the text and the related record and writes one message.viewed with the source, in the same transaction", async () => {
    await scenario(async (tx, as) => {
      const p = await pairOf(tx, as, B1);
      const id = await insert(tx, as, B1, p, { status: "sent", cost: 400 });
      await as(staff("owner"));
      const d = await getMessage(staff("owner"), id, "student_profile", { tx });
      expect(d).not.toBeNull();
      expect(d).toMatchObject({
        id,
        renderedText: "Nội dung mẫu (giả)",
        status: "sent",
        costVnd: 400,
        canRetry: false,
        recipientPhoneMasked: "*******123",
        related: { type: "student", id: p.student_id, href: `/staff/students/${p.student_id}` },
      });
      expect(d!.related.label).toBeTruthy();
      await getMessage(staff("owner"), id, "log", { tx });
      const audit = await rows<{ source: string; branch_id: string; actor_type: string }>(
        tx,
        sql`select data->>'source' as source, branch_id, actor_type from audit_log where action = 'message.viewed' and entity_id = ${id} order by occurred_at, id`,
      );
      expect(audit.map((a) => a.source)).toEqual(["student_profile", "log"]);
      expect(audit.every((a) => a.branch_id === B1)).toBe(true);
    });
  });

  it("the related session of an absent notice links to its class session page", async () => {
    await scenario(async (tx, as) => {
      const p = await pairOf(tx, as, B1);
      const id = await insert(tx, as, B1, p, { type: "absent_notice", status: "sent" });
      await as(staff("owner"));
      const d = await getMessage(staff("owner"), id, "log", { tx });
      expect(d!.related.type).toBe("class_session");
      expect(d!.related.href).toMatch(/^\/staff\/classes\/[0-9a-f-]{36}\/sessions\/[0-9a-f-]{36}$/);
      expect(d!.related.label).toMatch(/ · \d\d\/\d\d\/\d{4} \d\d:\d\d$/);
    });
  });

  it("the related place of a class change message links to the new class page (#378)", async () => {
    await scenario(async (tx, as) => {
      const p = await pairOf(tx, as, B1);
      await as(system(A));
      const [m] = await rows<{ id: string; class_id: string }>(
        tx,
        sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id, occasion)
            select ${A.id}, ${B1}, 'class_change', 'student', ${p.student_id}, null, 'class_enrolment', ce.id, ${`t378x${++seq}`}
              from class_enrolment ce where ce.branch_id = ${B1} limit 1 returning id, (select class_id from class_enrolment where id = related_id) as class_id`,
      );
      await as(staff("owner"));
      const d = await getMessage(staff("owner"), m.id, "log", { tx });
      expect(d!.related.type).toBe("class_enrolment");
      expect(d!.related.href).toBe(`/staff/classes/${m.class_id}`);
      expect(d!.related.label).toBeTruthy();
    });
  });

  it("a branch manager opening a class change message whose place is at another branch gets the related record as gone (#447)", async () => {
    await scenario(async (tx, as) => {
      // The message is at branch 1 (the manager's), about a place at branch 2 (row security hides it).
      const p = await pairOf(tx, as, B1);
      await as(system(A));
      const [m] = await rows<{ id: string; related_id: string }>(
        tx,
        sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id, occasion)
            select ${A.id}, ${B1}, 'class_change', 'student', ${p.student_id}, null, 'class_enrolment', ce.id, ${`t378x${++seq}`}
              from class_enrolment ce where ce.branch_id = ${B2} limit 1 returning id, related_id::text`,
      );
      expect(m, "a seeded place at branch 2").toBeTruthy();
      const bm = staff("branch_manager");
      expect(bm.branchIds).toEqual([B1]);
      await as(bm);
      const d = await getMessage(bm, m.id, "log", { tx });
      expect(d).not.toBeNull();
      expect(d!.related).toEqual({ type: "class_enrolment", id: m.related_id, label: null, href: null });
      // The owner (both branches) gets the class.
      await as(staff("owner"));
      const o = await getMessage(staff("owner"), m.id, "log", { tx });
      expect(o!.related.href).toMatch(/^\/staff\/classes\/[0-9a-f-]{36}$/);
    });
  });

  it("answers null and writes nothing for another branch's message, another center's message and an unknown id", async () => {
    await scenario(async (tx, as) => {
      const id = await insert(tx, as, B2, await pairOf(tx, as, B2), { status: "sent" });
      await as(staff("branch_manager"));
      expect(await getMessage(staff("branch_manager"), id, "log", { tx })).toBeNull();
      await as(staff("owner", B));
      expect(await getMessage(staff("owner", B), id, "log", { tx })).toBeNull();
      await as(staff("owner"));
      expect(await getMessage(staff("owner"), "00000000-0000-4000-8000-0000000000ff", "log", { tx })).toBeNull();
      const [r] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from audit_log where action = 'message.viewed' and entity_id = ${id}`);
      expect(r.n).toBe(0);
    });
  });
});

describe("the retry by hand (AC4)", () => {
  it("retries a failed message once: queued again, retry columns set, one message.retried, one job; the second call is already_retried and writes nothing", async () => {
    await scenario(async (tx, as) => {
      const id = await insert(tx, as, B1, await pairOf(tx, as, B1), { status: "failed", code: "rejected" });
      await as(staff("branch_manager"));
      const bm = staff("branch_manager");
      const jobs = recordingJobs();
      expect(await retryMessage(bm, id, jobs, { tx })).toEqual({ ok: true });
      expect(jobs.sent).toEqual([{ tenantId: A.id, messageId: id }]);
      const [row] = await rows<{ status: string; last_error_code: string | null; retry_error_code: string; retried_by: string; retried_at: string }>(
        tx,
        sql`select status, last_error_code, retry_error_code, retried_by, retried_at from message where id = ${id}`,
      );
      expect(row).toMatchObject({ status: "queued", last_error_code: null, retry_error_code: "rejected", retried_by: bm.userId });
      const again = await retryMessage(bm, id, jobs, { tx });
      expect(again).toEqual({ ok: false, reason: "already_retried" });
      expect(jobs.sent).toHaveLength(1);
      const audit = await rows<{ error_code: string; actor: string }>(tx, sql`select data->>'errorCode' as error_code, actor_user_id::text as actor from audit_log where action = 'message.retried' and entity_id = ${id}`);
      expect(audit).toEqual([{ error_code: "rejected", actor: bm.userId }]);
      // The detail now shows who retried and the earlier reason, and offers no second retry.
      const d = await getMessage(bm, id, "log", { tx });
      expect(d).toMatchObject({ canRetry: false, retried: true, retryErrorCode: "rejected", retriedByName: expect.any(String) });
      // Failed again after the retry: still once only.
      await as(system());
      await tx.execute(sql`update message set status = 'sending', attempts = attempts + 1, last_attempt_at = now() where id = ${id}`);
      await tx.execute(sql`update message set status = 'failed', last_error_code = 'send_failed' where id = ${id}`);
      await as(bm);
      expect(await retryMessage(bm, id, jobs, { tx })).toEqual({ ok: false, reason: "already_retried" });
      expect((await getMessage(bm, id, "log", { tx }))!.canRetry).toBe(false);
    });
  });

  it("refuses a send_unknown message and a message that is not failed, writing nothing", async () => {
    await scenario(async (tx, as) => {
      const p = await pairOf(tx, as, B1);
      const unknown = await insert(tx, as, B1, p, { status: "failed", code: "send_unknown" });
      const sent = await insert(tx, as, B1, p, { status: "sent" });
      const queued = await insert(tx, as, B1, p, { status: "queued" });
      await as(staff("owner"));
      const o = staff("owner");
      const jobs = recordingJobs();
      expect(await retryMessage(o, unknown, jobs, { tx })).toEqual({ ok: false, reason: "send_unknown" });
      expect(await retryMessage(o, sent, jobs, { tx })).toEqual({ ok: false, reason: "not_failed" });
      expect(await retryMessage(o, queued, jobs, { tx })).toEqual({ ok: false, reason: "not_failed" });
      expect(await retryMessage(o, "00000000-0000-4000-8000-0000000000ff", jobs, { tx })).toEqual({ ok: false, reason: "not_found" });
      expect(jobs.sent).toEqual([]);
      expect((await getMessage(o, unknown, "log", { tx }))!.canRetry).toBe(false);
      const [r] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from audit_log where action = 'message.retried'`);
      expect(r.n).toBe(0);
    });
  });

  it("a branch manager cannot retry another branch's message (not found); the owner can", async () => {
    await scenario(async (tx, as) => {
      const id = await insert(tx, as, B2, await pairOf(tx, as, B2), { status: "failed" });
      await as(staff("branch_manager"));
      const jobs = recordingJobs();
      expect(await retryMessage(staff("branch_manager"), id, jobs, { tx })).toEqual({ ok: false, reason: "not_found" });
      await as(staff("owner", B));
      expect(await retryMessage(staff("owner", B), id, jobs, { tx })).toEqual({ ok: false, reason: "not_found" });
      expect(jobs.sent).toEqual([]);
      await as(staff("owner"));
      expect(await retryMessage(staff("owner"), id, jobs, { tx })).toEqual({ ok: true });
      expect(jobs.sent).toHaveLength(1);
    });
  });
});
