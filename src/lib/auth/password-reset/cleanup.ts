import "server-only";
import { sql } from "drizzle-orm";
import type { Tx } from "@/db";

/** Housekeeping (30 days): the center's old request rows and ended links. Returns the counts. */
export async function deletePasswordResetRows(tx: Tx): Promise<{ requests: number; tokens: number }> {
  const [r] = (await tx.execute(sql`select * from app_password_reset_cleanup()`)) as unknown as { requests: number; tokens: number }[];
  return { requests: Number(r?.requests ?? 0), tokens: Number(r?.tokens ?? 0) };
}
