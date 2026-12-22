// Manual discount follow-ups (issues #487, #488, #489; drizzle/0158_discount_request_followups.sql;
// defaults rows 65, 364 and 402): the accountant never proposes, whatever the stored role list says;
// someone other than the owner does not decide their own request unless discounts.allow_self_approval;
// a waiting request is closed by the database when its enrolment ends, with a notice to the proposer
// and the ids for the audit entry; and the rollback with its chain.
// Rolled-back transactions on the seeded database as the APP role (the rollback ones as the owner
// role); enrolments are made inside them (generated, obviously fake).
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { DOWN_0158, REAPPLY_0158, ROLLBACK_0158, UP_0158 } from "./rollback-0158";
import { REAPPLY_0157, ROLLBACK_0157 } from "./rollback-0157";
import { REAPPLY_0160, ROLLBACK_0160 } from "./rollback-0160";

const [A] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);
const staff = (role: StaffRole): RequestContext => {
  const u = A.users.find((x) => x.role === role)!;
  return { tenantId: A.id, userId: u.id, role, branchIds: role === "owner" ? A.branches.map((b) => b.id) : u.branchIds };
};
const userId = (role: StaffRole) => staff(role).userId!;
const COURSE = A.records.courses.find((c) => c.billingUnit === "sessions" && c.branchIds.length === 2)!;
const FEE = COURSE.feeVnd;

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
type PgFailure = { code?: string; constraint?: string; message: string };
async function fails(tx: Tx, q: ReturnType<typeof sql>): Promise<PgFailure> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
  } catch (e) {
    const err = e as { message: string; code?: string; constraint_name?: string; cause?: { message: string; code?: string; constraint_name?: string } };
    const c = err.cause ?? err;
    return { code: c.code, constraint: c.constraint_name, message: c.message };
  }
  throw new Error("expected the statement to fail");
}
const setting = (tx: Tx, key: string, value: unknown) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                 on conflict (tenant_id, key) do update set value = excluded.value`);

/** A new active enrolment at B1 with its revision-1 price, as the current caller. */
async function enrol(tx: Tx): Promise<string> {
  const sid = randomUUID();
  await tx.execute(sql`insert into student (id, tenant_id, branch_id, student_code, status, full_name, date_of_birth)
    values (${sid}, ${A.id}, ${B1}, ${"FU-" + sid.slice(0, 8)}, 'enrolled', 'Học viên mẫu (FAKE)', (current_date - interval '9 years')::date)`);
  const [e] = await rows<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, status)
        values (${A.id}, ${B1}, ${sid}, ${COURSE.id}, '2027-03-01', 24, 'active') returning id`,
  );
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                       values (${A.id}, ${B1}, ${e.id}, 1, ${FEE}, ${FEE})`);
  return e.id;
}
const propose = (enrolmentId: string, amount = 100_000) =>
  sql`insert into discount_request (tenant_id, branch_id, enrolment_id, requested_amount_vnd, reason)
      values (${A.id}, ${B1}, ${enrolmentId}, ${amount}, 'Gia đình mẫu khó khăn (FAKE)') returning id`;
const proposed = async (tx: Tx, enrolmentId: string, amount = 100_000) => (await rows<{ id: string }>(tx, propose(enrolmentId, amount)))[0].id;
const decideSql = (id: string, version: number, decision: string, note: string | null = null) =>
  sql`select status from app_discount_request_decide(${id}::uuid, ${version}::int, ${decision}::text, null::bigint, ${note}::text)`;
type Req = { status: string; decided_by: string | null; decided_at: string | null; decision_note: string | null; version: number };
const request = async (tx: Tx, id: string) =>
  (await rows<Req>(tx, sql`select status, decided_by::text, decided_at::text, decision_note, version from discount_request where id = ${id}`))[0];
const notices = (tx: Tx, entityId: string) =>
  rows<{ kind: string; recipient: string }>(
    tx,
    sql`select kind, recipient_user_id::text as recipient from notification where entity_type = 'discount_request' and entity_id = ${entityId} order by created_at, kind`,
  );

describe("#487: the accountant never proposes", () => {
  it("an accountant in a stored discounts.request_roles list is ignored (42501)", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      await setting(tx, "discounts.request_roles", ["owner", "branch_manager", "accountant"]);
      const e = await enrol(tx);
      await setRequestContext(tx, staff("accountant"));
      const accountant = await fails(tx, propose(e));
      await setRequestContext(tx, staff("branch_manager"));
      const manager = await proposed(tx, e);
      return { accountant, manager };
    });
    expect(r.accountant).toMatchObject({ code: "42501", constraint: "discount_request_propose_role" });
    expect(r.manager).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe("#488: no self-decision unless discounts.allow_self_approval", () => {
  it("by default a branch manager neither approves nor declines their own request, but withdraws it; the owner decides it", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      await setting(tx, "discounts.manager_approve_max_vnd", 500_000);
      const e1 = await enrol(tx);
      const e2 = await enrol(tx);
      await setRequestContext(tx, staff("branch_manager"));
      const id1 = await proposed(tx, e1);
      const id2 = await proposed(tx, e2);
      const approve = await fails(tx, decideSql(id1, 1, "approved"));
      const decline = await fails(tx, decideSql(id1, 1, "declined", "x"));
      const bare = await fails(tx, sql`update discount_request set status = 'declined', decision_note = 'x' where id = ${id1}`);
      const [w] = await rows<{ status: string }>(tx, sql`update discount_request set status = 'withdrawn', version = version + 1 where id = ${id2} returning status`);
      await setRequestContext(tx, staff("owner"));
      const [owner] = await rows<{ status: string }>(tx, decideSql(id1, 1, "approved"));
      return { approve, decline, bare, w, owner };
    });
    for (const k of ["approve", "decline", "bare"] as const) expect(r[k]).toMatchObject({ code: "42501", constraint: "discount_request_self_approval" });
    expect(r.w.status).toBe("withdrawn");
    expect(r.owner.status).toBe("approved");
  });

  it("the owner always decides their own request; with the setting on, a branch manager decides theirs within the limit", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      await setting(tx, "discounts.manager_approve_max_vnd", 500_000);
      const e1 = await enrol(tx);
      const e2 = await enrol(tx);
      const own = await proposed(tx, e1);
      const [owner] = await rows<{ status: string }>(tx, decideSql(own, 1, "declined", "Không phù hợp (FAKE)"));
      await setting(tx, "discounts.allow_self_approval", true);
      await setRequestContext(tx, staff("branch_manager"));
      const id = await proposed(tx, e2);
      const [manager] = await rows<{ status: string }>(tx, decideSql(id, 1, "approved"));
      return { owner, manager };
    });
    expect(r.owner.status).toBe("declined");
    expect(r.manager.status).toBe("approved");
  });

  it("a malformed discounts.allow_self_approval refuses the decision (22023) instead of reading as on", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      await setting(tx, "discounts.manager_approve_max_vnd", 500_000);
      await setting(tx, "discounts.allow_self_approval", "true");
      const e = await enrol(tx);
      await setRequestContext(tx, staff("branch_manager"));
      const id = await proposed(tx, e);
      return fails(tx, decideSql(id, 1, "approved"));
    });
    expect(r.code).toBe("22023");
  });
});

describe("#489: a waiting request is closed when its enrolment ends", () => {
  it("closed by the database with the ender as decided_by, a notice to the proposer, the ids for the audit entry, and no price-pending flag", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const e = await enrol(tx);
      await setRequestContext(tx, staff("branch_manager"));
      const id = await proposed(tx, e);
      await setRequestContext(tx, staff("accountant"));
      await tx.execute(sql`update enrolment set status = 'finished', end_date = '2027-06-01' where id = ${e}`);
      const closedHere = await rows<{ request_id: string; enrolment_id: string }>(
        tx,
        sql`select request_id::text, enrolment_id::text from app_discount_requests_closed_here(array[${e}]::uuid[])`,
      );
      const pending = await rows(tx, sql`select * from app_enrolment_discount_pending(array[${e}]::uuid[])`);
      // Notifications are read by their recipient only.
      await setRequestContext(tx, staff("branch_manager"));
      const notified = await notices(tx, id);
      await setRequestContext(tx, staff("owner"));
      return { req: await request(tx, id), id, closedHere, pending, notified };
    });
    expect(r.req).toMatchObject({ status: "closed", decided_by: userId("accountant"), decision_note: null, version: 2 });
    expect(r.req.decided_at).not.toBeNull();
    expect(r.closedHere).toEqual([{ request_id: r.id, enrolment_id: expect.any(String) }]);
    expect(r.pending).toEqual([]);
    expect(r.notified).toEqual([{ kind: "discount_request.closed", recipient: userId("branch_manager") }]);
  });

  it("no closed notice when the proposer ended the enrolment; decided requests are left alone", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const e1 = await enrol(tx);
      const e2 = await enrol(tx);
      const mine = await proposed(tx, e1);
      const declined = await proposed(tx, e2);
      await rows(tx, decideSql(declined, 1, "declined", "Không phù hợp (FAKE)"));
      await tx.execute(sql`update enrolment set status = 'cancelled' where id in (${e1}, ${e2})`);
      // The owner proposed and ended it: no notice to the owner (the recipient reads their own).
      return { mine: await request(tx, mine), declined: await request(tx, declined), notified: await notices(tx, mine) };
    });
    expect(r.mine).toMatchObject({ status: "closed", decided_by: userId("owner") });
    expect(r.notified.filter((n) => n.kind === "discount_request.closed")).toEqual([]);
    expect(r.declined.status).toBe("declined");
  });

  it("nobody closes a request by hand (42501), not even on an ended enrolment; a closed request is final", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const e1 = await enrol(tx);
      const e2 = await enrol(tx);
      const open = await proposed(tx, e1);
      const byHand = await fails(tx, sql`update discount_request set status = 'closed' where id = ${open}`);
      const closed = await proposed(tx, e2);
      await tx.execute(sql`update enrolment set status = 'finished', end_date = '2027-06-01' where id = ${e2}`);
      const reopen = await fails(tx, sql`update discount_request set status = 'pending' where id = ${closed}`);
      const withdraw = await fails(tx, sql`update discount_request set status = 'withdrawn' where id = ${closed}`);
      return { byHand, reopen, withdraw };
    });
    expect(r.byHand).toMatchObject({ code: "42501", constraint: "discount_request_close_on_end" });
    expect(r.reopen).toMatchObject({ code: "23514", constraint: "discount_request_final" });
    expect(r.withdraw).toMatchObject({ code: "23514", constraint: "discount_request_final" });
  });

  it("app_discount_requests_closed_here takes at most 1000 ids", async () => {
    const r = await inRollback(staff("owner"), async (tx) =>
      fails(tx, sql`select * from app_discount_requests_closed_here(array_fill(gen_random_uuid(), array[1001]))`),
    );
    expect(r).toMatchObject({ code: "22023", constraint: "discount_request_input" });
  });
});

/** As the owner ROLE in a rolled-back transaction (the down and up scripts). */
async function ownerRolledBack<T>(fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T | Error> {
  const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
  let out: T | Error = new Error("not run");
  try {
    await s.begin(async (tx) => {
      try {
        out = await fn(tx);
      } catch (e) {
        out = e as Error;
      }
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  } finally {
    await s.end({ timeout: 5 });
  }
  return out;
}

describe("rollback of 0158 (drizzle/down/0158_discount_request_followups.sql)", () => {
  type State = { closeTrigger: boolean; selfApproval: boolean; ownerUpdate: boolean; status: boolean; kind: boolean; category: string | null };
  const state = async (tx: postgres.TransactionSql): Promise<State> =>
    (
      await tx<State[]>`
        select exists (select 1 from pg_trigger where tgname = 'enrolment_discount_request_close') as "closeTrigger",
               exists (select 1 from pg_proc where proname = 'app_discount_allow_self_approval') as "selfApproval",
               exists (select 1 from pg_policy where polname = 'discount_request_owner_update') as "ownerUpdate",
               (select pg_get_constraintdef(oid) like '%''closed''%' from pg_constraint where conname = 'discount_request_status_check') as status,
               (select pg_get_constraintdef(oid) like '%''discount_request.closed''%' from pg_constraint where conname = 'notification_kind_check') as kind,
               app_audit_action_category('discount_request.closed') as category`
    )[0];

  it("refuses while a closed request exists", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await tx`select set_config('app.tenant_id', ${A.id}, true), set_config('app.actor_type', 'user', true),
                      set_config('app.user_id', ${userId("owner")}, true), set_config('app.role', 'owner', true),
                      set_config('app.branch_ids', ${A.branches.map((b) => b.id).join(",")}, true)`;
      const [st] = await tx<{ id: string }[]>`
        insert into student (tenant_id, branch_id, student_code, status, full_name, date_of_birth)
        values (${A.id}, ${B1}, ${"RB-" + randomUUID().slice(0, 8)}, 'enrolled', 'Học viên mẫu (FAKE)', '2017-01-01') returning id`;
      const [e] = await tx<{ id: string }[]>`
        insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, status)
        values (${A.id}, ${B1}, ${st.id}, ${COURSE.id}, '2027-03-01', 24, 'active') returning id`;
      await tx`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
               values (${A.id}, ${B1}, ${e.id}, 1, ${FEE}, ${FEE})`;
      await tx`insert into discount_request (tenant_id, branch_id, enrolment_id, requested_amount_vnd, reason)
               values (${A.id}, ${B1}, ${e.id}, 100000, 'Lý do mẫu (FAKE)')`;
      await tx`update enrolment set status = 'cancelled' where id = ${e.id}`;
      await tx.unsafe(DOWN_0158);
      return "ran";
    });
    expect((err as Error).message).toMatch(/closed discount requests exist; .* before rolling back 0158/);
  });

  it("restores 0157's state and the up file re-applies it", async () => {
    const out = await ownerRolledBack(async (tx) => {
      const before = await state(tx);
      await tx.unsafe(ROLLBACK_0158);
      const down = await state(tx);
      await tx.unsafe(REAPPLY_0158);
      return { before, down, up: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.before).toEqual({ closeTrigger: true, selfApproval: true, ownerUpdate: true, status: true, kind: true, category: "discount" });
    expect(out.down).toEqual({ closeTrigger: false, selfApproval: false, ownerUpdate: false, status: false, kind: false, category: null });
    expect(out.up).toEqual(out.before);
  });

  it("ROLLBACK_0158 runs 0160's first; ROLLBACK_0157 runs ROLLBACK_0158 first and REAPPLY_0157 re-applies it last", () => {
    expect(ROLLBACK_0158).toBe(`${ROLLBACK_0160}\n${DOWN_0158}`);
    expect(REAPPLY_0158).toBe(`${UP_0158}\n${REAPPLY_0160}`);
    expect(ROLLBACK_0157.startsWith(ROLLBACK_0158)).toBe(true);
    expect(REAPPLY_0157.endsWith(REAPPLY_0158)).toBe(true);
  });
});
