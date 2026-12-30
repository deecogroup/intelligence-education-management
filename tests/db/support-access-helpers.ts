// Shared by the platform support tests (ADR 0027, migration 0194). A visit needs committed transactions on three logins
// (support, the center's owner, the operator), so these tests commit and clean up after themselves: a leftover support
// audit entry would make every rollback test refuse.
import postgres from "postgres";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { dbTestEnv } from "./load-env";

export type Q = postgres.Sql | postgres.TransactionSql;
type Json = Record<string, unknown>;
export const [A, B] = SEED_TENANTS;
const env = dbTestEnv();
/** CI always has the URL; a local database bootstrapped without a support password does not. */
export const NO_SUPPORT_LOGIN = !env.DATABASE_SUPPORT_URL && !env.CI;

export const connect = (login: "app" | "owner" | "support", max = 2) =>
  postgres({ app: env.DATABASE_URL!, owner: env.DATABASE_OWNER_URL!, support: env.DATABASE_SUPPORT_URL! }[login], { max, onnotice: () => {} });

const hex = (n: number) => Buffer.from(crypto.getRandomValues(new Uint8Array(n))).toString("hex");
export const newHash = () => hex(32);
export const digest = () => Buffer.from(hex(32), "hex");
export const step = () => Math.floor(Date.now() / 30_000);
export const HASH_PLACEHOLDER = "$argon2id$v=19$m=19456,t=2,p=1$dGVzdA$dGVzdA";

const TABLES = ["platform_admin", "platform_admin_credential", "platform_admin_setup_token", "platform_admin_session", "platform_admin_attempt",
  "platform_admin_event", "support_access", "support_view", "audit_log", "notification"];

/** As the owner role with row security lifted, in one transaction. */
export async function maintenance<T>(owner: postgres.Sql, fn: (q: postgres.TransactionSql) => Promise<T>): Promise<T> {
  return (await owner.begin(async (q) => {
    for (const t of TABLES) await q.unsafe(`alter table ${t} no force row level security`);
    await q`alter table support_access disable trigger support_access_guard`;
    const result = await fn(q);
    await q`set constraints all immediate`;
    await q`alter table support_access enable trigger support_access_guard`;
    for (const t of TABLES) await q.unsafe(`alter table ${t} force row level security`);
    return result;
  })) as T;
}

export const cleanUp = (owner: postgres.Sql) =>
  maintenance(owner, async (q) => {
    await q`delete from audit_log where action like 'support.%' or actor_type = 'platform'`;
    await q`delete from notification where kind like 'support.%'`;
    for (const t of ["support_view", "support_access", "platform_admin_event", "platform_admin_attempt", "platform_admin_session",
      "platform_admin_setup_token", "platform_admin_credential", "platform_admin"]) await q.unsafe(`delete from ${t}`);
  });

/** Moves a request or visit into the past. */
export const age = (owner: postgres.Sql, id: string, by: string) =>
  maintenance(owner, (q) => q`update support_access set created_at = created_at - ${by}::interval, request_expires_at = request_expires_at - ${by}::interval,
      decided_at = decided_at - ${by}::interval, opened_at = opened_at - ${by}::interval, expires_at = expires_at - ${by}::interval,
      ended_at = ended_at - ${by}::interval where id = ${id}`);

export type Admin = { id: string; code: string; email: string; emailHmac: Buffer };
let serial = 10;
/** Creates an account and completes its setup. */
export async function createAdmin(owner: postgres.Sql, support: postgres.Sql): Promise<Admin> {
  const n = serial++;
  const email = `support${n}@example.com`;
  const token = newHash();
  const [{ id }] = await owner<{ id: string }[]>`select app_admin_account_create(${email}, ${`HT-${n}`}, ${token}) as id`;
  const [{ r }] = await support<{ r: string }[]>`select app_admin_setup_complete(${token}, ${HASH_PLACEHOLDER}, 'v1.test', ${step() - 1}) as r`;
  if (r !== "ok") throw new Error(`setup: ${r}`);
  return { id, code: `HT-${n}`, email, emailHmac: digest() };
}
/** Lets the current code step be used again: a test signs in more often than every 30 seconds. */
const freshStep = (owner: postgres.Sql, admin: Admin) => owner`update platform_admin_credential set last_totp_step = 0 where platform_admin_id = ${admin.id}`;

export async function signIn(owner: postgres.Sql, support: postgres.Sql, admin: Admin): Promise<string> {
  await freshStep(owner, admin);
  const [b] = await support<{ attempt_id: string; outcome: string }[]>`select * from app_admin_sign_in_begin(${admin.email}, ${admin.emailHmac}, ${digest()})`;
  const hash = newHash();
  const [{ r }] = await support<{ r: string }[]>`select app_admin_sign_in_finish(${b.attempt_id}, true, ${step()}, ${hash}) as r`;
  if (r !== "ok") throw new Error(`sign-in: ${b.outcome} ${r}`);
  return hash;
}

/** One committed transaction of the support login with an admin session. */
export const asAdmin = <T>(support: postgres.Sql, session: string, fn: (q: postgres.TransactionSql) => Promise<T>, mode = ""): Promise<T> =>
  support.begin(mode, async (q) => {
    await q`select set_config('app.admin_session_hash', ${session}, true)`;
    return fn(q);
  }) as Promise<T>;

/** One committed transaction of the web app's login as a staff member. */
export const asStaff = <T>(app: postgres.Sql, t: typeof A, fn: (q: postgres.TransactionSql) => Promise<T>, role = "owner"): Promise<T> =>
  app.begin(async (q) => {
    const u = t.users.find((x) => x.role === role)!;
    await q`select set_config('app.tenant_id', ${t.id}, true), set_config('app.actor_type', 'user', true), set_config('app.user_id', ${u.id}, true),
                   set_config('app.role', ${role}, true), set_config('app.branch_ids', ${t.branches.map((b) => b.id).join(",")}, true)`;
    return fn(q);
  }) as Promise<T>;

export const request = async (support: postgres.Sql, session: string, tenantId = A.id, minutes = 30) =>
  asAdmin(support, session, async (q) => (await q<{ outcome: string; id: string }[]>`select * from app_support_request_create(${tenantId}, 'delivery', 'Kiểm tra tin nhắn mẫu', ${minutes})`)[0]);
export const decide = (app: postgres.Sql, id: string, decision = "approved", t = A) =>
  asStaff(app, t, async (q) => (await q<{ r: string }[]>`select app_support_access_decide(${id}, ${decision}) as r`)[0].r);
export const cancelApproval = (app: postgres.Sql, id: string, t = A) =>
  asStaff(app, t, async (q) => (await q<{ r: string }[]>`select app_support_access_cancel_approval(${id}) as r`)[0].r);
export const ownerEnd = (app: postgres.Sql, id: string, t = A) =>
  asStaff(app, t, async (q) => (await q<{ r: string }[]>`select app_support_access_end(${id}) as r`)[0].r);
export async function open(owner: postgres.Sql, support: postgres.Sql, admin: Admin, session: string, id: string) {
  await freshStep(owner, admin);
  return asAdmin(support, session, async (q) => {
    const [b] = await q`select * from app_admin_step_up_begin(${digest()})`;
    return (await q<{ outcome: string; expires_at: Date | null }[]>`select * from app_support_visit_open(${id}, ${b.attempt_id}, true, ${step()})`)[0];
  });
}
/** Asks, approves and opens. */
export async function openVisit(c: { owner: postgres.Sql; support: postgres.Sql; app: postgres.Sql }, admin: Admin, session: string, t = A): Promise<string> {
  const { id } = await request(c.support, session, t.id);
  await decide(c.app, id, "approved", t);
  const r = await open(c.owner, c.support, admin, session, id);
  if (r.outcome !== "ok") throw new Error(`open: ${r.outcome}`);
  return id;
}
export const viewOpen = (support: postgres.Sql, session: string, id: string, view = "overview") =>
  asAdmin(support, session, async (q) => (await q<{ outcome: string; view_id: string | null }[]>`select * from app_support_view_open(${id}, ${view})`)[0]);

export type ReadContext = { session: string; id: string; viewId: string | null; tenantId?: string };
export const setReadContext = (q: Q, c: ReadContext) =>
  q`select set_config('app.admin_session_hash', ${c.session}, true), set_config('app.support_access_id', ${c.id}, true),
           set_config('app.support_view_id', ${c.viewId ?? ""}, true), set_config('app.tenant_id', ${c.tenantId ?? A.id}, true),
           set_config('app.actor_type', 'platform', true)`;
export const read = (support: postgres.Sql, c: ReadContext, view = "overview") =>
  support.begin("read only", async (q) => {
    await setReadContext(q, c);
    return [...(await q.unsafe(`select * from app_support_read_${view}()`))] as Json[];
  }) as Promise<Json[]>;

/** "ok", or the SQLSTATE of the refusal. */
export const code = (p: Promise<unknown>): Promise<string> => p.then(() => "ok", (e: { code?: string; message: string }) => e.code ?? e.message);
/** The center's support entries, oldest first. */
export const entries = (owner: postgres.Sql, id: string) =>
  maintenance(owner, async (q) => (await q<{ action: string; actor_type: string; actor_user_id: string | null; platform_admin_id: string | null; tenant_id: string; data: Json | null }[]>`
    select action, actor_type, actor_user_id, platform_admin_id, tenant_id, data from audit_log where entity_id = ${id} order by id`).map((r) => ({ ...r })));
export const notices = (owner: postgres.Sql, id: string) =>
  maintenance(owner, async (q) => (await q<{ kind: string; recipient_user_id: string }[]>`select kind, recipient_user_id from notification where entity_id = ${id} order by created_at, recipient_user_id`).map((r) => ({ ...r })));
