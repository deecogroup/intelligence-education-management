import { and, eq } from "drizzle-orm";
import { messageSetting, type MessageType, type Tx } from "@/db";
import type { PermissionContext } from "@/lib/permissions/map";

/**
 * Is this message type switched on for the tenant (`message_setting.enabled`)? No row means
 * enabled (defaults row 53). Filtered by the caller's tenant and read under row security: every signed-in role of the
 * tenant may read `message_setting`.
 */
export async function messageTypeEnabled(tx: Tx, ctx: Pick<PermissionContext, "tenantId">, type: MessageType): Promise<boolean> {
  const [row] = await tx.select({ enabled: messageSetting.enabled }).from(messageSetting).where(and(eq(messageSetting.tenantId, ctx.tenantId), eq(messageSetting.messageType, type))).limit(1);
  return row ? row.enabled : true;
}
