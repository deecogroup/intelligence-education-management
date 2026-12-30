// The service of the staff review queue (issue #134, ADR 0030 §8) as the APP role: the list, one item, recording
// with its one confirmation, dismissing, who is refused, and two people recording at once. The database function and
// its policies are tested in absence-review.test.ts. Every case but the last is rolled back. Made-up data only.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { STAFF_ROLES, type StaffRole } from "@/db/schema";
import { setRequestContext } from "@/db/tenant";
import { dismissReviewItem, getReviewItem, listReviewItems, recordFromReview, reviewSessions } from "@/features/absence-review/service";
import { createFakeQueueChannel } from "@/lib/messaging/queue/channels";
import { deliverMessage } from "@/lib/messaging/queue/deliver";
import { can, type PermissionContext } from "@/lib/permissions/map";
import { A, B, addDays, family, rows, staff, system, type Family, type SeedTenant } from "./absence-family";

let app: { db: Db; close: () => Promise<void> };
let owner: { db: Db; close: () => Promise<void> };
let committed: Family | undefined;
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
  owner = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
});
afterAll(async () => {
  if (committed) await owner.db.transaction((tx) => cleanUp(tx, committed!));
  await app?.close();
  await owner?.close();
});

class Rollback extends Error {}
async function scenario(fn: (tx: Tx) => Promise<void>): Promise<void> {
  await app.db
    .transaction(async (tx) => {
      await fn(tx);
      throw new Rollback();
    })
    .catch((e: unknown) => {
      if (!(e instanceof Rollback)) throw e;
    });
}

type Who = PermissionContext & Parameters<typeof setRequestContext>[1];
const who = (role: StaffRole, branchIds?: string[], t: SeedTenant = A) => ({ ...staff(role, t), ...(branchIds && { branchIds }) }) as unknown as Who;
async function as(tx: Tx, ctx: Who): Promise<Who> {
  await setRequestContext(tx, ctx);
  return ctx;
}
const jobs = { sendDeliver: async () => {}, sendInboundProcess: async () => {} } as never;

async function conversation(tx: Tx, f: Family, over: { student?: string | null; extracted?: unknown; reason?: string } = {}, t: SeedTenant = A) {
  await setRequestContext(tx, system(t));
  const [r] = await rows<{ id: string; version: number }>(
    tx,
    sql`insert into absence_conversation (tenant_id, guardian_id, channel, state, student_id, extracted, review_reason)
        values (${t.id}, ${f.guardian}, 'zalo', 'needs_review', ${over.student ?? null}, ${JSON.stringify(over.extracted ?? {})}::jsonb,
                ${over.reason ?? "follow_ups_used"}) returning id, version`,
  );
  return r;
}
async function message(tx: Tx, f: Family, conv: string | null = null, body = "Tin nhắn mẫu", t: SeedTenant = A, ago = 0): Promise<string> {
  await setRequestContext(tx, system(t));
  const [r] = await rows<{ id: string }>(
    tx,
    sql`insert into inbound_message (tenant_id, channel, external_id, sender_zalo_user_id, matched_guardian_id, body, received_at, status, absence_conversation_id)
        values (${t.id}, 'zalo', ${`test134s-${randomUUID()}`}, 'fake-zalo-134', ${f.guardian}, ${body},
                now() - ${`${ago} seconds`}::interval, 'needs_review', ${conv}) returning id`,
  );
  return r.id;
}
const refOf = (id: string) => ({ kind: "conversation" as const, id });
const messagesOf = (f: Family) => ({ kind: "messages" as const, guardianId: f.guardian });
const mine = (f: Family, list: Awaited<ReturnType<typeof listReviewItems>>, conversations: string[] = []) =>
  list.rows.filter((r) => (r.ref.kind === "messages" ? r.ref.guardianId === f.guardian : conversations.includes(r.ref.id)));
/** A second enrolled child of the parent at the seed's other branch. */
async function childElsewhere(tx: Tx, f: Family): Promise<{ id: string; branch: string }> {
  await setRequestContext(tx, staff("owner"));
  const branch = A.branches.map((b) => b.id).find((b) => b !== f.branch)!;
  const [{ id }] = await rows<{ id: string }>(
    tx,
    sql`insert into student (tenant_id, branch_id, student_code, status, full_name)
        values (${A.id}, ${branch}, ${`AC-${randomUUID().slice(0, 8)}`}, 'enrolled', 'Nguyễn Văn Khác (Mẫu)') returning id`,
  );
  await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship) values (${A.id}, ${id}, ${f.guardian}, 'mother')`);
  return { id, branch };
}
const input = (f: Family, c: { id: string; version: number } | null, messageIds: string[] = []) => ({
  ref: c ? refOf(c.id) : messagesOf(f),
  version: c?.version ?? null,
  messageIds,
  studentId: f.an,
  fromDate: addDays(f.today, 1),
  toDate: "",
  reason: "sick",
  note: "",
});
const confirmations = async (tx: Tx, f: Family) => {
  await setRequestContext(tx, system());
  return rows<{ status: string }>(tx, sql`select status from message where guardian_id = ${f.guardian} and message_type = 'absence_confirmation'`);
};

describe("the list", () => {
  it.each([A, B])("shows both kinds, a reply beside its conversation and not as its own item ($subdomain)", (t) =>
    scenario(async (tx) => {
      const f = await family(tx, t);
      const c = await conversation(tx, f, { student: f.an }, t);
      await message(tx, f, c.id, "Mai con nghỉ", t, 60);
      await message(tx, f, null, "Cảm ơn cô", t);
      const list = await listReviewItems(await as(tx, who("owner", undefined, t)), null, { tx });
      const found = mine(f, list, [c.id]);
      expect(found).toEqual([expect.objectContaining({ ref: refOf(c.id), messageCount: 2, reviewReason: "follow_ups_used" })]);
      expect(found[0].latest.content).toEqual({ kind: "text", text: "Cảm ơn cô" });
      expect(found[0].studentName).toBe("Nguyễn Văn An (Mẫu)");
      expect(await getReviewItem(who("owner", undefined, t), messagesOf(f), { tx })).toBeNull();
    }));

  it("shows a parent's ordinary messages as one item, and writes the two views in the audit log", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      await message(tx, f, null, "Cho hỏi lịch học", A, 60);
      await message(tx, f, null, "Cảm ơn");
      const ctx = await as(tx, who("sales", [f.branch]));
      expect(mine(f, await listReviewItems(ctx, null, { tx }))).toEqual([expect.objectContaining({ ref: messagesOf(f), messageCount: 2, studentName: null, reviewReason: null })]);
      const item = await getReviewItem(ctx, messagesOf(f), { tx });
      expect(item).toMatchObject({ version: null, messages: [], hasMore: false, missing: ["student", "dates", "reason"] });
      expect(item!.replies.map((m) => m.content)).toEqual([
        { kind: "text", text: "Cho hỏi lịch học" },
        { kind: "text", text: "Cảm ơn" },
      ]);
      expect(JSON.stringify(item)).not.toContain("fake-zalo");
      await setRequestContext(tx, staff("owner"));
      const actions = await rows<{ action: string }>(tx, sql`select action from audit_log where actor_user_id = ${ctx.userId} and action like 'absence_review.%' order by action`);
      expect(actions.map((a) => a.action)).toEqual(["absence_review.list_viewed", "absence_review.viewed"]);
    }));

  it("gives a branch manager who does not see the child the parent's reply as an item of its own", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      const c = await conversation(tx, f, { student: f.an });
      await message(tx, f, c.id);
      await message(tx, f, null, "Cảm ơn");
      const other = await childElsewhere(tx, f);
      const ctx = await as(tx, who("branch_manager", [other.branch]));
      expect(mine(f, await listReviewItems(ctx, null, { tx }), [c.id]).map((r) => r.ref)).toEqual([messagesOf(f)]);
      expect(await getReviewItem(ctx, refOf(c.id), { tx })).toBeNull();
      expect((await getReviewItem(ctx, messagesOf(f), { tx }))!.children.map((x) => x.studentId)).toEqual([other.id]);
    }));

  it("reads a malformed draft as nothing", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      const c = await conversation(tx, f, { extracted: { fromDate: "tomorrow", reason: 7 } });
      const ctx = await as(tx, who("owner"));
      const item = await getReviewItem(ctx, refOf(c.id), { tx });
      expect(item).toMatchObject({ extracted: { studentId: null, fromDate: null, toDate: null, reason: null }, missing: ["student", "dates", "reason"] });
    }));
});

describe("who is refused", () => {
  it.each(STAFF_ROLES)("%s", (role) =>
    scenario(async (tx) => {
      const f = await family(tx);
      await message(tx, f);
      const ctx = await as(tx, who(role));
      const calls = [
        () => listReviewItems(ctx, null, { tx }),
        () => getReviewItem(ctx, messagesOf(f), { tx }),
        () => recordFromReview({ tx, jobs }, ctx, input(f, null, [randomUUID()])),
        () => dismissReviewItem({ tx, jobs }, ctx, { ref: messagesOf(f), version: null, messageIds: [randomUUID()] }),
      ];
      if (["owner", "branch_manager", "sales"].includes(role)) {
        expect(can(ctx, "read", "absence_reviews")).toBe(true);
        await expect(calls[0]()).resolves.toBeDefined();
      } else {
        for (const call of calls) await expect(call()).rejects.toMatchObject({ name: "ForbiddenError" });
      }
    }));
});

describe("another branch and another center", () => {
  const outsiders = [
    ["sales of another branch", "sales", A],
    ["a branch manager of another branch", "branch_manager", A],
    ["the owner of another center", "owner", B],
  ] as const;

  it.each(outsiders)("%s cannot open, record or dismiss by id", (_name, role, t) =>
    scenario(async (tx) => {
      const f = await family(tx);
      const c = await conversation(tx, f, { student: f.an });
      const own = await message(tx, f, c.id);
      const g = await family(tx);
      const reply = await message(tx, g);
      const branches = t === A ? [A.branches.map((b) => b.id).find((b) => b !== f.branch)!] : undefined;
      const ctx = await as(tx, who(role, branches, t));
      const refused = { ok: false, error: { code: expect.stringMatching(/^(not_found|conflict\.stale)$/) } };
      for (const [ref, family_, conv, ids] of [
        [refOf(c.id), f, c, []],
        [messagesOf(g), g, null, [reply]],
      ] as const) {
        expect(await getReviewItem(ctx, ref, { tx })).toBeNull();
        expect(await recordFromReview({ tx, jobs }, ctx, input(family_, conv, [...ids]))).toMatchObject(refused);
        expect(await dismissReviewItem({ tx }, ctx, { ref, version: conv?.version ?? null, messageIds: [...ids], note: "x" })).toMatchObject(refused);
      }
      await setRequestContext(tx, system());
      expect(await rows(tx, sql`select state from absence_conversation where id = ${c.id}`)).toEqual([{ state: "needs_review" }]);
      expect(await rows(tx, sql`select status from inbound_message where id in (${own}, ${reply})`)).toEqual([{ status: "needs_review" }, { status: "needs_review" }]);
      await setRequestContext(tx, staff("owner"));
      expect(await rows(tx, sql`select 1 from absence_report where student_id in (${f.an}, ${g.an})`)).toEqual([]);
    }));
});

describe("the classes on the form", () => {
  it("leaves out paused days and shows a class far ahead, as recording does", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      await setRequestContext(tx, staff("owner"));
      const [far] = await rows<{ id: string }>(
        tx,
        sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, status)
            select ${A.id}, ${f.branch}, ${f.classId}, 4, x.at, x.at + interval '90 minutes', 'scheduled'
              from (select now() + interval '200 days' as at) x returning id`,
      );
      await tx.execute(sql`insert into pause (tenant_id, branch_id, enrolment_id, starts_on, ends_on, reason)
                           select tenant_id, branch_id, enrolment_id, ${addDays(f.today, 3)}::date, ${addDays(f.today, 3)}::date, 'Gia đình đi xa (mẫu)'
                             from class_enrolment where id = ${f.roster}`);
      const ctx = await as(tx, who("sales", [f.branch]));
      const ids = (await reviewSessions(tx, ctx, [f.an])).sessions.map((s) => s.sessionId);
      expect(ids).toEqual([f.sToday, f.s1, far.id]);
    }));
});

describe("recording", () => {
  it("records once, files one confirmation and audits with the conversation", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      const c = await conversation(tx, f, { student: f.an });
      await message(tx, f, c.id);
      await setRequestContext(tx, staff("owner"));
      await tx.execute(sql`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source, wording_version, recorded_by_user_id)
                           values (${A.id}, ${f.an}, ${f.guardian}, 'messages', 'granted', 'staff', 'test', ${staff("owner").userId})`);
      const ctx = await as(tx, who("sales", [f.branch]));
      const children = (await getReviewItem(ctx, refOf(c.id), { tx }))!.children;
      expect(Object.fromEntries(children.map((x) => [x.studentId, x.messagesConsent]))).toEqual({ [f.an]: true, [f.left]: false });
      const r = await recordFromReview({ tx, jobs }, ctx, { ...input(f, c), note: "sốt nhẹ" });
      expect(r).toMatchObject({ ok: true, data: { alreadyRecorded: false, lessonCount: 1, markedCount: 0, confirmation: "filed" } });
      // The second click: the conversation is closed.
      expect(await recordFromReview({ tx, jobs }, ctx, input(f, c))).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
      expect(await confirmations(tx, f)).toEqual([{ status: "queued" }]);
      await setRequestContext(tx, staff("owner"));
      expect(await rows(tx, sql`select reason from absence_report where student_id = ${f.an}`)).toEqual([{ reason: "Ốm: sốt nhẹ" }]);
      expect(await rows(tx, sql`select data->>'conversationId' as c, data->>'source' as s from audit_log where action = 'absence.recorded' and data->>'studentId' = ${f.an}`)).toEqual([{ c: c.id, s: "zalo" }]);
    }));

  it("says when the confirmation was filed before, or the center switched it off", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      const first = await message(tx, f);
      const ctx = await as(tx, who("owner"));
      expect(await recordFromReview({ tx, jobs }, ctx, input(f, null, [first]))).toMatchObject({ ok: true, data: { confirmation: "filed" } });
      const again = await message(tx, f);
      await setRequestContext(tx, ctx);
      expect(await recordFromReview({ tx, jobs }, ctx, input(f, null, [again]))).toMatchObject({ ok: true, data: { alreadyRecorded: true, confirmation: "already_filed" } });
      await tx.execute(sql`insert into message_setting (tenant_id, message_type, enabled, updated_by)
                           values (${A.id}, 'absence_confirmation', false, ${ctx.userId})
                           on conflict (tenant_id, message_type) do update set enabled = false, updated_by = excluded.updated_by`);
      const later = await message(tx, f);
      await setRequestContext(tx, ctx);
      const off = { ...input(f, null, [later]), fromDate: addDays(f.today, 3) };
      expect(await recordFromReview({ tx, jobs }, ctx, off)).toMatchObject({ ok: true, data: { alreadyRecorded: false, confirmation: "off" } });
    }));

  it("without consent for messages the confirmation is skipped", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      const reply = await message(tx, f);
      const ctx = await as(tx, who("owner"));
      const filed: string[] = [];
      const queue = { sendDeliver: async (_tx: unknown, p: { messageId: string }) => void filed.push(p.messageId) } as never;
      expect(await recordFromReview({ tx, jobs: queue }, ctx, input(f, null, [reply]))).toMatchObject({ ok: true });
      expect(filed).toHaveLength(1);
      const channels = [createFakeQueueChannel("zalo"), createFakeQueueChannel("sms")];
      await setRequestContext(tx, system());
      await deliverMessage({ tenantId: A.id, messageId: filed[0] }, { channels, jobs: queue, db: tx as unknown as Db, rootDomain: () => "localhost" });
      expect(await confirmations(tx, f)).toEqual([{ status: "skipped_no_consent" }]);
    }));

  it("answers field errors for dates the database refuses, and writes nothing", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      const reply = await message(tx, f);
      const ctx = await as(tx, who("owner"));
      const base = input(f, null, [reply]);
      const refused = async (over: object) => {
        const r = await recordFromReview({ tx, jobs }, ctx, { ...base, ...over });
        return r.ok ? null : r.error.fields;
      };
      expect(await refused({ fromDate: addDays(f.today, -32), toDate: addDays(f.today, -32) })).toEqual({ fromDate: "absences.too_old" });
      expect(await refused({ fromDate: addDays(f.today, 2), toDate: addDays(f.today, 2) })).toEqual({ fromDate: "absences.no_sessions" });
      expect(await refused({ toDate: f.today })).toEqual({ toDate: "absences.invalid_range" });
      expect(await refused({ reason: "other" })).toEqual({ note: "validation.required" });
      expect(await confirmations(tx, f)).toEqual([]);
    }));
});

describe("dismissing", () => {
  it("closes a conversation and its later replies with a note, and audits it", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      const c = await conversation(tx, f);
      const own = await message(tx, f, c.id);
      const reply = await message(tx, f);
      const ctx = await as(tx, who("branch_manager", [f.branch]));
      const base = { ref: refOf(c.id), version: c.version, messageIds: [reply] };
      expect(await dismissReviewItem({ tx }, ctx, base)).toMatchObject({ ok: false, error: { fields: { note: "validation.required" } } });
      expect(await dismissReviewItem({ tx }, ctx, { ...base, note: "Đã gọi điện" })).toEqual({ ok: true, data: { done: true } });
      expect(await rows(tx, sql`select state, review_note from absence_conversation where id = ${c.id}`)).toEqual([{ state: "cancelled", review_note: "Đã gọi điện" }]);
      expect(await rows(tx, sql`select status from inbound_message where id in (${own}, ${reply})`)).toEqual([{ status: "dismissed" }, { status: "dismissed" }]);
      expect(mine(f, await listReviewItems(ctx, null, { tx }), [c.id])).toEqual([]);
    }));

  it("keeps nothing when one message was handled meanwhile", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      const c = await conversation(tx, f);
      const reply = await message(tx, f);
      const ctx = await as(tx, who("owner"));
      const r = await dismissReviewItem({ tx }, ctx, { ref: refOf(c.id), version: c.version, messageIds: [reply, randomUUID()], note: "x" });
      expect(r).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
      expect(await rows(tx, sql`select state from absence_conversation where id = ${c.id}`)).toEqual([{ state: "needs_review" }]);
      expect(await rows(tx, sql`select status from inbound_message where id = ${reply}`)).toEqual([{ status: "needs_review" }]);
    }));

  it("closes ordinary messages without a note", () =>
    scenario(async (tx) => {
      const f = await family(tx);
      const first = await message(tx, f);
      const newer = await message(tx, f);
      const ctx = await as(tx, who("sales", [f.branch]));
      expect(await dismissReviewItem({ tx }, ctx, { ref: messagesOf(f), version: null, messageIds: [first] })).toMatchObject({ ok: true });
      expect((await getReviewItem(ctx, messagesOf(f), { tx }))!.replies.map((m) => m.id)).toEqual([newer]);
    }));
});

const TABLES = ["audit_log", "message", "inbound_message", "absence_conversation", "absence_report", "class_session", "class_enrolment", "enrolment", "student_guardian", "class", "student", "guardian"];

async function cleanUp(tx: Tx, x: Family): Promise<void> {
  await setRequestContext(tx, staff("owner"));
  for (const t of TABLES) await tx.execute(sql.raw(`alter table ${t} no force row level security`));
  const students = sql`(${x.an}, ${x.left}, ${x.stranger})`;
  const parents = sql`(${x.guardian}, ${x.other})`;
  await tx.execute(sql`delete from message where student_id in ${students}`);
  await tx.execute(sql`delete from inbound_message where matched_guardian_id in ${parents}`);
  await tx.execute(sql`delete from absence_conversation where guardian_id in ${parents}`);
  await tx.execute(sql`delete from audit_log where action = 'absence.recorded' and data->>'studentId' = ${x.an}`);
  await tx.execute(sql`delete from absence_report where student_id in ${students}`);
  await tx.execute(sql`delete from class_enrolment where class_id = ${x.classId}`);
  await tx.execute(sql`delete from enrolment where student_id in ${students}`);
  await tx.execute(sql`delete from class_session where class_id = ${x.classId}`);
  await tx.execute(sql`delete from class where id = ${x.classId}`);
  await tx.execute(sql`delete from student_guardian where student_id in ${students}`);
  await tx.execute(sql`delete from student where id in ${students}`);
  await tx.execute(sql`delete from guardian where id in ${parents}`);
  for (const t of TABLES) await tx.execute(sql.raw(`alter table ${t} force row level security`));
}

describe("two people at once", () => {
  it("record the absence once: one succeeds, the other is told it is stale, one confirmation", async () => {
    const made = await app.db.transaction(async (tx) => {
      const f = await family(tx);
      committed = f;
      const c = await conversation(tx, f, { student: f.an });
      await message(tx, f, c.id);
      return { f, c };
    });
    const once = (role: StaffRole) =>
      app.db.transaction(async (tx) => {
        const ctx = await as(tx, who(role, [made.f.branch]));
        return recordFromReview({ tx, jobs }, ctx, input(made.f, made.c));
      });
    const results = await Promise.all([once("sales"), once("branch_manager")]);
    expect(results.map((r) => (r.ok ? "recorded" : r.error.code)).sort()).toEqual(["conflict.stale", "recorded"]);
    await app.db.transaction(async (tx) => {
      expect(await confirmations(tx, made.f)).toHaveLength(1);
      await setRequestContext(tx, staff("owner"));
      expect(await rows(tx, sql`select 1 from absence_report where student_id = ${made.f.an}`)).toHaveLength(1);
    });
  });
});
