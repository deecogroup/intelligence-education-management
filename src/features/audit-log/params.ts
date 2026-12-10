// Audit log URL state (issue #180). Pure: no I/O, unit tested. Filters live in the URL (a plain GET
// form, so they work before JavaScript loads). Lenient like the message log: a malformed value is
// dropped, never an error page.
import { z } from "zod";
import { AUDIT_ACTIONS, type AuditAction } from "@/lib/audit/actions";
import { addDays, dayOf } from "@/features/message-log/params";
import { AUDIT_LOG_DEFAULT_DAYS, type AuditLogCursor, type AuditLogFilters } from "./types";

type Raw = Record<string, string | string[] | undefined>;
const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// `occurred_at` of the last row, microsecond precision, UTC, then the bigint id.
const CURSOR = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z)_(\d{1,18})$/;

export const encodeAuditLogCursor = (c: AuditLogCursor): string => `${c.occurredAt}_${c.id}`;

export function decodeAuditLogCursor(raw: string | undefined | null): AuditLogCursor | null {
  const m = CURSOR.exec((raw ?? "").trim());
  if (!m) return null;
  const d = new Date(m[1].replace(/\.\d{6}Z$/, "Z"));
  if (Number.isNaN(d.getTime())) return null;
  return { occurredAt: m[1], id: m[2] };
}

const uuidOf = (v: string | string[] | undefined) => {
  const p = z.uuid().safeParse((first(v) ?? "").trim());
  return p.success && UUID.test(p.data.toLowerCase()) ? p.data.toLowerCase() : null;
};

/** The default range: the last 30 days, today included. */
export function defaultRange(today: string): { from: string; to: string } {
  return { from: addDays(today, -(AUDIT_LOG_DEFAULT_DAYS - 1)), to: today };
}

export type AuditLogParams = {
  filters: AuditLogFilters;
  /** `?branch=` or `?user=` is present but not a UUID: ignored with a notice (never a silent widening). */
  branchProblem: boolean;
  userProblem: boolean;
  cursor: AuditLogCursor | null;
  /** True when any filter differs from the default view. */
  filtered: boolean;
};

/** `today` is the tenant's local day (`YYYY-MM-DD`). */
export function parseAuditLogParams(raw: Raw, today: string): AuditLogParams {
  const def = defaultRange(today);
  let from = dayOf(raw.from) ?? def.from;
  let to = dayOf(raw.to) ?? def.to;
  if (from > to) [from, to] = [to, from];
  const typedBranch = (first(raw.branch) ?? "").trim();
  const typedUser = (first(raw.user) ?? "").trim();
  const typedAction = (first(raw.action) ?? "").trim();
  const filters: AuditLogFilters = {
    from,
    to,
    userId: uuidOf(typedUser),
    action: (AUDIT_ACTIONS as readonly string[]).includes(typedAction) ? (typedAction as AuditAction) : null,
    branchId: uuidOf(typedBranch),
  };
  return {
    filters,
    branchProblem: typedBranch !== "" && filters.branchId === null,
    userProblem: typedUser !== "" && filters.userId === null,
    cursor: decodeAuditLogCursor(first(raw.before)),
    filtered: from !== def.from || to !== def.to || filters.userId !== null || filters.action !== null || filters.branchId !== null,
  };
}

/** The query string of a view (`?from=...`), with an optional `before` cursor. */
export function auditLogQuery(filters: AuditLogFilters, today: string, before?: AuditLogCursor | null): string {
  const def = defaultRange(today);
  const s = new URLSearchParams();
  if (filters.from !== def.from) s.set("from", filters.from);
  if (filters.to !== def.to) s.set("to", filters.to);
  if (filters.userId) s.set("user", filters.userId);
  if (filters.action) s.set("action", filters.action);
  if (filters.branchId) s.set("branch", filters.branchId);
  if (before) s.set("before", encodeAuditLogCursor(before));
  const out = s.toString();
  return out ? `?${out}` : "";
}

/** The `audit_log.viewed` metadata: the filters used (allowlist in src/lib/audit/metadata.ts). */
export function viewedMetadata(f: AuditLogFilters, paged: boolean): Record<string, unknown> {
  return {
    from: f.from,
    to: f.to,
    ...(f.userId ? { userId: f.userId } : {}),
    ...(f.action ? { action: f.action } : {}),
    ...(f.branchId ? { branchId: f.branchId } : {}),
    paged,
  };
}
