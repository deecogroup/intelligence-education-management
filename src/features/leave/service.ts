// Teacher leave requests (issue #104, slice C; architecture.md "Migrated: teacher leave requests";
// defaults rows 35, 54, 245-247). Rules:
// - Who: permission `leave_requests`. A teacher previews, submits, lists and cancels their own
//   (the profile linked to the login decides: another teacher's id is a ForbiddenError before
//   anything is read); the owner, HR and branch managers read (the database decides which parts they
//   see); sales and accountants are refused on every function, before any query. The database checks
//   the same again (leave_request and part policies, the definers' checks).
// - AC1: the preview lists the sessions the teacher teaches or covers in the range, grouped by
//   branch, from the same internal query the submit uses, so it lists exactly the branches that get a
//   part. AC2/AC3: the submit writes one request and one pending part per branch (or one at the home
//   branch when nothing is affected) and notifies the managers, all inside app_leave_request_submit.
// - AC4: cancelling sets the request to `withdrawn`; its parts keep their status and read as
//   withdrawn. A teacher cannot cancel once the leave has started (row 247); the owner and HR of the
//   home branch can, also after the start (#105 / #353).
// - One audit entry per submit and per cancel; never the reason or a time of day.
import { and, eq, inArray, sql } from "drizzle-orm";
import { branch, classSession, leaveRequest, schoolClass, teacher, type Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { fail, ok, type Result } from "@/lib/errors";
import { authorize, ForbiddenError, type PermissionAction, type PermissionContext } from "@/lib/permissions/map";
import { tenantToday } from "@/lib/tenancy/today";
import { z } from "zod";
import { leaveHasStarted, leaveOverallStatus, partViewStatus, validateLeaveRange } from "./rules";
import {
  LEAVE_REASON_MAX_LENGTH,
  MAX_PREVIEW_SESSIONS,
  type LeavePartView,
  type LeavePreview,
  type LeaveRange,
  type LeaveRequestView,
} from "./types";

export type LeaveDeps = { tx: Tx; request?: AuditRequest; now?: () => Date };

const RESOURCE = "leave_requests" as const;
const MAX_LIST = 20;

// ---------------------------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------------------------

const idSchema = z.uuid();
const rangeShape = {
  startsOn: z.string().max(10),
  endsOn: z.string().max(10),
  startsTime: z.string().max(5).nullable(),
  endsTime: z.string().max(5).nullable(),
  teacherId: idSchema.optional(),
};
const previewSchema = z.object(rangeShape).strict();
const submitSchema = z
  .object({ ...rangeShape, reason: z.string().max(LEAVE_REASON_MAX_LENGTH * 2).nullable() })
  .strict();
const listSchema = z
  .object({ teacherId: idSchema.optional(), before: z.string().max(10).optional(), limit: z.number().int().min(1).max(MAX_LIST).optional() })
  .strict();
const getSchema = z.object({ id: idSchema }).strict();
const withdrawSchema = z.object({ id: idSchema, version: z.number().int().min(1) }).strict();

function invalid(error: { issues: { path: PropertyKey[] }[] }) {
  const fields: Record<string, "validation.invalid"> = {};
  for (const i of error.issues) {
    const key = i.path.map(String).join(".");
    if (key && !fields[key]) fields[key] = "validation.invalid";
  }
  return fail("validation.invalid", { fields });
}

type PgError = { code?: string; constraint_name?: string };
const pgError = (e: unknown): PgError => {
  const err = e as PgError & { cause?: PgError };
  return err.cause ?? err;
};

function refuse(ctx: PermissionContext, action: PermissionAction, branchId: string | null, reason: "role" | "branch" | "own", teacherId?: string) {
  return new ForbiddenError({ ctx, action, resource: RESOURCE, branchId, reason, entity: teacherId ? { type: "teacher", id: teacherId } : { type: "tenant", id: null } });
}

/** The teacher profile linked to the signed-in login, if any. */
async function ownTeacherId(tx: Tx): Promise<string | null> {
  const [row] = await tx.select({ id: teacher.id }).from(teacher).where(sql`${teacher.id} = app_current_teacher_id()`);
  return row?.id ?? null;
}

type Target = { teacherId: string; homeBranchId: string };

/**
 * Who the request is for. Authorizes the role first (sales, accountants, HR, managers and the owner
 * have no write permission: 403 before any query), then makes the teacher the caller's own profile
 * (another id, or no profile, is a refusal) and checks the home branch is one of the caller's.
 * Null when the profile is not active (a 404).
 */
async function resolveTarget(tx: Tx, ctx: PermissionContext, action: PermissionAction, teacherId?: string): Promise<Target | null> {
  authorize(ctx, action, RESOURCE, null, { ownRows: true, entity: teacherId ? { type: "teacher", id: teacherId } : undefined });
  const own = await ownTeacherId(tx);
  if (own === null) throw refuse(ctx, action, null, "own");
  if (teacherId !== undefined && teacherId !== own) throw refuse(ctx, action, null, "own", teacherId);
  const [t] = await tx.select({ homeBranchId: teacher.homeBranchId, isActive: teacher.isActive }).from(teacher).where(eq(teacher.id, own));
  if (!t || !t.isActive) return null;
  authorize(ctx, action, RESOURCE, t.homeBranchId, { ownRows: true, entity: { type: "teacher", id: own } });
  return { teacherId: own, homeBranchId: t.homeBranchId };
}

type SessionRow = { class_session_id: string; branch_id: string; starts_at: Date | string; ends_at: Date | string };

/** The sessions the database lists for a range (the same query the submit uses). Maps the definer's refusals. */
async function sessionsInRange(tx: Tx, ctx: PermissionContext, target: Target, r: LeaveRange): Promise<SessionRow[] | { code: "validation.invalid" | "not_found" }> {
  try {
    return await tx.transaction(
      async (sp) =>
        (await sp.execute(sql`
          select class_session_id::text, branch_id::text, starts_at, ends_at
            from app_leave_request_sessions(${target.teacherId}::uuid, ${r.startsOn}::date, ${r.endsOn}::date, ${r.startsTime}::time, ${r.endsTime}::time)
           order by starts_at, class_session_id`)) as unknown as SessionRow[],
    );
  } catch (e) {
    return mapDbError(ctx, e);
  }
}

function mapDbError(ctx: PermissionContext, e: unknown): { code: "validation.invalid" | "not_found" } {
  const { code, constraint_name: constraint } = pgError(e);
  if (code === "42501" || constraint === "leave_submit_role") throw refuse(ctx, "write", null, "own");
  if (constraint === "leave_submit_teacher") return { code: "not_found" };
  if (constraint === "leave_submit_dates" || code === "22023") return { code: "validation.invalid" };
  throw e;
}

const iso = (v: Date | string) => (v instanceof Date ? v : new Date(v)).toISOString();

// ---------------------------------------------------------------------------------------------
// Preview (AC1, AC3)
// ---------------------------------------------------------------------------------------------

/** What submitting would do: the sessions in the range by branch, or the home branch alone. No writes, no audit. */
export async function previewLeaveSessions(tx: Tx, ctx: PermissionContext, raw: LeaveRange & { teacherId?: string }, now?: () => Date): Promise<Result<LeavePreview>> {
  const parsed = previewSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const { teacherId, ...range } = parsed.data;
  const target = await resolveTarget(tx, ctx, "write", teacherId);
  if (!target) return fail("not_found");
  const { today } = await tenantToday({ tx, now }, ctx.tenantId);
  const problem = validateLeaveRange(range, today);
  if (problem) return fail("validation.invalid", { fields: { [problem.field]: problem.code } });
  const found = await sessionsInRange(tx, ctx, target, range);
  if (!Array.isArray(found)) return fail(found.code);
  const listed = found.slice(0, MAX_PREVIEW_SESSIONS);
  const ids = listed.map((s) => s.class_session_id);
  const branchIds = [...new Set(found.map((s) => s.branch_id))];
  const [classes, branches, overlapping] = await Promise.all([
    ids.length
      ? tx
          .select({ id: classSession.id, code: schoolClass.code, name: schoolClass.name })
          .from(classSession)
          .innerJoin(schoolClass, and(eq(schoolClass.tenantId, classSession.tenantId), eq(schoolClass.id, classSession.classId)))
          .where(inArray(classSession.id, ids))
      : Promise.resolve([]),
    tx
      .select({ id: branch.id, name: branch.name, code: branch.code })
      .from(branch)
      .where(inArray(branch.id, [...new Set([...branchIds, target.homeBranchId])])),
    overlappingRequests(tx, target.teacherId, range),
  ]);
  const classOf = new Map(classes.map((c) => [c.id, c]));
  const branchOf = new Map(branches.map((b) => [b.id, b]));
  const groups = branchIds
    .map((id) => ({
      branchId: id,
      branchName: branchOf.get(id)?.name ?? "",
      sessions: listed
        .filter((s) => s.branch_id === id)
        .map((s) => ({
          classSessionId: s.class_session_id,
          startsAt: iso(s.starts_at),
          endsAt: iso(s.ends_at),
          classCode: classOf.get(s.class_session_id)?.code ?? null,
          className: classOf.get(s.class_session_id)?.name ?? null,
        })),
    }))
    .sort((a, b) => (branchOf.get(a.branchId)?.code ?? "").localeCompare(branchOf.get(b.branchId)?.code ?? ""));
  return ok({
    branches: groups,
    sessionTotal: found.length,
    homeBranchOnly: found.length === 0,
    homeBranch: { branchId: target.homeBranchId, branchName: branchOf.get(target.homeBranchId)?.name ?? "" },
    overlapping,
  });
}

/** The teacher's other active requests whose instants overlap the range (compared as instants, in the tenant zone). */
async function overlappingRequests(tx: Tx, teacherId: string, r: LeaveRange) {
  const rows = (await tx.execute(sql`
    with n as (select starts_at, ends_at from app_leave_bounds(${r.startsOn}::date, ${r.endsOn}::date, ${r.startsTime}::time, ${r.endsTime}::time))
    select q.id::text as "leaveRequestId", q.starts_on::text as "startsOn", q.ends_on::text as "endsOn"
      from leave_request q
     cross join lateral app_leave_bounds(q.starts_on, q.ends_on, q.starts_time, q.ends_time) b
     cross join n
     where q.teacher_id = ${teacherId}::uuid and q.status = 'active' and b.starts_at < n.ends_at and b.ends_at > n.starts_at
     order by q.starts_on, q.id
     limit 10`)) as unknown as { leaveRequestId: string; startsOn: string; endsOn: string }[];
  return rows;
}

// ---------------------------------------------------------------------------------------------
// Submit (AC2, AC3)
// ---------------------------------------------------------------------------------------------

/** One request, one pending part per affected branch (or one at the home branch), managers notified, one audit entry. */
export async function submitLeaveRequest(
  deps: { tx: Tx; request?: AuditRequest; now?: () => Date },
  ctx: PermissionContext,
  raw: LeaveRange & { teacherId?: string; reason: string | null },
): Promise<Result<{ leaveRequestId: string; parts: { id: string; branchId: string }[] }>> {
  const { tx } = deps;
  const parsed = submitSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  const { teacherId, reason: rawReason, ...range } = parsed.data;
  const reason = rawReason === null ? null : rawReason.trim() || null;
  if (reason !== null && reason.length > LEAVE_REASON_MAX_LENGTH) return fail("validation.invalid", { fields: { reason: "validation.invalid" } });
  const target = await resolveTarget(tx, ctx, "write", teacherId);
  if (!target) return fail("not_found");
  const { today } = await tenantToday({ tx, now: deps.now }, ctx.tenantId);
  const problem = validateLeaveRange(range, today);
  if (problem) return fail("validation.invalid", { fields: { [problem.field]: problem.code } });

  // One submit per teacher at a time, so a double tap finds the first request.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`leave_submit:${ctx.tenantId}:${target.teacherId}`}, 0))`);
  const [dup] = (await tx.execute(sql`
    select id::text from leave_request
     where teacher_id = ${target.teacherId}::uuid and status = 'active'
       and starts_on = ${range.startsOn}::date and ends_on = ${range.endsOn}::date
       and starts_time is not distinct from ${range.startsTime}::time and ends_time is not distinct from ${range.endsTime}::time
     limit 1`)) as unknown as { id: string }[];
  if (dup) return fail("leave.duplicate");

  const found = await sessionsInRange(tx, ctx, target, range);
  if (!Array.isArray(found)) return fail(found.code);
  let rows: { leave_request_id: string; leave_request_part_id: string; branch_id: string }[];
  try {
    rows = await tx.transaction(
      async (sp) =>
        (await sp.execute(sql`
          select leave_request_id::text, leave_request_part_id::text, branch_id::text
            from app_leave_request_submit(${target.teacherId}::uuid, ${range.startsOn}::date, ${range.endsOn}::date, ${range.startsTime}::time, ${range.endsTime}::time, ${reason})
           order by branch_id`)) as unknown as typeof rows,
    );
  } catch (e) {
    const mapped = mapDbError(ctx, e);
    return fail(mapped.code);
  }
  const leaveRequestId = rows[0].leave_request_id;
  await writeAudit(tx, {
    action: "leave.requested",
    entityType: "leave_request",
    entityId: leaveRequestId,
    branchId: target.homeBranchId,
    metadata: {
      teacherId: target.teacherId,
      startsOn: range.startsOn,
      endsOn: range.endsOn,
      partDay: range.startsTime !== null || range.endsTime !== null,
      partCount: rows.length,
      branchIds: rows.map((r) => r.branch_id),
      lessonCount: found.length,
    },
    request: deps.request,
  });
  return ok({ leaveRequestId, parts: rows.map((r) => ({ id: r.leave_request_part_id, branchId: r.branch_id })) });
}

// ---------------------------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------------------------

type RequestRow = {
  id: string;
  teacher_id: string;
  teacher_name: string | null;
  home_branch_id: string;
  starts_on: string;
  ends_on: string;
  starts_time: string | null;
  ends_time: string | null;
  reason: string | null;
  status: "active" | "withdrawn";
  withdrawn_at: Date | string | null;
  version: number;
  created_at: Date | string;
};
type PartRow = {
  request_id: string;
  leave_request_part_id: string;
  branch_id: string;
  status: "pending" | "approved" | "declined";
  decided_at: Date | string | null;
  note: string | null;
};

const REQUEST_COLUMNS = sql`
  r.id::text, r.teacher_id::text, t.full_name as teacher_name, r.home_branch_id::text,
  r.starts_on::text, r.ends_on::text, to_char(r.starts_time, 'HH24:MI') as starts_time, to_char(r.ends_time, 'HH24:MI') as ends_time,
  r.reason, r.status, r.withdrawn_at, r.version, r.created_at`;

/** Parts of several requests in ONE statement: app_leave_request_parts per request id (what the caller may read). */
async function loadParts(tx: Tx, ids: string[]): Promise<Map<string, (PartRow & { branch_name: string })[]>> {
  const out = new Map<string, (PartRow & { branch_name: string })[]>();
  if (ids.length === 0) return out;
  const rows = (await tx.execute(sql`
    select r.id::text as request_id, p.leave_request_part_id::text, p.branch_id::text, p.status, p.decided_at, p.note, b.name as branch_name
      from unnest(${`{${ids.join(",")}}`}::uuid[]) r(id)
     cross join lateral app_leave_request_parts(r.id) p
      left join branch b on b.id = p.branch_id
     order by b.code, p.leave_request_part_id`)) as unknown as (PartRow & { branch_name: string })[];
  for (const row of rows) {
    const list = out.get(row.request_id) ?? [];
    list.push(row);
    out.set(row.request_id, list);
  }
  return out;
}

function toView(r: RequestRow, parts: (PartRow & { branch_name: string })[], canWithdraw: boolean, overallVisible: boolean): LeaveRequestView {
  const partViews: LeavePartView[] = parts.map((p) => ({
    id: p.leave_request_part_id,
    branchId: p.branch_id,
    branchName: p.branch_name ?? "",
    status: partViewStatus(r.status, p.status),
    decidedAt: p.decided_at ? iso(p.decided_at) : null,
    note: p.note,
  }));
  return {
    id: r.id,
    teacherId: r.teacher_id,
    teacherName: r.teacher_name,
    startsOn: r.starts_on,
    endsOn: r.ends_on,
    startsTime: r.starts_time,
    endsTime: r.ends_time,
    reason: r.reason,
    overall: leaveOverallStatus(r.status, parts.map((p) => p.status)),
    overallVisible,
    createdAt: iso(r.created_at),
    withdrawnAt: r.withdrawn_at ? iso(r.withdrawn_at) : null,
    version: r.version,
    parts: partViews,
    canWithdraw,
  };
}

/**
 * withdrawLeaveRequest's rule for this caller, now (without the permission): the teacher, own request, while
 * active and not started (row 247); the owner, or HR holding the home branch, while active, also after the
 * start (#353; the database's leave_request_withdraw policy allows exactly these).
 */
export function canWithdrawNow(ctx: PermissionContext, ownTeacher: string | null, r: Pick<RequestRow, "teacher_id" | "status" | "home_branch_id" | "starts_on" | "ends_on" | "starts_time" | "ends_time">, now: Date, timeZone: string): boolean {
  if (r.status !== "active") return false;
  if (ctx.role === "owner") return true;
  if (ctx.role === "hr") return ctx.branchIds.includes(r.home_branch_id);
  if (ctx.role !== "teacher" || ownTeacher === null || ownTeacher !== r.teacher_id) return false;
  return !leaveHasStarted({ startsOn: r.starts_on, endsOn: r.ends_on, startsTime: r.starts_time, endsTime: r.ends_time }, now, timeZone);
}

/** The teacher's own requests, newest first (by first day), 20 a page, with every part. Reason included. */
export async function listMyLeaveRequests(
  tx: Tx,
  ctx: PermissionContext,
  raw: { teacherId?: string; before?: string; limit?: number } = {},
  now?: () => Date,
): Promise<Result<{ items: LeaveRequestView[]; nextBefore: string | null }>> {
  const parsed = listSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  authorize(ctx, "read", RESOURCE, null, { ownRows: true });
  if (ctx.role !== "teacher") throw refuse(ctx, "read", null, "own");
  const own = await ownTeacherId(tx);
  if (own === null || (parsed.data.teacherId !== undefined && parsed.data.teacherId !== own)) throw refuse(ctx, "read", null, "own", parsed.data.teacherId);
  const limit = parsed.data.limit ?? MAX_LIST;
  // `before` is a keyset on (first day, id): "YYYY-MM-DD" alone pages by day, ids break ties in the listing order.
  const before = parsed.data.before;
  const rows = (await tx.execute(sql`
    select ${REQUEST_COLUMNS}
      from leave_request r left join teacher t on t.id = r.teacher_id
     where r.teacher_id = ${own}::uuid ${before ? sql`and r.starts_on < ${before}::date` : sql``}
     order by r.starts_on desc, r.id
     limit ${limit + 1}`)) as unknown as RequestRow[];
  const page = rows.slice(0, limit);
  const parts = await loadParts(tx, page.map((r) => r.id));
  const { timeZone } = await tenantToday({ tx, now }, ctx.tenantId);
  const at = now?.() ?? new Date();
  const items = page.map((r) => toView(r, parts.get(r.id) ?? [], canWithdrawNow(ctx, own, r, at, timeZone), true));
  // Paging by day: a day shared by several requests is never split across pages.
  const nextBefore = rows.length > limit ? page[page.length - 1].starts_on : null;
  return ok({ items, nextBefore });
}

/** One request with the parts the caller may read (the teacher, the owner and the home HR: all). Not readable: 404. */
export async function getLeaveRequest(tx: Tx, ctx: PermissionContext, raw: { id: string }, now?: () => Date): Promise<Result<LeaveRequestView>> {
  const parsed = getSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  authorize(ctx, "read", RESOURCE, null, { ownRows: true });
  const [row] = (await tx.execute(sql`
    select ${REQUEST_COLUMNS}
      from leave_request r left join teacher t on t.id = r.teacher_id
     where r.id = ${parsed.data.id}::uuid`)) as unknown as RequestRow[];
  if (!row) return fail("not_found");
  // The home branch must be one the caller may read (HR and managers of other branches see their own parts elsewhere).
  const own = ctx.role === "teacher" ? await ownTeacherId(tx) : null;
  if (ctx.role === "teacher" && own !== row.teacher_id) throw refuse(ctx, "read", row.home_branch_id, "own", row.teacher_id);
  const parts = await loadParts(tx, [row.id]);
  const { timeZone } = await tenantToday({ tx, now }, ctx.tenantId);
  // The same callers app_leave_request_parts() gives every part (defaults row 35).
  const readsAll = ctx.role === "owner" || (ctx.role === "teacher" && own === row.teacher_id) || (ctx.role === "hr" && ctx.branchIds.includes(row.home_branch_id));
  return ok(toView(row, parts.get(row.id) ?? [], canWithdrawNow(ctx, own, row, now?.() ?? new Date(), timeZone), readsAll));
}

// ---------------------------------------------------------------------------------------------
// Withdraw (AC4)
// ---------------------------------------------------------------------------------------------

/** Cancels an active request: all parts read as withdrawn, the managers are notified by the database, one audit entry. */
export async function withdrawLeaveRequest(
  deps: { tx: Tx; request?: AuditRequest; now?: () => Date },
  ctx: PermissionContext,
  raw: { id: string; version: number },
): Promise<Result<{ version: number }>> {
  const { tx } = deps;
  const parsed = withdrawSchema.safeParse(raw);
  if (!parsed.success) return invalid(parsed.error);
  authorize(ctx, "write", RESOURCE, null, { ownRows: true });
  const [row] = (await tx.execute(sql`
    select ${REQUEST_COLUMNS} from leave_request r left join teacher t on t.id = r.teacher_id where r.id = ${parsed.data.id}::uuid`)) as unknown as RequestRow[];
  if (!row) return fail("not_found");
  const { timeZone } = await tenantToday({ tx, now: deps.now }, ctx.tenantId);
  if (ctx.role === "teacher") {
    // The teacher cancels their own request, until the leave starts.
    const own = await ownTeacherId(tx);
    if (own !== row.teacher_id) throw refuse(ctx, "write", row.home_branch_id, "own", row.teacher_id);
    authorize(ctx, "write", RESOURCE, row.home_branch_id, { ownRows: true, entity: { type: "teacher", id: row.teacher_id } });
    if (row.status === "withdrawn") return fail("leave.not_active");
    const range = { startsOn: row.starts_on, endsOn: row.ends_on, startsTime: row.starts_time, endsTime: row.ends_time };
    if (leaveHasStarted(range, deps.now?.() ?? new Date(), timeZone)) return fail("leave.started");
  } else {
    // The owner, or HR holding the home branch: any time while active, also after the start (#353).
    authorize(ctx, "write", RESOURCE, row.home_branch_id, { entity: { type: "teacher", id: row.teacher_id } });
    if (row.status === "withdrawn") return fail("leave.not_active");
  }
  const parts = (await loadParts(tx, [row.id])).get(row.id) ?? [];
  let updated: { version: number }[];
  try {
    updated = await tx.transaction(async (sp) =>
      sp
        .update(leaveRequest)
        .set({ status: "withdrawn", version: sql`${leaveRequest.version} + 1` })
        .where(and(eq(leaveRequest.id, row.id), eq(leaveRequest.version, parsed.data.version)))
        .returning({ version: leaveRequest.version }),
    );
  } catch (e) {
    if (pgError(e).constraint_name === "leave_request_withdraw_only") return fail("leave.not_active");
    throw e;
  }
  if (updated.length === 0) return fail("leave.stale");
  await writeAudit(tx, {
    action: "leave.withdrawn",
    entityType: "leave_request",
    entityId: row.id,
    branchId: row.home_branch_id,
    metadata: {
      teacherId: row.teacher_id,
      startsOn: row.starts_on,
      endsOn: row.ends_on,
      pendingCount: parts.filter((p) => p.status === "pending").length,
      decidedCount: parts.filter((p) => p.status !== "pending").length,
    },
    request: deps.request,
  });
  return ok({ version: updated[0].version });
}
