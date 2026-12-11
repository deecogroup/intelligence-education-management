import "server-only";
import { createHash } from "node:crypto";
import { and, count, desc, eq, gt, lt, sql } from "drizzle-orm";
import {
  anonymousContext,
  authSession as session,
  codeCheckFailure,
  oneTimeCode,
  portalAccount,
  withTenant,
  type Tx,
} from "@/db";
import { audit, type AuditRequest } from "@/lib/audit";
import type { PortalSignInFailureReason, SignInMethod } from "@/lib/audit/actions";
import { env } from "@/lib/env";
import { getOneTimeCodeRoute, type OneTimeCodeRoute } from "@/lib/messaging/one-time-code";
import { maskPhone, normalizeVnPhone } from "@/lib/phone";
import { normalizeIp, warnOnceIfClientIpUnknown } from "@/lib/request/client-ip";
import { SESSION_ABSOLUTE_MS, SESSION_EXTEND_INTERVAL_MS, SESSION_IDLE_MS } from "../config";
import { ipRateLimitBucket } from "../rate-limit";
import { admitSignedOutRequest, type SignedOutIpLimits } from "../signed-out-limit";
import { generateSessionToken, hashSessionToken } from "../token";
import { CODE_TTL_MS, codeMatches, generateCode, hashCode, MAX_CODE_ATTEMPTS, unusableCodeHash } from "./code";
import { isOverCheckLimit, isOverSendLimit, type SendLimits } from "./limits";

// Portal sign-in with a phone number and a one-time code (issue #43, ADR 0010). Everything here
// runs in the anonymous context of the center from the host; family data is reached only
// through the app_portal_* functions (migration 0009).

type DbOption = Parameters<typeof withTenant>[2];

export type PortalOptions = {
  db?: DbOption;
  limits?: SendLimits;
  hmacKey?: string;
  route?: OneTimeCodeRoute | null;
  /** Per-IP limits across centers (#361); defaults to the environment. */
  signedOutLimits?: SignedOutIpLimits;
};

export function sendLimitsFromEnv(): SendLimits {
  const e = env();
  // Without a trusted proxy the client IP is unknown and the per-IP limit is off: say so once.
  warnOnceIfClientIpUnknown(e);
  return {
    maxPerPhone: e.OTP_MAX_PER_PHONE,
    maxPerIp: e.OTP_MAX_PER_IP,
    windowMs: e.OTP_WINDOW_MINUTES * 60 * 1000,
    maxPerPhonePerDay: e.OTP_MAX_PER_PHONE_PER_DAY,
    maxCheckFailuresPerIp: e.OTP_MAX_CHECK_FAILURES_PER_IP,
  };
}

function hmacKey(options: PortalOptions): string {
  const key = options.hmacKey ?? env().OTP_HMAC_KEY;
  if (!key) throw new Error("OTP_HMAC_KEY is not configured");
  return key;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Advisory lock key for one (center, phone) or (center, IP bucket): see sign-in.ts. */
export function codeLockKey(tenantId: string, kind: "phone" | "ip", value: string): bigint {
  return createHash("sha256").update(`iem:otp:${tenantId}:${kind}:${value}`).digest().readBigInt64BE(0);
}

async function lockKeys(tx: Tx, keys: bigint[]): Promise<void> {
  for (const key of [...keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    await tx.execute(sql`select pg_advisory_xact_lock(${key.toString()}::int8)`);
  }
}

function methodFor(channel: string): SignInMethod {
  return channel === "zalo" ? "otp_zalo" : "otp_sms";
}

function auditFailure(
  tx: Tx,
  tenantId: string,
  input: {
    accountId: string | null;
    reason: PortalSignInFailureReason;
    method: SignInMethod;
    phone: string;
    request: AuditRequest;
    allCenters?: true;
  },
): Promise<void> {
  return audit(
    anonymousContext(tenantId),
    "portal.sign_in_failed",
    "portal_account",
    input.accountId,
    {
      reason: input.reason,
      method: input.method,
      recipientMasked: maskPhone(input.phone),
      ...(input.allCenters ? { allCenters: true } : {}),
    },
    { tx, request: input.request, actor: { type: "anonymous" } },
  );
}

export type RequestCodeResult =
  /** Same answer for every number. `send` is set only for an eligible number: send it after the response. */
  | { ok: true; send: { phone: string; code: string } | null }
  | { ok: false; error: "invalid_phone" | "rate_limited" | "unavailable" };

/**
 * Step 1 (ADR 0010 §2 "Request a code"). Always writes a code row for a valid phone that is not
 * over a limit, eligible or not, so limits and answers reveal nothing. The caller sends the
 * code (if any) with sendOneTimeCode() after the response, outside this transaction.
 */
export async function requestPortalCode(
  input: { tenantId: string; phone: string; request: AuditRequest },
  options: PortalOptions = {},
): Promise<RequestCodeResult> {
  const phone = normalizeVnPhone(input.phone);
  if (!phone) return { ok: false, error: "invalid_phone" };
  const route = options.route !== undefined ? options.route : getOneTimeCodeRoute();
  if (route === null) return { ok: false, error: "unavailable" };
  const limits = options.limits ?? sendLimitsFromEnv();
  const key = hmacKey(options);
  const ip = normalizeIp(input.request.ip);
  const ipBucket = ipRateLimitBucket(ip);
  const request: AuditRequest = { ...input.request, ip };
  const { tenantId } = input;

  // Per-IP limit across every center (#361, ADR 0017): own transaction, before this request's rows.
  // Audited as the per-center send limit, plus allCenters.
  const admitted = await admitSignedOutRequest(
    { tenantId, endpoint: "portal_code_request", ip },
    { db: options.db, limits: options.signedOutLimits },
  );
  if (!admitted) {
    await withTenant(
      anonymousContext(tenantId),
      (tx) =>
        auditFailure(tx, tenantId, {
          accountId: null,
          reason: "rate_limited",
          method: methodFor(route),
          phone,
          request,
          allCenters: true,
        }),
      options.db,
    );
    return { ok: false, error: "rate_limited" };
  }

  return withTenant(
    anonymousContext(tenantId),
    async (tx) => {
      const keys = [codeLockKey(tenantId, "phone", phone)];
      if (ipBucket) keys.push(codeLockKey(tenantId, "ip", ipBucket));
      await lockKeys(tx, keys);

      const windowStart = sql`now() - make_interval(secs => ${limits.windowMs / 1000})`;
      const dayStart = sql`now() - make_interval(secs => ${DAY_MS / 1000})`;
      const [byPhone] = await tx
        .select({ n: count() })
        .from(oneTimeCode)
        .where(and(eq(oneTimeCode.phone, phone), gt(oneTimeCode.createdAt, windowStart)));
      const [byPhoneDay] = await tx
        .select({ n: count() })
        .from(oneTimeCode)
        .where(and(eq(oneTimeCode.phone, phone), gt(oneTimeCode.createdAt, dayStart)));
      let byIp: number | null = null;
      if (ipBucket) {
        const [r] = await tx
          .select({ n: count() })
          .from(oneTimeCode)
          .where(and(eq(oneTimeCode.ip, ipBucket), gt(oneTimeCode.createdAt, windowStart)));
        byIp = r.n;
      }
      if (isOverSendLimit({ phone: byPhone.n, phoneDay: byPhoneDay.n, ip: byIp }, limits)) {
        await auditFailure(tx, tenantId, {
          accountId: null,
          reason: "rate_limited",
          method: methodFor(route),
          phone,
          request,
        });
        return { ok: false as const, error: "rate_limited" as const };
      }

      const [{ eligible }] = (await tx.execute(
        sql`select public.app_portal_sign_in_eligible(${phone}) as eligible`,
      )) as unknown as [{ eligible: boolean }];
      const code = eligible ? generateCode() : null;
      await tx.insert(oneTimeCode).values({
        tenantId,
        phone,
        codeHash: code ? hashCode(key, { tenantId, phone, code }) : unusableCodeHash(),
        purpose: "portal_sign_in",
        channel: route,
        expiresAt: sql`now() + make_interval(secs => ${CODE_TTL_MS / 1000})`,
        ip: ipBucket,
      });
      return { ok: true as const, send: code ? { phone, code } : null };
    },
    options.db,
  );
}

export type VerifyCodeResult =
  | { ok: true; token: string; expiresAt: Date; portalAccountId: string }
  /**
   * `invalid_code`: wrong code (try again). `code_expired`: no usable code (request a new one).
   * `rate_limited`: too many guesses (request a new one later). `not_allowed`: the right code,
   * but the number cannot sign in (contact the center).
   */
  | { ok: false; error: "invalid_phone" | "invalid_code" | "code_expired" | "rate_limited" | "not_allowed" };

/**
 * Step 2 (ADR 0010 §2 "Verify a code"): one transaction holding the (center, phone) lock. The
 * newest code row for the phone is the only one that counts. A right code is consumed, the
 * account opened (app_portal_open_account) and a session created, all in that transaction.
 */
export async function verifyPortalCode(
  input: { tenantId: string; phone: string; code: string; request: AuditRequest; userAgent?: string | null },
  options: PortalOptions = {},
): Promise<VerifyCodeResult> {
  const phone = normalizeVnPhone(input.phone);
  if (!phone) return { ok: false, error: "invalid_phone" };
  const key = hmacKey(options);
  const ip = normalizeIp(input.request.ip);
  const request: AuditRequest = { ...input.request, ip };
  const ipBucket = ipRateLimitBucket(ip);
  const limits = options.limits ?? sendLimitsFromEnv();
  const { tenantId } = input;
  const candidate = /^[0-9]{6}$/.test(input.code) ? input.code : null;

  // Per-IP limit across every center (#361, ADR 0017): own transaction, before the code row is
  // read, so a refused check uses no guess and adds no row. No audit (as the per-IP check limit).
  const admitted = await admitSignedOutRequest(
    { tenantId, endpoint: "portal_code_check", ip },
    { db: options.db, limits: options.signedOutLimits },
  );
  if (!admitted) return { ok: false, error: "rate_limited" };

  return withTenant(
    anonymousContext(tenantId),
    async (tx) => {
      const keys = [codeLockKey(tenantId, "phone", phone)];
      if (ipBucket) keys.push(codeLockKey(tenantId, "ip", ipBucket));
      await lockKeys(tx, keys);
      // Per-IP limit on failed checks (ADR 0010 "Checks per IP", #64): refused before the code
      // row is read, so a refused check neither uses a guess nor adds a row.
      if (ipBucket) {
        const windowStart = sql`now() - make_interval(secs => ${limits.windowMs / 1000})`;
        const [failures] = await tx
          .select({ n: count() })
          .from(codeCheckFailure)
          .where(
            and(
              eq(codeCheckFailure.tenantId, tenantId),
              eq(codeCheckFailure.ip, sql`${ipBucket}::inet`),
              gt(codeCheckFailure.createdAt, windowStart),
            ),
          );
        if (isOverCheckLimit(failures.n, limits)) return { ok: false as const, error: "rate_limited" as const };
      }
      const [row] = await tx
        .select({
          id: oneTimeCode.id,
          codeHash: oneTimeCode.codeHash,
          channel: oneTimeCode.channel,
          attempts: oneTimeCode.attempts,
          usable: sql<boolean>`${oneTimeCode.consumedAt} is null and ${oneTimeCode.expiresAt} > now()`,
        })
        .from(oneTimeCode)
        .where(and(eq(oneTimeCode.phone, phone), eq(oneTimeCode.purpose, "portal_sign_in")))
        .orderBy(desc(oneTimeCode.createdAt), desc(oneTimeCode.id))
        .limit(1)
        .for("update");
      const method = methodFor(row?.channel ?? getOneTimeCodeRoute() ?? "sms");
      const fail = async (reason: PortalSignInFailureReason, accountId: string | null = null) => {
        await auditFailure(tx, tenantId, { accountId, reason, method, phone, request });
      };

      if (!row) {
        // No code was ever requested for this number here: nothing to audit (an unlimited
        // loop of such checks must not grow the audit log, review S2).
        return { ok: false as const, error: "code_expired" as const };
      }
      // A used-up, consumed or expired code: answered without an audit row, so repeating the
      // check cannot grow the audit log. Each code yields at most MAX_CODE_ATTEMPTS
      // `invalid_code` entries, and codes are limited per phone and per IP.
      if (!row.usable) return { ok: false as const, error: "code_expired" as const };
      if (row.attempts >= MAX_CODE_ATTEMPTS) return { ok: false as const, error: "rate_limited" as const };
      await tx
        .update(oneTimeCode)
        .set({ attempts: sql`${oneTimeCode.attempts} + 1` })
        .where(eq(oneTimeCode.id, row.id));
      const right =
        candidate !== null && codeMatches(row.codeHash, hashCode(key, { tenantId, phone, code: candidate }));
      if (!right) {
        if (ipBucket) await tx.insert(codeCheckFailure).values({ tenantId, ip: ipBucket });
        await fail("invalid_code");
        return { ok: false as const, error: "invalid_code" as const };
      }

      await tx
        .update(oneTimeCode)
        .set({ consumedAt: sql`now()` })
        .where(eq(oneTimeCode.id, row.id));
      const [opened] = (await tx.execute(
        sql`select outcome, portal_account_id, phone_moved, previous_phone_masked, detached_account_id
              from public.app_portal_open_account(${row.id}::uuid)`,
      )) as unknown as [
        {
          outcome: string;
          portal_account_id: string | null;
          phone_moved: boolean | null;
          previous_phone_masked: string | null;
          detached_account_id: string | null;
        },
      ];
      if (opened.outcome !== "signed_in" || !opened.portal_account_id) {
        const reason = (["not_eligible", "account_disabled", "phone_conflict"] as const).find(
          (r) => r === opened.outcome,
        );
        await fail(reason ?? "not_eligible", opened.portal_account_id);
        return { ok: false as const, error: "not_allowed" as const };
      }

      const accountId = opened.portal_account_id;
      const { token, expiresAt } = await insertPortalSession(tx, {
        tenantId,
        portalAccountId: accountId,
        method,
        ip,
        userAgent: input.userAgent ?? input.request.userAgent,
      });
      // Phone changes made by app_portal_open_account (0010, #64), for takeover investigations.
      if (opened.detached_account_id) {
        await audit(
          anonymousContext(tenantId),
          "portal.account_detached",
          "portal_account",
          opened.detached_account_id,
          { previousMasked: maskPhone(phone) },
          { tx, request, actor: { type: "anonymous" } },
        );
      }
      if (opened.phone_moved) {
        await audit(
          anonymousContext(tenantId),
          "portal.phone_moved",
          "portal_account",
          accountId,
          { method, previousMasked: opened.previous_phone_masked ?? undefined, recipientMasked: maskPhone(phone) },
          { tx, request, actor: { type: "anonymous" } },
        );
      }
      await audit(
        anonymousContext(tenantId),
        "portal.sign_in",
        "portal_account",
        accountId,
        { method, recipientMasked: maskPhone(phone) },
        { tx, request, actor: { type: "anonymous" } },
      );
      return { ok: true as const, token, expiresAt, portalAccountId: accountId };
    },
    options.db,
  );
}

/**
 * Inserts a portal session for an account and returns its token (shown once, stored as a hash)
 * and absolute expiry. The one place a portal session is created: code sign-in and signed
 * links (`method` `portal_link`) share the lifetimes and the row shape. Caller's transaction.
 */
export async function insertPortalSession(
  tx: Tx,
  input: { tenantId: string; portalAccountId: string; method: SignInMethod; ip: string | null; userAgent?: string | null },
): Promise<{ token: string; expiresAt: Date }> {
  const token = generateSessionToken();
  const [times] = (await tx.execute(
    sql`select now() as now, now() + make_interval(secs => ${SESSION_ABSOLUTE_MS / 1000}) as expires_at,
               now() + make_interval(secs => ${SESSION_IDLE_MS / 1000}) as idle_expires_at`,
  )) as unknown as [{ now: Date | string; expires_at: Date | string; idle_expires_at: Date | string }];
  const expiresAt = new Date(times.expires_at);
  await tx.insert(session).values({
    tokenHash: hashSessionToken(token),
    tenantId: input.tenantId,
    portalAccountId: input.portalAccountId,
    authMethod: input.method,
    idleExpiresAt: new Date(times.idle_expires_at),
    expiresAt,
    ip: input.ip,
    userAgent: cleanUserAgent(input.userAgent),
  });
  return { token, expiresAt };
}

function cleanUserAgent(value: string | null | undefined): string | null {
  if (!value) return null;
  const v = value
    .replace(/[^\x20-\x7e]/g, "")
    .trim()
    .slice(0, 512);
  return v.length > 0 ? v : null;
}

/** A signed-in parent or student. Ids only: no family data until the portal context exists. */
export type PortalSession = {
  tenantId: string;
  portalAccountId: string;
  kind: "guardian" | "student";
  /** Students the account may see right now (app_portal_account_student_ids). */
  studentIds: string[];
  expiresAt: Date;
};

/**
 * Looks up a portal session by token in center `tenantId` (ADR 0010 "Portal sessions"):
 * expired → deleted; disabled account → all its sessions deleted; no student left to see →
 * deleted. Extends the idle window at most hourly. Runs in the caller's anonymous transaction.
 */
export async function validatePortalSessionToken(
  tx: Tx,
  tenantId: string,
  token: string,
): Promise<PortalSession | null> {
  const tokenHash = hashSessionToken(token);
  const [row] = await tx
    .select({
      tenantId: session.tenantId,
      portalAccountId: session.portalAccountId,
      lastSeenAt: session.lastSeenAt,
      expiresAt: session.expiresAt,
      expired: sql<boolean>`${session.idleExpiresAt} <= now() or ${session.expiresAt} <= now()`,
      extend: sql<boolean>`${session.lastSeenAt} <= now() - make_interval(secs => ${SESSION_EXTEND_INTERVAL_MS / 1000})`,
      kind: portalAccount.kind,
      status: portalAccount.status,
    })
    .from(session)
    .innerJoin(
      portalAccount,
      and(eq(portalAccount.tenantId, session.tenantId), eq(portalAccount.id, session.portalAccountId)),
    )
    .where(eq(session.tokenHash, tokenHash))
    .limit(1);
  if (!row || row.portalAccountId === null || row.tenantId !== tenantId) return null;
  const accountId = row.portalAccountId;
  if (row.expired) {
    await tx.delete(session).where(eq(session.tokenHash, tokenHash));
    return null;
  }
  if (row.status !== "active") {
    await tx.delete(session).where(eq(session.portalAccountId, accountId));
    return null;
  }
  const [ids] = (await tx.execute(
    sql`select public.app_portal_account_student_ids(${accountId}::uuid) as ids`,
  )) as unknown as [{ ids: string[] | string }];
  const studentIds = parseUuidArray(ids.ids);
  if (studentIds.length === 0) {
    await tx.delete(session).where(eq(session.tokenHash, tokenHash));
    return null;
  }
  if (row.extend) {
    await tx
      .update(session)
      .set({
        lastSeenAt: sql`now()`,
        idleExpiresAt: sql`least(now() + make_interval(secs => ${SESSION_IDLE_MS / 1000}), ${session.expiresAt})`,
      })
      .where(eq(session.tokenHash, tokenHash));
  }
  return {
    tenantId,
    portalAccountId: accountId,
    kind: row.kind as PortalSession["kind"],
    studentIds,
    expiresAt: row.expiresAt,
  };
}

/** node-postgres returns uuid[] as an array; some drivers as "{a,b}". */
function parseUuidArray(value: string[] | string | null): string[] {
  if (Array.isArray(value)) return value;
  if (!value || value === "{}") return [];
  return value
    .replace(/^\{|\}$/g, "")
    .split(",")
    .filter(Boolean);
}

/** Sign-out: deletes a portal session row. Returns the account it belonged to, or null. */
export async function deletePortalSession(tx: Tx, token: string): Promise<string | null> {
  const [row] = await tx
    .delete(session)
    .where(and(eq(session.tokenHash, hashSessionToken(token)), sql`${session.portalAccountId} is not null`))
    .returning({ portalAccountId: session.portalAccountId });
  return row?.portalAccountId ?? null;
}

/**
 * Cleanup (ADR 0010 "Retention"): code rows 24 hours after they expired, and failed-check rows
 * older than 24 hours. Returns how many code rows went (check rows are not counted).
 */
export async function deleteOldCodes(tx: Tx): Promise<number> {
  const rows = await tx
    .delete(oneTimeCode)
    .where(lt(oneTimeCode.expiresAt, sql`now() - interval '24 hours'`))
    .returning({ id: oneTimeCode.id });
  await tx.delete(codeCheckFailure).where(lt(codeCheckFailure.createdAt, sql`now() - interval '24 hours'`));
  return rows.length;
}
