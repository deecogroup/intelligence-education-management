// No "server-only" marker here (the module index ./index.ts keeps it): the message worker
// (src/jobs, run by tsx outside Next) writes its audit entries with writeAudit (#230).
import { sql } from "drizzle-orm";
import { z } from "zod";
import { AUDIT_USER_AGENT_MAX, actorTypeOf, auditLog, withTenant, type RequestContext, type Tx } from "@/db";
import { AUDIT_ACTIONS, AUDIT_ENTITY_TYPES, type AuditAction, type AuditEntityType } from "./actions";
import { validateAuditMetadata } from "./metadata";
import { containsPersonalData, sanitizeAuditMetadata, type AuditMetadata } from "./sanitize";
import { normalizeIp } from "@/lib/request/client-ip";

/**
 * Who did it (`audit_log.actor_type` / `actor_user_id`).
 * - `user`: a staff member. A `user` actor with `userId: null` is stored as `anonymous`.
 * - `anonymous`: no one signed in (a failed attempt on an unknown account, pre-sign-in
 *   context). The database refuses an actor_user_id for every type but `user`.
 * - `system`: a background job acting for the center (0006 §4).
 * - `platform`: support staff acting inside the center (ADR 0027 §8). Never written from here: the database takes
 *   these entries from the support login's own functions only (drizzle/0194) and refuses them from the app.
 */
export type AuditActor =
  | { type: "user"; userId: string | null }
  | { type: "anonymous" }
  | { type: "system" }
  | { type: "platform" };

/** Where the request came from. Build it with `auditRequestFromHeaders()` in entry points. */
export type AuditRequest = {
  ip?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
};

export type AuditEntry = {
  action: AuditAction;
  entityType: AuditEntityType;
  /** Id of the record concerned: a uuid or a short code. Never a name, phone or email. */
  entityId?: string | null;
  /** Branch the record belongs to. Ignored (stored as null) if it is not a branch of this tenant. */
  branchId?: string | null;
  /** Only the keys the action allows (./metadata.ts), then sanitised (./sanitize.ts). */
  metadata?: Record<string, unknown>;
  request?: AuditRequest;
  /**
   * Default: the actor of the transaction's context: `system` or `platform` for those
   * actors (`app.actor_type`), otherwise the user (`app.user_id`), or `anonymous` before
   * sign-in. A user id that is not a user of this tenant is stored as `anonymous`.
   */
  actor?: AuditActor;
};

const ENTITY_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const REQUEST_ID = /^[A-Za-z0-9._:-]{1,64}$/;

const entrySchema = z.object({
  action: z.enum(AUDIT_ACTIONS),
  entityType: z.enum(AUDIT_ENTITY_TYPES),
  entityId: z.string().regex(ENTITY_ID).nullish(),
  branchId: z.uuid().nullish(),
  actor: z
    .discriminatedUnion("type", [
      z.object({ type: z.literal("user"), userId: z.uuid().nullable() }),
      z.object({ type: z.literal("anonymous") }),
      z.object({ type: z.literal("system") }),
      z.object({ type: z.literal("platform") }),
    ])
    .optional(),
});

/**
 * Writes one audit entry inside the caller's `withTenant` transaction (0007 entry point step 5).
 * The tenant is the transaction's own (`app_current_tenant_id()`), so an entry can never be
 * written for another center; RLS's `WITH CHECK` rejects it anyway.
 *
 * The entry commits or rolls back with the caller's work. For events that must be kept even
 * when the request fails (denials), use `audit()` without a transaction.
 *
 * Throws on a programming error (unknown action, malformed id). Metadata that is not allowed
 * for the action, or that the sanitiser drops, throws outside production (so tests catch the
 * caller); in production the entries are dropped and only their number is stored, as
 * `droppedCount`, so the audit entry is never lost.
 */
export function writeAudit(tx: Tx, entry: AuditEntry): Promise<void> {
  return insertAudit(tx, entry, null);
}

/**
 * Writes several entries of the caller's transaction in one statement (set-based writers, #454):
 * each entry is checked and stored exactly as `writeAudit` would, in the order given.
 */
export async function writeAuditMany(tx: Tx, entries: readonly AuditEntry[]): Promise<void> {
  if (entries.length === 0) return;
  await tx.insert(auditLog).values(entries.map((e) => auditRow(e, null)));
}

/** `tenantId` null: the transaction's tenant. Otherwise RLS refuses a mismatch with the transaction. */
async function insertAudit(tx: Tx, entry: AuditEntry, tenantId: string | null): Promise<void> {
  await tx.insert(auditLog).values(auditRow(entry, tenantId));
}

function auditRow(entry: AuditEntry, tenantId: string | null) {
  // Support entries are written by the database functions of ADR 0027 alone (§6).
  if (entry.actor?.type === "platform") throw new Error("the platform actor's audit entries are written by the database");
  const e = entrySchema.parse(entry);
  const entityId = e.entityId ?? null;
  if (entityId !== null && containsPersonalData(entityId)) {
    throw new Error("audit entityId must be a uuid or a short code, not personal data");
  }

  const data = cleanMetadata(e.action, entry.metadata);
  const requestId = entry.request?.requestId;
  const actor = e.actor;
  // The actor's user id is looked up under RLS, like the branch: a user of another tenant
  // (or a deleted one) is not found and the entry is stored as anonymous.
  // audit_log_actor_user_check: only `user` has an actor_user_id; a user without one is anonymous.
  const userId =
    actor === undefined ? sql`app_current_user_id()` : actor.type === "user" ? actor.userId : null;
  const resolvedUserId = userId === null ? null : sql`(select id from app_user where id = ${userId})`;
  const actorType =
    actor !== undefined && actor.type !== "user"
      ? actor.type
      : resolvedUserId === null
        ? "anonymous"
        : actor === undefined
          ? // The context's actor (drizzle/0008): jobs and support staff are stored as themselves.
            sql`case when app_current_actor_type() in ('system', 'platform') then app_current_actor_type()
                     when ${resolvedUserId} is null then 'anonymous' else 'user' end`
          : sql`case when ${resolvedUserId} is null then 'anonymous' else 'user' end`;

  return {
    tenantId: tenantId ?? sql`app_current_tenant_id()`,
    // A branch id from another tenant (or a deleted one) would fail the foreign key and abort
    // the caller's transaction; look it up under RLS instead and store null if not found.
    branchId: e.branchId ? sql`(select id from branch where id = ${e.branchId})` : null,
    actorType,
    actorUserId: resolvedUserId,
    action: e.action,
    entityType: e.entityType,
    entityId,
    data: Object.keys(data).length > 0 ? data : null,
    requestId: requestId && REQUEST_ID.test(requestId) ? requestId : null,
    ipAddress: normalizeIp(entry.request?.ip),
    userAgent: cleanUserAgent(entry.request?.userAgent),
  };
}

/**
 * Metadata through both layers: the action's allowlist, then the generic sanitiser.
 * Dropped entries throw outside production and become `droppedCount` in production.
 */
function cleanMetadata(action: AuditAction, metadata: unknown): AuditMetadata {
  const allowed = validateAuditMetadata(action, metadata);
  const { data, dropped } = sanitizeAuditMetadata(allowed.data);
  const all = [...allowed.dropped, ...dropped];
  if (all.length === 0) return data;
  if (process.env.NODE_ENV !== "production") {
    // Key paths only (malformed keys are never echoed), never values.
    throw new Error(`audit metadata for ${action} has entries that are not allowed: ${all.join(", ")}`);
  }
  return { ...data, droppedCount: all.length };
}

/**
 * `audit(ctx, action, entity, entityId, metadata)` from issue #12. With `options.tx` it writes
 * inside the caller's transaction (which must belong to `ctx`'s tenant); without, it opens its
 * own `withTenant(ctx)` transaction, so the entry is kept whatever the caller does next.
 * A `tx` of another tenant than `ctx.tenantId` is refused by RLS.
 * The actor defaults to the context's actor: `ctx.userId` for a user, else its actor type.
 */
export async function audit(
  ctx: RequestContext,
  action: AuditAction,
  entity: AuditEntityType,
  entityId: string | null,
  metadata?: Record<string, unknown>,
  options: { tx?: Tx; request?: AuditRequest; branchId?: string | null; actor?: AuditActor } = {},
): Promise<void> {
  if (actorTypeOf(ctx) === "platform") throw new Error("a platform support context cannot write audit entries");
  const entry: AuditEntry = {
    action,
    entityType: entity,
    entityId,
    metadata,
    branchId: options.branchId,
    request: options.request,
    actor: options.actor ?? defaultActor(ctx),
  };
  // Passing ctx.tenantId makes RLS reject a transaction that belongs to another tenant.
  if (options.tx) return insertAudit(options.tx, entry, ctx.tenantId);
  await withTenant(ctx, (tx) => insertAudit(tx, entry, ctx.tenantId));
}

function defaultActor(ctx: RequestContext): AuditActor {
  const type = actorTypeOf(ctx);
  return type === "user" ? { type: "user", userId: ctx.userId } : { type };
}

function cleanUserAgent(value: string | null | undefined): string | null {
  if (!value) return null;
  // Printable ASCII only; user agents are ASCII and anything else is noise or an attack.
  const v = value.replace(/[^\x20-\x7e]/g, "").trim().slice(0, AUDIT_USER_AGENT_MAX);
  return v.length > 0 && !containsPersonalData(v) ? v : null;
}
