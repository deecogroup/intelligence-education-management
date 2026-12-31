// Support's side of a request and a visit (ADR 0027 §5, §6, §11, issue #185). Every call names the session by its
// hash, and the database checks it again. Showing a screen is two transactions: app_support_view_open() is committed
// first (it writes the center's `support.viewed` entry), then the read runs in withTenant(platformContext), READ ONLY.
// Nothing here logs; database errors are SupportDbError, which carries none of the inputs.
import { sql } from "drizzle-orm";
import { z } from "zod";
import { withTenant, type Db, type PlatformContext } from "@/db";
import { SUPPORT_REASON_CODES, SUPPORT_VIEW_CODES, SUPPORT_VISIT_MINUTES, type SupportViewCode } from "@/db/schema";
import {
  supportCenterFind,
  supportRequestCreate,
  supportRequestList,
  supportRequestWithdraw,
  supportViewOpen,
  supportVisitEnd,
  supportVisitOpen,
} from "@/db/support";
import { SupportDbError } from "@/db/support-error";
import type {
  RequestCreateRow,
  SupportCenterRow,
  SupportDeliveryRow,
  SupportImportRow,
  SupportOverviewRow,
  SupportRequestRow,
  SupportStepOutcome,
  VisitOpenRow,
} from "../types";
import type { AdminKeys } from "./keys";
import type { AdminSession } from "./session";
import { checkStepUpCode } from "./step-up";

/** `db`: the support pool (tests pass their own). */
export type SupportOptions = { db?: Db; keys?: AdminKeys; now?: Date };

const idSchema = z.uuid();
export const isSupportId = (v: unknown): v is string => idSchema.safeParse(v).success;

export const REASON_MIN = 10;
export const REASON_MAX = 500;
/** Counted as the database counts it: code points of the trimmed text. */
const reasonText = z
  .string()
  .transform((v) => v.replace(/\r\n/g, "\n").trim())
  .refine((v) => [...v].length >= REASON_MIN && [...v].length <= REASON_MAX && !v.includes("\u0000"));

const requestSchema = z.object({
  tenantId: z.uuid(),
  reasonCode: z.enum(SUPPORT_REASON_CODES),
  reason: reasonText,
  minutes: z.coerce.number().pipe(z.literal([...SUPPORT_VISIT_MINUTES])),
});

export type Center = SupportCenterRow & { subdomain: string };

/** The center with exactly this address, or null. Each lookup is logged by the database, without the typed text. */
export async function findCenter(session: AdminSession, typed: string, options: SupportOptions = {}): Promise<Center | null> {
  const subdomain = typed.trim().toLowerCase();
  if (!/^[a-z0-9-]{1,63}$/.test(subdomain)) return null;
  const row = await supportCenterFind(session.sessionHash, subdomain, options.db);
  return row ? { ...row, subdomain } : null;
}

export async function createRequest(
  session: AdminSession,
  input: unknown,
  options: SupportOptions = {},
): Promise<RequestCreateRow["outcome"] | "invalid_reason"> {
  const parsed = requestSchema.safeParse(input);
  if (!parsed.success) return parsed.error.issues.every((i) => i.path[0] === "reason") ? "invalid_reason" : "invalid";
  return (await supportRequestCreate(session.sessionHash, parsed.data, options.db)).outcome;
}

export const listRequests = (session: AdminSession, options: SupportOptions = {}): Promise<SupportRequestRow[]> =>
  supportRequestList(session.sessionHash, options.db);

export async function getRequest(session: AdminSession, id: string, options: SupportOptions = {}): Promise<SupportRequestRow | null> {
  if (!isSupportId(id)) return null;
  return (await listRequests(session, options)).find((r) => r.id === id) ?? null;
}

export async function withdrawRequest(session: AdminSession, id: string, options: SupportOptions = {}): Promise<SupportStepOutcome> {
  return isSupportId(id) ? supportRequestWithdraw(session.sessionHash, id, options.db) : "not_found";
}

export async function endVisit(session: AdminSession, id: string, options: SupportOptions = {}): Promise<SupportStepOutcome> {
  return isSupportId(id) ? supportVisitEnd(session.sessionHash, id, options.db) : "not_found";
}

export type OpenVisitOutcome = VisitOpenRow["outcome"] | "too_many_attempts";

/** A fresh code, then the clock starts (§5). The attempt is used up whatever the answer. */
export async function openVisit(
  session: AdminSession,
  input: { id: string; code: string; ip: string | null },
  options: SupportOptions = {},
): Promise<OpenVisitOutcome> {
  if (!isSupportId(input.id)) return "not_found";
  const check = await checkStepUpCode(session, { code: input.code, ip: input.ip }, options);
  if (check.outcome !== "ok") return check.outcome;
  return supportVisitOpen(session.sessionHash, { id: input.id, attemptId: check.attemptId, verified: check.verified, step: check.step }, options.db);
}

export type ViewData = { overview: SupportOverviewRow; delivery: SupportDeliveryRow[]; imports: SupportImportRow[] };

export type ViewResult<V extends SupportViewCode> =
  | { kind: "ok"; request: SupportRequestRow; data: ViewData[V] }
  /** Not open any more (or never was): the request's state says why. */
  | { kind: "closed"; request: SupportRequestRow }
  /** The visit still runs but nothing can be read (suspended center). */
  | { kind: "unavailable"; request: SupportRequestRow }
  | { kind: "no_session" }
  | { kind: "not_found" };

const READS = {
  overview: sql`select * from app_support_read_overview()`,
  delivery: sql`select * from app_support_read_delivery()`,
  imports: sql`select * from app_support_read_imports()`,
} satisfies Record<SupportViewCode, unknown>;

const date = (v: unknown) => (v === null ? null : new Date(v as string));

function toData<V extends SupportViewCode>(view: V, rows: Record<string, unknown>[]): ViewData[V] {
  if (view === "overview") return rows[0] as unknown as ViewData[V];
  if (view === "delivery") return rows.map((r) => ({ ...r, oldest_waiting_at: date(r.oldest_waiting_at) })) as unknown as ViewData[V];
  return rows.map((r) => ({ ...r, created_at: date(r.created_at), committed_at: date(r.committed_at), undone_at: date(r.undone_at) })) as unknown as ViewData[V];
}

/** One screen of an open visit. Call once per page view: every call writes an entry in the center's log. */
export async function readView<V extends SupportViewCode>(
  session: AdminSession,
  id: string,
  view: V,
  options: SupportOptions = {},
): Promise<ViewResult<V>> {
  if (!SUPPORT_VIEW_CODES.includes(view)) return { kind: "not_found" };
  const request = await getRequest(session, id, options);
  if (!request) return { kind: "not_found" };
  const opened = await supportViewOpen(session.sessionHash, id, view, options.db);
  if (opened.outcome === "no_session") return { kind: "no_session" };
  if (opened.outcome === "not_found") return { kind: "not_found" };
  const over = async (): Promise<ViewResult<V>> => {
    const now = await getRequest(session, id, options);
    if (!now) return { kind: "not_found" };
    return now.state === "open" ? { kind: "unavailable", request: now } : { kind: "closed", request: now };
  };
  if (opened.outcome !== "ok" || !opened.view_id) return over();

  const ctx: PlatformContext = {
    actorType: "platform",
    tenantId: request.tenant_id,
    userId: null,
    role: null,
    branchIds: [],
    platformAdminId: session.adminId,
    supportAccessId: id,
    supportViewId: opened.view_id,
    adminSessionHash: session.sessionHash,
  };
  try {
    const rows = await withTenant(ctx, async (tx) => (await tx.execute(READS[view])) as unknown as Record<string, unknown>[], options.db);
    // `request` was read before the view was opened; an open visit's times never change.
    return { kind: "ok", request, data: toData(view, [...rows]) };
  } catch (error) {
    // The database refused the read: ended between the two transactions.
    if (error instanceof SupportDbError && error.code === "42501") return over();
    throw error;
  }
}
