// The center owner's side of platform support access (#185, ADR 0027 §5, §9, migration 0194). Owner only
// (permission resource `settings`); row security and the database functions repeat it. The reads name their
// columns: `opened_session_id` is not granted to the app.
import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db";
import { SUPPORT_VIEW_CODES, type SupportViewCode } from "@/db/schema";
import { fail, ok, type Result } from "@/lib/errors";
import { authorize, type PermissionContext } from "@/lib/permissions/map";
import type { CenterSupportAccess, OwnerStepOutcome, SupportAccessState } from "../types";

/** Newest requests shown. Anything still open or waiting is at most a day old, far inside this (6 a day). */
export const SUPPORT_ACCESS_LIST_LIMIT = 100;

export type ViewedScreen = { view: SupportViewCode; at: Date };
export type SupportAccessItem = CenterSupportAccess & { screens: ViewedScreen[] };

const idSchema = z.object({ id: z.uuid() }).strict();
const decideSchema = z.object({ id: z.uuid(), decision: z.enum(["approved", "declined"]) }).strict();

type Row = {
  id: string;
  support_code: string;
  reason_code: SupportAccessItem["reasonCode"];
  reason_text: string;
  minutes: number;
  state: SupportAccessState;
  created_at: string;
  request_expires_at: string;
  decision: SupportAccessItem["decision"];
  decided_at: string | null;
  opened_at: string | null;
  expires_at: string | null;
  ended_at: string | null;
  end_reason: SupportAccessItem["endReason"];
};

const date = (v: string | null) => (v === null ? null : new Date(v));
export const isSupportViewCode = (v: unknown): v is SupportViewCode => (SUPPORT_VIEW_CODES as readonly unknown[]).includes(v);

/** The center's requests and visits, newest first, each with the screens support opened. */
export async function listSupportAccess(tx: Tx, ctx: PermissionContext): Promise<SupportAccessItem[]> {
  authorize(ctx, "read", "settings");
  const rows = (await tx.execute(sql`
    select id::text, support_code, reason_code, reason_text, minutes, created_at, request_expires_at, decision, decided_at,
           opened_at, expires_at, ended_at, end_reason,
           app_support_access_state(decision, request_expires_at, opened_at, expires_at, ended_at, end_reason) as state
      from support_access
     where tenant_id = ${ctx.tenantId}::uuid
     order by created_at desc, id desc
     limit ${SUPPORT_ACCESS_LIST_LIMIT}`)) as unknown as Row[];
  if (rows.length === 0) return [];
  const viewed = (await tx.execute(sql`
    select entity_id, data->>'view' as view, occurred_at from audit_log
     where tenant_id = ${ctx.tenantId}::uuid and action = 'support.viewed' and entity_type = 'support_access'
       and entity_id = any(${`{${rows.map((r) => r.id).join(",")}}`}::text[])
     order by occurred_at, id`)) as unknown as { entity_id: string; view: string | null; occurred_at: string }[];
  return rows.map((r) => ({
    id: r.id,
    supportCode: r.support_code,
    reasonCode: r.reason_code,
    reasonText: r.reason_text,
    minutes: Number(r.minutes) as SupportAccessItem["minutes"],
    state: r.state,
    createdAt: new Date(r.created_at),
    requestExpiresAt: new Date(r.request_expires_at),
    decision: r.decision,
    decidedAt: date(r.decided_at),
    openedAt: date(r.opened_at),
    expiresAt: date(r.expires_at),
    endedAt: date(r.ended_at),
    endReason: r.end_reason,
    screens: viewed.flatMap((v) => (v.entity_id === r.id && isSupportViewCode(v.view) ? [{ view: v.view, at: new Date(v.occurred_at) }] : [])),
  }));
}

/** `not_found`: no such request at this center. `not_possible`: its state has changed or it lapsed. */
function answer(rows: unknown): Result<null> {
  const outcome = (rows as { outcome: OwnerStepOutcome }[])[0]?.outcome;
  if (outcome === "ok") return ok(null);
  return fail(outcome === "not_found" ? "not_found" : "support_access.not_possible");
}

// The three steps. The database writes the audit entry and, for an early end, the other owners' notifications.

export async function decideSupportAccess(tx: Tx, ctx: PermissionContext, raw: unknown): Promise<Result<null>> {
  authorize(ctx, "write", "settings");
  const parsed = decideSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  return answer(await tx.execute(sql`select app_support_access_decide(${parsed.data.id}::uuid, ${parsed.data.decision}) as outcome`));
}

export async function cancelSupportApproval(tx: Tx, ctx: PermissionContext, raw: unknown): Promise<Result<null>> {
  authorize(ctx, "write", "settings");
  const parsed = idSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  return answer(await tx.execute(sql`select app_support_access_cancel_approval(${parsed.data.id}::uuid) as outcome`));
}

export async function endSupportAccess(tx: Tx, ctx: PermissionContext, raw: unknown): Promise<Result<null>> {
  authorize(ctx, "write", "settings");
  const parsed = idSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  return answer(await tx.execute(sql`select app_support_access_end(${parsed.data.id}::uuid) as outcome`));
}
