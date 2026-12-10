// No server-only import: the worker runs under tsx outside Next, where server-only throws.
import { randomUUID } from "node:crypto";
import { env, isDevLike } from "@/lib/env";

/**
 * The fake email driver's outbox, for /dev/outbox: in this process's memory only, newest 200
 * emails, each kept one hour, written only in development and test deployments (the fake driver
 * discards on staging, like the one-time code channel, ADR 0009 §4). Addresses here are
 * generated fake data. Nothing leaves the process. One server process only.
 */
export type EmailOutboxEntry = {
  id: string;
  tenantId: string;
  to: string;
  subject: string;
  text: string;
  sentAt: Date;
};

export const EMAIL_OUTBOX_MAX_ENTRIES = 200;
export const EMAIL_OUTBOX_TTL_MS = 60 * 60 * 1000;

type Store = { entries: EmailOutboxEntry[] };

const KEY = Symbol.for("iem.fakeEmailOutbox");
function store(): Store {
  const g = globalThis as unknown as Record<symbol, Store | undefined>;
  return (g[KEY] ??= { entries: [] });
}

function prune(now: number) {
  const s = store();
  s.entries = s.entries.filter((e) => now - e.sentAt.getTime() < EMAIL_OUTBOX_TTL_MS).slice(-EMAIL_OUTBOX_MAX_ENTRIES);
}

export function addToEmailOutbox(entry: Omit<EmailOutboxEntry, "id" | "sentAt">, now = new Date()): string {
  const id = randomUUID();
  store().entries.push({ ...entry, id, sentAt: now });
  prune(now.getTime());
  return id;
}

/** One center's emails, newest first. */
export function readEmailOutbox(tenantId: string, now = new Date()): EmailOutboxEntry[] {
  if (!isDevLike(env())) throw new Error("readEmailOutbox is for development and test deployments only");
  prune(now.getTime());
  return store()
    .entries.filter((e) => e.tenantId === tenantId)
    .reverse();
}

/** Tests only. */
export function clearEmailOutbox(): void {
  store().entries = [];
}
