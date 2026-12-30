// Renewal list and renewal actions (issue #127, slice B). Contract: architecture.md §4 "Migrated:
// renewal list and renewal rules". Rules:
// - Who (permission map `renewals`, `renewal_management`; roles.md): the owner, branch managers,
//   sales and the accountant of a branch read the list; the accountant reads only. Owner, branch
//   managers and sales write (contact, lost, link, next course); only the owner and branch managers
//   reopen and change the credited salesperson. HR and teachers: 403 (audited) before anything is
//   looked up. A renewal of another branch or center is `not_found` (row security hides it).
// - Renewals are never created here: only app_renewal_sync does (the daily job, or a manager's
//   "sync now"). "Renewed" is set by the enrolment_renewal_match trigger when an enrolment is saved.
// - DEADLOCK RULE (architecture.md, binding): never update a renewal or its follow-up task and
//   insert an enrolment in one transaction. Nothing in this file inserts an enrolment; "enrol in
//   the next course" opens the normal enrolment form, which commits on its own.
// - Each write locks the row (FOR UPDATE under row security), re-checks `version`, updates once,
//   audits in the same transaction. Audit entries carry ids, codes and flags only, never names or
//   note text.
import { and, eq, sql, type SQL } from "drizzle-orm";
import { renewal, followUpTask, type Tx } from "@/db";
import type { RenewalLostReason, RenewalStatus } from "@/db/schema";
import { auditPageView, writeAudit, type AuditRequest, type PageViewRequest } from "@/lib/audit";
import { fail, ok, type ErrorCode, type Result } from "@/lib/errors";
import { allowedBranchIdsFor, authorize, type PermissionContext } from "@/lib/permissions/map";
import {
  contactLimit,
  fieldErrors,
  linkRenewalSchema,
  markLostSchema,
  recordContactSchema,
  reopenRenewalSchema,
  updateRenewalSchema,
} from "./form";
import { decodeRenewalCursor, encodeRenewalCursor, hasRenewalFilters, type RenewalListParams } from "./params";
import {
  RENEWAL_LIST_PAGE_SIZE,
  type RenewalLinkOption,
  type RenewalList,
  type RenewalRow,
  type RenewalSalesperson,
  type RenewalTask,
} from "./types";

export type RenewalDeps = { tx: Tx; request?: AuditRequest; now?: () => Date };

const invalid = (fields: Record<string, string>) => fail("validation.invalid", { fields: fields as Record<string, ErrorCode> });
const entity = (id?: string) => ({ entity: { type: "enrolment" as const, id } });

type PgError = { code?: string; constraint_name?: string };
const pgError = (e: unknown): PgError => {
  const err = e as PgError & { cause?: PgError };
  return err.cause ?? err;
};

const uuidArray = (values: readonly string[]) => sql`array[${sql.join(values.map((v) => sql`${v}`), sql`, `)}]::uuid[]`;

// ----- the list (AC3) ---------------------------------------------------------------------------

type DbRow = {
  id: string;
  version: number;
  branch_id: string;
  enrolment_id: string;
  student_id: string;
  student_code: string | null;
  student_name: string | null;
  course_id: string;
  course_name: string;
  billing_unit: "sessions" | "months";
  due_on: string;
  due_reason: RenewalRow["dueReason"];
  status: RenewalStatus;
  reminders_sent: number;
  next_course_id: string | null;
  next_course_name: string | null;
  salesperson_user_id: string | null;
  salesperson_name: string | null;
  salesperson_inactive: boolean;
  last_contact_at: string | null;
  last_contact_by_name: string | null;
  last_contact_note: string | null;
  lost_reason: RenewalLostReason | null;
  lost_note: string | null;
  renewed_enrolment_id: string | null;
  task_id: string | null;
  task_version: number | null;
  task_status: RenewalTask["status"] | null;
  task_due_on: string | null;
  task_assigned_user_id: string | null;
  task_assigned_name: string | null;
  task_outcome: string | null;
};

export type ListRenewalsParams = Pick<RenewalListParams, "branchId" | "status" | "courseId" | "dueFrom" | "dueTo"> & {
  /** `YYYY-MM`: only renewals whose course ended that month (the outcome rule of `getRenewalOutcomeMonths`), never closed ones. */
  ended?: string | null;
  /** `me`, `none`, a user id; absent = everybody. */
  salesperson?: string | null;
  /** The branch switcher's choice (intersected with the branches the caller may read). */
  branchIds?: readonly string[];
  /** The URL cursor (`<due_on>_<id>`). */
  after?: string | null;
};

/**
 * One page of renewals under row security: oldest due first (keyset on `(due_on, id)`, 50 a page),
 * the newest renewal task joined (sales see only tasks assigned to them), sessions left from
 * app_enrolment_sessions_left for the page's enrolments (null for courses sold by months), the end
 * date from the sync's own rule (app_renewal_end_dates, 0180: after pauses; never re-derive it in TS).
 * Writes `renewal.list_viewed` (one entry per load).
 */
export async function listRenewals(tx: Tx, ctx: PermissionContext, params: ListRenewalsParams, request?: PageViewRequest): Promise<RenewalList> {
  // HR and teachers are refused before anything is looked up.
  authorize(ctx, "read", "renewals", null, { entity: { type: "tenant" } });
  let branchIds: string[];
  if (params.branchId) {
    authorize(ctx, "read", "renewals", params.branchId, { entity: { type: "branch", id: params.branchId } });
    branchIds = [params.branchId];
  } else {
    const allowed = allowedBranchIdsFor(ctx, "read", "renewals");
    branchIds = params.branchIds ? allowed.filter((id) => params.branchIds!.includes(id)) : allowed;
  }
  const cursor = decodeRenewalCursor(params.after);
  const rows = branchIds.length === 0 ? [] : await queryRenewals(tx, ctx, branchIds, params, cursor);
  const more = rows.length > RENEWAL_LIST_PAGE_SIZE;
  const page = more ? rows.slice(0, RENEWAL_LIST_PAGE_SIZE) : rows;

  const ids = page.map((r) => r.enrolment_id);
  const left = new Map<string, { bought: number | null; left: number | null }>();
  if (ids.length > 0) {
    const sl = (await tx.execute(
      sql`select enrolment_id, sessions_purchased, sessions_left from app_enrolment_sessions_left(${uuidArray(ids)})`,
    )) as unknown as { enrolment_id: string; sessions_purchased: number | null; sessions_left: number | null }[];
    for (const r of sl) left.set(r.enrolment_id, { bought: r.sessions_purchased, left: r.sessions_left });
  }
  const ends = new Map<string, string | null>();
  if (ids.length > 0) {
    const e = (await tx.execute(sql`select enrolment_id, ends_on::text as ends_on from app_renewal_end_dates(${uuidArray(ids)})`)) as unknown as {
      enrolment_id: string;
      ends_on: string | null;
    }[];
    for (const r of e) ends.set(r.enrolment_id, r.ends_on);
  }
  const openIds = page.filter((r) => r.status === "due" || r.status === "reminded").map((r) => r.id);
  const options = await linkOptionsFor(tx, openIds);

  const items = page.map<RenewalRow>((r) => {
    const sl = left.get(r.enrolment_id);
    const task: RenewalTask | null = r.task_id
      ? {
          id: r.task_id,
          version: r.task_version!,
          status: r.task_status!,
          dueOn: r.task_due_on!,
          assignedUserId: r.task_assigned_user_id,
          assignedName: r.task_assigned_name,
          outcome: r.task_outcome,
        }
      : null;
    return {
      id: r.id,
      version: r.version,
      branchId: r.branch_id,
      enrolmentId: r.enrolment_id,
      studentId: r.student_id,
      studentCode: r.student_code,
      studentName: r.student_name,
      courseId: r.course_id,
      courseName: r.course_name,
      billingUnit: r.billing_unit,
      endOn: ends.get(r.enrolment_id) ?? null,
      sessionsLeft: r.billing_unit === "sessions" ? (sl?.left ?? null) : null,
      sessionsPurchased: r.billing_unit === "sessions" ? (sl?.bought ?? null) : null,
      dueOn: r.due_on,
      dueReason: r.due_reason,
      status: r.status,
      remindersSent: r.reminders_sent,
      nextCourseId: r.next_course_id,
      nextCourseName: r.next_course_name,
      salespersonUserId: r.salesperson_user_id,
      salespersonName: r.salesperson_name,
      salespersonInactive: r.salesperson_inactive,
      lastContactAt: r.last_contact_at,
      lastContactByName: r.last_contact_by_name,
      lastContactNote: r.last_contact_note,
      lostReason: r.lost_reason,
      lostNote: r.lost_note,
      renewedEnrolmentId: r.renewed_enrolment_id,
      task,
      linkOptions: options.get(r.id) ?? [],
    };
  });

  await auditPageView(tx, request, {
    action: "renewal.list_viewed",
    entityType: branchIds.length === 1 ? "branch" : "tenant",
    entityId: branchIds.length === 1 ? branchIds[0] : ctx.tenantId,
    branchId: branchIds.length === 1 ? branchIds[0] : null,
    metadata: { rows: items.length, filtered: hasRenewalFilters({ ...params, salesperson: params.salesperson ?? null }) },
  });
  const last = page.at(-1);
  return { items, nextCursor: more && last ? encodeRenewalCursor({ dueOn: last.due_on, id: last.id }) : null };
}

async function queryRenewals(
  tx: Tx,
  ctx: PermissionContext,
  branchIds: readonly string[],
  p: ListRenewalsParams,
  cursor: { dueOn: string; id: string } | null,
): Promise<DbRow[]> {
  const where = [sql`r.tenant_id = app_current_tenant_id()`, sql`r.branch_id = any (${uuidArray(branchIds)})`];
  if (p.status === "open") where.push(sql`r.status in ('due', 'reminded')`);
  else if (p.status !== "all") where.push(sql`r.status = ${p.status}`);
  if (p.salesperson === "me") where.push(sql`r.salesperson_user_id = ${ctx.userId}::uuid`);
  else if (p.salesperson === "none") where.push(sql`r.salesperson_user_id is null`);
  else if (p.salesperson && p.salesperson !== "any") where.push(sql`r.salesperson_user_id = ${p.salesperson}::uuid`);
  if (p.courseId) where.push(sql`e.course_id = ${p.courseId}::uuid`);
  if (p.dueFrom) where.push(sql`r.due_on >= ${p.dueFrom}::date`);
  if (p.dueTo) where.push(sql`r.due_on <= ${p.dueTo}::date`);
  // The end date the list shows (app_renewal_end_dates, after pauses), looked up before paging only when filtered on.
  const endDates = p.ended
    ? sql`left join app_renewal_end_dates(array(select o.enrolment_id from renewal o
                                           where o.tenant_id = app_current_tenant_id() and o.branch_id = any (${uuidArray(branchIds)}) and o.status <> 'closed')) x on x.enrolment_id = e.id`
    : sql``;
  if (p.ended) where.push(sql`r.status <> 'closed' and to_char(coalesce(x.ends_on, r.due_on), 'YYYY-MM') = ${p.ended}`);
  if (cursor) where.push(sql`(r.due_on, r.id) > (${cursor.dueOn}::date, ${cursor.id}::uuid)`);
  return (await tx.execute(sql`
    select r.id, r.version, r.branch_id, r.enrolment_id, r.student_id, s.student_code, s.full_name as student_name,
           e.course_id, c.name as course_name, c.billing_unit,
           r.due_on::text as due_on, r.due_reason, r.status, r.reminders_sent::int as reminders_sent,
           r.next_course_id, nc.name as next_course_name,
           r.salesperson_user_id, sp.full_name as salesperson_name,
           (r.salesperson_user_id is not null and not app_renewal_assignable(r.salesperson_user_id, r.branch_id)) as salesperson_inactive,
           to_char(r.last_contact_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as last_contact_at,
           lc.full_name as last_contact_by_name, r.last_contact_note, r.lost_reason, r.lost_note, r.renewed_enrolment_id,
           t.id as task_id, t.version as task_version, t.status as task_status, t.due_on::text as task_due_on,
           t.assigned_user_id as task_assigned_user_id, tu.full_name as task_assigned_name, t.outcome as task_outcome
      from renewal r
      join enrolment e on e.tenant_id = r.tenant_id and e.id = r.enrolment_id
      join course c on c.tenant_id = e.tenant_id and c.id = e.course_id
      ${endDates}
      left join student s on s.tenant_id = r.tenant_id and s.id = r.student_id
      left join course nc on nc.tenant_id = r.tenant_id and nc.id = r.next_course_id
      left join app_user sp on sp.tenant_id = r.tenant_id and sp.id = r.salesperson_user_id
      left join app_user lc on lc.tenant_id = r.tenant_id and lc.id = r.last_contact_by
      left join lateral (
        select ft.id, ft.version, ft.status, ft.due_on, ft.assigned_user_id, ft.outcome
          from follow_up_task ft
         where ft.tenant_id = r.tenant_id and ft.renewal_id = r.id
         order by ft.created_at desc, ft.id desc
         limit 1
      ) t on true
      left join app_user tu on tu.tenant_id = r.tenant_id and tu.id = t.assigned_user_id
     where ${sql.join(where, sql` and `)}
     order by r.due_on, r.id
     limit ${RENEWAL_LIST_PAGE_SIZE + 1}`)) as unknown as DbRow[];
}

/**
 * Later enrolments staff may link by hand to each open renewal: the same student at the same
 * branch, later than the renewal's own enrolment, not cancelled, not from a transfer (as
 * renewal_guard checks), and not already the renewing enrolment of another renewal.
 */
async function linkOptionsFor(tx: Tx, renewalIds: readonly string[]): Promise<Map<string, RenewalLinkOption[]>> {
  const out = new Map<string, RenewalLinkOption[]>();
  if (renewalIds.length === 0) return out;
  const rows = (await tx.execute(sql`
    select r.id as renewal_id, n.id as enrolment_id, nc.name as course_name, n.start_date::text as start_on
      from renewal r
      join enrolment o on o.tenant_id = r.tenant_id and o.id = r.enrolment_id
      join enrolment n on n.tenant_id = r.tenant_id and n.student_id = r.student_id and n.branch_id = r.branch_id
                      and (n.start_date, n.created_at, n.id) > (o.start_date, o.created_at, o.id)
                      and n.status <> 'cancelled' and not app_enrolment_is_transfer_target(n.id)
      join course nc on nc.tenant_id = n.tenant_id and nc.id = n.course_id
     where r.tenant_id = app_current_tenant_id() and r.id = any (${uuidArray(renewalIds)})
       and not exists (select 1 from renewal x where x.tenant_id = r.tenant_id and x.renewed_enrolment_id = n.id)
     order by n.start_date, n.created_at, n.id`)) as unknown as { renewal_id: string; enrolment_id: string; course_name: string; start_on: string }[];
  for (const r of rows) {
    const list = out.get(r.renewal_id) ?? [];
    list.push({ enrolmentId: r.enrolment_id, courseName: r.course_name, startOn: r.start_on });
    out.set(r.renewal_id, list);
  }
  return out;
}

/** Who may be the credited salesperson of a renewal, per branch (app_renewal_assignable). */
export async function listRenewalSalespeople(tx: Tx, ctx: PermissionContext, branchIds: readonly string[]): Promise<RenewalSalesperson[]> {
  authorize(ctx, "read", "renewals", null, { entity: { type: "tenant" } });
  // Only branches the caller may read; a branch passed in by hand is dropped, not queried.
  const allowed = new Set(allowedBranchIdsFor(ctx, "read", "renewals"));
  branchIds = branchIds.filter((b) => allowed.has(b));
  if (branchIds.length === 0) return [];
  const rows = (await tx.execute(sql`
    select b.id as branch_id, u.id as user_id, u.full_name as name
      from branch b
      join app_user u on u.tenant_id = b.tenant_id and u.status = 'active'
     where b.tenant_id = app_current_tenant_id() and b.id = any (${uuidArray(branchIds)})
       and app_renewal_assignable(u.id, b.id)
     order by b.id, u.full_name, u.id`)) as unknown as { branch_id: string; user_id: string; name: string }[];
  return rows.map((r) => ({ branchId: r.branch_id, userId: r.user_id, name: r.name }));
}

/** Courses the filter and the next-course picker offer: active courses offered at any of the branches. */
export async function listRenewalCourses(tx: Tx, ctx: PermissionContext, branchIds: readonly string[]): Promise<{ id: string; name: string; branchIds: string[] }[]> {
  authorize(ctx, "read", "renewals", null, { entity: { type: "tenant" } });
  // Only branches the caller may read; a branch passed in by hand is dropped, not queried.
  const allowed = new Set(allowedBranchIdsFor(ctx, "read", "renewals"));
  branchIds = branchIds.filter((b) => allowed.has(b));
  if (branchIds.length === 0) return [];
  const rows = (await tx.execute(sql`
    select c.id, c.name, array_agg(cb.branch_id order by cb.branch_id)::text[] as branch_ids
      from course c
      join course_branch cb on cb.tenant_id = c.tenant_id and cb.course_id = c.id
     where c.tenant_id = app_current_tenant_id() and c.status = 'active' and cb.branch_id = any (${uuidArray(branchIds)})
     group by c.id, c.name
     order by c.name, c.id`)) as unknown as { id: string; name: string; branch_ids: string[] }[];
  return rows.map((r) => ({ id: r.id, name: r.name, branchIds: r.branch_ids }));
}

// ----- writes: the shared steps -----------------------------------------------------------------

type Locked = {
  id: string;
  branchId: string;
  enrolmentId: string;
  status: RenewalStatus;
  version: number;
  nextCourseId: string | null;
  salespersonUserId: string | null;
  unlinkedEnrolmentId: string | null;
};

/** Reads and locks the renewal (FOR UPDATE under row security: a renewal the caller cannot write is not found). */
async function lock(tx: Tx, ctx: PermissionContext, id: string): Promise<Locked | null> {
  const rows = (await tx.execute(sql`
    select id, branch_id, enrolment_id, status, version, next_course_id, salesperson_user_id, unlinked_enrolment_id
      from renewal
     where tenant_id = ${ctx.tenantId}::uuid and id = ${id.toLowerCase()}::uuid
       for update`)) as unknown as {
    id: string;
    branch_id: string;
    enrolment_id: string;
    status: RenewalStatus;
    version: number;
    next_course_id: string | null;
    salesperson_user_id: string | null;
    unlinked_enrolment_id: string | null;
  }[];
  const r = rows[0];
  return r
    ? {
        id: r.id,
        branchId: r.branch_id,
        enrolmentId: r.enrolment_id,
        status: r.status,
        version: Number(r.version),
        nextCourseId: r.next_course_id,
        salespersonUserId: r.salesperson_user_id,
        unlinkedEnrolmentId: r.unlinked_enrolment_id,
      }
    : null;
}

const isOpen = (s: RenewalStatus) => s === "due" || s === "reminded";

/** The guard's refusals that every write maps the same way. Null: not a known refusal. */
function commonRefusal(c: PgError): Result<never> | null {
  switch (c.constraint_name) {
    case "renewal_final":
      return fail("renewals.closed");
    case "renewal_transition":
      return fail("renewals.not_open");
    case "renewal_lost_role":
    case "renewal_reopen_role":
    case "renewal_salesperson_role":
      // Never reached after authorize(); mapped for defence in depth.
      return fail("auth.forbidden");
    default:
      return null;
  }
}

type RenewalSet = { [K in keyof typeof renewal.$inferInsert]?: (typeof renewal.$inferInsert)[K] | SQL };

/** One UPDATE in a savepoint (so a refusal leaves the request's transaction usable). 0 rows: stale or hidden. */
async function updateRenewalRow(
  tx: Tx,
  ctx: PermissionContext,
  current: Locked,
  set: RenewalSet,
  map: (c: PgError) => Result<never> | null,
): Promise<Result<{ version: number; unlinkedEnrolmentId: string | null }>> {
  try {
    const updated = await tx.transaction((sp) =>
      sp
        .update(renewal)
        .set({ ...set, version: sql`${renewal.version} + 1` })
        .where(and(eq(renewal.tenantId, ctx.tenantId), eq(renewal.id, current.id), eq(renewal.version, current.version)))
        .returning({ version: renewal.version, unlinkedEnrolmentId: renewal.unlinkedEnrolmentId }),
    );
    if (!updated[0]) return fail("conflict.stale");
    return ok({ version: updated[0].version, unlinkedEnrolmentId: updated[0].unlinkedEnrolmentId });
  } catch (e) {
    const c = pgError(e);
    const mapped = map(c) ?? commonRefusal(c);
    if (mapped) return mapped;
    throw e;
  }
}

/** A refusal that ends a multi-statement write: the savepoint rolls back and the answer is returned. */
class RenewalAbort extends Error {
  constructor(readonly result: Result<never>) {
    super("aborted");
  }
}

/** The task guard's refusals of marking a task done that mean "the task is not in a state to close". */
const KNOWN_TASK_REFUSALS = new Set(["follow_up_task_final", "follow_up_task_immutable", "follow_up_task_not_yet_overdue", "follow_up_task_renewal_closed", "follow_up_task_assignee"]);

// ----- recordRenewalContact ---------------------------------------------------------------------

/**
 * Records a contact with the family: sets the last contact (now, or an earlier time; never more
 * than 5 minutes ahead) and its note, and optionally marks the open renewal task done with the
 * note as its outcome (same transaction). Open renewals only. One value is kept (the latest); the
 * history of contacts is the audit trail.
 */
export async function recordRenewalContact(deps: RenewalDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ version: number }>> {
  authorize(ctx, "write", "renewals", null, entity());
  const parsed = recordContactSchema.safeParse(raw);
  if (!parsed.success) return invalid(fieldErrors(parsed.error));
  const input = parsed.data;
  const { tx } = deps;
  if (input.contactedAt && input.contactedAt > contactLimit(deps.now?.() ?? new Date())) {
    return fail("renewals.contact_in_future", { fields: { contactedAt: "renewals.contact_in_future" } });
  }
  const current = await lock(tx, ctx, input.renewalId);
  if (!current) return fail("not_found");
  authorize(ctx, "write", "renewals", current.branchId, entity(current.enrolmentId));
  if (current.version !== input.version) return fail("conflict.stale");
  if (!isOpen(current.status)) return fail(current.status === "closed" ? "renewals.closed" : "renewals.not_open");

  // All or nothing: the task and the renewal change in one savepoint. Any refusal after the task
  // update aborts it, so a done task never stays without its contact (withTenant commits on a
  // returned failure).
  let taskDone = false;
  let result: Result<{ version: number; unlinkedEnrolmentId: string | null }>;
  try {
    result = await tx.transaction(async (sp) => {
      if (input.markTaskDone) {
        // Only the tasks the caller sees (sales: their own); the guard checks the rest.
        try {
          const done = await sp
            .update(followUpTask)
            .set({ status: "done", ...(input.note ? { outcome: input.note } : {}), version: sql`${followUpTask.version} + 1` })
            .where(and(eq(followUpTask.tenantId, ctx.tenantId), eq(followUpTask.renewalId, current.id), eq(followUpTask.status, "open")))
            .returning({ id: followUpTask.id });
          taskDone = done.length > 0;
        } catch (e) {
          const c = pgError(e);
          if (c.constraint_name === "follow_up_task_sales" || c.code === "42501") throw new RenewalAbort(fail("auth.forbidden"));
          // The guard's known refusals of this change (already final, not yet due, immutable...).
          if (c.constraint_name && KNOWN_TASK_REFUSALS.has(c.constraint_name)) throw new RenewalAbort(fail("conflict.stale"));
          throw e;
        }
      }
      const r = await updateRenewalRow(
        sp,
        ctx,
        current,
        { lastContactAt: input.contactedAt ?? sql`now()`, lastContactNote: input.note ?? null },
        (c) => (c.constraint_name === "renewal_last_contact_future" ? fail("renewals.contact_in_future", { fields: { contactedAt: "renewals.contact_in_future" } }) : null),
      );
      if (!r.ok) throw new RenewalAbort(r);
      return r;
    });
  } catch (e) {
    if (e instanceof RenewalAbort) return e.result;
    throw e;
  }

  await writeAudit(tx, {
    action: "renewal.contacted",
    entityType: "renewal",
    entityId: current.id,
    branchId: current.branchId,
    metadata: { enrolmentId: current.enrolmentId, memoSet: input.note !== undefined, taskDone },
    request: deps.request,
  });
  return ok({ version: result.data.version });
}

// ----- markRenewalLost (AC4) --------------------------------------------------------------------

/** Marks an open renewal lost. A leaving reason is required; `other` also needs a note. The open task closes with it. */
export async function markRenewalLost(deps: RenewalDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ version: number }>> {
  authorize(ctx, "write", "renewals", null, entity());
  const parsed = markLostSchema.safeParse(raw);
  if (!parsed.success) {
    const fields = fieldErrors(parsed.error);
    return fail(fields.reason === "renewals.lost_reason_required" ? "renewals.lost_reason_required" : "validation.invalid", { fields: fields as Record<string, ErrorCode> });
  }
  const input = parsed.data;
  if (input.reason === "other" && !input.note) {
    return fail("renewals.lost_note_required", { fields: { note: "renewals.lost_note_required" } });
  }
  const { tx } = deps;
  const current = await lock(tx, ctx, input.renewalId);
  if (!current) return fail("not_found");
  authorize(ctx, "write", "renewals", current.branchId, entity(current.enrolmentId));
  if (current.version !== input.version) return fail("conflict.stale");
  if (!isOpen(current.status)) return fail(current.status === "closed" ? "renewals.closed" : "renewals.not_open");

  const result = await updateRenewalRow(tx, ctx, current, { status: "lost", lostReason: input.reason, lostNote: input.note ?? null }, (c) => {
    if (c.constraint_name === "renewal_lost_check") return fail("renewals.lost_note_required", { fields: { note: "renewals.lost_note_required" } });
    if (c.constraint_name === "renewal_lost_reason") return fail("renewals.lost_reason_required", { fields: { reason: "renewals.lost_reason_required" } });
    return null;
  });
  if (!result.ok) return result;
  await writeAudit(tx, {
    action: "renewal.marked_lost",
    entityType: "renewal",
    entityId: current.id,
    branchId: current.branchId,
    metadata: { enrolmentId: current.enrolmentId, lostReason: input.reason, memoSet: input.note !== undefined },
    request: deps.request,
  });
  return ok({ version: result.data.version });
}

// ----- linkRenewal ------------------------------------------------------------------------------

/** Staff link a later enrolment of the student to an open renewal (the renewal becomes renewed). */
export async function linkRenewal(deps: RenewalDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ version: number }>> {
  authorize(ctx, "write", "renewals", null, entity());
  const parsed = linkRenewalSchema.safeParse(raw);
  if (!parsed.success) return invalid(fieldErrors(parsed.error));
  const input = parsed.data;
  const { tx } = deps;
  const current = await lock(tx, ctx, input.renewalId);
  if (!current) return fail("not_found");
  authorize(ctx, "write", "renewals", current.branchId, entity(current.enrolmentId));
  if (current.version !== input.version) return fail("conflict.stale");
  if (!isOpen(current.status)) return fail(current.status === "closed" ? "renewals.closed" : "renewals.not_open");

  const enrolmentId = input.enrolmentId.toLowerCase();
  const result = await updateRenewalRow(tx, ctx, current, { status: "renewed", renewedEnrolmentId: enrolmentId }, (c) =>
    c.constraint_name === "renewal_renewed_enrolment" || c.code === "23503"
      ? fail("renewals.renewing_enrolment_invalid", { fields: { enrolmentId: "renewals.renewing_enrolment_invalid" } })
      : null,
  );
  if (!result.ok) return result;
  await writeAudit(tx, {
    action: "renewal.renewed",
    entityType: "renewal",
    entityId: current.id,
    branchId: current.branchId,
    metadata: { enrolmentId: current.enrolmentId, renewedEnrolmentId: enrolmentId, automatic: false },
    request: deps.request,
  });
  return ok({ version: result.data.version });
}

// ----- reopenRenewal ----------------------------------------------------------------------------

/**
 * Reopens a renewed or lost renewal (owner and branch managers). Reopening a renewed one remembers
 * the enrolment taken off it, so automatic matching does not link it again. The next sync gives
 * the renewal a new task.
 */
export async function reopenRenewal(deps: RenewalDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ version: number }>> {
  authorize(ctx, "write", "renewal_management", null, entity());
  const parsed = reopenRenewalSchema.safeParse(raw);
  if (!parsed.success) return invalid(fieldErrors(parsed.error));
  const input = parsed.data;
  const { tx } = deps;
  const current = await lock(tx, ctx, input.renewalId);
  if (!current) return fail("not_found");
  authorize(ctx, "write", "renewal_management", current.branchId, entity(current.enrolmentId));
  if (current.version !== input.version) return fail("conflict.stale");
  if (current.status === "closed") return fail("renewals.closed");
  // Already open: someone reopened it first.
  if (isOpen(current.status)) return fail("conflict.stale");

  const fromStatus = current.status as "renewed" | "lost";
  const result = await updateRenewalRow(tx, ctx, current, { status: "due" }, () => null);
  if (!result.ok) return result;
  await writeAudit(tx, {
    action: "renewal.reopened",
    entityType: "renewal",
    entityId: current.id,
    branchId: current.branchId,
    metadata: {
      enrolmentId: current.enrolmentId,
      fromStatus,
      automatic: false,
      detachedEnrolmentId: fromStatus === "renewed" ? result.data.unlinkedEnrolmentId : null,
    },
    request: deps.request,
  });
  return ok({ version: result.data.version });
}

// ----- updateRenewal ----------------------------------------------------------------------------

/**
 * Changes the next course (owner, branch managers, sales) and/or the credited salesperson (owner
 * and branch managers). Absent = unchanged; null clears. Does not reassign the open task.
 */
export async function updateRenewal(deps: RenewalDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ version: number }>> {
  authorize(ctx, "write", "renewals", null, entity());
  const parsed = updateRenewalSchema.safeParse(raw);
  if (!parsed.success) return invalid(fieldErrors(parsed.error));
  const input = parsed.data;
  if (input.nextCourseId === undefined && input.salespersonUserId === undefined) return invalid({ form: "validation.invalid" });
  const { tx } = deps;
  const current = await lock(tx, ctx, input.renewalId);
  if (!current) return fail("not_found");
  authorize(ctx, "write", "renewals", current.branchId, entity(current.enrolmentId));
  const nextCourseChanged = input.nextCourseId !== undefined && (input.nextCourseId?.toLowerCase() ?? null) !== current.nextCourseId;
  const salespersonChanged = input.salespersonUserId !== undefined && (input.salespersonUserId?.toLowerCase() ?? null) !== current.salespersonUserId;
  if (salespersonChanged) authorize(ctx, "write", "renewal_management", current.branchId, entity(current.enrolmentId));
  if (current.version !== input.version) return fail("conflict.stale");
  if (current.status === "closed") return fail("renewals.closed");
  if (!nextCourseChanged && !salespersonChanged) return ok({ version: current.version });

  const set: RenewalSet = {};
  if (nextCourseChanged) set.nextCourseId = input.nextCourseId?.toLowerCase() ?? null;
  if (salespersonChanged) set.salespersonUserId = input.salespersonUserId?.toLowerCase() ?? null;
  const result = await updateRenewalRow(tx, ctx, current, set, (c) => {
    const nextCourseFk = c.constraint_name === "renewal_next_course_fk" || (c.code === "23503" && !c.constraint_name && nextCourseChanged && !salespersonChanged);
    if (c.constraint_name === "renewal_next_course_branch" || nextCourseFk) {
      return fail("renewals.next_course_not_offered", { fields: { nextCourseId: "renewals.next_course_not_offered" } });
    }
    if (c.constraint_name === "renewal_salesperson" || c.constraint_name === "renewal_salesperson_fk" || (c.code === "23503" && !c.constraint_name)) {
      return fail("renewals.salesperson_not_eligible", { fields: { salespersonUserId: "renewals.salesperson_not_eligible" } });
    }
    return null;
  });
  if (!result.ok) return result;
  await writeAudit(tx, {
    action: "renewal.updated",
    entityType: "renewal",
    entityId: current.id,
    branchId: current.branchId,
    metadata: {
      enrolmentId: current.enrolmentId,
      fields: [...(nextCourseChanged ? (["nextCourseId"] as const) : []), ...(salespersonChanged ? (["salespersonUserId"] as const) : [])],
      nextCourseId: set.nextCourseId === undefined ? current.nextCourseId : set.nextCourseId,
      salespersonUserId: set.salespersonUserId === undefined ? current.salespersonUserId : set.salespersonUserId,
    },
    request: deps.request,
  });
  return ok({ version: result.data.version });
}
