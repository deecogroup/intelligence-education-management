// The support session: read (and renew) it, end it. The database checks it again in every function.
import { adminSessionTouch, adminSignOutSession } from "@/db/support";
import type { Db } from "@/db";
import { hashSessionToken, isWellFormedToken } from "@/lib/auth/token";

export type AdminSession = {
  adminId: string;
  /** For example HT-01: what the center sees instead of a name. */
  supportCode: string;
  expiresAt: Date;
  /** SHA-256 of the cookie token: what the database functions take. Never logged, never sent to the browser. */
  sessionHash: string;
};

export async function adminSession(token: string | null | undefined, db?: Db): Promise<AdminSession | null> {
  if (!isWellFormedToken(token)) return null;
  const sessionHash = hashSessionToken(token);
  const row = await adminSessionTouch(sessionHash, db);
  return row ? { adminId: row.admin_id, supportCode: row.support_code, expiresAt: row.expires_at, sessionHash } : null;
}

export async function endAdminSession(session: Pick<AdminSession, "sessionHash">, db?: Db): Promise<void> {
  await adminSignOutSession(session.sessionHash, db);
}
