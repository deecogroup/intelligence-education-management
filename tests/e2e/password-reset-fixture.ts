// Database helpers for the password reset end-to-end tests (issue #179): a fake staff login of
// its own per test, the staff email delivered the way the worker does it (no worker runs in
// e2e: the delivery runs in the test process with a capturing email channel and the real link
// minter), and reads of what the flow wrote. As the APP role: RLS applies as in the app.
import { hash } from "@node-rs/argon2";
import { sql } from "drizzle-orm";
import { createDb, type Db } from "../../src/db/client";
import { anonymousContext } from "../../src/db/context";
import { withSystemActor, withTenant } from "../../src/db/tenant";
import { mintPasswordResetLink } from "../../src/lib/auth/password-reset/minter";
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

export type LoginFixture = { userId: string; email: string };

/** A fake accountant login (own email, branch 1) with a password, so no test shares a session or a throttle. */
export async function insertLogin(t: Center, input: { email: string; password: string; branchId: string }): Promise<LoginFixture> {
  const passwordHash = await hash(input.password, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
  return withApp(async (db) => {
    const owner = t.users.find((u) => u.role === "owner")!;
    const userId = await withTenant(
      { tenantId: t.id, userId: owner.id, role: "owner", branchIds: t.branches.map((b) => b.id) },
      async (tx) => {
        const [u] = await rows<{ id: string }>(
          tx,
          sql`insert into app_user (tenant_id, email, full_name, role) values (${t.id}, ${input.email}, 'Kế Toán Đặt Lại', 'accountant') returning id`,
        );
        await tx.execute(sql`insert into user_branch (tenant_id, user_id, branch_id) values (${t.id}, ${u.id}, ${input.branchId})`);
        return u.id;
      },
      db,
    );
    // Credentials are written by the anonymous actor, as the invite flow does (drizzle/0008).
    await withTenant(
      anonymousContext(t.id),
      (tx) => tx.execute(sql`insert into user_credential (tenant_id, user_id, password_hash) values (${t.id}, ${userId}, ${passwordHash})`),
      db,
    );
    return { userId, email: input.email };
  });
}

/** Removes the login; its credential, sessions, staff messages and reset links go with it. */
export async function deleteLogin(t: Center, f: LoginFixture | undefined): Promise<void> {
  if (!f) return;
  await withApp((db) => {
    const owner = t.users.find((u) => u.role === "owner")!;
    return withTenant(
      { tenantId: t.id, userId: owner.id, role: "owner", branchIds: t.branches.map((b) => b.id) },
      (tx) => tx.execute(sql`delete from app_user where tenant_id = ${t.id} and id = ${f.userId}`),
      db,
    );
  });
}

export type StaffMessageRow = { id: string; status: string; message_type: string };

/** The login's staff messages, oldest first. */
export async function staffMessagesOf(t: Center, userId: string): Promise<StaffMessageRow[]> {
  return withApp((db) =>
    withSystemActor(
      t.id,
      (tx) => rows<StaffMessageRow>(tx, sql`select id, status, message_type from staff_message where user_id = ${userId} order by created_at, id`),
      db,
    ),
  );
}

export type DeliveredEmail = { to: string; subject: string; text: string; link: string };

/**
 * Delivers the login's oldest still queued staff message as the worker would: the real link
 * minter, the real renderer, a channel that keeps the email instead of sending it. Returns it.
 */
export async function deliverQueuedReset(t: Center, userId: string): Promise<DeliveredEmail> {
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
    const outcome = await deliverStaffMessage(staffMessagePayload(t.id, queued[0].id), {
      db,
      jobs: { async sendStaffDeliver() {} },
      getChannel: () => channel,
      minters: { password_reset: (id, tx) => mintPasswordResetLink(id, tx) },
    });
    if (outcome !== "sent") throw new Error(`delivery ended as ${outcome}`);
  });
  const mail = kept[0];
  const link = /https?:\/\/\S+\/login\/reset\/[A-Za-z0-9_-]{43}/.exec(mail.text)?.[0];
  if (!link) throw new Error("the email carries no reset link");
  return { ...mail, link };
}

export type AuditRow = { action: string; actor_type: string; actor_user_id: string | null; entity_id: string | null; data: Record<string, unknown> | null };

/** Password reset audit entries of this login (entity) in the center, oldest first. */
export async function resetAuditOf(t: Center, userId: string): Promise<AuditRow[]> {
  return withApp((db) => {
    const owner = t.users.find((u) => u.role === "owner")!;
    return withTenant(
      { tenantId: t.id, userId: owner.id, role: "owner", branchIds: t.branches.map((b) => b.id) },
      (tx) =>
        rows<AuditRow>(
          tx,
          sql`select action, actor_type, actor_user_id, entity_id, data from audit_log
               where entity_type = 'app_user' and entity_id = ${userId} and action like 'auth.password_reset%' order by id`,
        ),
      db,
    );
  });
}
