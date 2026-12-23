import { sql, type SQL } from "drizzle-orm";
import type { Tx } from "@/db/client";

/**
 * Ends an enrolment as the app role does (0165, #429: iem_app has no UPDATE on enrolment.status).
 * Run it in the context of a user who may write the enrolment; anyone else changes nothing.
 * `endDate` left out keeps the stored end date.
 */
export const endEnrolment = (id: string, status: "finished" | "cancelled", endDate: string | SQL | null = null) =>
  sql`select app_enrolment_end_manual(${id}::uuid, ${status}, (${endDate})::date) as version`;

class Undo extends Error {}
/**
 * Runs `fn` with the enrolment ended, then puts everything back (savepoint): the app role cannot set
 * an ended enrolment to active again. Settings changed inside `fn` go back too.
 */
export async function whileEnded<T>(tx: Tx, id: string, status: "finished" | "cancelled", fn: (sp: Tx) => Promise<T>): Promise<T> {
  let out: { value: T } | undefined;
  await tx
    .transaction(async (raw) => {
      const sp = raw as unknown as Tx;
      await sp.execute(endEnrolment(id, status));
      out = { value: await fn(sp) };
      throw new Undo();
    })
    .catch((e) => {
      if (!(e instanceof Undo)) throw e;
    });
  return out!.value;
}
