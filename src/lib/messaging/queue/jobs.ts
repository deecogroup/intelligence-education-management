// Sending delivery jobs (issue #80, ADR 0011 §1). A job is written in the SAME transaction as the
// message row it is for (pg-boss's drizzle adapter on the caller's transaction): a rolled-back
// enqueue leaves no job, a committed one always has its job. The web app and the worker share
// the app role (ADR 0011 §7) and start pg-boss with its migration off; the migrate step owns
// the `pgboss` schema and the queues (scripts/db/pgboss.mts).
import { sql } from "drizzle-orm";
import { PgBoss, fromDrizzle } from "pg-boss";
import type { Tx } from "@/db";
import { env } from "@/lib/env";
import {
  DELIVER_QUEUE,
  INBOUND_PROCESS_QUEUE,
  PGBOSS_SCHEMA,
  type DeliverPayload,
  deliverPayload,
  type InboundProcessPayload,
  inboundProcessPayloadSchema,
} from "./queues";

export interface JobSender {
  /** Queues a delivery job for the message inside `tx`; `startAfter` delays it. */
  sendDeliver(tx: Tx, payload: DeliverPayload, startAfter?: Date): Promise<void>;
}

/** Apart from JobSender, so the senders of family messages need not know it. */
export interface InboundJobSender {
  /** Queues the reading of a parent's Zalo messages inside `tx` (#136); at most one waiting job per parent. */
  sendInboundProcess(tx: Tx, payload: InboundProcessPayload, startAfter?: Date): Promise<void>;
}

/** pg-boss options every process of the app uses (never the migrate step). */
export function appBossOptions(connectionString: string) {
  return {
    connectionString,
    schema: PGBOSS_SCHEMA,
    // The app role has no DDL: the migrate step installs and upgrades the schema (ADR 0011 §7).
    migrate: false,
    createSchema: false,
    // Index rebuilds need the table owner.
    reindex: false,
    // Payloads and spans carry ids only; no trace context is stored on jobs.
    openTelemetry: { enabled: false },
  } as const;
}

/** A JobSender over a started pg-boss instance. Payloads are rebuilt, so no extra key slips in. */
export function bossJobSender(getBoss: () => Promise<PgBoss> | PgBoss): JobSender & InboundJobSender {
  return {
    async sendDeliver(tx, payload, startAfter) {
      const clean = deliverPayload(payload.tenantId, payload.messageId);
      await (await getBoss()).send(DELIVER_QUEUE, clean, {
        singletonKey: clean.messageId,
        ...(startAfter ? { startAfter } : {}),
        db: fromDrizzle(tx, sql),
      });
    },
    async sendInboundProcess(tx, payload, startAfter) {
      const clean = inboundProcessPayloadSchema.parse({ tenantId: payload.tenantId, guardianId: payload.guardianId });
      await (await getBoss()).send(INBOUND_PROCESS_QUEUE, clean, {
        singletonKey: clean.guardianId,
        ...(startAfter ? { startAfter } : {}),
        db: fromDrizzle(tx, sql),
      });
    },
  };
}

const KEY = Symbol.for("iem.messageQueueBoss");
type Holder = { boss?: Promise<PgBoss> };

/**
 * The web app's pg-boss instance, started on first use: it only sends jobs (no workers, no
 * maintenance, no schedules, not in the instance registry).
 */
export function getAppBoss(): Promise<PgBoss> {
  const g = globalThis as unknown as Record<symbol, Holder | undefined>;
  const holder = (g[KEY] ??= {});
  if (!holder.boss) {
    const url = env().DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    const boss = new PgBoss({ ...appBossOptions(url), supervise: false, schedule: false, registerInstance: false, max: 2 });
    boss.on("error", (e: Error) => console.error("pg-boss (app):", e.message));
    holder.boss = boss.start().catch((e: unknown) => {
      holder.boss = undefined;
      throw e;
    });
  }
  return holder.boss;
}

/** The web app's job sender (enqueueMessage's default). */
export function appJobSender(): JobSender & InboundJobSender {
  return bossJobSender(getAppBoss);
}
