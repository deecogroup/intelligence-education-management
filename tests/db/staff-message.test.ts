// Staff messages (issue #178, migration 0112, ADR 0011 §9) against the database, as the APP role:
// the CHECK lists equal the shared constants, who inserts (system any type; the owner an
// invitation request only), who reads (system and the owner of the tenant only), who updates
// (system only, delivery columns only, final rows frozen except a late outcome of send_unknown),
// nobody deletes, tenant isolation, the send-time recipient read (system only, no address on the
// row), and the rollback. Every case runs in one transaction that is rolled back.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import {
  STAFF_MESSAGE_CHANNELS,
  STAFF_MESSAGE_ERRORS,
  STAFF_MESSAGE_RECIPIENT_STATUS,
  STAFF_MESSAGE_STATUSES,
  STAFF_MESSAGE_TYPES,
  STAFF_ROLES,
  type StaffRole,
} from "@/db/schema";
import { setRequestContext } from "@/db/tenant";
import type { RequestContext } from "@/db/context";
import { PERMANENT_EMAIL_ERRORS, type EmailChannelError } from "@/lib/messaging/email/types";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { DOWN_0110, REAPPLY_0110, ROLLBACK_0110 } from "./rollback-0110";
import { CLEAR_0112, DOWN_0112, REAPPLY_0112, ROLLBACK_0112, UP_0112 } from "./rollback-0112";
import { REAPPLY_0113, ROLLBACK_0113 } from "./rollback-0113";
import { REAPPLY_0114, ROLLBACK_0114 } from "./rollback-0114";

const [A, B] = SEED_TENANTS;
type SeedTenant = (typeof SEED_TENANTS)[number];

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
const anonymous = (t: SeedTenant = A): RequestContext => ({
  actorType: "anonymous",
  tenantId: t.id,
  userId: null,
  role: null,
  branchIds: [],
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

/** The Postgres error code of a statement run in a savepoint, or null when it passed. */
async function attempt(tx: Tx, fn: (sp: Tx) => Promise<unknown>): Promise<string | null> {
  try {
    await tx.transaction(async (sp) => {
      await fn(sp);
    });
    return null;
  } catch (e) {
    const c = (e as { cause?: { code?: string } }).cause ?? (e as { code?: string });
    return String(c.code);
  }
}

/** As the system actor: a queued staff message of `type` to `role`'s login. */
async function queued(tx: Tx, as: (c: RequestContext) => Promise<void>, type: string, role: StaffRole = "teacher", t: SeedTenant = A) {
  await as(system(t));
  const [m] = await rows<{ id: string }>(
    tx,
    sql`insert into staff_message (tenant_id, message_type, user_id) values (${t.id}, ${type}, ${userOf(role, t).id}) returning id`,
  );
  return m.id;
}

async function checkList(tx: Tx, name: string): Promise<string> {
  const [r] = await rows<{ def: string }>(tx, sql`select pg_get_constraintdef(oid) as def from pg_constraint where conname = ${name}`);
  return r.def;
}

describe("staff_message: lists and shape", () => {
  it("the CHECK lists equal the shared constants", async () => {
    const out = await scenario(async (tx) => ({
      type: await checkList(tx, "staff_message_message_type_check"),
      status: await checkList(tx, "staff_message_status_check"),
      channel: await checkList(tx, "staff_message_channel_check"),
      error: await checkList(tx, "staff_message_last_error_code_check"),
    }));
    const quoted = (xs: readonly string[]) => xs.map((x) => `'${x}'::text`).join(", ");
    expect(out.type).toContain(`ARRAY[${quoted(STAFF_MESSAGE_TYPES)}]`);
    expect(out.status).toContain(`ARRAY[${quoted(STAFF_MESSAGE_STATUSES)}]`);
    expect(out.channel).toContain(`ARRAY[${quoted(STAFF_MESSAGE_CHANNELS)}]`);
    expect(out.error).toContain(`ARRAY[${quoted(STAFF_MESSAGE_ERRORS)}]`);
  });

  it("every email driver error is a staff message error, and the guard's late outcomes are the driver's codes", async () => {
    const driverErrors: EmailChannelError[] = ["invalid_address", "fake_address_refused", "rejected", "send_failed"];
    expect(driverErrors.every((e) => (STAFF_MESSAGE_ERRORS as readonly string[]).includes(e))).toBe(true);
    expect([...PERMANENT_EMAIL_ERRORS].every((e) => driverErrors.includes(e))).toBe(true);
    const def = await scenario(async (tx) => {
      const [r] = await rows<{ def: string }>(tx, sql`select pg_get_functiondef('staff_message_guard'::regproc) as def`);
      return r.def;
    });
    expect(def).toContain(driverErrors.map((e) => `'${e}'`).join(", "));
  });

  it("holds no address, text or link column", async () => {
    const cols = await scenario(async (tx) =>
      (
        await rows<{ column_name: string }>(
          tx,
          sql`select column_name from information_schema.columns where table_name = 'staff_message' order by column_name`,
        )
      ).map((r) => r.column_name),
    );
    expect(cols.filter((c) => /email|address|text|body|link|token|subject|params/.test(c))).toEqual([]);
  });

  it("the CHECKs: a sent row says how and for how much, a failed one why, sending since when", async () => {
    const out = await scenario(async (tx, as) => {
      const id = await queued(tx, as, "password_reset");
      return {
        type: await attempt(tx, (sp) =>
          sp.execute(sql`insert into staff_message (tenant_id, message_type, user_id) values (${A.id}, 'owner_summary', ${userOf("owner").id})`),
        ),
        badChannel: await attempt(tx, (sp) => sp.execute(sql`update staff_message set channel = 'zalo' where id = ${id}`)),
        badError: await attempt(tx, (sp) => sp.execute(sql`update staff_message set last_error_code = 'invalid_phone' where id = ${id}`)),
        sentBare: await attempt(tx, (sp) => sp.execute(sql`update staff_message set status = 'sent', sent_at = now() where id = ${id}`)),
        failedBare: await attempt(tx, (sp) => sp.execute(sql`update staff_message set status = 'failed' where id = ${id}`)),
        sendingBare: await attempt(tx, (sp) => sp.execute(sql`update staff_message set status = 'sending' where id = ${id}`)),
        negativeCost: await attempt(tx, (sp) => sp.execute(sql`update staff_message set cost_vnd = -1 where id = ${id}`)),
      };
    });
    expect(out).toEqual({
      type: "23514",
      badChannel: "23514",
      badError: "23514",
      sentBare: "23514",
      failedBare: "23514",
      sendingBare: "23514",
      negativeCost: "23514",
    });
  });
});

describe("staff_message: insert", () => {
  it("system inserts any type; the owner files an invitation request only; other roles and the anonymous actor none", async () => {
    const out = await scenario(async (tx, as) => {
      const target = userOf("teacher").id;
      const res: Record<string, string | null> = {};
      await as(system());
      for (const type of STAFF_MESSAGE_TYPES) {
        res[`system:${type}`] = await attempt(tx, (sp) =>
          sp.execute(
            // 0182 (#162): only the weekly summary names a week, and it must.
            sql`insert into staff_message (tenant_id, message_type, user_id, period_start) values (${A.id}, ${type}, ${target}, ${type === "owner_weekly_summary" ? "2026-12-07" : null}::date)`,
          ),
        );
      }
      for (const role of STAFF_ROLES) {
        await as(staff(role));
        const me = userOf(role).id;
        res[`${role}:invitation`] = await attempt(tx, (sp) =>
          sp.execute(
            sql`insert into staff_message (tenant_id, message_type, user_id, requested_by) values (${A.id}, 'staff_invitation', ${target}, ${me})`,
          ),
        );
      }
      await as(staff("owner"));
      const owner = userOf("owner").id;
      res["owner:reset"] = await attempt(tx, (sp) =>
        sp.execute(
          sql`insert into staff_message (tenant_id, message_type, user_id, requested_by) values (${A.id}, 'password_reset', ${target}, ${owner})`,
        ),
      );
      res["owner:as someone else"] = await attempt(tx, (sp) =>
        sp.execute(
          sql`insert into staff_message (tenant_id, message_type, user_id, requested_by) values (${A.id}, 'staff_invitation', ${target}, ${userOf("hr").id})`,
        ),
      );
      res["owner:no requester"] = await attempt(tx, (sp) =>
        sp.execute(sql`insert into staff_message (tenant_id, message_type, user_id) values (${A.id}, 'staff_invitation', ${target})`),
      );
      res["owner:fake delivery"] = await attempt(tx, (sp) =>
        sp.execute(
          sql`insert into staff_message (tenant_id, message_type, user_id, requested_by, status, sent_at, channel, cost_vnd, attempts)
              values (${A.id}, 'staff_invitation', ${target}, ${owner}, 'sent', now(), 'email', 0, 1)`,
        ),
      );
      await as(anonymous());
      res["anonymous:reset"] = await attempt(tx, (sp) =>
        sp.execute(sql`insert into staff_message (tenant_id, message_type, user_id) values (${A.id}, 'password_reset', ${target})`),
      );
      return res;
    });
    expect(out).toEqual({
      "system:staff_invitation": null,
      "system:password_reset": null,
      "system:data_export_ready": null,
      "system:owner_weekly_summary": null,
      "owner:invitation": null,
      "branch_manager:invitation": "42501",
      "accountant:invitation": "42501",
      "hr:invitation": "42501",
      "sales:invitation": "42501",
      "teacher:invitation": "42501",
      "owner:reset": "42501",
      "owner:as someone else": "42501",
      "owner:no requester": "42501",
      "owner:fake delivery": "42501",
      "anonymous:reset": "42501",
    });
  });

  it("tenant isolation: no row for another tenant, no recipient of another tenant", async () => {
    const out = await scenario(async (tx, as) => {
      await as(system(A));
      return {
        otherTenantRow: await attempt(tx, (sp) =>
          sp.execute(sql`insert into staff_message (tenant_id, message_type, user_id) values (${B.id}, 'password_reset', ${userOf("teacher", B).id})`),
        ),
        otherTenantUser: await attempt(tx, (sp) =>
          sp.execute(sql`insert into staff_message (tenant_id, message_type, user_id) values (${A.id}, 'password_reset', ${userOf("teacher", B).id})`),
        ),
      };
    });
    expect(out).toEqual({ otherTenantRow: "42501", otherTenantUser: "23503" });
  });
});

describe("staff_message: read", () => {
  it("the system actor and the owner of the tenant read it; no other role, no other tenant, no anonymous actor", async () => {
    const out = await scenario(async (tx, as) => {
      const id = await queued(tx, as, "password_reset", "teacher");
      const seen: Record<string, number> = {};
      const count = async () => (await rows<{ n: number }>(tx, sql`select count(*)::int as n from staff_message where id = ${id}`))[0].n;
      await as(system());
      seen.system = await count();
      for (const role of STAFF_ROLES) {
        await as(staff(role));
        seen[role] = await count();
      }
      await as(anonymous());
      seen.anonymous = await count();
      await as(system(B));
      seen["system:B"] = await count();
      await as(staff("owner", B));
      seen["owner:B"] = await count();
      return seen;
    });
    expect(out).toEqual({
      system: 1,
      owner: 1,
      branch_manager: 0,
      accountant: 0,
      hr: 0,
      sales: 0,
      teacher: 0,
      anonymous: 0,
      "system:B": 0,
      "owner:B": 0,
    });
  });
});

describe("staff_message: update and delete", () => {
  it("the worker's path: queued -> sending -> queued (retry) -> sending -> sent; staff change nothing", async () => {
    const out = await scenario(async (tx, as) => {
      const id = await queued(tx, as, "password_reset");
      await as(staff("owner"));
      const ownerUpdate = await rows<{ id: string }>(tx, sql`update staff_message set status = 'cancelled' where id = ${id} returning id`);
      await as(system());
      await tx.execute(sql`update staff_message set status = 'sending', attempts = 1, last_attempt_at = now(), channel = 'fake' where id = ${id}`);
      await tx.execute(
        sql`update staff_message set status = 'queued', last_error_code = 'send_failed', send_after = now() + interval '1 minute' where id = ${id}`,
      );
      await tx.execute(sql`update staff_message set status = 'sending', attempts = 2, last_attempt_at = now() where id = ${id}`);
      await tx.execute(
        sql`update staff_message set status = 'sent', sent_at = now(), cost_vnd = 0, provider_message_id = 'fake-email-1' where id = ${id}`,
      );
      const [row] = await rows<{ status: string; attempts: number }>(tx, sql`select status, attempts from staff_message where id = ${id}`);
      return {
        ownerUpdate: ownerUpdate.length,
        row,
        afterFinal: await attempt(tx, (sp) => sp.execute(sql`update staff_message set status = 'failed', last_error_code = 'rejected' where id = ${id}`)),
        deleteSystem: await attempt(tx, (sp) => sp.execute(sql`delete from staff_message where id = ${id}`)),
      };
    });
    expect(out).toEqual({ ownerUpdate: 0, row: { status: "sent", attempts: 2 }, afterFinal: "23514", deleteSystem: "42501" });
  });

  it("the guard: only delivery columns, attempts never down, provider id and cost never replaced", async () => {
    const out = await scenario(async (tx, as) => {
      const id = await queued(tx, as, "staff_invitation");
      await as(system());
      await tx.execute(
        sql`update staff_message set status = 'sending', attempts = 2, last_attempt_at = now(), channel = 'email', provider_message_id = 'p-1', cost_vnd = 0 where id = ${id}`,
      );
      return {
        recipient: await attempt(tx, (sp) => sp.execute(sql`update staff_message set user_id = ${userOf("hr").id} where id = ${id}`)),
        type: await attempt(tx, (sp) => sp.execute(sql`update staff_message set message_type = 'password_reset' where id = ${id}`)),
        attemptsDown: await attempt(tx, (sp) => sp.execute(sql`update staff_message set attempts = 1 where id = ${id}`)),
        providerId: await attempt(tx, (sp) => sp.execute(sql`update staff_message set provider_message_id = 'p-2' where id = ${id}`)),
        cost: await attempt(tx, (sp) => sp.execute(sql`update staff_message set cost_vnd = 5 where id = ${id}`)),
      };
    });
    // user_id and message_type have no UPDATE grant (42501); the guard refuses the rest (23514).
    expect(out).toEqual({ recipient: "42501", type: "42501", attemptsDown: "23514", providerId: "23514", cost: "23514" });
  });

  it("a send_unknown row takes its late outcome once, with the attempt unchanged; other final rows are frozen", async () => {
    const out = await scenario(async (tx, as) => {
      const a = await queued(tx, as, "password_reset");
      const c = await queued(tx, as, "password_reset", "hr");
      await as(system());
      await tx.execute(sql`update staff_message set status = 'sending', attempts = 1, last_attempt_at = now(), channel = 'email' where id = ${a}`);
      await tx.execute(sql`update staff_message set status = 'failed', last_error_code = 'send_unknown' where id = ${a}`);
      const otherCode = await attempt(tx, (sp) =>
        sp.execute(sql`update staff_message set last_error_code = 'internal_error' where id = ${a}`),
      );
      const newAttempt = await attempt(tx, (sp) =>
        sp.execute(sql`update staff_message set status = 'sent', sent_at = now(), cost_vnd = 0, attempts = 2 where id = ${a}`),
      );
      const late = await attempt(tx, (sp) =>
        sp.execute(sql`update staff_message set status = 'sent', sent_at = now(), cost_vnd = 0, provider_message_id = 'p-late' where id = ${a}`),
      );
      await tx.execute(sql`update staff_message set status = 'cancelled' where id = ${c}`);
      const cancelledAgain = await attempt(tx, (sp) => sp.execute(sql`update staff_message set status = 'queued' where id = ${c}`));
      return { otherCode, newAttempt, late, cancelledAgain };
    });
    expect(out).toEqual({ otherCode: "23514", newAttempt: "23514", late: null, cancelledAgain: "23514" });
  });
});

describe("app_staff_message_recipient", () => {
  it("system only; the address of record and whether the login's status admits the type", async () => {
    const out = await scenario(async (tx, as) => {
      const reset = await queued(tx, as, "password_reset", "teacher");
      const invite = await queued(tx, as, "staff_invitation", "hr");
      const read = async (id: string) =>
        (
          await rows<{ message_type: string; email: string; user_status: string; recipient_allowed: boolean; center_name: string }>(
            tx,
            sql`select * from app_staff_message_recipient(${id})`,
          )
        )[0] ?? null;
      const res: Record<string, unknown> = {};
      for (const c of [staff("owner"), anonymous()] as RequestContext[]) {
        await as(c);
        res[c.actorType ?? c.role ?? "?"] = await attempt(tx, (sp) => sp.execute(sql`select * from app_staff_message_recipient(${reset})`));
      }
      await as(system());
      const [teacher] = await rows<{ email: string }>(tx, sql`select email from app_user where id = ${userOf("teacher").id}`);
      const r = await read(reset);
      res.reset = r && { ...r, emailOfRecord: r.email === teacher.email };
      res.inviteActive = (await read(invite))?.recipient_allowed;
      // An invited login gets its invitation, not a password reset.
      await as(staff("owner"));
      await tx.execute(sql`update app_user set status = 'invited' where id = ${userOf("hr").id}`);
      await as(system());
      res.inviteInvited = (await read(invite))?.recipient_allowed;
      await as(staff("owner"));
      await tx.execute(sql`update app_user set status = 'disabled' where id = ${userOf("teacher").id}`);
      await as(system());
      res.resetDisabled = (await read(reset))?.recipient_allowed;
      await as(system(B));
      res.otherTenant = await read(reset);
      await as(system());
      await tx.execute(sql`update staff_message set status = 'cancelled' where id = ${reset}`);
      res.final = await read(reset);
      return res;
    });
    expect(out).toEqual({
      owner: "42501",
      anonymous: "42501",
      reset: {
        message_type: "password_reset",
        email: expect.any(String),
        user_status: "active",
        recipient_allowed: true,
        center_name: A.name,
        emailOfRecord: true,
      },
      inviteActive: false,
      inviteInvited: true,
      resetDisabled: false,
      otherTenant: null,
      final: null,
    });
    expect(STAFF_MESSAGE_RECIPIENT_STATUS).toEqual({ staff_invitation: "invited", password_reset: "active", data_export_ready: "active", owner_weekly_summary: "active" });
  });
});

describe("rollback of 0112", () => {
  it("refuses while a message is queued; ROLLBACK_0112 drops the table and REAPPLY_0112 restores it; 0110's chain goes through it", async () => {
    const exists = async (tx: Tx) =>
      (await rows<{ t: boolean }>(tx, sql`select to_regclass('public.staff_message') is not null as t`))[0].t;
    const owner = (await import("postgres")).default(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    let out: Record<string, unknown> = {};
    class Done extends Error {}
    try {
      await owner.begin(async (tx) => {
        await tx.unsafe(`select set_config('app.tenant_id', '${A.id}', true), set_config('app.actor_type', 'system', true)`);
        await tx.unsafe(`insert into staff_message (tenant_id, message_type, user_id) values ('${A.id}', 'password_reset', '${userOf("teacher").id}')`);
        const refused = await tx
          .savepoint((sp) => sp.unsafe(DOWN_0112))
          .then(() => "ran")
          .catch((e: Error) => (/let them finish before rolling back 0112/.test(e.message) ? "refused" : e.message));
        const has = async () => (await tx.unsafe(`select to_regclass('public.staff_message') is not null as t`))[0].t as boolean;
        // 0113 (#105) and 0114 (password reset tokens, which reference staff_message) are newer:
        // off first (ROLLBACK_0113 rolls back 0114 first), back on after UP_0112.
        await tx.unsafe(ROLLBACK_0113);
        await tx.unsafe(CLEAR_0112);
        await tx.unsafe(DOWN_0112);
        const down = await has();
        await tx.unsafe(UP_0112);
        const up = await has();
        await tx.unsafe(REAPPLY_0113);
        await tx.unsafe(ROLLBACK_0110);
        const at0106 = await has();
        await tx.unsafe(REAPPLY_0110);
        out = { refused, down, up, at0106, last: await has() };
        throw new Done();
      });
    } catch (e) {
      if (!(e instanceof Done)) throw e;
    } finally {
      await owner.end({ timeout: 5 });
    }
    expect(out).toEqual({ refused: "refused", down: false, up: true, at0106: false, last: true });
    expect(ROLLBACK_0110.startsWith(`${ROLLBACK_0112}\n`)).toBe(true);
    expect(ROLLBACK_0112.startsWith(`${ROLLBACK_0113}\n`)).toBe(true);
    expect(REAPPLY_0112.endsWith(`\n${REAPPLY_0113}`)).toBe(true);
    expect(ROLLBACK_0113.startsWith(`${ROLLBACK_0114}\n`)).toBe(true);
    expect(REAPPLY_0113.endsWith(`\n${REAPPLY_0114}`)).toBe(true);
    expect(REAPPLY_0110.endsWith(`\n${REAPPLY_0112}`)).toBe(true);
    expect(ROLLBACK_0110.endsWith(DOWN_0110)).toBe(true);
    expect(await scenario((tx) => exists(tx))).toBe(true);
  });
});
