// Message log URL state (issue #131). Pure: no I/O, unit tested. Filters live in the URL (a plain
// GET form, so they work before JavaScript loads). Lenient like the other GET pages: a malformed
// value is dropped, never an error page.
import { z } from "zod";
import { MESSAGE_STATUSES, MESSAGE_TYPES, type MessageStatus, type MessageType } from "@/db/schema";
import { MESSAGE_LOG_DEFAULT_DAYS, type MessageLogCursor, type MessageLogFilters } from "./types";

type Raw = Record<string, string | string[] | undefined>;
const all = (v: string | string[] | undefined): string[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
const first = (v: string | string[] | undefined) => all(v)[0];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// `created_at` of the last row, microsecond precision, UTC: `2026-12-09T08:30:00.123456Z`.
const CURSOR = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z)_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export const encodeMessageLogCursor = (c: MessageLogCursor): string => `${c.createdAt}_${c.id}`;

export function decodeMessageLogCursor(raw: string | undefined | null): MessageLogCursor | null {
  const m = CURSOR.exec((raw ?? "").trim());
  if (!m) return null;
  const d = new Date(m[1].replace(/\.\d{6}Z$/, "Z"));
  if (Number.isNaN(d.getTime())) return null;
  return { createdAt: m[1].toUpperCase(), id: m[2].toLowerCase() };
}

const uuidOf = (v: string | string[] | undefined) => {
  const p = z.uuid().safeParse((first(v) ?? "").trim());
  return p.success && UUID.test(p.data.toLowerCase()) ? p.data.toLowerCase() : null;
};

/** A real calendar day `YYYY-MM-DD`, or null. */
export function dayOf(v: string | string[] | undefined): string | null {
  const s = (first(v) ?? "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(`${s}T00:00:00Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== s ? null : s;
}

/** `day` moved by `days` calendar days (`YYYY-MM-DD`, no time zone involved). */
export function addDays(day: string, days: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** The default range: the last 30 days, today included. */
export function defaultRange(today: string): { from: string; to: string } {
  return { from: addDays(today, -(MESSAGE_LOG_DEFAULT_DAYS - 1)), to: today };
}

const pick = <T extends string>(v: string | string[] | undefined, allowed: readonly T[]): T[] => {
  const set = new Set<string>(allowed);
  return [...new Set(all(v).flatMap((s) => s.split(",")).map((s) => s.trim()))].filter((s): s is T => set.has(s));
};

export type MessageLogParams = {
  filters: MessageLogFilters;
  /** `?branch=` is present but not a UUID: ignored with a notice (never a silent widening). */
  branchProblem: boolean;
  cursor: MessageLogCursor | null;
  /** True when any filter differs from the default view. */
  filtered: boolean;
};

/** `today` is the tenant's local day (`YYYY-MM-DD`). */
export function parseMessageLogParams(raw: Raw, today: string): MessageLogParams {
  const def = defaultRange(today);
  let from = dayOf(raw.from) ?? def.from;
  let to = dayOf(raw.to) ?? def.to;
  if (from > to) [from, to] = [to, from];
  const typedBranch = (first(raw.branch) ?? "").trim();
  const branchId = uuidOf(typedBranch);
  const filters: MessageLogFilters = {
    from,
    to,
    branchId,
    types: pick<MessageType>(raw.type, MESSAGE_TYPES),
    statuses: pick<MessageStatus>(raw.status, MESSAGE_STATUSES),
    studentId: uuidOf(raw.student),
  };
  return {
    filters,
    branchProblem: typedBranch !== "" && branchId === null,
    cursor: decodeMessageLogCursor(first(raw.before)),
    filtered:
      from !== def.from || to !== def.to || branchId !== null || filters.types.length > 0 || filters.statuses.length > 0 || filters.studentId !== null,
  };
}

/** The query string of a log view (`?from=...`), with an optional `before` cursor. */
export function messageLogQuery(filters: MessageLogFilters, today: string, before?: MessageLogCursor | null): string {
  const def = defaultRange(today);
  const s = new URLSearchParams();
  if (filters.from !== def.from) s.set("from", filters.from);
  if (filters.to !== def.to) s.set("to", filters.to);
  if (filters.branchId) s.set("branch", filters.branchId);
  for (const t of filters.types) s.append("type", t);
  for (const st of filters.statuses) s.append("status", st);
  if (filters.studentId) s.set("student", filters.studentId);
  if (before) s.set("before", encodeMessageLogCursor(before));
  const out = s.toString();
  return out ? `?${out}` : "";
}

/** The `?branch=` of a request (a UUID or null), before the rest is parsed: the page authorizes it first. */
export function branchParam(raw: Raw): string | null {
  return uuidOf(first(raw.branch)?.trim());
}
