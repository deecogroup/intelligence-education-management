import { and, desc, eq } from "drizzle-orm";
import { consentRecord, type Tx } from "@/db";
import type { PermissionContext } from "@/lib/permissions/map";

/** Whether the student's latest `messages` consent is granted (nothing recorded = no consent). */
export async function messagesConsentGranted(tx: Tx, ctx: PermissionContext, studentId: string): Promise<boolean> {
  const [latest] = await tx
    .select({ decision: consentRecord.decision })
    .from(consentRecord)
    .where(and(eq(consentRecord.tenantId, ctx.tenantId), eq(consentRecord.studentId, studentId), eq(consentRecord.scope, "messages")))
    .orderBy(desc(consentRecord.occurredAt), desc(consentRecord.id))
    .limit(1);
  return latest?.decision === "granted";
}
