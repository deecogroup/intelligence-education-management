// The operator's tool for platform support accounts (ADR 0027 §2, #185). Runs as the database owner
// (DATABASE_OWNER_URL); the functions it calls refuse every other login. There is no other way to create,
// reset, unlock or disable an account. The setup link is printed once and only its SHA-256 is stored.
import postgres from "postgres";
import { generateSessionToken, hashSessionToken } from "../src/lib/auth/token";

export class AdminAccountError extends Error {}

export const HELP = `Usage:
  pnpm admin:account list
  pnpm admin:account create --email <address> [--code HT-01]   prints the one-time setup link (30 minutes)
  pnpm admin:account reset --email <address>                   removes password, second factor and sessions; new link
  pnpm admin:account unlock --email <address>                  after 10 failed attempts in a row
  pnpm admin:account disable --email <address>                 final: a disabled account is never used again
  pnpm admin:account check-databases                           the support role must not connect to any other database`;

export type AdminCommand =
  | { command: "list" | "check-databases" }
  | { command: "create"; email: string; code: string | null }
  | { command: "reset" | "unlock" | "disable"; email: string };

/** Printable ASCII only: the form the sign-in compares (lower case, no surrounding spaces). */
function readEmail(value: string | undefined): string {
  const email = value?.trim().toLowerCase() ?? "";
  if (!/^[\x21-\x7e]+@[\x21-\x7e]+$/.test(email) || email.length > 254) throw new AdminAccountError("--email needs an email address (ASCII)");
  return email;
}

export function parseAdminArgs(argv: readonly string[]): AdminCommand {
  const [command, ...rest] = argv;
  const flags = new Map<string, string>();
  for (let i = 0; i < rest.length; i += 2) {
    const name = rest[i]!;
    const value = rest[i + 1];
    if (!name.startsWith("--") || value === undefined || flags.has(name)) throw new AdminAccountError(`cannot read the argument ${name}`);
    flags.set(name, value);
  }
  const only = (...allowed: string[]) => {
    for (const name of flags.keys()) if (!allowed.includes(name)) throw new AdminAccountError(`unknown argument: ${name}`);
  };
  switch (command) {
    case "list":
    case "check-databases":
      only();
      return { command };
    case "create": {
      only("--email", "--code");
      const code = flags.get("--code") ?? null;
      if (code !== null && !/^HT-[0-9]{2,4}$/.test(code)) throw new AdminAccountError("--code must look like HT-01");
      return { command, email: readEmail(flags.get("--email")), code };
    }
    case "reset":
    case "unlock":
    case "disable":
      only("--email");
      return { command, email: readEmail(flags.get("--email")) };
    default:
      throw new AdminAccountError("unknown command");
  }
}

/** The link to the setup page on the admin host of `rootDomain`. */
export function setupLink(rootDomain: string, token: string): string {
  const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(rootDomain);
  return `${local ? "http" : "https"}://admin.${rootDomain}/admin/setup/${token}`;
}

export type AccountRow = { email: string; support_code: string; status: string; created_at: Date };

export async function listAccounts(sql: postgres.Sql): Promise<AccountRow[]> {
  return sql<AccountRow[]>`select email, support_code, status, created_at from platform_admin order by support_code`;
}

async function accountId(sql: postgres.Sql, email: string): Promise<string> {
  const [row] = await sql<{ id: string }[]>`select id from platform_admin where email = ${email}`;
  if (!row) throw new AdminAccountError("no support account with this email");
  return row.id;
}

/** The next free support code: one above the highest ever used (disabled accounts keep theirs). */
async function nextCode(sql: postgres.Sql): Promise<string> {
  const [row] = await sql<{ n: number }[]>`select coalesce(max(substring(support_code from 4)::int), 0) + 1 as n from platform_admin`;
  return `HT-${String(row!.n).padStart(2, "0")}`;
}

export async function createAccount(sql: postgres.Sql, email: string, code: string | null) {
  const supportCode = code ?? (await nextCode(sql));
  const token = generateSessionToken();
  try {
    await sql`select app_admin_account_create(${email}, ${supportCode}, ${hashSessionToken(token)})`;
  } catch (error) {
    if ((error as { code?: string }).code === "23505") throw new AdminAccountError("this email or support code is already used; accounts are never reused");
    throw error;
  }
  return { supportCode, token };
}

export async function resetAccount(sql: postgres.Sql, email: string): Promise<{ token: string }> {
  const id = await accountId(sql, email);
  const token = generateSessionToken();
  await runFor(sql`select app_admin_account_reset(${id}, ${hashSessionToken(token)})`, "the account is disabled; create a new one");
  return { token };
}

export async function unlockAccount(sql: postgres.Sql, email: string): Promise<void> {
  await runFor(sql`select app_admin_account_unlock(${await accountId(sql, email)})`, "the account is not locked");
}

export async function disableAccount(sql: postgres.Sql, email: string): Promise<void> {
  await runFor(sql`select app_admin_account_disable(${await accountId(sql, email)})`, "the account is disabled already");
}

/** P0002 (no_data_found) is how the functions say "not in a state for that". */
async function runFor(query: PromiseLike<unknown>, message: string): Promise<void> {
  try {
    await query;
  } catch (error) {
    if ((error as { code?: string }).code === "P0002") throw new AdminAccountError(message);
    throw error;
  }
}

export type DatabaseCheck = { database: string; result: "refused" | "open" | "unknown"; code?: string };

/**
 * ADR 0027 §6: a login belongs to the whole server, so the support role must be refused by every database
 * but its own. Connects with the support URL to each of the others. 42501: no CONNECT right; 28000: pg_hba.conf.
 */
export async function checkOtherDatabases(supportUrl: string): Promise<DatabaseCheck[]> {
  const options = { max: 1, connect_timeout: 10, onnotice: () => {} } as const;
  const own = postgres(supportUrl, options);
  let names: string[];
  try {
    // An answer about another role says nothing about the support role.
    const [login] = await own<{ role: string }[]>`select session_user as role`;
    if (login!.role !== "iem_support") throw new AdminAccountError("DATABASE_SUPPORT_URL must log in as iem_support");
    const rows = await own<{ datname: string }[]>`select datname from pg_database where datallowconn and datname <> current_database() order by datname`;
    names = rows.map((r) => r.datname);
  } finally {
    await own.end({ timeout: 5 });
  }
  const checks: DatabaseCheck[] = [];
  for (const database of names) {
    const sql = postgres(supportUrl, { ...options, database });
    try {
      await sql`select 1`;
      checks.push({ database, result: "open" });
    } catch (error) {
      const code = (error as { code?: string }).code;
      checks.push({ database, result: code === "42501" || code === "28000" ? "refused" : "unknown", code });
    } finally {
      await sql.end({ timeout: 5 });
    }
  }
  return checks;
}
