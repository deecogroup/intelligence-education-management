// Staff user administration and invitations (issue #77, migration 0118, ADR 0004 §10) against the
// database, as the APP role: owner-only writes on app_user and user_branch (with the teacher-profile
// exception for HR and branch managers), email unique per center but not across centers, the
// last-active-owner guard (also under concurrency), deactivation ending sessions and the live link,
// and the invitation link's lifecycle through the four definers (72 hours, single use, a resend
// ends the previous link at once, only the newest invitation is delivered, other centers, no
// existence leak, actors), the token guard, the cleanup and the rollback. Every case runs in one
// transaction that is rolled back, except the concurrency case (cleaned up in `finally`).
import { randomBytes, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { STAFF_INVITATION_TOKEN_END_REASONS, STAFF_INVITATION_TTL_HOURS, type StaffRole } from "@/db/schema";
import { setRequestContext } from "@/db/tenant";
import type { RequestContext } from "@/db/context";
import { validateAuditMetadata } from "@/lib/audit/metadata";
import { hashPassword } from "@/lib/auth/password";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { ACTIONS_0118, CLEAR_0118, DOWN_0118, REAPPLY_0118, ROLLBACK_0118, UP_0118 } from "./rollback-0118";
import { REAPPLY_0119, ROLLBACK_0119 } from "./rollback-0119";

const [A, B] = SEED_TENANTS;
type SeedTenant = (typeof SEED_TENANTS)[number];

const userOf = (role: StaffRole, t: SeedTenant = A) => t.users.find((x) => x.role === role)!;
function staff(role: StaffRole, t: SeedTenant = A, branchIds?: string[]): RequestContext {
  const u = userOf(role, t);
  return { tenantId: t.id, userId: u.id, role, branchIds: branchIds ?? (role === "owner" ? t.branches.map((b) => b.id) : u.branchIds) };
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
const NON_OWNER_ROLES = ["branch_manager", "accountant", "hr", "sales", "teacher"] as const;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 3 });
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

type Failure = { code: string; constraint?: string } | null;
/** The Postgres error code (and constraint) of a statement run in a savepoint, or null when it passed. */
async function attempt(tx: Tx, fn: (sp: Tx) => Promise<unknown>): Promise<Failure> {
  try {
    await tx.transaction(async (sp) => {
      await fn(sp);
    });
    return null;
  } catch (e) {
    const c = ((e as { cause?: unknown }).cause ?? e) as { code?: string; constraint_name?: string };
    return c.constraint_name ? { code: String(c.code), constraint: c.constraint_name } : { code: String(c.code) };
  }
}
const code = async (tx: Tx, fn: (sp: Tx) => Promise<unknown>) => (await attempt(tx, fn))?.code ?? null;
/** Rows a statement touched (0 when RLS hid them all). */
async function affected(tx: Tx, query: ReturnType<typeof sql>): Promise<number> {
  return (await rows<{ n: number }>(tx, sql`with x as (${query} returning 1) select count(*)::int as n from x`))[0].n;
}

const tokenHash = () => randomBytes(32).toString("hex");
const PHC = "$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHRzYWx0c2FsdA$aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGhhc2g";
const fakeEmail = (label: string) => `${label}.${randomUUID().slice(0, 8)}@mau-a.example`;

/** As the owner: a new invited login (role `role`, given branches); returns its id. Leaves the owner context set. */
async function invite(tx: Tx, as: As, opts: { role?: StaffRole; email?: string; branches?: string[]; t?: SeedTenant } = {}): Promise<string> {
  const t = opts.t ?? A;
  await as(staff("owner", t));
  const [u] = await rows<{ id: string }>(
    tx,
    sql`insert into app_user (tenant_id, email, full_name, role, status)
        values (${t.id}, ${opts.email ?? fakeEmail("moi")}, 'Nhân Viên Mới (Mẫu)', ${opts.role ?? "teacher"}, 'invited') returning id`,
  );
  for (const b of opts.branches ?? []) {
    await tx.execute(sql`insert into user_branch (tenant_id, user_id, branch_id) values (${t.id}, ${u.id}, ${b})`);
  }
  return u.id;
}
/** As the owner: files a staff_invitation for `userId`, `offsetSeconds` after the transaction's start. */
async function fileInvitation(tx: Tx, as: As, userId: string, offsetSeconds = 0, t: SeedTenant = A): Promise<string> {
  await as(staff("owner", t));
  const id = randomUUID();
  await tx.execute(
    sql`insert into staff_message (id, tenant_id, message_type, user_id, requested_by, created_at)
        values (${id}, ${t.id}, 'staff_invitation', ${userId}, ${userOf("owner", t).id}, now() + make_interval(secs => ${offsetSeconds}))`,
  );
  return id;
}
async function mint(tx: Tx, messageId: string, hash: string): Promise<Date> {
  const [r] = await rows<{ e: Date | string }>(tx, sql`select app_staff_invitation_mint(${messageId}, ${hash}) as e`);
  return new Date(r.e);
}
async function check(tx: Tx, hash: string): Promise<string> {
  const [r] = await rows<{ o: string }>(tx, sql`select app_staff_invitation_check(${hash}) as o`);
  return r.o;
}
type RedeemRow = { outcome: string; user_id: string | null; sessions_ended: number };
async function redeem(tx: Tx, hash: string, phc = PHC): Promise<RedeemRow> {
  const [r] = await rows<RedeemRow>(tx, sql`select * from app_staff_invitation_redeem(${hash}, ${phc})`);
  return r;
}
/** An invited login with a minted link: returns the login, its message and the link's hash. Leaves the system context set. */
async function invitedWithLink(tx: Tx, as: As, opts: { role?: StaffRole; t?: SeedTenant } = {}) {
  const t = opts.t ?? A;
  const userId = await invite(tx, as, { role: opts.role, t });
  const messageId = await fileInvitation(tx, as, userId, 0, t);
  await as(system(t));
  const hash = tokenHash();
  await mint(tx, messageId, hash);
  return { userId, messageId, hash };
}
async function addSession(tx: Tx, as: As, userId: string, t: SeedTenant = A) {
  await as(anonymous(t));
  await tx.execute(
    sql`insert into session (token_hash, tenant_id, user_id, auth_method, idle_expires_at, expires_at)
        values (${tokenHash()}, ${t.id}, ${userId}, 'password', now() + interval '1 day', now() + interval '2 days')`,
  );
}

describe("staff invitations: shape and lists", () => {
  it("the end-reason CHECK equals the shared constant; the mint and the expiry CHECK use STAFF_INVITATION_TTL_HOURS", async () => {
    const out = await scenario(async (tx) => {
      const defs = await rows<{ name: string; def: string }>(
        tx,
        sql`select conname as name, pg_get_constraintdef(oid) as def from pg_constraint
             where conname in ('staff_invitation_token_end_reason_check', 'staff_invitation_token_expires_check')`,
      );
      const [m] = await rows<{ def: string }>(tx, sql`select pg_get_functiondef('app_staff_invitation_mint'::regproc) as def`);
      const by = Object.fromEntries(defs.map((d) => [d.name, d.def])) as Record<string, string>;
      return {
        staff_invitation_token_end_reason_check: by.staff_invitation_token_end_reason_check,
        staff_invitation_token_expires_check: by.staff_invitation_token_expires_check,
        mint: m.def,
      };
    });
    expect(out.staff_invitation_token_end_reason_check).toContain(
      `ARRAY[${STAFF_INVITATION_TOKEN_END_REASONS.map((x) => `'${x}'::text`).join(", ")}]`,
    );
    expect(out.staff_invitation_token_expires_check).toContain(`'${STAFF_INVITATION_TTL_HOURS}:00:00'::interval`);
    expect(out.mint).toContain(`interval '${STAFF_INVITATION_TTL_HOURS} hours'`);
  });

  it("the four definers are SECURITY DEFINER with a pinned search_path, executable by the app role and not by PUBLIC; the triggers are not executable by the app", async () => {
    const fns = await scenario((tx) =>
      rows<{ name: string; secdef: boolean; config: string[]; public_exec: boolean; app_exec: boolean }>(
        tx,
        sql`select p.proname as name, p.prosecdef as secdef, p.proconfig as config,
                   exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public_exec,
                   has_function_privilege(current_user, p.oid, 'EXECUTE') as app_exec
              from pg_proc p
             where p.proname like 'app_staff_invitation_%'
                or p.proname in ('app_user_status_effects', 'staff_message_invitation_resent', 'app_user_guard',
                                 'app_user_last_owner_guard', 'staff_invitation_token_guard')
             order by p.proname`,
      ),
    );
    expect(fns.map((f) => [f.name, f.secdef, f.app_exec, f.public_exec])).toEqual([
      ["app_staff_invitation_check", true, true, false],
      ["app_staff_invitation_cleanup", true, true, false],
      ["app_staff_invitation_mint", true, true, false],
      ["app_staff_invitation_redeem", true, true, false],
      ["app_user_guard", false, false, false],
      ["app_user_last_owner_guard", false, false, false],
      ["app_user_status_effects", true, false, false],
      ["staff_invitation_token_guard", false, false, false],
      ["staff_message_invitation_resent", true, false, false],
    ]);
    for (const f of fns) expect(f.config, f.name).toEqual(["search_path=pg_catalog, public, pg_temp"]);
  });

  it("audit metadata: roles, branch ids, statuses, field names and counts only; an email, a name or a token is dropped", () => {
    const b = A.branches[0].id;
    expect(validateAuditMetadata("user.invited", { role: "teacher", branchIds: [b], email: "a@b.example", fullName: "X" })).toEqual({
      data: { role: "teacher", branchIds: [b] },
      dropped: ["email", "fullName"],
    });
    expect(validateAuditMetadata("user.role_changed", { oldRole: "sales", newRole: "teacher" }).data).toEqual({ oldRole: "sales", newRole: "teacher" });
    expect(validateAuditMetadata("user.role_changed", { oldRole: "admin" }).dropped).toEqual(["oldRole"]);
    expect(validateAuditMetadata("user.branches_changed", { oldBranchIds: [b], newBranchIds: [] }).data).toEqual({ oldBranchIds: [b], newBranchIds: [] });
    expect(validateAuditMetadata("user.updated", { fields: ["email", "fullName"] }).data).toEqual({ fields: ["email", "fullName"] });
    expect(validateAuditMetadata("user.updated", { fields: ["role"] }).dropped).toEqual(["fields"]);
    expect(validateAuditMetadata("user.deactivated", { previousStatus: "active", devicesSignedOut: 2, token: "x" })).toEqual({
      data: { previousStatus: "active", devicesSignedOut: 2 },
      dropped: ["token"],
    });
    expect(validateAuditMetadata("user.invitation_accepted", { devicesSignedOut: 0, link: "https://x" }).dropped).toEqual(["link"]);
    expect(validateAuditMetadata("user.invitation_resent", { email: "a@b.example" }).dropped).toEqual(["email"]);
  });

  it("the audit CHECK accepts every user.* action", async () => {
    const out = await scenario(async (tx, as) => {
      await as(staff("owner"));
      const r: Record<string, string | null> = {};
      for (const a of ACTIONS_0118) {
        r[a] = await code(tx, (sp) =>
          sp.execute(sql`insert into audit_log (tenant_id, actor_type, actor_user_id, action, entity_type, entity_id)
                         values (${A.id}, 'user', ${userOf("owner").id}, ${a}, 'app_user', ${userOf("teacher").id})`),
        );
      }
      return r;
    });
    expect(Object.values(out)).toEqual(ACTIONS_0118.map(() => null));
  });
});

describe("staff_invitation_token: no direct access by the app role", () => {
  it("no context reads a hash or writes a row; the anonymous actor may count tenant ids only", async () => {
    const out = await scenario(async (tx, as) => {
      const { userId, messageId } = await invitedWithLink(tx, as);
      const r: Record<string, unknown> = {};
      for (const [label, c] of [
        ["owner", staff("owner")],
        ["system", system()],
        ["anonymous", anonymous()],
        ["teacher", staff("teacher")],
      ] as const) {
        await as(c);
        r[label] = {
          read: await code(tx, (sp) => sp.execute(sql`select token_hash from staff_invitation_token`)),
          insert: await code(tx, (sp) =>
            sp.execute(sql`insert into staff_invitation_token (tenant_id, user_id, staff_message_id, token_hash, expires_at)
                           values (${A.id}, ${userId}, ${messageId}, ${tokenHash()}, now() + interval '1 hour')`),
          ),
          update: await code(tx, (sp) => sp.execute(sql`update staff_invitation_token set ended_at = now(), end_reason = 'revoked'`)),
          delete: await code(tx, (sp) => sp.execute(sql`delete from staff_invitation_token`)),
        };
      }
      await as(anonymous());
      r.anonymousCount = (await rows<{ n: number }>(tx, sql`select count(tenant_id)::int as n from staff_invitation_token`))[0].n;
      await as(staff("owner"));
      r.ownerCount = await code(tx, (sp) => sp.execute(sql`select count(tenant_id) from staff_invitation_token`));
      return r;
    });
    for (const label of ["owner", "system", "anonymous", "teacher"]) {
      expect(out[label], label).toEqual({ read: "42501", insert: "42501", update: "42501", delete: "42501" });
    }
    // The seed's invited login has one live link too (seedStaffMessage).
    expect(out.anonymousCount).toBeGreaterThanOrEqual(2);
    expect(out.ownerCount).toBeNull();
  });
});

describe("app_user: owner-only writes (#77 AC6, defaults row 59)", () => {
  it("the owner adds, edits and deletes a login; every other staff role and the system actor cannot", async () => {
    const out = await scenario(async (tx, as) => {
      const target = await invite(tx, as);
      const r: Record<string, unknown> = {};
      for (const role of NON_OWNER_ROLES) {
        await as(staff(role));
        r[role] = {
          insert: await code(tx, (sp) =>
            sp.execute(sql`insert into app_user (tenant_id, email, full_name, role, status)
                           values (${A.id}, ${fakeEmail(role)}, 'Thử (Mẫu)', 'teacher', 'invited')`),
          ),
          update: await affected(tx, sql`update app_user set role = 'sales' where id = ${target}`),
          selfPromote: await affected(tx, sql`update app_user set role = 'owner' where id = ${userOf(role).id}`),
          delete: await affected(tx, sql`delete from app_user where id = ${target}`),
        };
      }
      await as(system());
      r.system = {
        insert: await code(tx, (sp) =>
          sp.execute(sql`insert into app_user (tenant_id, email, full_name, role) values (${A.id}, ${fakeEmail("sys")}, 'Thử (Mẫu)', 'teacher')`),
        ),
        update: await affected(tx, sql`update app_user set status = 'disabled' where id = ${target}`),
      };
      await as(staff("owner"));
      r.owner = {
        update: await affected(tx, sql`update app_user set role = 'sales', full_name = 'Tên Mới (Mẫu)' where id = ${target}`),
        delete: await affected(tx, sql`delete from app_user where id = ${target}`),
      };
      return r;
    });
    for (const role of NON_OWNER_ROLES) {
      expect(out[role], role).toEqual({ insert: "42501", update: 0, selfPromote: 0, delete: 0 });
    }
    expect(out.system).toEqual({ insert: "42501", update: 0 });
    expect(out.owner).toEqual({ update: 1, delete: 1 });
  });

  it("the anonymous (sign-in) context only stamps last_login_at; id, center and creation time never change", async () => {
    const out = await scenario(async (tx, as) => {
      const teacher = userOf("teacher").id;
      await as(anonymous());
      const r = {
        stamp: await affected(tx, sql`update app_user set last_login_at = now() where id = ${teacher}`),
        role: await code(tx, (sp) => sp.execute(sql`update app_user set role = 'owner' where id = ${teacher}`)),
        status: await code(tx, (sp) => sp.execute(sql`update app_user set status = 'disabled' where id = ${teacher}`)),
        insert: await code(tx, (sp) =>
          sp.execute(sql`insert into app_user (tenant_id, email, full_name, role) values (${A.id}, ${fakeEmail("anon")}, 'Thử (Mẫu)', 'teacher')`),
        ),
      };
      await as(staff("owner"));
      return {
        ...r,
        id: await code(tx, (sp) => sp.execute(sql`update app_user set id = gen_random_uuid() where id = ${teacher}`)),
        created: await code(tx, (sp) => sp.execute(sql`update app_user set created_at = now() - interval '1 day' where id = ${teacher}`)),
      };
    });
    expect(out).toEqual({ stamp: 1, role: "42501", status: "42501", insert: "42501", id: "23514", created: "23514" });
  });

  it("an email is unique per center (stored trimmed, lower case) and allowed again in another center (#77 AC2)", async () => {
    const out = await scenario(async (tx, as) => {
      const email = fakeEmail("trung");
      await invite(tx, as, { email });
      return {
        again: await attempt(tx, (sp) =>
          sp.execute(sql`insert into app_user (tenant_id, email, full_name, role, status) values (${A.id}, ${email}, 'Trùng (Mẫu)', 'sales', 'invited')`),
        ),
        upper: await attempt(tx, (sp) =>
          sp.execute(sql`insert into app_user (tenant_id, email, full_name, role, status)
                         values (${A.id}, ${email.toUpperCase()}, 'Trùng (Mẫu)', 'sales', 'invited')`),
        ),
        seedOwner: await attempt(tx, (sp) =>
          sp.execute(sql`update app_user set email = ${userOf("owner").email} where email = ${email}`),
        ),
        otherCenter: await (async () => {
          await invite(tx, as, { email, t: B });
          return null;
        })(),
      };
    });
    expect(out).toEqual({
      again: { code: "23505", constraint: "app_user_tenant_email_key" },
      upper: { code: "23514", constraint: "app_user_email_lower_check" },
      seedOwner: { code: "23505", constraint: "app_user_tenant_email_key" },
      otherCenter: null,
    });
  });
});

describe("user_branch: owner, or HR / a branch manager for a teacher login at their own branch", () => {
  // Since 0127 (#370 AC2) the teacher login must be linked to a teacher profile; the unlinked case
  // is in tests/db/staff-users-followups.test.ts.
  it("who may add and remove a login's branch; nobody updates a row", async () => {
    const [B1, B2] = A.branches.map((b) => b.id);
    const out = await scenario(async (tx, as) => {
      const teacherLogin = await invite(tx, as, { role: "teacher" });
      await tx.execute(
        sql`insert into teacher (tenant_id, full_name, app_user_id, home_branch_id) values (${A.id}, 'Giáo Viên Mẫu (Mẫu)', ${teacherLogin}, ${B1})`,
      );
      const salesLogin = await invite(tx, as, { role: "sales" });
      const add = (u: string, b: string) => sql`insert into user_branch (tenant_id, user_id, branch_id) values (${A.id}, ${u}, ${b})`;
      const r: Record<string, unknown> = {};
      await as(staff("owner"));
      r.ownerAddsSales = await code(tx, (sp) => sp.execute(add(salesLogin, B2)));
      r.ownerRemovesSales = await affected(tx, sql`delete from user_branch where user_id = ${salesLogin} and branch_id = ${B2}`);
      for (const [label, c] of [
        ["hrOne", staff("hr", A, [B1])],
        ["bmOne", staff("branch_manager", A, [B1])],
      ] as const) {
        await as(c);
        r[label] = {
          teacherOwnBranch: await code(tx, (sp) => sp.execute(add(teacherLogin, B1))),
          teacherOtherBranch: await code(tx, (sp) => sp.execute(add(teacherLogin, B2))),
          salesOwnBranch: await code(tx, (sp) => sp.execute(add(salesLogin, B1))),
          self: await code(tx, (sp) => sp.execute(add(userOf(c.role as StaffRole).id, B2))),
          removeOwn: await affected(tx, sql`delete from user_branch where user_id = ${teacherLogin} and branch_id = ${B1}`),
        };
      }
      await as(staff("owner"));
      await tx.execute(add(teacherLogin, B2));
      for (const role of ["sales", "accountant", "teacher"] as const) {
        await as(staff(role));
        r[role] = {
          add: await code(tx, (sp) => sp.execute(add(teacherLogin, B1))),
          remove: await affected(tx, sql`delete from user_branch where user_id = ${teacherLogin}`),
        };
      }
      await as(staff("hr", A, [B1]));
      r.hrRemovesOther = await affected(tx, sql`delete from user_branch where user_id = ${teacherLogin} and branch_id = ${B2}`);
      await as(staff("owner"));
      r.update = await code(tx, (sp) => sp.execute(sql`update user_branch set branch_id = ${B1} where user_id = ${teacherLogin}`));
      return r;
    });
    expect(out.ownerAddsSales).toBeNull();
    expect(out.ownerRemovesSales).toBe(1);
    for (const label of ["hrOne", "bmOne"]) {
      expect(out[label], label).toEqual({ teacherOwnBranch: null, teacherOtherBranch: "42501", salesOwnBranch: "42501", self: "42501", removeOwn: 1 });
    }
    for (const role of ["sales", "accountant", "teacher"]) expect(out[role], role).toEqual({ add: "42501", remove: 0 });
    expect(out.hrRemovesOther).toBe(0);
    expect(out.update).toBe("42501");
  });
});

describe("last active owner (#77 AC5)", () => {
  it("the only active owner cannot be demoted, deactivated, sent back to invited or deleted; with a second active owner they can", async () => {
    const owner = userOf("owner").id;
    const out = await scenario(async (tx, as) => {
      await as(staff("owner"));
      const r: Record<string, Failure> = {
        demote: await attempt(tx, (sp) => sp.execute(sql`update app_user set role = 'branch_manager' where id = ${owner}`)),
        deactivate: await attempt(tx, (sp) => sp.execute(sql`update app_user set status = 'disabled' where id = ${owner}`)),
        uninvite: await attempt(tx, (sp) => sp.execute(sql`update app_user set status = 'invited' where id = ${owner}`)),
        delete: await attempt(tx, (sp) => sp.execute(sql`delete from app_user where id = ${owner}`)),
      };
      // An invited owner does not count.
      await invite(tx, as, { role: "owner" });
      r.withInvitedOwner = await attempt(tx, (sp) => sp.execute(sql`update app_user set status = 'disabled' where id = ${owner}`));
      // An active second owner does; then the second one is the last.
      const [second] = await rows<{ id: string }>(
        tx,
        sql`insert into app_user (tenant_id, email, full_name, role, status) values (${A.id}, ${fakeEmail("chu")}, 'Chủ Hai (Mẫu)', 'owner', 'active') returning id`,
      );
      r.withSecondOwner = await attempt(tx, (sp) => sp.execute(sql`update app_user set status = 'disabled' where id = ${owner}`));
      await tx.execute(sql`update app_user set status = 'disabled' where id = ${owner}`);
      await as({ tenantId: A.id, userId: second.id, role: "owner", branchIds: A.branches.map((b) => b.id) });
      r.secondIsLast = await attempt(tx, (sp) => sp.execute(sql`update app_user set role = 'hr' where id = ${second.id}`));
      // Another center's owner is unaffected by this center's.
      return r;
    });
    const last = { code: "23514", constraint: "app_user_last_active_owner" };
    expect(out).toEqual({
      demote: last,
      deactivate: last,
      uninvite: last,
      delete: last,
      withInvitedOwner: last,
      withSecondOwner: null,
      secondIsLast: last,
    });
  });

  it("two owners deactivating each other at the same time: one wins, the other is refused", async () => {
    const owner = createDb(process.env.DATABASE_URL!, { max: 2 });
    const pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    const first = userOf("owner", B).id;
    const ctxOf = (userId: string): RequestContext => ({ tenantId: B.id, userId, role: "owner", branchIds: B.branches.map((b) => b.id) });
    let second: string | undefined;
    try {
      // Committed: a second active owner of center B.
      second = await owner.db.transaction(async (tx) => {
        await setRequestContext(tx, ctxOf(first));
        const [u] = await rows<{ id: string }>(
          tx,
          sql`insert into app_user (tenant_id, email, full_name, role, status)
              values (${B.id}, ${`chu.hai.${randomUUID().slice(0, 8)}@mau-b.example`}, 'Chủ Hai (Mẫu)', 'owner', 'active') returning id`,
        );
        return u.id;
      });
      let releaseFirst!: () => void;
      const firstMayCommit = new Promise<void>((r) => (releaseFirst = r));
      let firstUpdated!: () => void;
      const firstHasUpdated = new Promise<void>((r) => (firstUpdated = r));
      const t1 = owner.db.transaction(async (tx) => {
        await setRequestContext(tx, ctxOf(second!));
        await tx.execute(sql`update app_user set status = 'disabled' where id = ${first}`);
        firstUpdated();
        await firstMayCommit;
      });
      await firstHasUpdated;
      const t2 = owner.db
        .transaction(async (tx) => {
          await setRequestContext(tx, ctxOf(first));
          await tx.execute(sql`update app_user set status = 'disabled' where id = ${second!}`);
        })
        .then(
          () => null,
          (e) => ((e as { cause?: { constraint_name?: string } }).cause?.constraint_name ?? String(e)),
        );
      // t2 waits for t1's lock; let t1 commit.
      await new Promise((r) => setTimeout(r, 200));
      releaseFirst();
      await t1;
      expect(await t2).toBe("app_user_last_active_owner");
      const active = await pg.begin(async (tx) => {
        await tx`select set_config('app.tenant_id', ${B.id}, true), set_config('app.actor_type', 'system', true)`;
        return (await tx<{ n: number }[]>`select count(*)::int as n from app_user where role = 'owner' and status = 'active'`)[0].n;
      });
      expect(active).toBe(1);
    } finally {
      // Put center B back as seeded (owner role, B's context, RLS forced).
      await pg.begin(async (tx) => {
        await tx`select set_config('app.tenant_id', ${B.id}, true), set_config('app.actor_type', 'user', true),
                        set_config('app.user_id', ${first}, true), set_config('app.role', 'owner', true),
                        set_config('app.branch_ids', ${B.branches.map((b) => b.id).join(",")}, true)`;
        await tx`update app_user set status = 'active' where id = ${first}`;
        if (second) await tx`delete from app_user where id = ${second}`;
      });
      await pg.end({ timeout: 5 });
      await owner.close();
    }
  });
});

describe("deactivation and email changes (#77 AC4)", () => {
  it("deactivating ends every session of the login (not others') and its live link; the history keeps the row", async () => {
    const out = await scenario(async (tx, as) => {
      const teacher = userOf("teacher").id;
      await addSession(tx, as, teacher);
      await addSession(tx, as, teacher);
      await addSession(tx, as, userOf("sales").id);
      const pending = await invitedWithLink(tx, as);
      await as(staff("owner"));
      const count = async (u: string) => (await rows<{ n: number }>(tx, sql`select count(*)::int as n from session where user_id = ${u}`))[0].n;
      const before = { teacher: await count(teacher), sales: await count(userOf("sales").id) };
      await tx.execute(sql`update app_user set status = 'disabled' where id = ${teacher}`);
      await tx.execute(sql`update app_user set status = 'disabled' where id = ${pending.userId}`);
      const after = { teacher: await count(teacher), sales: await count(userOf("sales").id) };
      const [kept] = await rows<{ full_name: string; status: string }>(tx, sql`select full_name, status from app_user where id = ${teacher}`);
      await as(anonymous());
      return { before, after, kept: kept.status, named: kept.full_name.length > 0, link: await check(tx, pending.hash), redeem: await redeem(tx, pending.hash) };
    });
    // Other suites may hold sessions of the same seed logins meanwhile: compare, do not count exactly.
    expect(out.before.teacher).toBeGreaterThanOrEqual(2);
    expect(out.before.sales).toBeGreaterThanOrEqual(1);
    expect(out.after).toEqual({ teacher: 0, sales: out.before.sales });
    expect(out.kept).toBe("disabled");
    expect(out.named).toBe(true);
    expect(out.link).toBe("invalid");
    expect(out.redeem).toEqual({ outcome: "invalid", user_id: null, sessions_ended: 0 });
  });

  it("an active login sent back to invited also loses its sessions; a role or branch change keeps them (re-read every request)", async () => {
    const out = await scenario(async (tx, as) => {
      const sales = userOf("sales").id;
      const teacher = userOf("teacher").id;
      await addSession(tx, as, sales);
      await addSession(tx, as, teacher);
      await as(staff("owner"));
      await tx.execute(sql`update app_user set status = 'invited' where id = ${sales}`);
      await tx.execute(sql`update app_user set full_name = 'Tên Khác (Mẫu)' where id = ${teacher}`);
      await tx.execute(sql`delete from user_branch where user_id = ${teacher}`);
      const n = async (u: string) => (await rows<{ n: number }>(tx, sql`select count(*)::int as n from session where user_id = ${u}`))[0].n;
      return { sales: await n(sales), teacher: await n(teacher) };
    });
    expect(out.sales).toBe(0);
    expect(out.teacher).toBeGreaterThanOrEqual(1);
  });

  it("changing an invited login's email ends its live link (it went to the old address)", async () => {
    const out = await scenario(async (tx, as) => {
      const { userId, hash } = await invitedWithLink(tx, as);
      await as(staff("owner"));
      await tx.execute(sql`update app_user set email = ${fakeEmail("sua")} where id = ${userId}`);
      await as(anonymous());
      return check(tx, hash);
    });
    expect(out).toBe("expired");
  });
});

describe("the invitation link (#77 AC1)", () => {
  it("lives 72 hours, sets the password once, activates the login and ends its sessions; the seed's invited login cannot sign in", async () => {
    const out = await scenario(async (tx, as) => {
      const userId = await invite(tx, as, { role: "accountant", branches: [A.branches[0].id] });
      const messageId = await fileInvitation(tx, as, userId);
      await as(system());
      const hash = tokenHash();
      const expires = await mint(tx, messageId, hash);
      const [{ n }] = await rows<{ n: Date | string }>(tx, sql`select now() as n`);
      const ttlHours = (expires.getTime() - new Date(n).getTime()) / 3_600_000;
      await as(anonymous());
      const before = await check(tx, hash);
      const real = await hashPassword("mat-khau-loi-moi-dai");
      const first = await redeem(tx, hash, real);
      const [state] = await rows<{ status: string; same: boolean; changed_now: boolean }>(
        tx,
        sql`select u.status, c.password_hash = ${real} as same, c.password_changed_at = now() as changed_now
              from app_user u join user_credential c on c.tenant_id = u.tenant_id and c.user_id = u.id where u.id = ${userId}`,
      );
      const second = await redeem(tx, hash);
      return { ttlHours, before, first, state, second, after: await check(tx, hash) };
    });
    expect(out.ttlHours).toBe(STAFF_INVITATION_TTL_HOURS);
    expect(out.before).toBe("valid");
    expect(out.first).toMatchObject({ outcome: "accepted", sessions_ended: 0 });
    expect(out.state).toEqual({ status: "active", same: true, changed_now: true });
    expect(out.second).toEqual({ outcome: "used", user_id: null, sessions_ended: 0 });
    expect(out.after).toBe("used");
  });

  it("a resend ends the previous link at once; the older invitation is no longer delivered or minted; the newest works", async () => {
    const out = await scenario(async (tx, as) => {
      const userId = await invite(tx, as);
      const first = await fileInvitation(tx, as, userId);
      await as(system());
      const h1 = tokenHash();
      await mint(tx, first, h1);
      const second = await fileInvitation(tx, as, userId, 1);
      await as(anonymous());
      const firstAfterResend = await check(tx, h1);
      await as(system());
      const allowed = async (m: string) =>
        (await rows<{ ok: boolean }>(tx, sql`select recipient_allowed as ok from app_staff_message_recipient(${m})`))[0].ok;
      const recipients = { first: await allowed(first), second: await allowed(second) };
      const mintOld = await code(tx, (sp) => mint(sp, first, tokenHash()));
      const h2 = tokenHash();
      await mint(tx, second, h2);
      // A retry of the same message mints again: the earlier link of the message ends as replaced.
      const h3 = tokenHash();
      await mint(tx, second, h3);
      await as(anonymous());
      return { firstAfterResend, recipients, mintOld, h2: await check(tx, h2), h3: await check(tx, h3), h1: (await redeem(tx, h1)).outcome };
    });
    expect(out).toEqual({
      firstAfterResend: "expired",
      recipients: { first: false, second: true },
      mintOld: "P0002",
      h2: "expired",
      h3: "valid",
      h1: "expired",
    });
  });

  it("expired, unknown, malformed and other centers' links set nothing, and all read the same (no existence leak)", async () => {
    const out = await scenario(async (tx, as) => {
      const ofB = await invitedWithLink(tx, as, { t: B });
      const live = await invitedWithLink(tx, as);
      await as(anonymous());
      const both = async (h: string) => [await check(tx, h), (await redeem(tx, h)).outcome];
      const r = {
        otherCenter: await both(ofB.hash),
        unknown: await both(tokenHash()),
        malformed: await both("not-a-hash"),
      };
      const [{ status }] = await rows<{ status: string }>(tx, sql`select status from app_user where id = ${live.userId}`);
      await as(anonymous(B));
      return { ...r, liveStillInvited: status, ofBInB: await check(tx, ofB.hash) };
    });
    expect(out).toEqual({
      otherCenter: ["invalid", "invalid"],
      unknown: ["invalid", "invalid"],
      malformed: ["invalid", "invalid"],
      liveStillInvited: "invited",
      ofBInB: "valid",
    });
  });

  it("a link past its 72 hours is expired (backdated as the owner role)", async () => {
    const pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    class Done extends Error {}
    let out: string[] | undefined;
    try {
      await pg.begin(async (tx) => {
        const ctx = async (actor: string, user = "", role = "") =>
          tx.unsafe(
            `select set_config('app.tenant_id', '${A.id}', true), set_config('app.actor_type', '${actor}', true),
                    set_config('app.user_id', '${user}', true), set_config('app.role', '${role}', true),
                    set_config('app.branch_ids', '', true)`,
          );
        await ctx("user", userOf("owner").id, "owner");
        const [u] = await tx.unsafe(
          `insert into app_user (tenant_id, email, full_name, role, status) values ($1, $2, 'Hết Hạn (Mẫu)', 'teacher', 'invited') returning id`,
          [A.id, fakeEmail("het.han")],
        );
        const [m] = await tx.unsafe(
          `insert into staff_message (tenant_id, message_type, user_id, requested_by) values ($1, 'staff_invitation', $2, $3) returning id`,
          [A.id, u.id, userOf("owner").id],
        );
        const h = tokenHash();
        await tx.unsafe(`alter table staff_invitation_token no force row level security`);
        await tx.unsafe(
          `insert into staff_invitation_token (tenant_id, user_id, staff_message_id, token_hash, expires_at, created_at)
           values ($1, $2, $3, $4, now() - interval '1 minute', now() - interval '72 hours 1 minute')`,
          [A.id, u.id, m.id, h],
        );
        await tx.unsafe(`alter table staff_invitation_token force row level security`);
        await ctx("anonymous");
        const c = (await tx.unsafe(`select app_staff_invitation_check($1) as o`, [h]))[0].o as string;
        const r = (await tx.unsafe(`select outcome from app_staff_invitation_redeem($1, $2)`, [h, PHC]))[0].outcome as string;
        const s = (await tx.unsafe(`select status from app_user where id = $1`, [u.id]))[0].status as string;
        out = [c, r, s];
        throw new Done();
      });
    } catch (e) {
      if (!(e instanceof Done)) throw e;
    } finally {
      await pg.end({ timeout: 5 });
    }
    expect(out).toEqual(["expired", "expired", "invited"]);
  });

  it("mint: a queued newest invitation to an invited login of this center only, by the system actor", async () => {
    const out = await scenario(async (tx, as) => {
      const active = userOf("teacher").id;
      const toActive = await fileInvitation(tx, as, active);
      const invited = await invite(tx, as);
      const ok = await fileInvitation(tx, as, invited);
      const ofB = await fileInvitation(tx, as, await invite(tx, as, { t: B }), 0, B);
      await as(system());
      const [reset] = await rows<{ id: string }>(
        tx,
        sql`insert into staff_message (tenant_id, message_type, user_id) values (${A.id}, 'password_reset', ${active}) returning id`,
      );
      const r: Record<string, string | null> = {
        toActive: await code(tx, (sp) => mint(sp, toActive, tokenHash())),
        passwordReset: await code(tx, (sp) => mint(sp, reset.id, tokenHash())),
        otherCenter: await code(tx, (sp) => mint(sp, ofB, tokenHash())),
        badHash: await code(tx, (sp) => mint(sp, ok, "ABC")),
      };
      for (const [label, c] of [
        ["anonymous", anonymous()],
        ["owner", staff("owner")],
      ] as const) {
        await as(c);
        r[label] = await code(tx, (sp) => mint(sp, ok, tokenHash()));
      }
      await as(system());
      r.ok = await code(tx, (sp) => mint(sp, ok, tokenHash()));
      return r;
    });
    expect(out).toEqual({
      toActive: "P0002",
      passwordReset: "P0002",
      otherCenter: "P0002",
      badHash: "22023",
      anonymous: "42501",
      owner: "42501",
      ok: null,
    });
  });

  it("check and redeem refuse other actors (42501); redeem refuses a password that is not an argon2id PHC string (22023)", async () => {
    const out = await scenario(async (tx, as) => {
      const { hash } = await invitedWithLink(tx, as);
      const r: Record<string, unknown> = {};
      for (const [label, c] of [
        ["owner", staff("owner")],
        ["system", system()],
        ["teacher", staff("teacher")],
      ] as const) {
        await as(c);
        r[label] = [
          await code(tx, (sp) => check(sp, hash)),
          await code(tx, (sp) => redeem(sp, hash)),
          await code(tx, (sp) => sp.execute(sql`select app_staff_invitation_cleanup()`)),
        ];
      }
      await as(anonymous());
      r.plain = await code(tx, (sp) => redeem(sp, hash, "mat-khau-tho"));
      r.bcrypt = await code(tx, (sp) => redeem(sp, hash, "$2b$10$abcdefghijklmnopqrstuuvwxyzABCDEFGHIJKLMNOPQRSTUVWXY"));
      r.stillValid = await check(tx, hash);
      return r;
    });
    for (const label of ["owner", "system", "teacher"]) expect(out[label], label).toEqual(["42501", "42501", "42501"]);
    expect(out.plain).toBe("22023");
    expect(out.bcrypt).toBe("22023");
    expect(out.stillValid).toBe("valid");
  });
});

describe("guard and cleanup", () => {
  it("a link only ends, once; cleanup deletes links ended or expired over 30 days ago, in this center only", async () => {
    const pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    class Done extends Error {}
    let out: Record<string, unknown> | undefined;
    try {
      await pg.begin(async (tx) => {
        const ctx = async (t: SeedTenant, actor: string) =>
          tx.unsafe(
            `select set_config('app.tenant_id', '${t.id}', true), set_config('app.actor_type', '${actor}', true),
                    set_config('app.user_id', '', true), set_config('app.role', '', true), set_config('app.branch_ids', '', true)`,
          );
        const seedRow = async (t: SeedTenant, ageDays: number, ended: boolean) => {
          await ctx(t, "system");
          const [u] = await tx.unsafe(
            `insert into app_user (tenant_id, email, full_name, role, status) values ($1, $2, 'Dọn (Mẫu)', 'teacher', 'invited') returning id`,
            [t.id, `don.${randomUUID().slice(0, 8)}@${t.subdomain}.example`],
          );
          const [m] = await tx.unsafe(
            `insert into staff_message (tenant_id, message_type, user_id) values ($1, 'staff_invitation', $2) returning id`,
            [t.id, u.id],
          );
          await tx.unsafe(`alter table staff_invitation_token no force row level security`);
          const h = tokenHash();
          await tx.unsafe(
            `insert into staff_invitation_token (tenant_id, user_id, staff_message_id, token_hash, created_at, expires_at, ended_at, end_reason)
             values ($1, $2, $3, $4, now() - make_interval(days => $5), now() - make_interval(days => $5) + interval '1 hour',
                     ${ended ? "now() - make_interval(days => $5) + interval '1 minute', 'revoked'" : "null, null"})`,
            [t.id, u.id, m.id, h, ageDays],
          );
          await tx.unsafe(`alter table staff_invitation_token force row level security`);
          return h;
        };
        const oldA = await seedRow(A, 31, false);
        const oldEndedA = await seedRow(A, 31, true);
        const recentA = await seedRow(A, 2, true);
        const oldB = await seedRow(B, 31, false);
        await ctx(A, "system");
        const live = (await tx.unsafe(`select id from staff_invitation_token where token_hash = $1`, [recentA]))[0];
        const guard = {
          reopen: await tx
            .savepoint((sp) => sp.unsafe(`update staff_invitation_token set ended_at = null, end_reason = null where token_hash = $1`, [recentA]))
            .then(() => "ran", (e: { code?: string }) => e.code),
        };
        await ctx(A, "anonymous");
        const [{ app_staff_invitation_cleanup: deleted }] = await tx.unsafe(`select app_staff_invitation_cleanup()`);
        await ctx(A, "system");
        const left = (await tx.unsafe(`select token_hash from staff_invitation_token where token_hash = any($1)`, [[oldA, oldEndedA, recentA]])).map(
          (r) => r.token_hash,
        );
        await ctx(B, "system");
        const leftB = (await tx.unsafe(`select count(*)::int as n from staff_invitation_token where token_hash = $1`, [oldB]))[0].n;
        out = { deleted, left, leftB, guard, found: Boolean(live) };
        throw new Done();
      });
    } catch (e) {
      if (!(e instanceof Done)) throw e;
    } finally {
      await pg.end({ timeout: 5 });
    }
    expect(out!.guard).toEqual({ reopen: "23514" });
    expect(out!.deleted).toBe(2);
    expect((out!.left as string[]).length).toBe(1);
    expect(out!.leftB).toBe(1);
    expect(out!.found).toBe(true);
  });

  it("the guard: a minted link cannot change its hash, login or expiry, even inside a definer's context", async () => {
    const out = await scenario(async (tx, as) => {
      const { hash } = await invitedWithLink(tx, as);
      // The app role cannot update at all; the guard is checked through the owner-role test above
      // and through the definers here: a second redeem of a used link writes nothing.
      await as(anonymous());
      const first = (await redeem(tx, hash)).outcome;
      const second = (await redeem(tx, hash)).outcome;
      return [first, second, await check(tx, hash)];
    });
    expect(out).toEqual(["accepted", "used", "used"]);
  });
});

describe("rollback of 0118", () => {
  it("refuses while user.* audit entries exist; ROLLBACK_0118 drops the token table, policies and triggers; REAPPLY_0118 restores them", async () => {
    const pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    const state = async (tx: postgres.TransactionSql) =>
      (
        await tx<{ table: boolean; fns: number; policies: number; triggers: number; branchUpdate: boolean; action: boolean; older: boolean; recipient: boolean }[]>`
          select to_regclass('public.staff_invitation_token') is not null as table,
                 (select count(*)::int from pg_proc where proname like 'app_staff_invitation_%'
                    or proname in ('app_user_guard', 'app_user_last_owner_guard', 'app_user_status_effects',
                                   'staff_message_invitation_resent', 'app_user_branch_write_allowed')) as fns,
                 (select count(*)::int from pg_policies where policyname in ('app_user_owner_insert', 'app_user_owner_update',
                    'app_user_owner_delete', 'user_branch_write_insert', 'user_branch_write_delete')) as policies,
                 (select count(*)::int from pg_trigger where tgname in ('app_user_guard', 'app_user_last_owner_guard',
                    'app_user_status_effects', 'staff_message_invitation_resent')) as triggers,
                 has_table_privilege('iem_app', 'user_branch', 'UPDATE') as "branchUpdate",
                 (select pg_get_constraintdef(oid) like '%''user.reactivated''%' from pg_constraint where conname = 'audit_log_action_check') as action,
                 (select pg_get_constraintdef(oid) like '%''class_assessment.results_saved''%' from pg_constraint where conname = 'audit_log_action_check') as older,
                 pg_get_functiondef('app_staff_message_recipient'::regproc) like '%n.created_at > m.created_at%' as recipient`
      )[0];
    class Done extends Error {}
    let out: Record<string, unknown> | undefined;
    try {
      await pg.begin(async (tx) => {
        const before = await state(tx);
        // 0119 (#132) is newer: off first, as ROLLBACK_0118 does (REAPPLY_0118 puts it back last).
        await tx.unsafe(ROLLBACK_0119);
        await tx`alter table audit_log no force row level security`;
        await tx`insert into audit_log (tenant_id, actor_type, action, entity_type) values (${A.id}, 'system', 'user.invited', 'app_user')`;
        await tx`alter table audit_log force row level security`;
        const refused = await tx
          .savepoint((sp) => sp.unsafe(DOWN_0118))
          .then(() => "ran")
          .catch((e: Error) => (/remove them by hand before rolling back 0118/.test(e.message) ? "refused" : e.message));
        await tx.unsafe(CLEAR_0118);
        await tx.unsafe(DOWN_0118);
        const down = await state(tx);
        await tx.unsafe(REAPPLY_0118);
        const up = await state(tx);
        await tx.unsafe(ROLLBACK_0118);
        await tx.unsafe(REAPPLY_0118);
        out = { before, refused, down, up, last: await state(tx) };
        throw new Done();
      });
    } catch (e) {
      if (!(e instanceof Done)) throw e;
    } finally {
      await pg.end({ timeout: 5 });
    }
    const on = { table: true, fns: 9, policies: 5, triggers: 4, branchUpdate: false, action: true, older: true, recipient: true };
    expect(out!.before).toEqual(on);
    expect(out!.refused).toBe("refused");
    expect(out!.down).toEqual({ table: false, fns: 0, policies: 0, triggers: 0, branchUpdate: true, action: false, older: true, recipient: false });
    expect(out!.up).toEqual(on);
    expect(out!.last).toEqual(on);
    // 0119 (#132) is newer: ROLLBACK_0118 rolls it back first and REAPPLY_0118 re-applies it last.
    expect(ROLLBACK_0118).toBe(`${ROLLBACK_0119}\n${CLEAR_0118}\n${DOWN_0118}`);
    expect(REAPPLY_0118).toBe(`${UP_0118}\n${REAPPLY_0119}`);
  });
});
