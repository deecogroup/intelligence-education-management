// Audit log viewer (issue #180, platform). Plain types and constants, no I/O: shared by the
// service, the screen and the tests. The owner reads every entry of the center (RLS: audit_log).
import type { SupportViewCode } from "@/db/schema";
import type { AuditAction, AuditRestrictedCategory } from "@/lib/audit/actions";

/** Entries per page (keyset on `(occurred_at, id)`). */
export const AUDIT_LOG_PAGE_SIZE = 50;
/** The viewer opens on the last this many days (today included) when no range is given. */
export const AUDIT_LOG_DEFAULT_DAYS = 30;

export type AuditLogFilters = {
  /** Local day `YYYY-MM-DD` in the tenant's time zone, inclusive. */
  from: string;
  /** Local day `YYYY-MM-DD`, inclusive. */
  to: string;
  /** Entries written by this staff login. */
  userId: string | null;
  action: AuditAction | null;
  branchId: string | null;
};

/**
 * Keyset position: `occurred_at` of the last row at microsecond precision (an ISO string, so no
 * digit is lost in a JavaScript Date) and its id (a bigint, kept as a digit string).
 */
export type AuditLogCursor = { occurredAt: string; id: string };

/** Who did it: a staff login, the system (worker, seed), platform support, a family member in the portal, or someone not signed in. */
export type AuditActor =
  | { type: "user"; userId: string; name: string | null }
  | { type: "system" }
  /** `supportCode`: the support person, for entries about a support request (ADR 0027 §8). */
  | { type: "platform"; supportCode?: string }
  | { type: "portal" }
  | { type: "anonymous" };

/** One old/new pair shown on an entry (`oldX`/`newX` or `previousX`/`x` in the entry's data). */
export type AuditChange = {
  /** The field name, or the setting key for `setting.changed`. */
  field: string;
  /** Plain values only (string, number, boolean) or null for "nothing". */
  before: AuditValue;
  after: AuditValue;
  /** How to show the values: VND money, an instant (tenant time zone), a calendar date, or as they are. */
  kind: AuditValueKind;
};
export type AuditValueKind = "money" | "instant" | "date" | "plain";
export type AuditValue = string | number | boolean | null;

export type AuditLogRow = {
  id: string;
  occurredAt: Date;
  actor: AuditActor;
  action: string;
  entityType: string;
  entityId: string | null;
  branchId: string | null;
  branchName: string | null;
  /** Old and new values, empty when none, or when the caller may not read this family. */
  changes: AuditChange[];
  /** The entry has old/new values the caller may not read (restricted family). */
  masked: boolean;
  restricted: AuditRestrictedCategory | null;
  /** The support screen of `support.viewed` and `support.refused`. */
  supportView?: SupportViewCode;
};

export type AuditLogPage = { rows: AuditLogRow[]; nextCursor: AuditLogCursor | null };

export type AuditUserOption = { id: string; name: string };
