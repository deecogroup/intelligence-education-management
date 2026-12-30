// Linking parents to the center's Zalo account (issue #137, ADR 0029, drizzle/0187_zalo_linking.sql): the only
// callers of the app_guardian_* and app_zalo_* functions. Each takes the caller's transaction and writes its
// own audit entry in it. The caller checks FEATURE_ZALO_LINKING, and staff callers authorize `zalo_links`
// first; the database checks role and branch again (42501). Never log or return a code hash or a Zalo id.
// No "server-only": the worker and database tests import it.
import { sql } from "drizzle-orm";
import { withSystemActor, type GuardianLinkCodeOutcome, type GuardianLinkCodeSource, type Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit/write";
import { fail, ok, type Result } from "@/lib/errors";
import { generateLinkCode, hashLinkCode } from "./code";

async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
const date = (v: Date | string) => new Date(v);

// ----- Staff (the signed-in user's withTenant transaction) ---------------------------------------

export type GuardianZaloState = "linked" | "unfollowed" | "none";
export type GuardianZaloStatus = { guardianId: string; state: GuardianZaloState; since: Date | null };

/** One entry per parent of the child, the main parent first. Empty for a child the caller may not see. */
export async function getGuardianZaloStatus(tx: Tx, studentId: string): Promise<GuardianZaloStatus[]> {
  const found = await rows<{ guardian_id: string; state: GuardianZaloState; since: Date | string | null }>(
    tx,
    sql`select guardian_id, state, since from app_guardian_zalo_status(${studentId}::uuid)`,
  );
  return found.map((r) => ({ guardianId: r.guardian_id, state: r.state, since: r.since === null ? null : date(r.since) }));
}

/**
 * Runs a staff change in a savepoint. A parent who also has a child outside the caller's branches is changed by
 * the owner only (defaults row 83): that refusal becomes an answer; every other error is thrown.
 */
async function staffChange<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<Result<T[]>> {
  try {
    return ok(await tx.transaction((sp) => rows<T>(sp as Tx, q)));
  } catch (e) {
    const cause = (e as { cause?: { constraint_name?: string } }).cause;
    if (cause?.constraint_name === "zalo_link_shared_parent") return fail("zalo_links.guardian_shared_other_branch");
    throw e;
  }
}

export type StaffLinkCode = { codeId: string; code: string; expiresAt: Date };

/**
 * A new code for the QR dialog; ends the parent's earlier unused staff codes. `code` goes to the screen and
 * nowhere else: it cannot be read again. Fails with `not_found` (child or parent) or
 * `zalo_links.guardian_shared_other_branch` (only the owner may).
 */
export async function createStaffLinkCode(
  tx: Tx,
  input: { studentId: string; guardianId: string },
  request?: AuditRequest,
): Promise<Result<StaffLinkCode>> {
  const code = generateLinkCode();
  const made = await staffChange<{ code_id: string; expires_at: Date | string }>(
    tx,
    sql`select code_id, expires_at
          from app_guardian_link_code_create(${input.studentId}::uuid, ${input.guardianId}::uuid, ${hashLinkCode(code)})`,
  );
  if (!made.ok) return made;
  const [r] = made.data;
  if (!r) return fail("not_found");
  await writeAudit(tx, {
    action: "guardian.link_code_created",
    entityType: "guardian",
    entityId: input.guardianId,
    metadata: { channel: "zalo" },
    request,
  });
  return ok({ codeId: r.code_id, code, expiresAt: date(r.expires_at) });
}

export type LinkCodeState = "waiting" | GuardianLinkCodeOutcome | "expired";

/** What became of the caller's own code (the dialog asks every 4 seconds). Null = not theirs, or gone: show "expired". */
export async function getLinkCodeState(tx: Tx, codeId: string): Promise<LinkCodeState | null> {
  const [r] = await rows<{ state: LinkCodeState | null }>(tx, sql`select app_guardian_link_code_state(${codeId}::uuid) as state`);
  return r?.state ?? null;
}

/**
 * Ends all Zalo links and unused codes of the parent. `removed` counts the links; 0 = there was none (not
 * audited). Fails like createStaffLinkCode.
 */
export async function removeZaloLinks(
  tx: Tx,
  input: { studentId: string; guardianId: string },
  request?: AuditRequest,
): Promise<Result<{ removed: number }>> {
  const done = await staffChange<{ n: number | null }>(
    tx,
    sql`select app_guardian_zalo_unlink(${input.studentId}::uuid, ${input.guardianId}::uuid) as n`,
  );
  if (!done.ok) return done;
  const n = done.data[0]?.n ?? null;
  if (n === null) return fail("not_found");
  if (n > 0) {
    await writeAudit(tx, {
      action: "guardian.channel_unlinked",
      entityType: "guardian",
      entityId: input.guardianId,
      metadata: { channel: "zalo", reason: "staff" },
      request,
    });
  }
  return ok({ removed: n });
}

// ----- Webhook and simulator (withSystemActor of the center) --------------------------------------

async function auditLinked(tx: Tx, guardianId: string, via: GuardianLinkCodeSource | "shared_phone"): Promise<void> {
  await writeAudit(tx, {
    action: "guardian.channel_linked",
    entityType: "guardian",
    entityId: guardianId,
    metadata: { channel: "zalo", via },
    actor: { type: "system" },
  });
}

export type LinkCodeResult =
  /** `isNew: false`: linked before, or the same message again. Do not store the text. */
  | { outcome: "linked"; guardianId: string; isNew: boolean }
  /** The sender is another parent's; the code is used up. Do not store the text. */
  | { outcome: "already_linked" }
  /** Store for review as `{"kind":"link_code","outcome":…}`, without the code. */
  | { outcome: "expired" | "used" | "unknown" };

/** A Zalo user sent `code` (from parseLinkCode). A new link also names the parent on that person's earlier messages. */
export async function redeemLinkCode(tx: Tx, input: { code: string; zaloUserId: string }): Promise<LinkCodeResult> {
  const [r] = await rows<{
    outcome: LinkCodeResult["outcome"];
    guardian_id: string | null;
    source: GuardianLinkCodeSource | null;
    is_new: boolean;
  }>(
    tx,
    sql`select outcome, guardian_id, source, is_new
          from app_guardian_link_code_use(${hashLinkCode(input.code)}, ${input.zaloUserId})`,
  );
  if (r.outcome !== "linked") return { outcome: r.outcome };
  if (r.is_new) await auditLinked(tx, r.guardian_id!, r.source!);
  return { outcome: "linked", guardianId: r.guardian_id!, isNew: r.is_new };
}

export type SharedPhoneResult =
  | { outcome: "linked"; guardianId: string; isNew: boolean }
  /** Store for review as `{"kind":"contact","outcome":…}` (`invalid_phone` is the caller's, from normalizeVnPhone). */
  | { outcome: "no_match" | "ambiguous" | "already_linked" | "unproven" };

/** A Zalo user shared `phone` (normalised). `proven`: Zalo guarantees the number is theirs (ZALO_SHARED_PHONE_PROVEN). */
export async function linkSharedPhone(
  tx: Tx,
  input: { phone: string; zaloUserId: string; proven: boolean },
): Promise<SharedPhoneResult> {
  const [r] = await rows<{ outcome: SharedPhoneResult["outcome"]; guardian_id: string | null; is_new: boolean }>(
    tx,
    sql`select outcome, guardian_id, is_new
          from app_zalo_link_shared_phone(${input.zaloUserId}, ${input.phone}, ${input.proven})`,
  );
  if (r.outcome !== "linked") return { outcome: r.outcome };
  if (r.is_new) await auditLinked(tx, r.guardian_id!, "shared_phone");
  return { outcome: "linked", guardianId: r.guardian_id!, isNew: r.is_new };
}

/**
 * Follow or unfollow of a linked person; false = nobody linked, or an older event than the last one applied (or
 * than the link). `at`: the event's own time; missing or in the future = now.
 */
export async function recordFollowEvent(
  tx: Tx,
  input: { zaloUserId: string; kind: "follow" | "unfollow"; at: Date | null },
): Promise<boolean> {
  const at = sql`least(${input.at?.toISOString() ?? null}::timestamptz, now())`;
  const done = await rows(
    tx,
    sql`update guardian_channel_link
           set follow_event_at = ${at}, unfollowed_at = ${input.kind === "unfollow" ? at : null}
         where channel = 'zalo' and external_user_id = ${input.zaloUserId}
           and coalesce(follow_event_at, created_at) < ${at}
         returning 1`,
  );
  return done.length > 0;
}

// ----- The invitation (job and message worker, withSystemActor) -----------------------------------

export type ZaloInviteDue = { branchId: string; studentId: string; guardianId: string };

/** Parents to invite now, one entry each. Hold a per-center advisory lock from here to the filing (ADR 0029 §7). */
export async function listZaloInvitesDue(tx: Tx): Promise<ZaloInviteDue[]> {
  const due = await rows<{ branch_id: string; student_id: string; guardian_id: string }>(
    tx,
    sql`select branch_id, student_id, guardian_id from app_zalo_invites_due()`,
  );
  return due.map((r) => ({ branchId: r.branch_id, studentId: r.student_id, guardianId: r.guardian_id }));
}

/** At pickup: the parent was linked after the invitation was filed, so the worker sets it `cancelled`. */
export async function isZaloInviteObsolete(tx: Tx, messageId: string): Promise<boolean> {
  const found = await rows(
    tx,
    sql`select 1 from message m
          join guardian_channel_link l on l.tenant_id = m.tenant_id and l.guardian_id = m.guardian_id and l.channel = 'zalo'
         where m.id = ${messageId}::uuid and m.message_type = 'zalo_follow_invite' limit 1`,
  );
  return found.length > 0;
}

/**
 * The code of an invitation, in the transaction that sets `sending`. Only the channel gets it; store the text
 * through redactLinkCodes. `phone`: the number the message goes to. When it is no longer the parent's this
 * throws 40001: roll back and try again from reading the parent. Null = not a waiting invitation, or the parent
 * is linked: do not send.
 */
export async function createInviteLinkCode(
  tx: Tx,
  input: { messageId: string; phone: string },
): Promise<{ code: string; expiresAt: Date } | null> {
  const code = generateLinkCode();
  const [r] = await rows<{ expires_at: Date | string | null }>(
    tx,
    sql`select app_zalo_invite_code_create(${input.messageId}::uuid, ${input.phone}, ${hashLinkCode(code)}) as expires_at`,
  );
  return r?.expires_at ? { code, expiresAt: date(r.expires_at) } : null;
}

/**
 * Housekeeping: deletes the center's codes made over 30 days ago, used or not, and with them the Zalo ids in
 * `used_by`. Links stay. Returns how many went. Run it daily for every active center, whatever FEATURE_ZALO_LINKING says.
 */
export async function deleteOldLinkCodes(tx: Tx): Promise<number> {
  const [r] = await rows<{ n: number }>(tx, sql`select app_guardian_link_code_cleanup() as n`);
  return Number(r?.n ?? 0);
}

// ----- The public page /zalo ----------------------------------------------------------------------

/**
 * The center's Official Account id for `https://zalo.me/<id>`, or null when none is connected. Reads that one
 * public column as the system actor. Throws TenantNotActiveError for a center that is not active.
 */
export async function getZaloAccountId(tenantId: string, db?: Parameters<typeof withSystemActor>[2]): Promise<string | null> {
  return withSystemActor(
    tenantId,
    async (tx) => {
      const [r] = await rows<{ account_id: string }>(tx, sql`select account_id from message_channel_credential where channel = 'zalo'`);
      return r?.account_id ?? null;
    },
    db,
  );
}
