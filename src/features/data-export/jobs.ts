// Sending the data export job (issue #181, ADR 0018 §4): in the same transaction as the
// `data_export` row, so a rolled-back request leaves no job and a committed one always has its job.
import { sql } from "drizzle-orm";
import { PgBoss, fromDrizzle } from "pg-boss";
import type { Tx } from "@/db";
import { getAppBoss } from "@/lib/messaging/queue/jobs";
import { DATA_EXPORT_BUILD_QUEUE, dataExportPayload, type DataExportPayload } from "@/lib/messaging/queue/queues";

export interface DataExportJobSender {
  /** Queues the build job of an export inside `tx`. */
  sendBuild(tx: Tx, payload: DataExportPayload): Promise<void>;
}

/** Payloads are rebuilt, so no extra key slips in; the singleton key is the export id. */
export function bossDataExportJobSender(getBoss: () => Promise<PgBoss> | PgBoss): DataExportJobSender {
  return {
    async sendBuild(tx, payload) {
      const clean = dataExportPayload(payload.tenantId, payload.exportId, payload.requestedBy);
      await (await getBoss()).send(DATA_EXPORT_BUILD_QUEUE, clean, { singletonKey: clean.exportId, db: fromDrizzle(tx, sql) });
    },
  };
}

export function appDataExportJobSender(): DataExportJobSender {
  return bossDataExportJobSender(getAppBoss);
}
