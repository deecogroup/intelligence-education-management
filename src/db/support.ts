// The database functions of the support login (ADR 0027 §11, drizzle/0194), one wrapper each.
// Importable only from src/features/support-access/admin/ (eslint.config.mjs): the support login has no
// table right, so this is everything the admin host can ask. Every call is its own committed
// transaction, which the sign-in and code checks rely on (an aborted request cannot roll a counted
// attempt back). The session is named by the SHA-256 of the cookie token, never the token. A failed call throws
// SupportDbError, which carries none of the inputs.
import { sql } from "drizzle-orm";
import type {
  AdminSessionRow,
  SetupCheckRow,
  SetupCompleteOutcome,
  SignInBeginRow,
  SignInFinishOutcome,
  StepUpBeginRow,
} from "@/features/support-access/types";
import type { Db, Tx } from "./client";
import { supportDbError } from "./support-error";
import { getSupportDb, SUPPORT_STATEMENT_TIMEOUT_MS } from "./support-pool";

/** One committed READ COMMITTED transaction, with the admin session when there is one. `name` is the database function. */
async function run<T>(name: string, db: Db, sessionHash: string | null, fn: (tx: Tx) => Promise<T>): Promise<T> {
  try {
    return await db.transaction(
      async (tx) => {
        await tx.execute(sql.raw(`set local statement_timeout = ${SUPPORT_STATEMENT_TIMEOUT_MS}`));
        if (sessionHash !== null) await tx.execute(sql`select set_config('app.admin_session_hash', ${sessionHash}, true)`);
        return fn(tx);
      },
      { isolationLevel: "read committed" },
    );
  } catch (error) {
    // Never `cause`: it carries the parameters.
    throw supportDbError(name, error);
  }
}

const rows = async <T>(tx: Tx, query: ReturnType<typeof sql>) => (await tx.execute(query)) as unknown as T[];

export async function adminSetupCheck(tokenHash: string, db: Db = getSupportDb()): Promise<SetupCheckRow> {
  return run("app_admin_setup_check", db, null, async (tx) => {
    const [row] = await rows<Omit<SetupCheckRow, "expires_at"> & { expires_at: string | Date | null }>(
      tx,
      sql`select * from app_admin_setup_check(${tokenHash})`,
    );
    return { ...row!, expires_at: row!.expires_at === null ? null : new Date(row!.expires_at) } as SetupCheckRow;
  });
}

export async function adminSetupComplete(
  input: { tokenHash: string; passwordHash: string; totpSecretEncrypted: string; step: number },
  db: Db = getSupportDb(),
): Promise<SetupCompleteOutcome> {
  return run("app_admin_setup_complete", db, null, async (tx) => {
    const [row] = await rows<{ r: SetupCompleteOutcome }>(
      tx,
      sql`select app_admin_setup_complete(${input.tokenHash}, ${input.passwordHash}, ${input.totpSecretEncrypted}, ${input.step}) as r`,
    );
    return row!.r;
  });
}

export async function adminSignInBegin(
  input: { email: string; emailHmac: Buffer; ipKey: Buffer },
  db: Db = getSupportDb(),
): Promise<SignInBeginRow> {
  return run("app_admin_sign_in_begin", db, null, async (tx) => {
    const [row] = await rows<SignInBeginRow>(tx, sql`select * from app_admin_sign_in_begin(${input.email}, ${input.emailHmac}, ${input.ipKey})`);
    return row!;
  });
}

export async function adminSignInFinish(
  input: { attemptId: string | null; verified: boolean; step: number | null; tokenHash: string },
  db: Db = getSupportDb(),
): Promise<SignInFinishOutcome> {
  return run("app_admin_sign_in_finish", db, null, async (tx) => {
    const [row] = await rows<{ r: SignInFinishOutcome }>(
      tx,
      sql`select app_admin_sign_in_finish(${input.attemptId}, ${input.verified}, ${input.step}, ${input.tokenHash}) as r`,
    );
    return row!.r;
  });
}

/** Renews the session's idle time. Null without a live session. */
export async function adminSessionTouch(sessionHash: string, db: Db = getSupportDb()): Promise<AdminSessionRow | null> {
  return run("app_admin_session_touch", db, sessionHash, async (tx) => {
    const [row] = await rows<Omit<AdminSessionRow, "expires_at"> & { expires_at: string | Date }>(tx, sql`select * from app_admin_session_touch()`);
    return row ? { ...row, expires_at: new Date(row.expires_at) } : null;
  });
}

export async function adminSignOutSession(sessionHash: string, db: Db = getSupportDb()): Promise<void> {
  await run("app_admin_sign_out", db, sessionHash, async (tx) => {
    await tx.execute(sql`select app_admin_sign_out()`);
  });
}

export async function adminStepUpBegin(sessionHash: string, ipKey: Buffer, db: Db = getSupportDb()): Promise<StepUpBeginRow> {
  return run("app_admin_step_up_begin", db, sessionHash, async (tx) => {
    const [row] = await rows<StepUpBeginRow>(tx, sql`select * from app_admin_step_up_begin(${ipKey})`);
    return row!;
  });
}
