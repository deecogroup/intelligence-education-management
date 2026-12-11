import "server-only";
import { createHash } from "node:crypto";
import { and, count, eq, gt, gte, lt, max, ne, sql } from "drizzle-orm";
import { anonymousContext, appUser, loginAttempt, userCredential, withTenant, type Tx } from "@/db";
import { auditSignIn, auditSignInFailed, type AuditRequest } from "@/lib/audit";
import type { SignInFailureReason } from "@/lib/audit/actions";
import { env } from "@/lib/env";
import { normalizeIp, warnOnceIfClientIpUnknown } from "@/lib/request/client-ip";
import { EMAIL_MAX_LENGTH, LOGIN_ATTEMPT_RETENTION_MS, PASSWORD_MAX_LENGTH } from "./config";
import { emailHmac, normalizeEmail } from "./email";
import { hashPassword, verifyPassword } from "./password";
import { deletePasswordResetRows } from "./password-reset/cleanup";
import { deleteStaffInvitationRows } from "./staff-invitation/cleanup";
import { deleteOldCodes } from "./portal/service";
import { ipRateLimitBucket, isRateLimited, type FailureCounts, type RateLimits } from "./rate-limit";
import { admitSignedOutRequest, type SignedOutIpLimits } from "./signed-out-limit";
import { createSession, deleteExpiredSessions, deleteUserSessions } from "./session";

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
  /** Per-IP limits across centers (#361); defaults to the environment. */
  signedOutLimits?: SignedOutIpLimits;
  hmacKey?: string;
  /** Tests: called once for every password check (never for refused attempts). */
  onPasswordCheck?: () => void;
};

export function rateLimitsFromEnv(): RateLimits {
  const e = env();
  warnOnceIfClientIpUnknown(e);
  return {
    maxFailuresPerIp: e.AUTH_MAX_FAILURES_PER_IP,
    maxFailuresPerEmail: e.AUTH_MAX_FAILURES_PER_EMAIL,
    windowMs: e.AUTH_FAILURE_WINDOW_MINUTES * 60 * 1000,
  };
}

/**
 * Failures in the window for this IP bucket and for this email digest, in the transaction's
 * center (0004 §4):
 *
 * - Refused (`rate_limited`) attempts are not counted, so a blocked client cannot extend its
 *   own block by retrying.
 * - Per email, only failures after the last successful sign-in with that email count: a
 *   success clears the email's earlier failures. Only someone who knows the password can do
 *   that, so it gives an attacker nothing.
 * - Per IP, successes clear nothing: otherwise one valid account would let its holder reset
 *   the IP's counter and keep guessing other accounts' passwords.
 * - The IP bucket is a CIDR from ipRateLimitBucket (IPv4 address, IPv6 /64).
 */
export async function countRecentFailures(
  tx: Tx,
  input: { emailHmac: Buffer; ipBucket: string | null; since: Date },
): Promise<FailureCounts> {
  const recentFailure = (since: Date) =>
    and(eq(loginAttempt.success, false), ne(loginAttempt.reason, "rate_limited"), gte(loginAttempt.createdAt, since));
  const [lastSuccess] = await tx
    .select({ at: max(loginAttempt.createdAt) })
    .from(loginAttempt)
    .where(
      and(
        eq(loginAttempt.success, true),
        eq(loginAttempt.emailHmac, input.emailHmac),
        gte(loginAttempt.createdAt, input.since),
      ),
    );
  const [byEmail] = await tx
    .select({ n: count() })
    .from(loginAttempt)
    .where(
      and(
        recentFailure(input.since),
        eq(loginAttempt.emailHmac, input.emailHmac),
        lastSuccess?.at ? gt(loginAttempt.createdAt, lastSuccess.at) : undefined,
      ),
    );
  let ip: number | null = null;
  if (input.ipBucket !== null) {
    const [byIp] = await tx
      .select({ n: count() })
      .from(loginAttempt)
      .where(and(recentFailure(input.since), sql`${loginAttempt.ip} <<= ${input.ipBucket}::inet`));
    ip = byIp.n;
  }
  return { email: byEmail.n, ip };
}

/**
 * A 64-bit advisory lock key for one rate-limit bucket: the first 8 bytes of
 * sha256("iem:login:<tenant>:<kind>:<value>"), as a signed int8. Collisions only make two
 * buckets wait for each other.
 */
export function attemptLockKey(tenantId: string, kind: "email" | "ip", value: string): bigint {
  return createHash("sha256").update(`iem:login:${tenantId}:${kind}:${value}`).digest().readBigInt64BE(0);
}

/**
 * Serialises sign-in attempts for the same email and the same IP bucket in this center until
 * the transaction ends (pg_advisory_xact_lock). Keys are taken in ascending order, so two
 * transactions never wait for each other in opposite orders (no deadlock).
 */
async function lockAttemptBuckets(
  tx: Tx,
  input: { tenantId: string; emailHmac: Buffer; ipBucket: string | null },
): Promise<void> {
  const keys = [attemptLockKey(input.tenantId, "email", input.emailHmac.toString("hex"))];
  if (input.ipBucket !== null) keys.push(attemptLockKey(input.tenantId, "ip", input.ipBucket));
  keys.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const key of keys) {
    await tx.execute(sql`select pg_advisory_xact_lock(${key.toString()}::int8)`);
  }
}

async function recordAttempt(
  tx: Tx,
  input: { tenantId: string; emailHmac: Buffer; ip: string | null; reason: SignInFailureReason | null; now: Date },
): Promise<bigint> {
  const [row] = await tx
    .insert(loginAttempt)
    .values({
      tenantId: input.tenantId,
      emailHmac: input.emailHmac,
      ip: input.ip,
      success: input.reason === null,
      reason: input.reason,
      createdAt: input.now,
    })
    .returning({ id: loginAttempt.id });
  return row.id;
}

/** Removes this attempt's provisional row; its final row is written in the same transaction. */
async function deleteProvisionalAttempt(tx: Tx, id: bigint): Promise<void> {
  await tx.delete(loginAttempt).where(eq(loginAttempt.id, id));
}

/**
 * Staff sign-in with email and password in center `tenantId` (the center from the host),
 * following 0004 §3-5:
 *
 * 1. In one transaction, holding advisory locks on this email (HMAC) and this IP bucket in the
 *    center: count recent failures. When limited, record a `rate_limited` attempt and audit
 *    it, without checking the password. Otherwise record the attempt as a provisional failure
 *    (`wrong_password`) before the password is checked, and commit. Parallel requests
 *    therefore see each other's attempts: at most `limit` passwords are checked per bucket and
 *    window, however many requests arrive at once.
 * 2. Verify the password outside any transaction (argon2id is slow on purpose). Unknown
 *    accounts and accounts without a password are verified against a dummy hash, so the
 *    answer takes the same time.
 * 3. Failure: replace the provisional row with the final one (its real reason) and write an
 *    `auth.sign_in_failed` audit entry. A disabled account's sessions are deleted.
 *    Success: delete the provisional row, record a success row, re-hash an outdated hash,
 *    stamp `last_login_at`, create the session and write an `auth.sign_in` audit entry, all in
 *    one transaction. A sign-in never blocks the user with its own provisional row.
 *
 * `login_attempt` has no UPDATE grant: the provisional row is deleted and the final row
 * inserted in one transaction, so other requests see one or the other, never both or neither.
 * If the process dies between the steps, the provisional failure stays and counts (fail safe).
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
  const ctx = anonymousContext(input.tenantId);
  const ip = normalizeIp(input.request.ip);
  const ipBucket = ipRateLimitBucket(ip);
  const request: AuditRequest = { ...input.request, ip };
  const email = normalizeEmail(input.email);
  const digest = emailHmac(email, key);
  // Over-long input cannot match an account; it still costs a dummy verification below.
  const lookUp = email.length > 0 && email.length <= EMAIL_MAX_LENGTH;
  // Over-long passwords are never accepted (and never hashed at full length).
  const tooLong = [...input.password].length > PASSWORD_MAX_LENGTH;
  const attempt = { tenantId: input.tenantId, emailHmac: digest, ip, now };

  // Per-IP limit across every center (#361, ADR 0017), in its own transaction before any of this
  // request's rows: a refused request writes no login_attempt row, so the center's own counts
  // are not inflated by it. Audited without a lookup (no account is named).
  const admitted = await admitSignedOutRequest(
    { tenantId: input.tenantId, endpoint: "staff_sign_in", ip },
    { db: options.db, limits: options.signedOutLimits, hmacKey: key },
  );
  if (!admitted) {
    await auditSignInFailed(ctx, { userId: null, reason: "rate_limited", method: "password", request, allCenters: true });
    return { ok: false, error: "rate_limited" };
  }

  const first = await withTenant(
    ctx,
    async (tx) => {
      await lockAttemptBuckets(tx, { tenantId: input.tenantId, emailHmac: digest, ipBucket });
      const counts = await countRecentFailures(tx, {
        emailHmac: digest,
        ipBucket,
        since: new Date(now.getTime() - limits.windowMs),
      });
      const [user] = lookUp
        ? await tx
            .select({
              id: appUser.id,
              passwordHash: userCredential.passwordHash,
              status: appUser.status,
            })
            .from(appUser)
            // ADR 0008: the hash lives in user_credential; no row = no password sign-in.
            .leftJoin(
              userCredential,
              and(eq(userCredential.tenantId, appUser.tenantId), eq(userCredential.userId, appUser.id)),
            )
            .where(eq(appUser.email, email))
            .limit(1)
        : [];
      if (isRateLimited(counts, limits)) {
        await recordAttempt(tx, { ...attempt, reason: "rate_limited" });
        await auditSignInFailed(
          ctx,
          { userId: user?.id ?? null, reason: "rate_limited", method: "password", request },
          { tx },
        );
        return { limited: true as const };
      }
      const provisionalId = await recordAttempt(tx, { ...attempt, reason: "wrong_password" });
      return { limited: false as const, user: user ?? null, provisionalId };
    },
    options.db,
  );
  if (first.limited) return { ok: false, error: "rate_limited" };

  const { user, provisionalId } = first;
  options.onPasswordCheck?.();
  const check = await verifyPassword(tooLong ? null : (user?.passwordHash ?? null), tooLong ? "" : input.password);
  // Recorded reasons only (login_attempt, audit log): `disabled` is `account_disabled`,
  // `invited` (not activated yet) is `account_not_active` (issue #54). Any other non-active
  // status fails closed as `account_disabled`. The caller always gets the generic "invalid".
  // An invited login that has not set a password has no credential (#77): the check cannot pass,
  // and the reason is its state, not a wrong password (AC7).
  const neverActivated = user?.status === "invited" && user.passwordHash === null;
  const reason: SignInFailureReason | null = !user
    ? "unknown_account"
    : neverActivated
      ? "account_not_active"
      : !check.ok
        ? "wrong_password"
        : user.status === "active"
          ? null
          : user.status === "invited"
            ? "account_not_active"
            : "account_disabled";

  if (reason !== null) {
    await withTenant(
      ctx,
      async (tx) => {
        if (reason === "account_disabled" && user && user.status === "disabled") {
          await deleteUserSessions(tx, user.id);
        }
        await deleteProvisionalAttempt(tx, provisionalId);
        await recordAttempt(tx, { ...attempt, reason });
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
          .update(userCredential)
          .set({ passwordHash: newHash })
          .where(and(eq(userCredential.userId, userId), eq(userCredential.passwordHash, user!.passwordHash)));
      }
      const s = await createSession(tx, {
        tenantId: input.tenantId,
        userId,
        ip,
        userAgent: input.request.userAgent,
        now,
      });
      await deleteProvisionalAttempt(tx, provisionalId);
      await recordAttempt(tx, { ...attempt, reason: null });
      await auditSignIn(ctx, { userId, method: "password", request }, { tx });
      return s;
    },
    options.db,
  );
  return { ok: true, token: created.token, expiresAt: created.expiresAt, userId };
}

/**
 * Housekeeping for one center: deletes expired sessions and sign-in attempts older than 30
 * days, portal one-time codes a day after they expired, and password reset requests and links
 * and staff invitation links 30 days after they ended. RLS is per center, so a
 * scheduler calls it once per center (in its own transaction); the pg-boss job that does so comes with the worker. Runs as the `anonymous` actor: sessions
 * and login attempts are closed to the `system` actor (drizzle/0008), so the job calls this
 * function rather than deleting under withSystemActor. Returns how many rows went.
 */
export async function deleteExpiredSessionsAndAttempts(
  tenantId: string,
  options: { db?: DbOption; now?: Date } = {},
): Promise<{ sessions: number; attempts: number; codes: number; resetRequests: number; resetLinks: number; inviteLinks: number }> {
  const now = options.now ?? new Date();
  return withTenant(
    anonymousContext(tenantId),
    async (tx) => {
      const sessions = await deleteExpiredSessions(tx, now);
      const attempts = await tx
        .delete(loginAttempt)
        .where(lt(loginAttempt.createdAt, new Date(now.getTime() - LOGIN_ATTEMPT_RETENTION_MS)))
        .returning({ id: loginAttempt.id });
      // Portal one-time codes 24 hours after they expired (ADR 0010 "Retention").
      const codes = await deleteOldCodes(tx);
      // Password reset requests and links, 30 days after they ended (#179, ADR 0004 §9).
      const reset = await deletePasswordResetRows(tx);
      // Staff invitation links, 30 days after they ended or expired (#77, ADR 0004 §10).
      const inviteLinks = await deleteStaffInvitationRows(tx);
      return { sessions, attempts: attempts.length, codes, resetRequests: reset.requests, resetLinks: reset.tokens, inviteLinks };
    },
    options.db,
  );
}
