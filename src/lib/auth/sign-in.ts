import "server-only";
import { and, count, eq, gte, lt, ne } from "drizzle-orm";
import { appUser, loginAttempt, withTenant, type Tx } from "@/db";
import { auditSignIn, auditSignInFailed, type AuditRequest } from "@/lib/audit";
import type { SignInFailureReason } from "@/lib/audit/actions";
import { env } from "@/lib/env";
import { normalizeIp } from "@/lib/request/client-ip";
import { EMAIL_MAX_LENGTH, LOGIN_ATTEMPT_RETENTION_MS, PASSWORD_MAX_LENGTH } from "./config";
import { emailHmac, normalizeEmail } from "./email";
import { hashPassword, verifyPassword } from "./password";
import { isRateLimited, type FailureCounts, type RateLimits } from "./rate-limit";
import { createSession, deleteExpiredSessions, deleteUserSessions, preSignInContext } from "./session";

/** Optional database for tests; the app always uses the shared pool. */
type DbOption = Parameters<typeof withTenant>[2];

export type SignInResult =
  | { ok: true; token: string; expiresAt: Date; userId: string }
  /** `invalid`: wrong email or password (one answer for both). `rate_limited`: try later. */
  | { ok: false; error: "invalid" | "rate_limited" };

export type SignInOptions = {
  db?: DbOption;
  now?: Date;
  limits?: RateLimits;
  hmacKey?: string;
};

export function rateLimitsFromEnv(): RateLimits {
  const e = env();
  return {
    maxFailuresPerIp: e.AUTH_MAX_FAILURES_PER_IP,
    maxFailuresPerEmail: e.AUTH_MAX_FAILURES_PER_EMAIL,
    windowMs: e.AUTH_FAILURE_WINDOW_MINUTES * 60 * 1000,
  };
}

/**
 * Failures in the window for this IP and for this email digest, in the transaction's center.
 * Refused (`rate_limited`) attempts are not counted, so a blocked client cannot extend its own
 * block by retrying.
 */
export async function countRecentFailures(
  tx: Tx,
  input: { emailHmac: Buffer; ip: string | null; since: Date },
): Promise<FailureCounts> {
  const recentFailure = and(
    eq(loginAttempt.success, false),
    ne(loginAttempt.reason, "rate_limited"),
    gte(loginAttempt.createdAt, input.since),
  );
  const [byEmail] = await tx
    .select({ n: count() })
    .from(loginAttempt)
    .where(and(recentFailure, eq(loginAttempt.emailHmac, input.emailHmac)));
  let ip: number | null = null;
  if (input.ip !== null) {
    const [byIp] = await tx
      .select({ n: count() })
      .from(loginAttempt)
      .where(and(recentFailure, eq(loginAttempt.ip, input.ip)));
    ip = byIp.n;
  }
  return { email: byEmail.n, ip };
}

async function recordAttempt(
  tx: Tx,
  input: { tenantId: string; emailHmac: Buffer; ip: string | null; reason: SignInFailureReason | null; now: Date },
): Promise<void> {
  await tx.insert(loginAttempt).values({
    tenantId: input.tenantId,
    emailHmac: input.emailHmac,
    ip: input.ip,
    success: input.reason === null,
    reason: input.reason,
    createdAt: input.now,
  });
}

/**
 * Staff sign-in with email and password in center `tenantId` (the center from the host),
 * following 0004 §3-5:
 *
 * 1. Count recent failures for this IP and this email (HMAC) in the center; when limited,
 *    record a `rate_limited` attempt and audit it, without checking the password.
 * 2. Verify the password outside any transaction (argon2id is slow on purpose). Unknown
 *    accounts and accounts without a password are verified against a dummy hash, so the
 *    answer takes the same time.
 * 3. Failure: record the attempt and an `auth.sign_in_failed` audit entry with the reason.
 *    A disabled account's sessions are deleted.
 *    Success: re-hash an outdated hash, stamp `last_login_at`, create the session, record the
 *    attempt and an `auth.sign_in` audit entry, all in one transaction.
 *
 * The caller shows one generic message for every `invalid` result and never logs the input.
 */
export async function signInWithPassword(
  input: { tenantId: string; email: string; password: string; request: AuditRequest },
  options: SignInOptions = {},
): Promise<SignInResult> {
  const now = options.now ?? new Date();
  const limits = options.limits ?? rateLimitsFromEnv();
  const key = options.hmacKey ?? env().AUTH_EMAIL_HMAC_KEY;
  const ctx = preSignInContext(input.tenantId);
  const ip = normalizeIp(input.request.ip);
  const request: AuditRequest = { ...input.request, ip };
  const email = normalizeEmail(input.email);
  const digest = emailHmac(email, key);
  // Over-long input cannot match an account; it still costs a dummy verification below.
  const lookUp = email.length > 0 && email.length <= EMAIL_MAX_LENGTH;
  // Over-long passwords are never accepted (and never hashed at full length).
  const tooLong = [...input.password].length > PASSWORD_MAX_LENGTH;

  const first = await withTenant(
    ctx,
    async (tx) => {
      const counts = await countRecentFailures(tx, {
        emailHmac: digest,
        ip,
        since: new Date(now.getTime() - limits.windowMs),
      });
      const [user] = lookUp
        ? await tx
            .select({
              id: appUser.id,
              passwordHash: appUser.passwordHash,
              status: appUser.status,
            })
            .from(appUser)
            .where(eq(appUser.email, email))
            .limit(1)
        : [];
      if (isRateLimited(counts, limits)) {
        await recordAttempt(tx, { tenantId: input.tenantId, emailHmac: digest, ip, reason: "rate_limited", now });
        await auditSignInFailed(
          ctx,
          { userId: user?.id ?? null, reason: "rate_limited", method: "password", request },
          { tx },
        );
        return { limited: true as const };
      }
      return { limited: false as const, user: user ?? null };
    },
    options.db,
  );
  if (first.limited) return { ok: false, error: "rate_limited" };

  const user = first.user;
  const check = await verifyPassword(tooLong ? null : (user?.passwordHash ?? null), tooLong ? "" : input.password);
  const reason: SignInFailureReason | null = !user
    ? "unknown_account"
    : !check.ok
      ? "wrong_password"
      : user.status !== "active"
        ? "account_disabled"
        : null;

  if (reason !== null) {
    await withTenant(
      ctx,
      async (tx) => {
        if (reason === "account_disabled" && user && user.status === "disabled") {
          await deleteUserSessions(tx, user.id);
        }
        await recordAttempt(tx, { tenantId: input.tenantId, emailHmac: digest, ip, reason, now });
        await auditSignInFailed(ctx, { userId: user?.id ?? null, reason, method: "password", request }, { tx });
      },
      options.db,
    );
    return { ok: false, error: "invalid" };
  }

  const userId = user!.id;
  const newHash = check.needsRehash ? await hashPassword(input.password) : null;
  const created = await withTenant(
    ctx,
    async (tx) => {
      await tx.update(appUser).set({ lastLoginAt: now }).where(eq(appUser.id, userId));
      // Re-hash with the current settings. The password itself did not change, so
      // password_changed_at stays. Only if the stored hash is still the one just verified.
      if (newHash && user!.passwordHash) {
        await tx
          .update(appUser)
          .set({ passwordHash: newHash })
          .where(and(eq(appUser.id, userId), eq(appUser.passwordHash, user!.passwordHash)));
      }
      const s = await createSession(tx, {
        tenantId: input.tenantId,
        userId,
        ip,
        userAgent: input.request.userAgent,
        now,
      });
      await recordAttempt(tx, { tenantId: input.tenantId, emailHmac: digest, ip, reason: null, now });
      await auditSignIn(ctx, { userId, method: "password", request }, { tx });
      return s;
    },
    options.db,
  );
  return { ok: true, token: created.token, expiresAt: created.expiresAt, userId };
}

/**
 * Housekeeping for one center: deletes expired sessions and sign-in attempts older than 30
 * days. RLS is per center, so a scheduler calls it once per center (in its own transaction);
 * the pg-boss job that does so comes with the worker. Returns how many rows went.
 */
export async function deleteExpiredSessionsAndAttempts(
  tenantId: string,
  options: { db?: DbOption; now?: Date } = {},
): Promise<{ sessions: number; attempts: number }> {
  const now = options.now ?? new Date();
  return withTenant(
    preSignInContext(tenantId),
    async (tx) => {
      const sessions = await deleteExpiredSessions(tx, now);
      const attempts = await tx
        .delete(loginAttempt)
        .where(lt(loginAttempt.createdAt, new Date(now.getTime() - LOGIN_ATTEMPT_RETENTION_MS)))
        .returning({ id: loginAttempt.id });
      return { sessions, attempts: attempts.length };
    },
    options.db,
  );
}
