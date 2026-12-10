import "server-only";
import { sql } from "drizzle-orm";
import type { Tx } from "@/db";

/** Housekeeping (30 days): the center's invitation links that ended or expired long ago. Returns how many went. */
export async function deleteStaffInvitationRows(tx: Tx): Promise<number> {
  const [r] = (await tx.execute(sql`select app_staff_invitation_cleanup() as n`)) as unknown as { n: number }[];
  return Number(r?.n ?? 0);
}
