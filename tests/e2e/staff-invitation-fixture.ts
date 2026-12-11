// Database helpers for the staff user administration end-to-end tests (issue #77): the invitation
// email delivered the way the worker does it (no worker runs in e2e: the delivery runs in the test
// process with a capturing email channel and the real link minter), and reads of what the flow
// wrote. As the APP role: RLS applies as in the app. Generated fake data only.
import { sql } from "drizzle-orm";
import { createDb, type Db } from "../../src/db/client";
import { withSystemActor, withTenant } from "../../src/db/tenant";
import { mintInvitationLink } from "../../src/lib/auth/staff-invitation/minter";
import type { EmailChannel } from "../../src/lib/messaging/email/types";
import { staffMessagePayload } from "../../src/lib/messaging/queue/queues";
import { deliverStaffMessage } from "../../src/lib/messaging/staff-message/deliver";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

type Center = (typeof SEED_TENANTS)[number];
type Tx = Parameters<Parameters<typeof withTenant>[1]>[0];

async function withApp<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is needed for end-to-end database checks (see .env.example)");
  const { db, close } = createDb(url, { max: 1 });
  try {
    return await fn(db);
  } finally {
    await close();
  }
}
const rows = async <R,>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as R[];
const ownerCtx = (t: Center) => ({ tenantId: t.id, userId: t.users.find((u) => u.role === "owner")!.id, role: "owner" as const, branchIds: t.branches.map((b) => b.id) });
const asOwner = <R,>(t: Center, fn: (tx: Tx) => Promise<R>) => withApp((db) => withTenant(ownerCtx(t), fn, db));

export type LoginRow = { id: string; email: string; role: string; status: string; full_name: string };

/** The login with this email (any status), or undefined. */
export async function loginByEmail(t: Center, email: string): Promise<LoginRow | undefined> {
  return (await asOwner(t, (tx) => rows<LoginRow>(tx, sql`select id, email, role, status, full_name from app_user where email = ${email.trim().toLowerCase()}`)))[0];
}

/** Branch ids of a login, sorted. */
export async function branchIdsOf(t: Center, userId: string): Promise<string[]> {
  return (await asOwner(t, (tx) => rows<{ branch_id: string }>(tx, sql`select branch_id from user_branch where user_id = ${userId}`))).map((r) => r.branch_id).sort();
}

/** Removes the logins whose email starts with `prefix` (fake test logins); their credentials, sessions, messages and links go with them. */
export async function deleteLoginsWithPrefix(t: Center, prefix: string): Promise<void> {
  await asOwner(t, (tx) => tx.execute(sql`delete from app_user where tenant_id = ${t.id} and email like ${`${prefix}%`} and role <> 'owner'`));
}

export type StaffMessageRow = { id: string; status: string; message_type: string };

/** The login's staff messages, oldest first. */
export async function staffMessagesOf(t: Center, userId: string): Promise<StaffMessageRow[]> {
  return withApp((db) =>
    withSystemActor(t.id, (tx) => rows<StaffMessageRow>(tx, sql`select id, status, message_type from staff_message where user_id = ${userId} order by created_at, id`), db),
  );
}

export type DeliveredEmail = { to: string; subject: string; text: string; link: string };

/**
 * Delivers the login's newest still queued invitation as the worker would: the real link minter,
 * the real renderer, a channel that keeps the email instead of sending it. Returns it.
 */
export async function deliverQueuedInvitation(t: Center, userId: string): Promise<DeliveredEmail> {
  const queued = (await staffMessagesOf(t, userId)).filter((m) => m.status === "queued");
  if (queued.length === 0) throw new Error("no queued staff message to deliver");
  const kept: { to: string; subject: string; text: string }[] = [];
  const channel: EmailChannel = {
    name: "fake",
    async send(m) {
      kept.push({ to: m.to, subject: m.subject, text: m.text });
      return { ok: true, providerMessageId: "e2e", costVnd: 0 };
    },
  };
  await withApp(async (db) => {
    const outcome = await deliverStaffMessage(staffMessagePayload(t.id, queued[queued.length - 1].id), {
      db,
      jobs: { async sendStaffDeliver() {} },
      getChannel: () => channel,
      minters: { staff_invitation: (id, tx) => mintInvitationLink(id, tx) },
    });
    if (outcome !== "sent") throw new Error(`delivery ended as ${outcome}`);
  });
  const mail = kept[0];
  const link = /https?:\/\/\S+\/login\/invite\/[A-Za-z0-9_-]{43}/.exec(mail.text)?.[0];
  if (!link) throw new Error("the email carries no invitation link");
  return { ...mail, link };
}

export type AuditRow = { action: string; actor_type: string; actor_user_id: string | null; entity_id: string | null; data: Record<string, unknown> | null };

/** user.* audit entries about this login (entity), oldest first. */
export async function userAuditOf(t: Center, userId: string): Promise<AuditRow[]> {
  return asOwner(t, (tx) =>
    rows<AuditRow>(
      tx,
      sql`select action, actor_type, actor_user_id, entity_id, data from audit_log
           where entity_type = 'app_user' and entity_id = ${userId} and action like 'user.%' order by id`,
    ),
  );
}

/** Reasons of the sign-in failures sent with this user agent, oldest first. */
export async function signInFailureReasons(t: Center, userAgent: string): Promise<string[]> {
  return (
    await asOwner(t, (tx) =>
      rows<{ reason: string | null }>(tx, sql`select data->>'reason' as reason from audit_log where action = 'auth.sign_in_failed' and user_agent = ${userAgent} order by id`),
    )
  ).map((r) => r.reason ?? "");
}

/** A fake invited login with no password yet (own email, so no test shares a sign-in throttle). */
export async function insertInvitedLogin(t: Center, email: string, branchId: string): Promise<string> {
  return asOwner(t, async (tx) => {
    const [u] = await rows<{ id: string }>(
      tx,
      sql`insert into app_user (tenant_id, email, full_name, role, status) values (${t.id}, ${email}, 'Người Được Mời Mẫu', 'sales', 'invited') returning id`,
    );
    await tx.execute(sql`insert into user_branch (tenant_id, user_id, branch_id) values (${t.id}, ${u.id}, ${branchId})`);
    return u.id;
  });
}
