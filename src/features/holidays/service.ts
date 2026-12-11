// Holiday calendar (issue #35, defaults row 20). Rules:
// - A closure has a name, a first and a last day (local calendar dates, both included) and
//   applies to the whole center (no branch) or to one branch.
// - All staff read all closures (the holiday table is tenant-level); the screen shows the
//   center-wide ones and those of the branches in the switcher's scope.
// - A center-wide closure is written by the owner only (`center_holidays`); a branch closure by
//   the owner or a branch manager of that branch (`holidays`). The database checks the same
//   rule (app_can_write_holiday()).
// - Suggested public holidays (./suggestions.ts) are added center-wide by the owner, only those
//   ticked in the confirmation dialog; a day a center-wide closure already covers is skipped.
// - Adding or removing a closure does not move sessions by itself: the closure re-plan (#102,
//   ./replan.ts) previews and confirms it. Every change is audited with dates and scope only (never the name).
import { and, asc, eq, gte, inArray, isNull, lte, or, sql } from "drizzle-orm";
import { z } from "zod";
import { branch, holiday, type Tx } from "@/db";
import type { AuditRequest } from "@/lib/audit";
import { writeAudit } from "@/lib/audit";
import { fail, ok, type ErrorCode, type Result } from "@/lib/errors";
import { daysInclusive } from "@/lib/format/date";
import { authorize, can, ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { pendingCounts } from "./replan";
import { isCovered, MAX_YEAR, MIN_YEAR, PUBLIC_HOLIDAY_KEYS, publicHolidaySuggestions, type PublicHolidayKey } from "./suggestions";

export type HolidayView = {
  id: string;
  /** null = the whole center. */
  branchId: string | null;
  name: string;
  startDate: string;
  endDate: string;
  version: number;
  /** Whether this user may edit or remove the closure. */
  canEdit: boolean;
  /** Closure re-plan (#102): affected sessions still on the closed days; null when the user cannot edit it. */
  pendingCount: number | null;
};

/** Longest closure accepted, in days (catches a mistyped year; a Tết break is far shorter). */
export const MAX_CLOSURE_DAYS = 366;

const name = z
  .string()
  .transform((s) => s.normalize("NFC").trim().replace(/\s+/g, " "))
  .pipe(z.string().min(1).max(120));
const date = z.iso.date().refine((d) => {
  const y = Number(d.slice(0, 4));
  return y >= MIN_YEAR && y <= MAX_YEAR;
});
export const yearSchema = z.coerce.number().int().min(MIN_YEAR).max(MAX_YEAR);

export const holidayInputSchema = z.strictObject({
  name,
  startDate: date,
  endDate: date,
  /** null = the whole center (owner only). */
  branchId: z.uuid().nullable(),
});
export type HolidayInput = z.input<typeof holidayInputSchema>;

export const holidayUpdateSchema = holidayInputSchema.extend({
  id: z.uuid(),
  version: z.coerce.number().int().min(1),
});
export type HolidayUpdateInput = z.input<typeof holidayUpdateSchema>;

export const holidayDeleteSchema = z.strictObject({ id: z.uuid(), version: z.coerce.number().int().min(1) });

export const suggestionsInputSchema = z.strictObject({
  year: yearSchema,
  keys: z.array(z.enum(PUBLIC_HOLIDAY_KEYS)).min(1).max(PUBLIC_HOLIDAY_KEYS.length),
});

const fieldErrors = (error: z.ZodError) =>
  Object.fromEntries(error.issues.map((i) => [String(i.path[0] ?? "form"), "validation.invalid" as const]));

const entity = (id?: string) => ({ entity: { type: "holiday" as const, id } });
const scopeOf = (branchId: string | null) => (branchId === null ? ("center" as const) : ("branch" as const));

/** May the user write a closure of this scope (center-wide: owner; branch: owner or its manager)? */
export function canWriteHoliday(ctx: PermissionContext, branchId: string | null): boolean {
  return branchId === null ? can(ctx, "write", "center_holidays") : can(ctx, "write", "holidays", branchId);
}

/** Throws ForbiddenError (403, audited) unless the user may write a closure of this scope. */
function authorizeScope(ctx: PermissionContext, branchId: string | null, id?: string) {
  if (branchId === null) authorize(ctx, "write", "center_holidays", null, entity(id));
  else authorize(ctx, "write", "holidays", branchId, entity(id));
}

/** Dates in order and of a sane length; a field error otherwise. */
function checkRange(startDate: string, endDate: string): ErrorCode | null {
  if (endDate < startDate) return "holidays.end_before_start";
  if (daysInclusive(startDate, endDate) > MAX_CLOSURE_DAYS) return "holidays.too_long";
  return null;
}

/**
 * Closures that touch `year`: center-wide ones and those of `branchIds` (the switcher's scope,
 * a subset of the user's branches), by first day.
 */
export async function listHolidays(
  tx: Tx,
  ctx: PermissionContext,
  opts: { year: number; branchIds: readonly string[] },
): Promise<HolidayView[]> {
  authorize(ctx, "read", "holidays", null, entity());
  const ids = opts.branchIds.filter((b) => ctx.branchIds.includes(b));
  const rows = await tx
    .select()
    .from(holiday)
    .where(
      and(
        eq(holiday.tenantId, ctx.tenantId),
        lte(holiday.startDate, `${opts.year}-12-31`),
        gte(holiday.endDate, `${opts.year}-01-01`),
        ids.length ? or(isNull(holiday.branchId), inArray(holiday.branchId, ids)) : isNull(holiday.branchId),
      ),
    )
    .orderBy(asc(holiday.startDate), asc(holiday.endDate), asc(holiday.name));
  const editable = rows.filter((r) => canWriteHoliday(ctx, r.branchId));
  const pending = await pendingCounts(tx, ctx, editable);
  return rows.map((r) => {
    const canEdit = canWriteHoliday(ctx, r.branchId);
    return {
      id: r.id,
      branchId: r.branchId,
      name: r.name,
      startDate: r.startDate,
      endDate: r.endDate,
      version: r.version,
      canEdit,
      pendingCount: canEdit ? (pending.get(r.id) ?? 0) : null,
    };
  });
}

export type HolidayDeps = { tx: Tx; request?: AuditRequest };

async function branchIsActive(tx: Tx, tenantId: string, branchId: string): Promise<boolean> {
  const [b] = await tx
    .select({ status: branch.status })
    .from(branch)
    .where(and(eq(branch.tenantId, tenantId), eq(branch.id, branchId)));
  return b?.status === "active";
}

/** Adds a closure for the whole center (owner) or for one branch (owner, its branch manager). */
export async function createHoliday(deps: HolidayDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ id: string }>> {
  authorize(ctx, "write", "holidays", null, entity());
  const parsed = holidayInputSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: fieldErrors(parsed.error) });
  const input = parsed.data;
  authorizeScope(ctx, input.branchId);
  const rangeError = checkRange(input.startDate, input.endDate);
  if (rangeError) return fail(rangeError, { fields: { endDate: rangeError } });
  const { tx } = deps;
  if (input.branchId !== null && !(await branchIsActive(tx, ctx.tenantId, input.branchId))) {
    return fail("validation.invalid", { fields: { branchId: "validation.invalid" } });
  }
  const [row] = await tx
    .insert(holiday)
    .values({ tenantId: ctx.tenantId, branchId: input.branchId, name: input.name, startDate: input.startDate, endDate: input.endDate })
    .returning({ id: holiday.id });
  await writeAudit(tx, {
    action: "holiday.created",
    entityType: "holiday",
    entityId: row.id,
    branchId: input.branchId,
    metadata: { startDate: input.startDate, endDate: input.endDate, scope: scopeOf(input.branchId), fromSuggestions: false },
    request: deps.request,
  });
  return ok({ id: row.id });
}

/** Re-reads a closure (every staff user can read it) and checks the right to write its scope. */
async function loadForWrite(tx: Tx, ctx: PermissionContext, id: string) {
  const [current] = await tx
    .select()
    .from(holiday)
    .where(and(eq(holiday.tenantId, ctx.tenantId), eq(holiday.id, id)));
  if (current) authorizeScope(ctx, current.branchId, current.id);
  return current ?? null;
}

/** Edits a closure (optimistic: `version` must match); moving it to another scope needs both rights. */
export async function updateHoliday(deps: HolidayDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ id: string }>> {
  authorize(ctx, "write", "holidays", null, entity());
  const parsed = holidayUpdateSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: fieldErrors(parsed.error) });
  const input = parsed.data;
  const { tx } = deps;
  const current = await loadForWrite(tx, ctx, input.id);
  if (!current) return fail("not_found");
  authorizeScope(ctx, input.branchId, current.id);
  const rangeError = checkRange(input.startDate, input.endDate);
  if (rangeError) return fail(rangeError, { fields: { endDate: rangeError } });
  if (current.version !== input.version) return fail("conflict.stale");
  if (input.branchId !== null && input.branchId !== current.branchId && !(await branchIsActive(tx, ctx.tenantId, input.branchId))) {
    return fail("validation.invalid", { fields: { branchId: "validation.invalid" } });
  }

  const changed: ("name" | "startDate" | "endDate" | "scope")[] = [];
  if (input.name !== current.name) changed.push("name");
  if (input.startDate !== current.startDate) changed.push("startDate");
  if (input.endDate !== current.endDate) changed.push("endDate");
  if (input.branchId !== current.branchId) changed.push("scope");
  if (changed.length === 0) return ok({ id: current.id });

  const updated = await tx
    .update(holiday)
    .set({ name: input.name, startDate: input.startDate, endDate: input.endDate, branchId: input.branchId, version: sql`${holiday.version} + 1` })
    .where(and(eq(holiday.tenantId, ctx.tenantId), eq(holiday.id, current.id), eq(holiday.version, input.version)))
    .returning({ id: holiday.id });
  if (updated.length !== 1) return staleOrRefused(tx, ctx, current.id, input.version, input.branchId);
  await writeAudit(tx, {
    action: "holiday.updated",
    entityType: "holiday",
    entityId: current.id,
    branchId: input.branchId,
    metadata: { fields: changed, startDate: input.startDate, endDate: input.endDate, scope: scopeOf(input.branchId) },
    request: deps.request,
  });
  return ok({ id: current.id });
}

/** Removes a closure (optimistic). Existing sessions are not moved (week 3). */
export async function deleteHoliday(deps: HolidayDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ id: string }>> {
  authorize(ctx, "write", "holidays", null, entity());
  const parsed = holidayDeleteSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: fieldErrors(parsed.error) });
  const { tx } = deps;
  const current = await loadForWrite(tx, ctx, parsed.data.id);
  if (!current) return fail("not_found");
  if (current.version !== parsed.data.version) return fail("conflict.stale");
  const gone = await tx
    .delete(holiday)
    .where(and(eq(holiday.tenantId, ctx.tenantId), eq(holiday.id, current.id), eq(holiday.version, parsed.data.version)))
    .returning({ id: holiday.id });
  if (gone.length !== 1) return staleOrRefused(tx, ctx, current.id, parsed.data.version, current.branchId);
  await writeAudit(tx, {
    action: "holiday.deleted",
    entityType: "holiday",
    entityId: current.id,
    branchId: current.branchId,
    metadata: { startDate: current.startDate, endDate: current.endDate, scope: scopeOf(current.branchId) },
    request: deps.request,
  });
  return ok({ id: current.id });
}

async function staleOrRefused(tx: Tx, ctx: PermissionContext, id: string, version: number, branchId: string | null): Promise<Result<never>> {
  const [now] = await tx.select({ version: holiday.version }).from(holiday).where(and(eq(holiday.tenantId, ctx.tenantId), eq(holiday.id, id)));
  if (!now) return fail("not_found");
  if (now.version !== version) return fail("conflict.stale");
  // Unchanged version: app_can_write_holiday() refused although the map allowed it.
  throw new ForbiddenError({
    ctx,
    action: "write",
    resource: branchId === null ? "center_holidays" : "holidays",
    branchId,
    reason: "role",
    entity: { type: "holiday", id },
  });
}

/** Center-wide closures that touch `year` (to mark suggestions already added). */
export async function centerClosuresOf(tx: Tx, ctx: PermissionContext, year: number) {
  return tx
    .select({ branchId: holiday.branchId, startDate: holiday.startDate, endDate: holiday.endDate })
    .from(holiday)
    .where(
      and(
        eq(holiday.tenantId, ctx.tenantId),
        isNull(holiday.branchId),
        lte(holiday.startDate, `${year}-12-31`),
        gte(holiday.endDate, `${year}-01-01`),
      ),
    );
}

/**
 * Adds the public holidays the owner ticked for `year` as center-wide closures, in one step
 * (AC4). A suggestion a center-wide closure already covers is skipped. `names` are the
 * Vietnamese names from the i18n file (the entry point passes them).
 */
export async function addSuggestedHolidays(
  deps: HolidayDeps,
  ctx: PermissionContext,
  raw: unknown,
  names: Record<PublicHolidayKey, string>,
): Promise<Result<{ added: number; skipped: number }>> {
  authorize(ctx, "write", "center_holidays", null, entity());
  const parsed = suggestionsInputSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: fieldErrors(parsed.error) });
  const { year } = parsed.data;
  const keys = new Set(parsed.data.keys);
  const { tx } = deps;
  const existing = await centerClosuresOf(tx, ctx, year);
  let added = 0;
  let skipped = 0;
  for (const s of publicHolidaySuggestions(year)) {
    if (!keys.has(s.key)) continue;
    if (isCovered(s, existing)) {
      skipped++;
      continue;
    }
    const [row] = await tx
      .insert(holiday)
      .values({ tenantId: ctx.tenantId, branchId: null, name: names[s.key], startDate: s.startDate, endDate: s.endDate })
      .returning({ id: holiday.id });
    existing.push({ branchId: null, startDate: s.startDate, endDate: s.endDate });
    await writeAudit(tx, {
      action: "holiday.created",
      entityType: "holiday",
      entityId: row.id,
      metadata: { startDate: s.startDate, endDate: s.endDate, scope: "center", fromSuggestions: true },
      request: deps.request,
    });
    added++;
  }
  return ok({ added, skipped });
}
