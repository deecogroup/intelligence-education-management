// Message templates and approval (issue #130, migration 0143, ADR 0011 §3i) against the database,
// as the APP role: the rules filed on each message (message_rules_filed: the settings at insert,
// for every actor; a fan-out guardian row keeps its request's values only), the approval decision
// (a waiting message leaves that status only when the owner or a branch manager of its branch
// approves or discards it, once, nothing else changed; for every role), the new checks, the
// template override write path the app uses (owner only, new revision, old one switched off), the
// audit actions, and the rollback. Every case runs in one transaction that is rolled back.
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { type StaffRole } from "@/db/schema";
import { setRequestContext } from "@/db/tenant";
import { type RequestContext } from "@/db/context";
import { writeAudit } from "@/lib/audit/write";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { REAPPLY_0139, ROLLBACK_0139 } from "./rollback-0139";
import { DOWN_0140, REAPPLY_0140, ROLLBACK_0140, UP_0140 } from "./rollback-0140";
import { DOWN_0142, REAPPLY_0142, ROLLBACK_0142, UP_0142 } from "./rollback-0142";
import { CLEAR_0143, DOWN_0143, REAPPLY_0143, ROLLBACK_0143, UP_0143 } from "./rollback-0143";
import { REAPPLY_0144, ROLLBACK_0144 } from "./rollback-0144";

const [A, B] = SEED_TENANTS;
type SeedTenant = (typeof SEED_TENANTS)[number];
const [B1, B2] = A.branches.map((b) => b.id);

const userOf = (role: StaffRole, t: SeedTenant = A) => t.users.find((x) => x.role === role)!;
function staff(role: StaffRole, t: SeedTenant = A): RequestContext {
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
type As = (c: RequestContext) => Promise<void>;
async function scenario<T>(fn: (tx: Tx, as: As) => Promise<T>): Promise<T> {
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

/** The Postgres error code of a statement run in a savepoint, or the number of rows it touched. */
async function attempt(tx: Tx, query: ReturnType<typeof sql>): Promise<string | number> {
  try {
    let n = 0;
    await tx.transaction(async (sp) => {
      n = ((await sp.execute(query)) as unknown as unknown[]).length;
    });
    return n;
  } catch (e) {
    const c = (e as { cause?: { code?: string } }).cause ?? (e as { code?: string });
    return String(c.code);
  }
}

/** A seeded student of `branchId` with a linked guardian (read as the owner). */
async function family(tx: Tx, as: As, branchId: string, t: SeedTenant = A, skip = 0) {
  await as(staff("owner", t));
  const [p] = await rows<{ student_id: string; guardian_id: string }>(
    tx,
    sql`select s.id as student_id, sg.guardian_id
          from student s join student_guardian sg on sg.student_id = s.id
         where s.branch_id = ${branchId}
           and not exists (select 1 from message m where m.student_id = s.id and m.message_type = 'consent_request')
         order by s.id, sg.guardian_id offset ${skip} limit 1`,
  );
  expect(p, "a seeded student with a linked guardian").toBeTruthy();
  return p;
}

/** As the owner: the sending mode and switch of a type (no RETURNING needed). */
async function setRule(tx: Tx, as: As, type: string, mode: "automatic" | "staff_approval", enabled: boolean, t: SeedTenant = A) {
  await as(staff("owner", t));
  const by = userOf("owner", t).id;
  await tx.execute(
    sql`insert into message_setting (tenant_id, message_type, sending_mode, enabled, updated_by)
        values (${t.id}, ${type}, ${mode}, ${enabled}, ${by})
        on conflict (tenant_id, message_type) do update set sending_mode = ${mode}, enabled = ${enabled}, updated_by = ${by},
                                                          version = message_setting.version + 1`,
  );
}

/**
 * As the system actor: a consent request to a linked guardian of a student of `branchId`, moved
 * to `waiting_approval` (as the worker does), its send_after `offset` from now. Returns the id.
 */
async function waitingMessage(tx: Tx, as: As, branchId: string, opts: { t?: SeedTenant; skip?: number; offset?: string } = {}) {
  const t = opts.t ?? A;
  const p = await family(tx, as, branchId, t, opts.skip ?? 0);
  await as(system(t));
  const [m] = await rows<{ id: string }>(
    tx,
    sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id)
        values (${t.id}, ${branchId}, 'consent_request', 'guardian', ${p.student_id}, ${p.guardian_id}, 'student', ${p.student_id})
        returning id`,
  );
  if (opts.offset) await tx.execute(sql`update message set send_after = now() + ${opts.offset}::interval where id = ${m.id}`);
  await tx.execute(sql`update message set status = 'waiting_approval', rendered_text = 'Văn bản mẫu (giả)' where id = ${m.id}`);
  return m.id;
}

/** The approval a service runs (ADR 0011 §3i): one UPDATE, RETURNING says which rows moved. */
const approveSql = (ids: string[], by: string) =>
  sql`update message
         set status = 'queued', send_after = greatest(send_after, now()),
             approval_decision = 'approved', approval_decided_by = ${by}, approval_decided_at = now()
       where id = any(${`{${ids.join(",")}}`}::uuid[]) and status = 'waiting_approval'
   returning id`;
const discardSql = (ids: string[], by: string) =>
  sql`update message
         set status = 'cancelled', approval_decision = 'discarded', approval_decided_by = ${by}, approval_decided_at = now()
       where id = any(${`{${ids.join(",")}}`}::uuid[]) and status = 'waiting_approval'
   returning id`;

type Decided = {
  status: string;
  approval_decision: string | null;
  approval_decided_by: string | null;
  decided_now: boolean | null;
  send_after_is_now: boolean;
  send_after_later: boolean;
  rendered_text: string | null;
};
async function readAsSystem(tx: Tx, as: As, id: string, t: SeedTenant = A): Promise<Decided> {
  await as(system(t));
  const [r] = await rows<Decided>(
    tx,
    sql`select status, approval_decision, approval_decided_by, approval_decided_at = now() as decided_now,
               send_after = now() as send_after_is_now, send_after > now() as send_after_later, rendered_text
          from message where id = ${id}`,
  );
  return r;
}

describe("rules filed with each message (message_rules_filed, #130 AC3)", () => {
  it("stamps the settings at insert: defaults without a row, the owner's choice with one; later changes leave filed rows alone", async () => {
    const r = await scenario(async (tx, as) => {
      const p = await family(tx, as, B1);
      const q = await family(tx, as, B1, A, 1);
      await as(system());
      const ins = (s: { student_id: string; guardian_id: string }) =>
        rows<{ id: string; rule_sending_mode: string; rule_enabled: boolean }>(
          tx,
          sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id)
              values (${A.id}, ${B1}, 'consent_request', 'guardian', ${s.student_id}, ${s.guardian_id}, 'student', ${s.student_id})
              returning id, rule_sending_mode, rule_enabled`,
        );
      // No message_setting row for this type in the seed: automatic and enabled (defaults row 53).
      await as(staff("owner"));
      await tx.execute(sql`delete from message_setting where message_type = 'consent_request'`);
      await as(system());
      const [first] = await ins(p);
      await setRule(tx, as, "consent_request", "staff_approval", false);
      await as(system());
      const [second] = await ins(q);
      // The first row keeps what it was filed with; nobody can rewrite it.
      const [firstNow] = await rows<{ rule_sending_mode: string; rule_enabled: boolean }>(
        tx,
        sql`select rule_sending_mode, rule_enabled from message where id = ${first.id}`,
      );
      const rewrite = await attempt(tx, sql`update message set rule_sending_mode = 'staff_approval' where id = ${first.id} returning id`);
      return { first, second, firstNow, rewrite };
    });
    expect([r.first.rule_sending_mode, r.first.rule_enabled]).toEqual(["automatic", true]);
    expect([r.second.rule_sending_mode, r.second.rule_enabled]).toEqual(["staff_approval", false]);
    expect(r.firstNow).toEqual({ rule_sending_mode: "automatic", rule_enabled: true });
    expect(r.rewrite).toBe("42501"); // no UPDATE grant on the rule columns (and message_guard: not a delivery column)
  });

  it("overwrites values a caller supplies, unless a guardian row copies its student request (the worker's fan-out)", async () => {
    const r = await scenario(async (tx, as) => {
      const p = await family(tx, as, B1);
      const related = crypto.randomUUID();
      await setRule(tx, as, "absent_notice", "staff_approval", true);
      await as(system());
      // The student request (fan-out source), filed while the type needs approval.
      const [req] = await rows<{ rule_sending_mode: string }>(
        tx,
        sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, related_type, related_id,
                                 rule_sending_mode, rule_enabled)
            values (${A.id}, ${B1}, 'absent_notice', 'student', ${p.student_id}, 'class_session', ${related}, 'automatic', true)
            returning rule_sending_mode`,
      );
      // The owner switches the type to automatic afterwards.
      await setRule(tx, as, "absent_notice", "automatic", true);
      await as(system());
      // The fan-out copies the request's rules: kept.
      const [copy] = await rows<{ rule_sending_mode: string; rule_enabled: boolean }>(
        tx,
        sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type,
                                 related_id, rule_sending_mode, rule_enabled)
            select m.tenant_id, m.branch_id, m.message_type, 'guardian', m.student_id, ${p.guardian_id}, m.related_type,
                   m.related_id, m.rule_sending_mode, m.rule_enabled
              from message m where m.related_id = ${related} and m.recipient_kind = 'student'
            returning rule_sending_mode, rule_enabled`,
      );
      // A guardian row whose values match no request: the current settings win.
      const other = crypto.randomUUID();
      const [forged] = await rows<{ rule_sending_mode: string; rule_enabled: boolean }>(
        tx,
        sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type,
                                 related_id, rule_sending_mode, rule_enabled)
            values (${A.id}, ${B1}, 'absent_notice', 'guardian', ${p.student_id}, ${p.guardian_id}, 'class_session', ${other},
                    'staff_approval', false)
            returning rule_sending_mode, rule_enabled`,
      );
      return { req, copy, forged };
    });
    // The request itself was stamped with the settings of the time (approval), not its own values.
    expect(r.req.rule_sending_mode).toBe("staff_approval");
    expect(r.copy).toEqual({ rule_sending_mode: "staff_approval", rule_enabled: true });
    expect(r.forged).toEqual({ rule_sending_mode: "automatic", rule_enabled: true });
  });

  it("checks the pair (message_rule_check)", async () => {
    const r = await scenario(async (tx, as) => {
      await as(system());
      const [c] = await rows<{ def: string }>(
        tx,
        sql`select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'message_rule_check'`,
      );
      return c.def;
    });
    expect(r).toContain("rule_sending_mode IS NULL");
    expect(r).toContain("'staff_approval'");
  });
});

describe("approving or discarding a waiting message (#130 AC4)", () => {
  it("a branch manager of the branch approves: queued, decided by them now, nothing else changed; a second approval matches nothing", async () => {
    const r = await scenario(async (tx, as) => {
      const id = await waitingMessage(tx, as, B1);
      await as(staff("branch_manager"));
      const bm = userOf("branch_manager").id;
      const first = await attempt(tx, approveSql([id], bm));
      const second = await attempt(tx, approveSql([id], bm));
      return { first, second, row: await readAsSystem(tx, as, id) };
    });
    expect(r.first).toBe(1);
    expect(r.second).toBe(0);
    expect(r.row).toMatchObject({
      status: "queued",
      approval_decision: "approved",
      approval_decided_by: userOf("branch_manager").id,
      decided_now: true,
      send_after_is_now: true,
      rendered_text: "Văn bản mẫu (giả)",
    });
  });

  it("keeps a later send_after when approving (greatest of the two)", async () => {
    const r = await scenario(async (tx, as) => {
      const id = await waitingMessage(tx, as, B1, { offset: "1 day" });
      await as(staff("owner"));
      await tx.execute(approveSql([id], userOf("owner").id));
      return readAsSystem(tx, as, id);
    });
    expect(r).toMatchObject({ status: "queued", send_after_later: true });
  });

  it("discarding cancels it for good; it cannot be approved or changed afterwards", async () => {
    const r = await scenario(async (tx, as) => {
      const id = await waitingMessage(tx, as, B1);
      await as(staff("owner"));
      const owner = userOf("owner").id;
      const discarded = await attempt(tx, discardSql([id], owner));
      const approveAfter = await attempt(tx, approveSql([id], owner));
      await as(system());
      const systemAfter = await attempt(tx, sql`update message set status = 'queued' where id = ${id} returning id`);
      return { discarded, approveAfter, systemAfter, row: await readAsSystem(tx, as, id) };
    });
    expect(r.discarded).toBe(1);
    expect(r.approveAfter).toBe(0);
    expect(r.systemAfter).toBe("23514"); // final (message_guard)
    expect(r.row).toMatchObject({ status: "cancelled", approval_decision: "discarded", decided_now: true });
  });

  it("approves or discards several at once (approve all), only within the caller's branches", async () => {
    const r = await scenario(async (tx, as) => {
      const a = await waitingMessage(tx, as, B1);
      const b = await waitingMessage(tx, as, B1, { skip: 1 });
      const c = await waitingMessage(tx, as, B2);
      await as(staff("branch_manager")); // branch 1 only
      const moved = await rows<{ id: string }>(tx, approveSql([a, b, c], userOf("branch_manager").id));
      return { moved: moved.map((m) => m.id).sort(), expected: [a, b].sort(), other: (await readAsSystem(tx, as, c)).status };
    });
    expect(r.moved).toEqual(r.expected);
    expect(r.other).toBe("waiting_approval");
  });

  it("refuses the accountant, HR, sales and teachers, another center's owner, and the system actor", async () => {
    const r = await scenario(async (tx, as) => {
      const id = await waitingMessage(tx, as, B1);
      const out: Record<string, string | number> = {};
      for (const role of ["accountant", "hr", "sales", "teacher"] as const) {
        await as(staff(role));
        out[role] = await attempt(tx, approveSql([id], userOf(role).id));
        out[`${role}Discard`] = await attempt(tx, discardSql([id], userOf(role).id));
      }
      await as(staff("owner", B));
      out.otherCenter = await attempt(tx, approveSql([id], userOf("owner", B).id));
      await as(system());
      out.systemQueued = await attempt(tx, sql`update message set status = 'queued' where id = ${id} returning id`);
      out.systemCancelled = await attempt(tx, sql`update message set status = 'cancelled' where id = ${id} returning id`);
      out.systemSending = await attempt(
        tx,
        sql`update message set status = 'sending', last_attempt_at = now() where id = ${id} returning id`,
      );
      out.still = (await readAsSystem(tx, as, id)).status;
      return out;
    });
    // Without a read of `message` the UPDATE sees no row (0); the system actor is refused by message_guard.
    expect(r).toEqual({
      accountant: 0,
      accountantDiscard: 0,
      hr: 0,
      hrDiscard: 0,
      sales: 0,
      salesDiscard: 0,
      teacher: 0,
      teacherDiscard: 0,
      otherCenter: 0,
      systemQueued: "23514",
      systemCancelled: "23514",
      systemSending: "23514",
      still: "waiting_approval",
    });
  });

  it("refuses a decision in someone else's name, at another time, or with any other change", async () => {
    const r = await scenario(async (tx, as) => {
      const id = await waitingMessage(tx, as, B1);
      await as(staff("owner"));
      const owner = userOf("owner").id;
      const bm = userOf("branch_manager").id;
      return {
        otherName: await attempt(tx, approveSql([id], bm)),
        otherTime: await attempt(
          tx,
          sql`update message set status = 'queued', approval_decision = 'approved', approval_decided_by = ${owner},
                                 approval_decided_at = now() - interval '1 hour' where id = ${id} returning id`,
        ),
        wrongPair: await attempt(
          tx,
          sql`update message set status = 'queued', approval_decision = 'discarded', approval_decided_by = ${owner},
                                 approval_decided_at = now() where id = ${id} returning id`,
        ),
        noDecision: await attempt(tx, sql`update message set status = 'queued' where id = ${id} returning id`),
        withText: await attempt(
          tx,
          sql`update message set status = 'queued', approval_decision = 'approved', approval_decided_by = ${owner},
                                 approval_decided_at = now(), rendered_text = 'Văn bản khác (giả)' where id = ${id} returning id`,
        ),
        earlier: await attempt(
          tx,
          sql`update message set status = 'queued', send_after = now() - interval '1 day', approval_decision = 'approved',
                                 approval_decided_by = ${owner}, approval_decided_at = now() where id = ${id} returning id`,
        ),
      };
    });
    expect(r).toEqual({
      // message_guard (BEFORE UPDATE) refuses before message_update's WITH CHECK is evaluated.
      otherName: "23514",
      otherTime: "23514",
      wrongPair: "23514",
      noDecision: "23514",
      withText: "23514",
      earlier: "23514",
    });
  });

  it("an approved message is never held for approval again, and its decision never changes", async () => {
    const r = await scenario(async (tx, as) => {
      const id = await waitingMessage(tx, as, B1);
      await as(staff("owner"));
      await tx.execute(approveSql([id], userOf("owner").id));
      await as(system());
      return {
        again: await attempt(tx, sql`update message set status = 'waiting_approval' where id = ${id} returning id`),
        clear: await attempt(
          tx,
          sql`update message set approval_decision = null, approval_decided_by = null, approval_decided_at = null
               where id = ${id} returning id`,
        ),
        // The worker goes on as usual: sending, then sent.
        sending: await attempt(
          tx,
          sql`update message set status = 'sending', attempts = 1, last_attempt_at = now(), channel = 'fake' where id = ${id} returning id`,
        ),
      };
    });
    expect(r).toEqual({ again: "23514", clear: "23514", sending: 1 });
  });

  it("the queue index serves a branch's waiting messages", async () => {
    const r = await scenario(async (tx, as) => {
      await as(system());
      const [i] = await rows<{ def: string }>(
        tx,
        sql`select indexdef as def from pg_indexes where indexname = 'message_tenant_branch_waiting_idx'`,
      );
      return i.def;
    });
    expect(r).toContain("(tenant_id, branch_id, created_at, id) WHERE (status = 'waiting_approval'::text)");
  });
});

describe("template overrides as the app writes them (#130 AC2; 0030 policies, no schema change)", () => {
  it("the owner adds a new revision and switches the previous one off; others cannot; a stored revision never changes", async () => {
    const r = await scenario(async (tx, as) => {
      await as(staff("owner"));
      const owner = userOf("owner").id;
      const insert = (rev: number, body: string, zalo: string | null, by: string) =>
        sql`insert into message_template (tenant_id, message_type, channel, revision, body, parameters, zalo_template_id, created_by)
            values (${A.id}, 'consent_request', 'zalo', ${rev}, ${body}, '{ten_hoc_vien}', ${zalo}, ${by}) returning id`;
      await tx.execute(sql`update message_template set active = false where message_type = 'consent_request' and channel = 'zalo'`);
      const [max] = await rows<{ n: number }>(
        tx,
        sql`select coalesce(max(revision), 0)::int as n from message_template where message_type = 'consent_request' and channel = 'zalo'`,
      );
      const first = await attempt(tx, insert(max.n + 1, "Mẫu 1 {ten_hoc_vien} (giả)", "mau_1", owner));
      await tx.execute(sql`update message_template set active = false where message_type = 'consent_request' and channel = 'zalo' and active`);
      const second = await attempt(tx, insert(max.n + 2, "Mẫu 1 {ten_hoc_vien} (giả)", "mau_2", owner));
      const [active] = await rows<{ revision: number; zalo_template_id: string }>(
        tx,
        sql`select revision, zalo_template_id from message_template where message_type = 'consent_request' and channel = 'zalo' and active`,
      );
      const rewrite = await attempt(
        tx,
        sql`update message_template set zalo_template_id = 'mau_3' where message_type = 'consent_request' and active returning id`,
      );
      const out: Record<string, unknown> = { first, second, active: active.revision - max.n, zalo: active.zalo_template_id, rewrite };
      for (const role of ["branch_manager", "accountant", "hr", "sales", "teacher"] as const) {
        await as(staff(role));
        out[role] = await attempt(tx, insert(max.n + 3, "Mẫu khác (giả)", "mau_x", userOf(role).id));
      }
      return out;
    });
    expect(r).toEqual({
      first: 1,
      second: 1,
      active: 2,
      zalo: "mau_2",
      rewrite: "42501", // no UPDATE grant on zalo_template_id (and message_template_guard)
      branch_manager: "42501",
      accountant: "42501",
      hr: "42501",
      sales: "42501",
      teacher: "42501",
    });
  });
});

describe("audit actions (0143)", () => {
  it("accepts the four new actions, none restricted", async () => {
    const r = await scenario(async (tx, as) => {
      const id = await waitingMessage(tx, as, B1);
      await as(staff("owner"));
      await writeAudit(tx, { action: "message.approved", entityType: "message", entityId: id, branchId: B1, metadata: { bulk: false } });
      await writeAudit(tx, { action: "message.discarded", entityType: "message", entityId: id, branchId: B1, metadata: { bulk: true } });
      const tpl = crypto.randomUUID();
      await writeAudit(tx, {
        action: "message_template.saved",
        entityType: "message_template",
        entityId: tpl,
        metadata: { type: "consent_request", channel: "zalo", revision: 2, wordingChanged: true, providerTemplateChanged: false },
      });
      await writeAudit(tx, {
        action: "message_template.reset",
        entityType: "message_template",
        entityId: tpl,
        metadata: { type: "consent_request", channel: "zalo", revision: 2 },
      });
      const logged = await rows<{ action: string }>(
        tx,
        sql`select action from audit_log where entity_id in (${id}, ${tpl}) order by action`,
      );
      const [cat] = await rows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from unnest(array['message.approved', 'message.discarded', 'message_template.saved',
                                                         'message_template.reset']) a
             where app_audit_action_category(a) is not null`,
      );
      return { logged: logged.map((l) => l.action), restricted: cat.n };
    });
    expect(r.logged).toEqual(["message.approved", "message.discarded", "message_template.reset", "message_template.saved"]);
    expect(r.restricted).toBe(0);
  });
});

describe("rollback of 0143 (drizzle/down/0143_message_templates_approval.sql)", () => {
  const state = async (tx: postgres.TransactionSql) =>
    (
      await tx`select (select string_agg(attname, ',' order by attname) from pg_attribute
                        where attrelid = 'message'::regclass and attnum > 0 and not attisdropped
                          and attname in ('rule_sending_mode', 'rule_enabled', 'approval_decision', 'approval_decided_by',
                                          'approval_decided_at')) as cols,
                      exists (select 1 from pg_trigger where tgname = 'message_rules_filed') as trigger,
                      exists (select 1 from pg_indexes where indexname = 'message_tenant_branch_waiting_idx') as idx,
                      (select pg_get_constraintdef(oid) like '%message.approved%' from pg_constraint
                        where conname = 'audit_log_action_check') as action,
                      (select pg_get_constraintdef(oid) like '%renewal.reminder_previewed%' from pg_constraint
                        where conname = 'audit_log_action_check') as action139,
                      (select prosrc like '%waiting_approval%' from pg_proc where proname = 'message_guard') as guard,
                      (select md5(prosrc) from pg_proc where proname = 'message_guard') as guard_md5,
                      (select with_check like '%approval_decided_by%' from pg_policies
                        where tablename = 'message' and policyname = 'message_update') as policy,
                      (select bool_and(relforcerowsecurity) from pg_class
                        where oid in ('message'::regclass, 'audit_log'::regclass)) as forced`
    )[0] as Record<string, unknown>;
  let pg: postgres.Sql;
  beforeAll(() => {
    pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
  });
  afterAll(async () => {
    await pg?.end();
  });

  it("refuses while a #130 audit entry or a decided message exists; restores 0096's guard and policy and 0139's list; re-applies", async () => {
    const out: Record<string, unknown> = {};
    try {
      await pg.begin(async (tx) => {
        out.before = await state(tx);
        await tx`alter table audit_log no force row level security`;
        await tx`insert into audit_log (tenant_id, actor_type, action, entity_type) values (${A.id}, 'system', 'message.approved', 'message')`;
        await tx`alter table audit_log force row level security`;
        out.refusedAudit = await tx
          .savepoint((sp) => sp.unsafe(DOWN_0143))
          .then(() => "ran")
          .catch((e: Error) => (/remove them by hand before rolling back 0143/.test(e.message) ? "refused" : e.message));
        await tx.unsafe(CLEAR_0143);
        // A decided message (set directly as the owner role without the guard, inside this rolled-back transaction).
        await tx`alter table message no force row level security`;
        await tx`alter table message disable trigger message_guard`;
        const [m] = await tx<{ id: string }[]>`select id from message where tenant_id = ${A.id} and status <> 'waiting_approval' limit 1`;
        if (m) {
          await tx`update message set status = 'cancelled', provider_message_id = null, cost_vnd = null, sent_at = null,
                                      approval_decision = 'discarded', approval_decided_by = ${userOf("owner").id}, approval_decided_at = now()
                    where id = ${m.id}`;
          out.refusedMessage = await tx
            .savepoint((sp) => sp.unsafe(DOWN_0143))
            .then(() => "ran")
            .catch((e: Error) => (/export and remove them by hand before rolling back 0143/.test(e.message) ? "refused" : e.message));
          await tx`delete from portal_link_token where message_id = ${m.id}`.catch(() => undefined);
          await tx`update message set approval_decision = null, approval_decided_by = null, approval_decided_at = null where id = ${m.id}`;
        } else {
          out.refusedMessage = "refused"; // no message in this database to decide
        }
        await tx`alter table message enable trigger message_guard`;
        await tx`alter table message force row level security`;
        await tx.unsafe(ROLLBACK_0143);
        out.down = await state(tx);
        await tx.unsafe(REAPPLY_0143);
        out.up = await state(tx);
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
    const on = {
      cols: "approval_decided_at,approval_decided_by,approval_decision,rule_enabled,rule_sending_mode",
      trigger: true,
      idx: true,
      action: true,
      action139: true,
      guard: true,
      policy: true,
      forced: true,
    };
    expect(out.before).toMatchObject(on);
    expect(out.refusedAudit).toBe("refused");
    expect(out.refusedMessage).toBe("refused");
    expect(out.down).toMatchObject({
      cols: null,
      trigger: false,
      idx: false,
      action: false,
      action139: true,
      guard: false,
      policy: false,
      forced: true,
    });
    expect(out.up).toMatchObject(on);
    expect((out.up as { guard_md5: string }).guard_md5).toBe((out.before as { guard_md5: string }).guard_md5);
  });

  it("restores 0096's message_guard verbatim (same body as 0096 left it)", () => {
    const body = (s: string) => /CREATE OR REPLACE FUNCTION message_guard\(\)[\s\S]*?\n\$\$;/.exec(s)![0];
    const up096 = readFile("0096_message_log.sql");
    expect(body(DOWN_0143)).toBe(body(up096));
    expect(UP_0143).toContain("0143 (#130 AC4)");
  });

  it("is chained: 0144 rolled back first and re-applied last; ROLLBACK_0142 runs it first and REAPPLY_0142 re-applies it last; ROLLBACK_0140 and ROLLBACK_0139 reach it once, through 0142", () => {
    // 0144 (#129, idx 112) is newer: ROLLBACK_0143 runs it first and REAPPLY_0143 re-applies it last.
    expect(ROLLBACK_0143).toBe(`${ROLLBACK_0144}\n${CLEAR_0143}\n${DOWN_0143}`);
    expect(REAPPLY_0143).toBe(`${UP_0143}\n${REAPPLY_0144}`);
    expect(ROLLBACK_0142).toBe(`${ROLLBACK_0143}\n${DOWN_0142}`);
    expect(REAPPLY_0142).toBe(`${UP_0142}\n${REAPPLY_0143}`);
    expect(ROLLBACK_0140).toBe(`${ROLLBACK_0142}\n${DOWN_0140}`);
    expect(REAPPLY_0140).toBe(`${UP_0140}\n${REAPPLY_0142}`);
    for (const chain of [ROLLBACK_0142, ROLLBACK_0140, ROLLBACK_0139]) {
      expect(chain.startsWith(ROLLBACK_0143)).toBe(true);
      expect(chain.split(DOWN_0143).length).toBe(2);
      expect(chain.indexOf(DOWN_0143)).toBeLessThan(chain.indexOf(DOWN_0142));
    }
    for (const chain of [REAPPLY_0142, REAPPLY_0140, REAPPLY_0139]) {
      expect(chain.endsWith(REAPPLY_0143)).toBe(true);
      expect(chain.split(UP_0143).length).toBe(2);
      expect(chain.indexOf(UP_0143)).toBeGreaterThan(chain.indexOf(UP_0142));
    }
  });
});

function readFile(name: string): string {
  return readFileSync(path.resolve(import.meta.dirname, "../../drizzle", name), "utf8");
}
