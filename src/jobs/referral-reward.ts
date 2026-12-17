// The referral reward job (issue #149; architecture.md "Migrated: referral rewards"). For every active
// tenant, as the system actor, app_referral_reward_pending rewards the recorded referrals whose referred
// student has made a first payment (not voided, not imported): it records the center's reward (a gift,
// or a single-use voucher), opens the follow-up task for the referring family's salesperson and files
// the `referral.rewarded` notification. The rule lives in SQL; this file runs it per tenant and writes
// one `referral.rewarded` audit entry per row in the same transaction, so the reward and its trace
// commit together. Idempotent: a rewarded referral is never picked again. One tenant's failure does not
// stop the next; what is logged is the tenant id, the error class, SQLSTATE, constraint and the failing
// referral's id (from the function's re-raised message), never the error text. Returns counts only.
// No "server-only" marker: the message worker (run by tsx outside Next) imports this file.
import { sql } from "drizzle-orm";
import { TenantNotActiveError, withSystemActor } from "@/db";
import { writeAudit } from "@/lib/audit/write";
import { env } from "@/lib/env";
import { REFERRAL_REWARD_BATCH } from "@/lib/messaging/queue/queues";

type Db = NonNullable<Parameters<typeof withSystemActor>[2]>;

export type ReferralRewardResult = { rewarded: number; discounts: number; unassigned: number };
const ZERO: ReferralRewardResult = { rewarded: 0, discounts: 0, unassigned: 0 };

/** FEATURE_REFERRALS, readable by the worker (src/features/referrals/flag.ts is server-only). */
export function referralRewardJobEnabled(): boolean {
  return env().FEATURE_REFERRALS === "on";
}

type PendingRow = {
  referral_id: string;
  branch_id: string;
  student_id: string;
  referring_guardian_id: string;
  payment_id: string;
  reward_kind: "discount" | "gift";
  reward_value_vnd: string | number | null;
  voucher_id: string | null;
  follow_up_task_id: string;
  assigned_user_id: string | null;
};

/** Rewards one tenant's pending referrals (up to the batch size) in one transaction, with their audit entries. */
export async function rewardReferralsTenant(
  tenantId: string,
  deps: { db?: Db; batch?: number } = {},
): Promise<ReferralRewardResult> {
  try {
    return await withSystemActor(
      tenantId,
      async (tx) => {
        const rows = (await tx.execute(
          sql`select * from app_referral_reward_pending(${deps.batch ?? REFERRAL_REWARD_BATCH}::integer)`,
        )) as unknown as PendingRow[];
        for (const r of rows) {
          await writeAudit(tx, {
            action: "referral.rewarded",
            entityType: "referral",
            entityId: r.referral_id,
            branchId: r.branch_id,
            actor: { type: "system" },
            metadata: {
              studentId: r.student_id,
              referringGuardianId: r.referring_guardian_id,
              rewardKind: r.reward_kind,
              rewardValueVnd: r.reward_value_vnd === null ? null : Number(r.reward_value_vnd),
              voucherId: r.voucher_id,
              paymentId: r.payment_id,
              followUpTaskId: r.follow_up_task_id,
              assignedUserId: r.assigned_user_id,
            },
          });
        }
        return {
          rewarded: rows.length,
          discounts: rows.filter((r) => r.reward_kind === "discount").length,
          unassigned: rows.filter((r) => r.assigned_user_id === null).length,
        };
      },
      deps.db,
    );
  } catch (e) {
    if (e instanceof TenantNotActiveError) return { ...ZERO };
    throw e;
  }
}

const REFERRAL_RE = /^referral reward ([0-9a-f-]{36}) failed$/;

/**
 * A log-safe summary of a failure: the error class, then SQLSTATE, constraint and the failing referral
 * (id) when the database error carries them. Walks `cause` (drizzle wraps the driver's error). Never
 * the message text or detail of any other error.
 */
export function describeReferralRewardError(e: unknown): string {
  const parts = [e instanceof Error ? e.constructor.name : typeof e];
  let cur: unknown = e;
  for (let depth = 0; depth < 4 && cur && typeof cur === "object"; depth++) {
    const err = cur as { code?: unknown; constraint_name?: unknown; message?: unknown; cause?: unknown };
    if (typeof err.code === "string" && /^[0-9A-Z]{5}$/.test(err.code)) {
      parts.push(`sqlstate=${err.code}`);
      if (typeof err.constraint_name === "string" && /^[a-z0-9_]{1,63}$/.test(err.constraint_name)) {
        parts.push(`constraint=${err.constraint_name}`);
      }
      const m = typeof err.message === "string" ? REFERRAL_RE.exec(err.message) : null;
      if (m) parts.push(`referral=${m[1]}`);
      break;
    }
    cur = err.cause;
  }
  return parts.join(" ");
}

/** Every tenant in turn; a failing tenant is reported (describeReferralRewardError) and the next one runs. */
export async function rewardReferralsTenants(
  tenantIds: readonly string[],
  onError: (tenantId: string, error: string) => void,
  rewardOne: (tenantId: string) => Promise<ReferralRewardResult> = (id) => rewardReferralsTenant(id),
): Promise<ReferralRewardResult> {
  const total: ReferralRewardResult = { ...ZERO };
  for (const tenantId of tenantIds) {
    try {
      const r = await rewardOne(tenantId);
      total.rewarded += r.rewarded;
      total.discounts += r.discounts;
      total.unassigned += r.unassigned;
    } catch (e) {
      onError(tenantId, describeReferralRewardError(e));
    }
  }
  return total;
}
