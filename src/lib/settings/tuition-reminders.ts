import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { messageSetting, type MessageType, type Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { ok, type Result } from "@/lib/errors";
import { authorize, type PermissionContext } from "@/lib/permissions/map";

// Settings → Center rules, "Nhắc học phí" (issue #119, defaults row 333): one owner-only on/off
// that writes the `enabled` flag of both tuition reminder message types (payment_reminder and
// overdue_reminder) in `message_setting`. No row means enabled (defaults row 53), so turning on
// writes only where a row says off. The daily job lists no switched-off type. One
// `message_setting.changed` audit entry per type whose flag changed. #130's screen later shows the
// same rows per type (and the sending mode, which this switch never touches).
export const TUITION_REMINDER_TYPES = ["payment_reminder", "overdue_reminder"] as const satisfies readonly MessageType[];

/** The switch is on only when both types are enabled; a mixed state (set per type by #130) reads as off. */
export async function readTuitionRemindersEnabled(tx: Tx): Promise<boolean> {
  const rows = await tx
    .select({ type: messageSetting.messageType, enabled: messageSetting.enabled })
    .from(messageSetting)
    .where(inArray(messageSetting.messageType, [...TUITION_REMINDER_TYPES]));
  return rows.every((r) => r.enabled);
}

const inputSchema = z.strictObject({ enabled: z.boolean() });

/**
 * One message-setting save at a time per center. Shared by this switch and the per-type editor of
 * Settings → Messages (#130, `saveMessageSetting`), which read and write the very same rows, so
 * neither can overwrite the other's change between its read and its write.
 */
export async function lockMessageSettings(tx: Tx, tenantId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`message_setting:${tenantId}`}, 0))`);
}

/** Owner only (`center_rules.write`; the message_setting policies refuse everyone else too). */
export async function setTuitionReminders(
  deps: { tx: Tx; request?: AuditRequest },
  ctx: PermissionContext,
  raw: unknown,
): Promise<Result<{ enabled: boolean; changed: number }>> {
  authorize(ctx, "write", "center_rules", null, { entity: { type: "tenant", id: ctx.tenantId } });
  const parsed = inputSchema.safeParse(raw);
  if (!parsed.success) return { ok: false, error: { code: "validation.invalid" } };
  const { enabled } = parsed.data;
  const { tx } = deps;
  // One switch at a time per center, like the other rule saves.
  await lockMessageSettings(tx, ctx.tenantId);
  const rows = await tx
    .select({ type: messageSetting.messageType, enabled: messageSetting.enabled })
    .from(messageSetting)
    .where(inArray(messageSetting.messageType, [...TUITION_REMINDER_TYPES]));
  const stored = new Map<string, boolean>(rows.map((r) => [r.type, r.enabled]));
  let changed = 0;
  for (const type of TUITION_REMINDER_TYPES) {
    const old = stored.get(type) ?? true;
    if (old === enabled) continue;
    if (stored.has(type)) {
      await tx
        .update(messageSetting)
        .set({ enabled, updatedBy: ctx.userId, version: sql`${messageSetting.version} + 1` })
        .where(and(eq(messageSetting.tenantId, ctx.tenantId), eq(messageSetting.messageType, type)));
    } else {
      await tx.insert(messageSetting).values({ tenantId: ctx.tenantId, messageType: type, enabled, updatedBy: ctx.userId });
    }
    await writeAudit(tx, {
      action: "message_setting.changed",
      entityType: "message_setting",
      entityId: type,
      metadata: { type, oldEnabled: old, newEnabled: enabled },
      request: deps.request,
    });
    changed += 1;
  }
  return ok({ enabled, changed });
}
