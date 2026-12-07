import "server-only";
import { randomUUID } from "node:crypto";

/**
 * The fake channel's outbox (ADR 0009 §4): in this process's memory only, newest 200
 * messages, each kept one hour. Written only in development and test deployments, and read
 * only by the dev page /dev/outbox and Playwright through it. Nothing here leaves the process.
 * One server process only: tests and local runs use a single server.
 */
export type OutboxEntry = {
  id: string;
  tenantId: string;
  phone: string;
  code: string;
  text: string;
  sentAt: Date;
};

export const OUTBOX_MAX_ENTRIES = 200;
export const OUTBOX_TTL_MS = 60 * 60 * 1000;

type Store = { entries: OutboxEntry[] };

// A globalThis singleton, so development reloads of this module share one outbox.
const KEY = Symbol.for("iem.fakeOutbox");
function store(): Store {
  const g = globalThis as unknown as Record<symbol, Store | undefined>;
  return (g[KEY] ??= { entries: [] });
}

function prune(now: number) {
  const s = store();
  s.entries = s.entries.filter((e) => now - e.sentAt.getTime() < OUTBOX_TTL_MS).slice(-OUTBOX_MAX_ENTRIES);
}

export function addToOutbox(entry: Omit<OutboxEntry, "id" | "sentAt">, now = new Date()): void {
  store().entries.push({ ...entry, id: randomUUID(), sentAt: now });
  prune(now.getTime());
}

/** One center's messages, newest first. */
export function readOutbox(tenantId: string, now = new Date()): OutboxEntry[] {
  prune(now.getTime());
  return store()
    .entries.filter((e) => e.tenantId === tenantId)
    .reverse();
}

/** Tests only. */
export function clearOutbox(): void {
  store().entries = [];
}
