// Staff user administration, application side (issue #77, ADR 0004 §10, migration 0118) against a
// real database as the APP role: create, duplicate email, the same email in another center, role
// and branch changes with their audit entries, the last-owner refusal, deactivation (sessions
// end), resend (the old link ends), reactivation, and accepting an invitation. The SQL guards are
// tested on their own in staff-invitation.test.ts. Each test makes its own fake logins (own
// emails) in the first seed center and removes them; committed data, so the app's own
// transactions run.
import { randomInt, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext } from "@/db/context";
import { withSystemActor, withTenant } from "@/db/tenant";
import { linkedTeacherProfiles } from "@/features/teachers/service";
import { createUser, deactivateUser, listUsers, reactivateUser, resendInvitation, updateUser, type UserItem } from "@/features/users/service";
import { ForbiddenError } from "@/lib/permissions/map";
import { createSession, validateSessionToken } from "@/lib/auth/session";
import { deleteExpiredSessionsAndAttempts, signInWithPassword } from "@/lib/auth/sign-in";
import { mintInvitationLink } from "@/lib/auth/staff-invitation/minter";
import { acceptInvitation, checkInvitationToken } from "@/lib/auth/staff-invitation/service";
import type { StaffJobSender } from "@/lib/messaging/staff-message/jobs";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
type T = typeof A;
const ctxOf = (t: T, role: "owner" | "branch_manager" | "accountant" | "hr" | "sales" | "teacher" = "owner"): RequestContext & { role: string; userId: string } => {
  const u = t.users.find((x) => x.role === role)!;
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : [t.branches[0].id] } as never;
};
const PASSWORD = "MatKhauMoi#2026-y";
const HMAC_KEY = "db-test-only-email-hmac-key-0123456789";

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 3 });
});

const rows = async <R,>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as R[];
const hex4 = () => (1 + randomInt(0xffff)).toString(16);
const freshIp = () => `2001:db8:${hex4()}:${hex4()}::${hex4()}`;
const emailOf = (tag: string) => `${tag}-${randomUUID()}@mau-a.example`;

function recordingJobs() {
  const sent: { tenantId: string; staffMessageId: string }[] = [];
  const jobs: StaffJobSender = {
    async sendStaffDeliver(_tx, payload) {
      sent.push({ tenantId: payload.tenantId, staffMessageId: payload.staffMessageId });
    },
  };
  return { jobs, sent };
}

const made: { t: T; id: string }[] = [];
const B1 = A.branches[0].id;
const B2 = A.branches[1].id;

/** Runs a service call as the owner of center `t` in its own committed transaction. */
function asOwner<R>(fn: (tx: Tx, ctx: ReturnType<typeof ctxOf>) => Promise<R>, t: T = A, ctx = ctxOf(t)): Promise<R> {
  return withTenant(ctx, (tx) => fn(tx, ctx), app.db);
}

async function create(input: { email?: string; role?: string; branchIds?: string[]; fullName?: string }, t: T = A) {
  const { jobs, sent } = recordingJobs();
  const email = input.email ?? emailOf("moi");
  const result = await asOwner(
    (tx, ctx) => createUser({ tx, jobs, request: { ip: freshIp(), userAgent: "vitest" } }, ctx, { fullName: input.fullName ?? "Người Dùng Mẫu", email, role: input.role ?? "accountant", branchIds: input.branchIds ?? [B1] }),
    t,
  );
  if (result.ok) made.push({ t, id: result.data.id });
  return { result, email, sent, jobs };
}

const userRow = (id: string, t: T = A) =>
  asOwner((tx) => rows<{ id: string; email: string; role: string; status: string; version: number; full_name: string }>(tx, sql`select id, email, role, status, version, full_name from app_user where id = ${id}`), t).then((r) => r[0]);
const branchesOf = (id: string) => asOwner((tx) => rows<{ branch_id: string }>(tx, sql`select branch_id from user_branch where user_id = ${id}`)).then((r) => r.map((x) => x.branch_id).sort());
const messagesOf = (userId: string) =>
  withSystemActor(A.id, (tx) => rows<{ id: string; status: string; message_type: string }>(tx, sql`select id, status, message_type from staff_message where user_id = ${userId} order by created_at, id`), app.db);
const auditOf = (userId: string) =>
  asOwner((tx) => rows<{ action: string; actor_type: string; actor_user_id: string | null; data: Record<string, unknown> | null }>(tx, sql`select action, actor_type, actor_user_id, data from audit_log where entity_type = 'app_user' and entity_id = ${userId} and action like 'user.%' order by id`));
const mint = (messageId: string) => withSystemActor(A.id, (tx) => mintInvitationLink(messageId, tx, { rootDomain: "example.test" }), app.db);
const tokenOf = (link: string) => link.slice(link.lastIndexOf("/") + 1);
const check = (token: string) => checkInvitationToken({ tenantId: A.id, token }, { db: app.db });
const accept = (token: string, password = PASSWORD) => acceptInvitation({ tenantId: A.id, token, password, request: { ip: freshIp(), userAgent: "vitest" } }, { db: app.db });
const signIn = (email: string, password: string) =>
  signInWithPassword(
    { tenantId: A.id, email, password, request: { ip: freshIp(), userAgent: "vitest" } },
    { db: app.db, hmacKey: HMAC_KEY, limits: { maxFailuresPerIp: 5, maxFailuresPerEmail: 5, windowMs: 15 * 60 * 1000 } },
  );

afterAll(async () => {
  const pool = createDb(process.env.DATABASE_URL!, { max: 1 });
  try {
    for (const { t, id } of made) {
      // Owner role: the app role never deletes a login, and a temporary owner may be the last active one.
      await withTenant(ctxOf(t), (tx) => tx.execute(sql`delete from app_user where tenant_id = ${t.id} and id = ${id}`), pool.db).catch(() => undefined);
    }
  } finally {
    await pool.close();
  }
  await app?.close();
  // The audit entries are committed; remove them so the rollback tests of older migrations see none.
  const owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
  try {
    await owner.begin(async (tx) => {
      await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY`);
      await tx.unsafe(`DELETE FROM audit_log WHERE action LIKE 'user.%'`);
      await tx.unsafe(`ALTER TABLE audit_log FORCE ROW LEVEL SECURITY`);
    });
  } finally {
    await owner.end({ timeout: 5 });
  }
});

describe("createUser (AC1, AC2)", () => {
  it("adds an invited login with its branches, files the invitation and audits it without the name or email", async () => {
    const { result, email, sent } = await create({ email: `  ${emailOf("Moi").toUpperCase()} `, role: "accountant", branchIds: [B1, B2] });
    expect(result.ok).toBe(true);
    const id = result.ok ? result.data.id : "";
    const row = await userRow(id);
    expect(row).toMatchObject({ role: "accountant", status: "invited", full_name: "Người Dùng Mẫu" });
    expect(row.email).toBe(row.email.trim().toLowerCase());
    expect(email.length).toBeGreaterThan(0);
    expect(await branchesOf(id)).toEqual([B1, B2].sort());
    const msgs = await messagesOf(id);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({ status: "queued", message_type: "staff_invitation" });
    expect(sent).toEqual([{ tenantId: A.id, staffMessageId: msgs[0].id }]);
    const audit = await auditOf(id);
    expect(audit.map((a) => a.action)).toEqual(["user.invited"]);
    expect(audit[0].actor_user_id).toBe(ctxOf(A).userId);
    expect(audit[0].data).toEqual({ role: "accountant", branchIds: [B1, B2] });
    expect(JSON.stringify(audit)).not.toContain("@");
    expect(JSON.stringify(audit)).not.toContain("Người Dùng Mẫu");
  });

  it("an owner holds every branch: no user_branch rows even when some are sent", async () => {
    const { result } = await create({ role: "owner", branchIds: [B1] });
    const id = result.ok ? result.data.id : "";
    expect(await branchesOf(id)).toEqual([]);
    expect((await auditOf(id))[0].data).toEqual({ role: "owner", branchIds: [] });
  });

  it("any other role needs a branch; nothing is written when it is missing or foreign", async () => {
    const none = await create({ role: "sales", branchIds: [], email: emailOf("khong") });
    expect(none.result).toMatchObject({ ok: false, error: { code: "users.branch_required", fields: { branchIds: "users.branch_required" } } });
    expect(await asOwner((tx) => rows(tx, sql`select 1 from app_user where email = ${none.email}`))).toHaveLength(0);
    const foreign = await create({ role: "sales", branchIds: [B.branches[0].id], email: emailOf("la") });
    expect(foreign.result).toMatchObject({ ok: false, error: { code: "validation.invalid", fields: { branchIds: "validation.invalid" } } });
  });

  it("refuses a bad email or name with field errors", async () => {
    const r = await create({ email: "khong-phai-email", fullName: "   " });
    expect(r.result).toMatchObject({ ok: false, error: { code: "validation.invalid", fields: { email: "users.invalid_email", fullName: "validation.required" } } });
  });

  it("refuses an email already used in the center, whatever its case, and keeps the request usable", async () => {
    const first = await create({ email: emailOf("trung") });
    expect(first.result.ok).toBe(true);
    const { jobs } = recordingJobs();
    await asOwner(async (tx, ctx) => {
      const dup = await createUser({ tx, jobs }, ctx, { fullName: "Người Khác", email: ` ${first.email.toUpperCase()} `, role: "hr", branchIds: [B1] });
      expect(dup).toMatchObject({ ok: false, error: { code: "users.email_taken", fields: { email: "users.email_taken" } } });
      // The failed insert ran in a savepoint: the transaction still works.
      expect(await rows(tx, sql`select 1`)).toHaveLength(1);
    });
  });

  it("allows the same email in another center", async () => {
    const email = emailOf("hai-trung-tam");
    const a = await create({ email });
    const b = await create({ email, branchIds: [B.branches[0].id] }, B);
    expect(a.result.ok).toBe(true);
    expect(b.result.ok).toBe(true);
  });

  it("is refused for every role but the owner (403), before anything is read", async () => {
    for (const role of ["branch_manager", "accountant", "hr", "sales", "teacher"] as const) {
      const ctx = ctxOf(A, role);
      await expect(
        withTenant(ctx, (tx) => createUser({ tx }, ctx, { fullName: "X", email: emailOf("x"), role: "owner", branchIds: [] }), app.db),
      ).rejects.toBeInstanceOf(ForbiddenError);
      await expect(withTenant(ctx, (tx) => listUsers({ tx }, ctx), app.db)).rejects.toBeInstanceOf(ForbiddenError);
    }
  });
});

describe("updateUser (AC3)", () => {
  async function fresh(role = "accountant", branchIds = [B1]) {
    const c = await create({ role, branchIds });
    const id = c.result.ok ? c.result.data.id : "";
    return { id, email: c.email, row: await userRow(id) };
  }
  const update = (id: string, version: number, body: Record<string, unknown>) =>
    asOwner((tx, ctx) => updateUser({ tx, request: { ip: freshIp(), userAgent: "vitest" } }, ctx, { id, version, ...body }));

  it("a role change is audited with the old and the new role", async () => {
    const u = await fresh();
    const r = await update(u.id, u.row.version, { fullName: "Người Dùng Mẫu", email: u.row.email, role: "hr", branchIds: [B1] });
    expect(r.ok).toBe(true);
    expect((await userRow(u.id)).role).toBe("hr");
    const audit = (await auditOf(u.id)).filter((a) => a.action !== "user.invited");
    expect(audit.map((a) => a.action)).toEqual(["user.role_changed"]);
    expect(audit[0].data).toEqual({ oldRole: "accountant", newRole: "hr" });
  });

  it("a branch change adds and removes rows and is audited with the old and the new ids", async () => {
    const u = await fresh("sales", [B1]);
    expect((await update(u.id, u.row.version, { fullName: "Người Dùng Mẫu", email: u.row.email, role: "sales", branchIds: [B2] })).ok).toBe(true);
    expect(await branchesOf(u.id)).toEqual([B2]);
    const audit = (await auditOf(u.id)).filter((a) => a.action === "user.branches_changed");
    expect(audit).toHaveLength(1);
    expect(audit[0].data).toEqual({ oldBranchIds: [B1], newBranchIds: [B2] });
  });

  it("a name or email change is audited by field name only; an unchanged save writes nothing", async () => {
    const u = await fresh();
    const r = await update(u.id, u.row.version, { fullName: "Tên Mới Mẫu", email: emailOf("moi-doi"), role: "accountant", branchIds: [B1] });
    expect(r.ok).toBe(true);
    const audit = (await auditOf(u.id)).filter((a) => a.action === "user.updated");
    expect(audit).toHaveLength(1);
    expect(audit[0].data).toEqual({ fields: ["fullName", "email"] });
    const row = await userRow(u.id);
    const again = await update(u.id, row.version, { fullName: row.full_name, email: row.email, role: "accountant", branchIds: [B1] });
    expect(again.ok).toBe(true);
    expect((await auditOf(u.id)).filter((a) => a.action === "user.updated")).toHaveLength(1);
  });

  it("changing the email of an invited login files a new invitation and ends the old link", async () => {
    const u = await fresh();
    const [m1] = await messagesOf(u.id);
    const token = tokenOf((await mint(m1.id)).link);
    expect(await check(token)).toBe("valid");
    expect((await update(u.id, u.row.version, { fullName: "Người Dùng Mẫu", email: emailOf("moi-doi-2"), role: "accountant", branchIds: [B1] })).ok).toBe(true);
    expect(await check(token)).toBe("expired");
    expect(await messagesOf(u.id)).toHaveLength(2);
  });

  it("an owner has no branch rows; leaving the owner role needs a branch", async () => {
    const u = await fresh("sales", [B1, B2]);
    expect((await update(u.id, u.row.version, { fullName: "Người Dùng Mẫu", email: u.row.email, role: "owner", branchIds: [] })).ok).toBe(true);
    expect(await branchesOf(u.id)).toEqual([]);
    const row = await userRow(u.id);
    expect(await update(u.id, row.version, { fullName: "Người Dùng Mẫu", email: row.email, role: "sales", branchIds: [] })).toMatchObject({ ok: false, error: { code: "users.branch_required" } });
  });

  it("refuses a stale version and an unknown login", async () => {
    const u = await fresh();
    expect(await update(u.id, u.row.version + 5, { fullName: "A", email: u.row.email, role: "accountant", branchIds: [B1] })).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
    expect(await update(randomUUID(), 1, { fullName: "A", email: u.row.email, role: "accountant", branchIds: [B1] })).toMatchObject({ ok: false, error: { code: "not_found" } });
  });

  it("a duplicate email on edit is a field error", async () => {
    const a = await fresh();
    const b = await fresh();
    expect(await update(b.id, b.row.version, { fullName: "Người Dùng Mẫu", email: a.row.email, role: "accountant", branchIds: [B1] })).toMatchObject({
      ok: false,
      error: { code: "users.email_taken", fields: { email: "users.email_taken" } },
    });
  });
});

describe("the last active owner (AC5)", () => {
  it("cannot deactivate self or change the own role; the flags say so", async () => {
    const ctx = ctxOf(A);
    const list = await asOwner((tx) => listUsers({ tx }, ctx));
    expect(list.ok).toBe(true);
    const items = list.ok ? list.data.users : [];
    const self = items.find((u) => u.id === ctx.userId)!;
    expect(self).toMatchObject({ isSelf: true, isLastActiveOwner: true, role: "owner", branchIds: [] });
    expect(
      await asOwner((tx) => deactivateUser({ tx }, ctx, { id: self.id, version: self.version })),
    ).toMatchObject({ ok: false, error: { code: "users.last_owner" } });
    expect(
      await asOwner((tx) => updateUser({ tx }, ctx, { id: self.id, version: self.version, fullName: self.fullName, email: self.email, role: "hr", branchIds: [B1] })),
    ).toMatchObject({ ok: false, error: { code: "users.last_owner" } });
    expect((await asOwner((tx) => rows<{ role: string; status: string }>(tx, sql`select role, status from app_user where id = ${self.id}`)))[0]).toEqual({ role: "owner", status: "active" });
  });

  it("with a second active owner, an owner may step down or be deactivated", async () => {
    const second = await create({ role: "owner", branchIds: [] });
    const id = second.result.ok ? second.result.data.id : "";
    const [m] = await messagesOf(id);
    expect((await accept(tokenOf((await mint(m.id)).link))).outcome).toBe("accepted");
    expect((await userRow(id)).status).toBe("active");
    const ctx = ctxOf(A);
    const list = await asOwner((tx) => listUsers({ tx }, ctx));
    const items = list.ok ? list.data.users : [];
    expect(items.filter((u) => u.isLastActiveOwner)).toHaveLength(0);
    // The seed owner now has company, so it could be deactivated: refused here only because it is
    // the signed-in user of this test; deactivate the new one instead.
    const row = await userRow(id);
    expect(await asOwner((tx) => deactivateUser({ tx }, ctx, { id, version: row.version }))).toMatchObject({ ok: true });
  });
});

describe("a login linked to a teacher profile", () => {
  it("keeps the role teacher: the database's refusal is answered as users.teacher_linked", async () => {
    const c = await create({ role: "teacher", branchIds: [B1] });
    const id = c.result.ok ? c.result.data.id : "";
    // Active (the invitation flow), then linked to a profile by the owner.
    const [m] = await messagesOf(id);
    expect((await accept(tokenOf((await mint(m.id)).link))).outcome).toBe("accepted");
    const profileId = randomUUID();
    await asOwner(async (tx) => {
      await tx.execute(sql`insert into teacher (id, tenant_id, full_name, home_branch_id) values (${profileId}, ${A.id}, 'Giáo Viên Mẫu Liên Kết', ${B1})`);
      await tx.execute(sql`insert into teacher_branch (tenant_id, teacher_id, branch_id) values (${A.id}, ${profileId}, ${B1})`);
      await tx.execute(sql`update teacher set app_user_id = ${id} where id = ${profileId}`);
    });
    try {
      const row = await userRow(id);
      const r = await asOwner((tx, ctx) => updateUser({ tx }, ctx, { id, version: row.version, fullName: row.full_name, email: row.email, role: "hr", branchIds: [B1] }));
      expect(r).toMatchObject({ ok: false, error: { code: "users.teacher_linked" } });
      expect((await userRow(id)).role).toBe("teacher");
      expect(await branchesOf(id)).toEqual([B1]);
    } finally {
      await asOwner(async (tx) => {
        await tx.execute(sql`update teacher set app_user_id = null where id = ${profileId}`);
        await tx.execute(sql`delete from teacher_branch where teacher_id = ${profileId}`);
        await tx.execute(sql`delete from teacher where id = ${profileId}`);
      });
    }
  });
});

describe("deactivateUser and reactivateUser (AC4)", () => {
  it("ends the sessions at once, counts them, keeps the row and the name, audits it", async () => {
    const c = await create({});
    const id = c.result.ok ? c.result.data.id : "";
    const [m] = await messagesOf(id);
    const token = tokenOf((await mint(m.id)).link);
    expect((await accept(token)).outcome).toBe("accepted");
    const s1 = await withTenant(anonymousContext(A.id), (tx) => createSession(tx, { tenantId: A.id, userId: id }), app.db);
    const s2 = await withTenant(anonymousContext(A.id), (tx) => createSession(tx, { tenantId: A.id, userId: id }), app.db);
    expect(await withTenant(anonymousContext(A.id), (tx) => validateSessionToken(tx, A.id, s1.token), app.db)).not.toBeNull();
    const row = await userRow(id);
    const r = await asOwner((tx, ctx) => deactivateUser({ tx, request: { ip: freshIp(), userAgent: "vitest" } }, ctx, { id, version: row.version }));
    expect(r).toEqual({ ok: true, data: { id, devicesSignedOut: 2 } });
    for (const s of [s1, s2]) expect(await withTenant(anonymousContext(A.id), (tx) => validateSessionToken(tx, A.id, s.token), app.db)).toBeNull();
    expect(await userRow(id)).toMatchObject({ status: "disabled", full_name: "Người Dùng Mẫu" });
    const audit = (await auditOf(id)).filter((a) => a.action === "user.deactivated");
    expect(audit[0].data).toEqual({ previousStatus: "active", devicesSignedOut: 2 });
    expect((await signIn(c.email, PASSWORD)).ok).toBe(false);
    // Deactivating again is refused.
    expect(await asOwner((tx, ctx) => deactivateUser({ tx }, ctx, { id, version: (row.version) + 1 }))).toMatchObject({ ok: false, error: { code: "users.invalid_status" } });
  });

  it("deactivating an invited login ends its link; reactivating files a new invitation", async () => {
    const c = await create({});
    const id = c.result.ok ? c.result.data.id : "";
    const [m] = await messagesOf(id);
    const token = tokenOf((await mint(m.id)).link);
    const row = await userRow(id);
    expect((await asOwner((tx, ctx) => deactivateUser({ tx }, ctx, { id, version: row.version }))).ok).toBe(true);
    expect(await check(token)).toBe("invalid");
    const row2 = await userRow(id);
    const { jobs, sent } = recordingJobs();
    expect((await asOwner((tx, ctx) => reactivateUser({ tx, jobs }, ctx, { id, version: row2.version }))).ok).toBe(true);
    expect((await userRow(id)).status).toBe("invited");
    const msgs = await messagesOf(id);
    expect(msgs).toHaveLength(2);
    expect(sent).toHaveLength(1);
    expect((await auditOf(id)).map((a) => a.action)).toEqual(["user.invited", "user.deactivated", "user.reactivated"]);
    // Reactivating an invited login is refused.
    const row3 = await userRow(id);
    expect(await asOwner((tx, ctx) => reactivateUser({ tx }, ctx, { id, version: row3.version }))).toMatchObject({ ok: false, error: { code: "users.invalid_status" } });
  });
});

describe("resendInvitation and accepting a link (AC1, AC7)", () => {
  it("a resend files a new email, the earlier link ends and only the new one works", async () => {
    const c = await create({});
    const id = c.result.ok ? c.result.data.id : "";
    const [m1] = await messagesOf(id);
    const t1 = tokenOf((await mint(m1.id)).link);
    expect(await check(t1)).toBe("valid");
    const { jobs, sent } = recordingJobs();
    const row = await userRow(id);
    expect((await asOwner((tx, ctx) => resendInvitation({ tx, jobs, request: { ip: freshIp(), userAgent: "vitest" } }, ctx, { id, version: row.version }))).ok).toBe(true);
    expect(sent).toHaveLength(1);
    expect(await check(t1)).toBe("expired");
    const msgs = await messagesOf(id);
    expect(msgs).toHaveLength(2);
    // The older message cannot be minted any more (only the newest invitation may be).
    await expect(mint(m1.id)).rejects.toThrow();
    const t2 = tokenOf((await mint(msgs[1].id)).link);
    expect(await check(t2)).toBe("valid");
    expect((await auditOf(id)).map((a) => a.action)).toEqual(["user.invited", "user.invitation_resent"]);
  });

  it("a resend for an active login is refused", async () => {
    const ctx = ctxOf(A, "accountant");
    const owner = ctxOf(A);
    const accountant = A.users.find((u) => u.role === "accountant")!;
    expect(ctx.userId).toBe(accountant.id);
    const [{ version }] = await asOwner((tx) => rows<{ version: number }>(tx, sql`select version from app_user where id = ${accountant.id}`));
    expect(await asOwner((tx) => resendInvitation({ tx }, owner, { id: accountant.id, version }))).toMatchObject({ ok: false, error: { code: "users.invalid_status" } });
  });

  it("accepting sets the password, activates the login, ends the link (single use), audits it as the user and lets the person sign in", async () => {
    const c = await create({});
    const id = c.result.ok ? c.result.data.id : "";
    // An invited login cannot sign in yet (AC7: reason account_not_active; the answer stays generic).
    expect((await signIn(c.email, PASSWORD)).ok).toBe(false);
    const [m] = await messagesOf(id);
    const token = tokenOf((await mint(m.id)).link);
    expect(await accept(token, "ngan")).toEqual({ outcome: "too_short" });
    expect(await accept(token, "x".repeat(129))).toEqual({ outcome: "too_long" });
    expect(await check(token)).toBe("valid");
    expect(await accept(token)).toEqual({ outcome: "accepted", devicesSignedOut: 0 });
    expect((await userRow(id)).status).toBe("active");
    expect(await check(token)).toBe("used");
    expect(await accept(token)).toEqual({ outcome: "used" });
    const audit = (await auditOf(id)).filter((a) => a.action === "user.invitation_accepted");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actor_type: "user", actor_user_id: id, data: { devicesSignedOut: 0 } });
    expect((await signIn(c.email, PASSWORD)).ok).toBe(true);
    // The sign-in reason of the earlier attempt was recorded.
    const reasons = await asOwner((tx) => rows<{ reason: string | null }>(tx, sql`select data->>'reason' as reason from audit_log where action = 'auth.sign_in_failed' and entity_id = ${id}`));
    expect(reasons.map((r) => r.reason)).toContain("account_not_active");
  });

  it("a token of another center or of the wrong shape is invalid", async () => {
    expect(await check("abc")).toBe("invalid");
    expect(await check("A".repeat(43))).toBe("invalid");
    expect(await checkInvitationToken({ tenantId: B.id, token: "A".repeat(43) }, { db: app.db })).toBe("invalid");
  });
});

describe("housekeeping", () => {
  it("runs the invitation cleanup next to the others and reports the count", async () => {
    const r = await deleteExpiredSessionsAndAttempts(A.id, { db: app.db });
    expect(r.inviteLinks).toBeGreaterThanOrEqual(0);
  });
});

describe("teacherProfile on the user list (#370 AC1)", () => {
  it("is filled for the seed teacher login with the profile's branches, null for every other login", async () => {
    const ctx = ctxOf(A);
    const list = await asOwner((tx) => listUsers({ tx }, ctx));
    const items = list.ok ? list.data.users : [];
    const seedTeacher = A.users.find((u) => u.role === "teacher")!;
    const profile = A.records.schedule.teachers.find((t) => t.appUserId === seedTeacher.id)!;
    const item = items.find((u) => u.id === seedTeacher.id)!;
    expect(item.teacherProfile?.branchIds.slice().sort()).toEqual(profile.branchIds.slice().sort());
    expect(item.teacherProfile?.teacherId).toBeTruthy();
    expect(items.filter((u) => u.id !== seedTeacher.id && u.teacherProfile !== null)).toEqual([]);
  });

  it("reads the profiles with one query however many logins there are", async () => {
    const ctx = ctxOf(A);
    let selects = 0;
    const counted = await asOwner((tx) => {
      const proxy = new Proxy(tx, { get: (target, key, receiver) => (key === "select" ? (...a: unknown[]) => (selects++, (target.select as (...x: unknown[]) => unknown)(...a)) : Reflect.get(target, key, receiver)) });
      return linkedTeacherProfiles(proxy as Tx, ctx.tenantId);
    });
    expect(selects).toBe(1);
    expect(counted.size).toBeGreaterThanOrEqual(1);
  });
});

export type { UserItem };
