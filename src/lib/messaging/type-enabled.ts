import { eq } from "drizzle-orm";
import { messageSetting, type MessageType, type Tx } from "@/db";

/**
 * Is this message type switched on for the tenant (`message_setting.enabled`)? No row means
 * enabled (defaults row 53). Read under the caller's row security: every signed-in role of the
 * tenant may read `message_setting`.
 */
export async function messageTypeEnabled(tx: Tx, type: MessageType): Promise<boolean> {
  const [row] = await tx.select({ enabled: messageSetting.enabled }).from(messageSetting).where(eq(messageSetting.messageType, type)).limit(1);
  return row ? row.enabled : true;
}
