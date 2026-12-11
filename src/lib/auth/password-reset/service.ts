import "server-only";
import { sql } from "drizzle-orm";
import { anonymousContext, withTenant, type PasswordResetRequestOutcome, type PasswordResetTokenOutcome, type Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { env } from "@/lib/env";
import { appStaffJobSender, type StaffJobSender } from "@/lib/messaging/staff-message";
import { staffMessagePayload } from "@/lib/messaging/queue/queues";
import { normalizeIp, warnOnceIfClientIpUnknown } from "@/lib/request/client-ip";
import { EMAIL_MAX_LENGTH, PASSWORD_MAX_LENGTH } from "../config";
import { emailHmac, normalizeEmail } from "../email";
import { hashPassword, isAcceptablePassword } from "../password";
import { ipRateLimitBucket } from "../rate-limit";
import { admitSignedOutRequest, type SignedOutIpLimits } from "../signed-out-limit";
import { hashSessionToken, isWellFormedToken } from "../token";
import type { PasswordResetLimits } from "./contract";

// Staff password reset by email (issue #179, ADR 0004 §9). Every database rule lives in the
// app_password_reset_* functions (migration 0114); this file calls them as the anonymous actor of
// the center from the host, sends the delivery job and writes the audit entry in the same
// transaction. Never log the email, the token or the password.

type DbOption = Parameters<typeof withTenant>[2];

export function passwordResetLimitsFromEnv(): PasswordResetLimits {
  const e = env();
  warnOnceIfClientIpUnknown(e);
  return {
    maxPerEmail: e.PASSWORD_RESET_MAX_PER_EMAIL,
    maxPerIp: e.PASSWORD_RESET_MAX_PER_IP,
    windowMinutes: e.PASSWORD_RESET_WINDOW_MINUTES,
  };
}

type Rows<T> = T[];
async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<Rows<T>> {
  return (await tx.execute(q)) as unknown as Rows<T>;
}

export type PasswordResetRequestOptions = {
  db?: DbOption;
  limits?: PasswordResetLimits;
  /** Per-IP limits across centers (#361); defaults to the environment. */
  signedOutLimits?: SignedOutIpLimits;
  hmacKey?: string;
  /** Tests: where the delivery job goes (defaults to the app's pg-boss instance). */
  jobs?: StaffJobSender;
};

/**
 * Asks for a reset link for `email` in center `tenantId` (the center from the host). One
 * transaction: the database function throttles, records the request and, for an active login
 * only, files the `password_reset` staff message; on `queued` the delivery job is sent in the
 * same transaction (the row and the job commit together); the audit entry is written either way.
 *
 * The outcome is for tests and the audit log only: the page answers every outcome the same way.
 * An over-long or empty address cannot match a login and is answered like an unknown one.
 */
export async function requestPasswordReset(
  input: { tenantId: string; email: string; request: AuditRequest },
  options: PasswordResetRequestOptions = {},
): Promise<{ outcome: PasswordResetRequestOutcome }> {
  const limits = options.limits ?? passwordResetLimitsFromEnv();
  const key = options.hmacKey ?? env().AUTH_EMAIL_HMAC_KEY;
  const ip = normalizeIp(input.request.ip);
  const bucket = ipRateLimitBucket(ip);
  const email = normalizeEmail(input.email);
  const request: AuditRequest = { ...input.request, ip };
  const lookUp = email.length > 0 && email.length <= EMAIL_MAX_LENGTH;

  // Per-IP limit across every center (#361, ADR 0017), only when an address is looked up: own
  // transaction, before this request's rows. Refused: nothing is filed or sent and the page
  // still answers "sent" (the outcome is for the audit log only).
  if (lookUp) {
    const admitted = await admitSignedOutRequest(
      { tenantId: input.tenantId, endpoint: "password_reset_request", ip },
      { db: options.db, limits: options.signedOutLimits, hmacKey: key },
    );
    if (!admitted) {
      await withTenant(
        anonymousContext(input.tenantId),
        (tx) =>
          writeAudit(tx, {
            action: "auth.password_reset_requested",
            entityType: "app_user",
            entityId: null,
            metadata: { outcome: "throttled", allCenters: true },
            request,
          }),
        options.db,
      );
      return { outcome: "throttled" };
    }
  }

  return withTenant(
    anonymousContext(input.tenantId),
    async (tx) => {
      let outcome: PasswordResetRequestOutcome = "unknown_account";
      let userId: string | null = null;
      if (lookUp) {
        const [r] = await rows<{ outcome: PasswordResetRequestOutcome; user_id: string | null; staff_message_id: string | null }>(
          tx,
          sql`select * from app_password_reset_request(${email}, ${emailHmac(email, key)}, ${bucket}, ${limits.maxPerEmail}, ${limits.maxPerIp}, ${limits.windowMinutes})`,
        );
        outcome = r.outcome;
        userId = r.user_id;
        if (outcome === "queued" && r.staff_message_id) {
          await (options.jobs ?? appStaffJobSender()).sendStaffDeliver(tx, staffMessagePayload(input.tenantId, r.staff_message_id));
        }
      }
      await writeAudit(tx, {
        action: "auth.password_reset_requested",
        entityType: "app_user",
        entityId: userId,
        metadata: { outcome },
        request,
      });
      return { outcome };
    },
    options.db,
  );
}

/**
 * Whether a link may be used, for the reset page (read-only: opening a link, or a mail scanner
 * fetching it, uses nothing up). A token of the wrong shape is `invalid` without a query.
 */
export async function checkPasswordResetToken(
  input: { tenantId: string; token: string },
  options: { db?: DbOption } = {},
): Promise<Exclude<PasswordResetTokenOutcome, "reset">> {
  if (!isWellFormedToken(input.token)) return "invalid";
  const [r] = await withTenant(
    anonymousContext(input.tenantId),
    (tx) => rows<{ o: Exclude<PasswordResetTokenOutcome, "reset"> }>(tx, sql`select app_password_reset_check(${hashSessionToken(input.token)}) as o`),
    options.db,
  );
  return r?.o ?? "invalid";
}

export type RedeemResult =
  | { outcome: "reset"; devicesSignedOut: number }
  | { outcome: "invalid" | "used" | "expired" | "too_short" | "too_long" };

/**
 * Sets the new password with a reset link (single use). The password is checked and hashed
 * before any database call; the function then re-checks the link, ends it, sets the credential
 * and ends every session of the login, and the audit entry commits with it. Nothing signs the
 * person in.
 */
export async function redeemPasswordReset(
  input: { tenantId: string; token: string; password: string; request: AuditRequest },
  options: { db?: DbOption } = {},
): Promise<RedeemResult> {
  if (!isWellFormedToken(input.token)) return { outcome: "invalid" };
  // Over-long is its own answer (code points, before any hashing or query); the link is not used up.
  if ([...input.password].length > PASSWORD_MAX_LENGTH) return { outcome: "too_long" };
  if (!isAcceptablePassword(input.password)) return { outcome: "too_short" };
  const passwordHash = await hashPassword(input.password);
  return withTenant(
    anonymousContext(input.tenantId),
    async (tx): Promise<RedeemResult> => {
      const [r] = await rows<{ outcome: "reset" | "invalid" | "used" | "expired"; user_id: string | null; sessions_ended: number }>(
        tx,
        sql`select * from app_password_reset_redeem(${hashSessionToken(input.token)}, ${passwordHash})`,
      );
      if (!r || r.outcome !== "reset" || !r.user_id) return { outcome: r && r.outcome !== "reset" ? r.outcome : "invalid" };
      await writeAudit(tx, {
        action: "auth.password_reset",
        entityType: "app_user",
        entityId: r.user_id,
        actor: { type: "user", userId: r.user_id },
        metadata: { devicesSignedOut: Number(r.sessions_ended) },
        request: input.request,
      });
      return { outcome: "reset", devicesSignedOut: Number(r.sessions_ended) };
    },
    options.db,
  );
}
