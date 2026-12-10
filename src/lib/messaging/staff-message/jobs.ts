// Sending staff email jobs (issue #178, ADR 0011 §9): in the same transaction as the row, on the
// shared pg-boss instance of the app (see ../queue/jobs.ts).
import { sql } from "drizzle-orm";
import { PgBoss, fromDrizzle } from "pg-boss";
import type { Tx } from "@/db";
import { getAppBoss } from "../queue/jobs";
import { STAFF_MESSAGE_DELIVER_QUEUE, staffMessagePayload, type StaffMessagePayload } from "../queue/queues";

export interface StaffJobSender {
  /** Queues a delivery job for the staff message inside `tx`; `startAfter` delays it. */
  sendStaffDeliver(tx: Tx, payload: StaffMessagePayload, startAfter?: Date): Promise<void>;
}

/** Payloads are rebuilt, so no extra key slips in; the singleton key is the staff message id. */
export function bossStaffJobSender(getBoss: () => Promise<PgBoss> | PgBoss): StaffJobSender {
  return {
    async sendStaffDeliver(tx, payload, startAfter) {
      const clean = staffMessagePayload(payload.tenantId, payload.staffMessageId);
      await (await getBoss()).send(STAFF_MESSAGE_DELIVER_QUEUE, clean, {
        singletonKey: clean.staffMessageId,
        ...(startAfter ? { startAfter } : {}),
        db: fromDrizzle(tx, sql),
      });
    },
  };
}

export function appStaffJobSender(): StaffJobSender {
  return bossStaffJobSender(getAppBoss);
}
