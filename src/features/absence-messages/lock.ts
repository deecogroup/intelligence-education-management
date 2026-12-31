// The one writer per parent: the message job, the review queue and `app_absence_review_record()` use this key.
import { sql } from "drizzle-orm";
import type { Tx } from "@/db";

/** Held until the transaction ends. */
export async function lockParent(tx: Tx, tenantId: string, guardianId: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`absence:${tenantId}:${guardianId}`}, 0))`);
}
