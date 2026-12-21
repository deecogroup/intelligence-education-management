// Manual discounts (issue #147, slice D; architecture.md "Migrated: manual discounts"; defaults rows 21, 36, 65,
// 360-364). Rules, all checked again by the database (migration 0151):
// - Who proposes: the roles in `discounts.request_roles` (default owner and branch manager); sales, when listed,
//   only on enrolments credited to them. HR and teachers get an audited 403 before anything is looked up (AC6).
// - Who decides: the owner; a branch manager only when `discounts.manager_approve_max_vnd` is above 0 and the
//   request is within it (default 0 = never). Never more than was asked; a decision is final.
// - Approving is `app_discount_request_decide()`: the request, the next price revision, the copied lines and the
//   manual line are written in one call. Nothing here writes a price.
// - Who reads: owner, branch managers and accountants of the branch; sales only requests on their own enrolments.
// - Audit: discount_request.proposed | approved | declined | withdrawn: ids, amounts and revisions only; never the
//   reason or the note (free text). The owner's in-app notice is written by the database.
// Callers check the FEATURE_MANUAL_DISCOUNTS flag (the actions and pages); the database part is always in place.
import { eq, sql } from "drizzle-orm";
import { discountRequest, enrolment, type DiscountRequestStatus, type Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { fail, ok, type Result } from "@/lib/errors";
import { authorize, ForbiddenError, listFilter, type PermissionAction, type PermissionContext, type PermissionResource } from "@/lib/permissions/map";
import { getTenantSettings } from "@/lib/settings/read";
import { decideDiscountSchema, discountFieldErrors, listDiscountRequestsSchema, proposeDiscountSchema, withdrawDiscountSchema } from "./form";
import { MAX_DISCOUNT_REQUESTS_PAGE, type DiscountRequestItem } from "./types";

export type DiscountDeps = { tx: Tx; request?: AuditRequest };

type PgError = { code?: string; constraint_name?: string; constraint?: string; detail?: string };
const pgError = (e: unknown): PgError => {
  const err = e as PgError & { cause?: PgError };
  return err.cause ?? err;
};

const forbid = (ctx: PermissionContext, action: PermissionAction, resource: PermissionResource, branchId: string | null, entityId: string | null) =>
  new ForbiddenError({ ctx, action, resource, branchId, reason: "role", entity: { type: "enrolment", id: entityId } });

/**
 * The database's refusals of a request, as answers. 42501 (a role rule or row security) throws the
 * ForbiddenError built by `forbidden()`, so it is audited as a 403; anything unknown returns null (rethrow).
 */
export function mapDiscountError(err: unknown, forbidden: () => ForbiddenError): Result<never> | null {
  const c = pgError(err);
  const constraint = c.constraint_name ?? c.constraint;
  // 42501: a role rule, row security, `discount_request_self_approval` (#488) or `discount_request_close_on_end` (#489).
  if (c.code === "42501") throw forbidden();
  if (c.code === "P0002" || constraint === "discount_request_not_found") return fail("not_found");
  if (c.code === "40001" || constraint === "discount_request_stale") return fail("conflict.stale");
  if (c.code === "22023" && constraint === "discount_request_input") return fail("validation.invalid");
  if (c.code === "23505") {
    if (constraint === "enrolment_price_tenant_enrolment_revision_key") return fail("conflict.stale");
    if (constraint === "discount_request_tenant_enrolment_pending_key") return fail("discount_request.already_pending");
  }
  if (c.code === "23514") {
    switch (constraint) {
      case "discount_request_no_price":
        return fail("discount_request.no_price");
      case "discount_request_exceeds_price": {
        const agreed = /agreed_price_vnd=(\d+)/.exec(c.detail ?? "");
        return fail("discount_request.exceeds_price", { fields: { amountVnd: "discount_request.exceeds_price" }, ...(agreed ? { meta: { agreedPriceVnd: Number(agreed[1]) } } : {}) });
      }
      case "discount_request_decided_exceeds_requested":
        return fail("discount_request.exceeds_requested", { fields: { amountVnd: "discount_request.exceeds_requested" } });
      case "discount_request_enrolment_not_active":
        return fail("discount_request.enrolment_not_active");
      case "discount_request_note_required":
        return fail("discount_request.note_required", { fields: { note: "discount_request.note_required" } });
      case "discount_request_final":
        return fail("discount_request.final");
      case "discount_request_reason_check":
        return fail("validation.invalid", { fields: { reason: "validation.invalid" } });
      case "discount_request_requested_amount_vnd_check":
        return fail("validation.invalid", { fields: { amountVnd: "validation.invalid" } });
    }
  }
  return null;
}

type Row = {
  id: string;
  enrolment_id: string;
  branch_id: string;
  branch_name: string;
  student_id: string;
  student_name: string;
  course_name: string;
  requested_amount_vnd: string | number;
  reason: string;
  proposed_by: string;
  proposed_by_name: string | null;
  created_at: string;
  status: DiscountRequestStatus;
  decided_amount_vnd: string | number | null;
  decision_note: string | null;
  decided_by: string | null;
  decided_by_name: string | null;
  decided_at: string | null;
  price_revision: number | null;
  agreed_price_vnd: string | number | null;
  version: number;
};

const ISO = `'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'`;

type DecideRules = { managerMax: number; allowSelfApproval: boolean };

function toItem(r: Row, ctx: PermissionContext, rules: DecideRules): DiscountRequestItem {
  const requested = Number(r.requested_amount_vnd);
  const pending = r.status === "pending";
  // #488: the owner always decides their own request; anyone else only when the center allows self-approval.
  const ownBlocked = r.proposed_by === ctx.userId && ctx.role !== "owner" && !rules.allowSelfApproval;
  const decideRole =
    ctx.role === "owner" || (ctx.role === "branch_manager" && !ownBlocked && rules.managerMax > 0 && requested <= rules.managerMax && ctx.branchIds.includes(r.branch_id));
  return {
    id: r.id,
    enrolmentId: r.enrolment_id,
    branchId: r.branch_id,
    branchName: r.branch_name,
    studentId: r.student_id,
    studentName: r.student_name,
    courseName: r.course_name,
    requestedAmountVnd: requested,
    reason: r.reason,
    proposedBy: { id: r.proposed_by, name: r.proposed_by_name ?? "" },
    proposedAt: r.created_at,
    status: r.status,
    decidedAmountVnd: r.decided_amount_vnd === null ? null : Number(r.decided_amount_vnd),
    decisionNote: r.decision_note,
    decidedBy: r.decided_by ? { id: r.decided_by, name: r.decided_by_name ?? "" } : null,
    decidedAt: r.decided_at,
    priceRevision: r.price_revision,
    currentAgreedPriceVnd: r.agreed_price_vnd === null ? null : Number(r.agreed_price_vnd),
    canDecide: pending && decideRole,
    canWithdraw: pending && (ctx.role === "owner" || r.proposed_by === ctx.userId),
    version: r.version,
  };
}

/** One statement under row security: the request with its enrolment, student, course, branch and people. */
async function selectRows(tx: Tx, where: ReturnType<typeof sql>, limit: number): Promise<Row[]> {
  return (await tx.execute(sql`
    select r.id::text, r.enrolment_id::text, r.branch_id::text, b.name as branch_name, s.id::text as student_id, s.full_name as student_name,
           c.name as course_name, r.requested_amount_vnd, r.reason, r.proposed_by::text, pu.full_name as proposed_by_name,
           to_char(r.created_at at time zone 'UTC', ${sql.raw(ISO)}) as created_at, r.status, r.decided_amount_vnd, r.decision_note,
           r.decided_by::text, du.full_name as decided_by_name,
           to_char(r.decided_at at time zone 'UTC', ${sql.raw(ISO)}) as decided_at, r.price_revision::int as price_revision,
           (select p.agreed_price_vnd from enrolment_price p where p.tenant_id = r.tenant_id and p.enrolment_id = r.enrolment_id order by p.revision desc limit 1) as agreed_price_vnd,
           r.version
      from discount_request r
      join enrolment e on e.tenant_id = r.tenant_id and e.id = r.enrolment_id
      join student s on s.tenant_id = e.tenant_id and s.id = e.student_id
      join course c on c.tenant_id = e.tenant_id and c.id = e.course_id
      join branch b on b.tenant_id = r.tenant_id and b.id = r.branch_id
      left join app_user pu on pu.tenant_id = r.tenant_id and pu.id = r.proposed_by
      left join app_user du on du.tenant_id = r.tenant_id and du.id = r.decided_by
     where ${where}
     order by r.created_at desc, r.id desc
     limit ${limit}`)) as unknown as Row[];
}

async function decideRules(tx: Tx): Promise<DecideRules & { requestRoles: readonly string[] }> {
  const s = await getTenantSettings(tx, ["discounts.request_roles", "discounts.manager_approve_max_vnd", "discounts.allow_self_approval"]);
  return { managerMax: s["discounts.manager_approve_max_vnd"], requestRoles: s["discounts.request_roles"], allowSelfApproval: s["discounts.allow_self_approval"] };
}

/**
 * AC1: a branch manager (or the owner; sales when the center lists them, on their own enrolments) proposes an
 * amount and a reason for an active enrolment. The database stamps status, proposer and time, notifies the
 * owners and refuses a second pending request, an amount above the current price and an enrolment without a
 * list price. Audit `discount_request.proposed`.
 */
export async function proposeDiscount(deps: DiscountDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ id: string }>> {
  const { tx } = deps;
  // The role first, before anything is parsed or looked up (AC6).
  authorize(ctx, "write", "discount_requests", null, { ownRows: true, entity: { type: "enrolment" } });
  const parsed = proposeDiscountSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: discountFieldErrors(parsed.error) });
  const input = parsed.data;
  const enrolmentId = input.enrolmentId.toLowerCase();
  const [e] = await tx.select({ id: enrolment.id, branchId: enrolment.branchId, salespersonUserId: enrolment.salespersonUserId }).from(enrolment).where(eq(enrolment.id, enrolmentId));
  if (!e) return fail("not_found");
  // Sales: only enrolments credited to them (subjectUserId = the credited salesperson).
  authorize(ctx, "write", "discount_requests", e.branchId, { subjectUserId: e.salespersonUserId, entity: { type: "enrolment", id: e.id } });
  const rules = await decideRules(tx);
  if (!rules.requestRoles.includes(ctx.role)) throw forbid(ctx, "write", "discount_requests", e.branchId, e.id);
  try {
    const id = await tx.transaction(async (sp) => {
      const [row] = await sp
        .insert(discountRequest)
        .values({ tenantId: ctx.tenantId, branchId: e.branchId, enrolmentId: e.id, requestedAmountVnd: input.amountVnd, reason: input.reason, proposedBy: ctx.userId })
        .returning({ id: discountRequest.id });
      await writeAudit(sp, {
        action: "discount_request.proposed",
        entityType: "discount_request",
        entityId: row.id,
        branchId: e.branchId,
        metadata: { enrolmentId: e.id, requestedAmountVnd: input.amountVnd },
        request: deps.request,
      });
      return row.id;
    });
    return ok({ id });
  } catch (err) {
    const mapped = mapDiscountError(err, () => forbid(ctx, "write", "discount_requests", e.branchId, e.id));
    if (mapped) return mapped;
    throw err;
  }
}

/**
 * AC2: the owner (or a branch manager within the setting's amount) approves, possibly for less, or declines with
 * a note. `app_discount_request_decide()` writes the decision and, on approval, the next price revision with the
 * copied lines and the manual line. Audit `discount_request.approved` (revision and both prices) or `.declined`.
 */
export async function decideDiscount(
  deps: DiscountDeps,
  ctx: PermissionContext,
  raw: unknown,
): Promise<Result<{ status: DiscountRequestStatus; priceRevision: number | null; agreedPriceVnd: number | null }>> {
  const { tx } = deps;
  authorize(ctx, "write", "discount_decisions", null, { entity: { type: "discount_request" } });
  const parsed = decideDiscountSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: discountFieldErrors(parsed.error) });
  const input = parsed.data;
  const id = input.id.toLowerCase();
  const [r] = await tx.select({ id: discountRequest.id, branchId: discountRequest.branchId, amount: discountRequest.requestedAmountVnd, proposedBy: discountRequest.proposedBy }).from(discountRequest).where(eq(discountRequest.id, id));
  if (!r) return fail("not_found");
  authorize(ctx, "write", "discount_decisions", r.branchId, { entity: { type: "discount_request", id: r.id } });
  const rules = await decideRules(tx);
  // A branch manager decides only within the owner's amount (0 = never); the database checks it again.
  if (ctx.role !== "owner" && !(rules.managerMax > 0 && r.amount <= rules.managerMax)) {
    throw new ForbiddenError({ ctx, action: "write", resource: "discount_decisions", branchId: r.branchId, reason: "role", entity: { type: "discount_request", id: r.id } });
  }
  // #488: nobody but the owner decides their own request unless `discounts.allow_self_approval` is on (the database checks it again).
  if (ctx.role !== "owner" && r.proposedBy === ctx.userId && !rules.allowSelfApproval) {
    throw new ForbiddenError({ ctx, action: "write", resource: "discount_decisions", branchId: r.branchId, reason: "role", entity: { type: "discount_request", id: r.id } });
  }
  if (input.decision === "declined" && !input.note) return fail("discount_request.note_required", { fields: { note: "discount_request.note_required" } });
  if (input.decision === "approved" && input.amountVnd !== undefined && input.amountVnd > r.amount) {
    return fail("discount_request.exceeds_requested", { fields: { amountVnd: "discount_request.exceeds_requested" } });
  }
  type Decided = {
    enrolment_id: string;
    branch_id: string;
    status: DiscountRequestStatus;
    requested_amount_vnd: string | number;
    decided_amount_vnd: string | number | null;
    price_revision: number | null;
    previous_agreed_price_vnd: string | number | null;
    agreed_price_vnd: string | number | null;
  };
  try {
    return await tx.transaction(async (sp) => {
      const [d] = (await sp.execute(
        sql`select * from app_discount_request_decide(${id}::uuid, ${input.version}::int, ${input.decision}, ${input.decision === "approved" && input.amountVnd !== undefined ? input.amountVnd : null}::bigint, ${input.note ?? null})`,
      )) as unknown as Decided[];
      const requested = Number(d.requested_amount_vnd);
      if (d.status === "approved") {
        await writeAudit(sp, {
          action: "discount_request.approved",
          entityType: "discount_request",
          entityId: id,
          branchId: d.branch_id,
          metadata: {
            enrolmentId: d.enrolment_id,
            requestedAmountVnd: requested,
            decidedAmountVnd: Number(d.decided_amount_vnd),
            priceRevision: Number(d.price_revision),
            previousAgreedPriceVnd: Number(d.previous_agreed_price_vnd),
            agreedPriceVnd: Number(d.agreed_price_vnd),
          },
          request: deps.request,
        });
      } else {
        await writeAudit(sp, {
          action: "discount_request.declined",
          entityType: "discount_request",
          entityId: id,
          branchId: d.branch_id,
          metadata: { enrolmentId: d.enrolment_id, requestedAmountVnd: requested },
          request: deps.request,
        });
      }
      return ok({ status: d.status, priceRevision: d.price_revision === null ? null : Number(d.price_revision), agreedPriceVnd: d.agreed_price_vnd === null ? null : Number(d.agreed_price_vnd) });
    });
  } catch (err) {
    const mapped = mapDiscountError(err, () => new ForbiddenError({ ctx, action: "write", resource: "discount_decisions", branchId: r.branchId, reason: "role", entity: { type: "discount_request", id: r.id } }));
    if (mapped) return mapped;
    throw err;
  }
}

/**
 * #489: one audit entry `discount_request.closed` per request the database closed because its enrolment ended in
 * this transaction (trigger `enrolment_discount_request_close`). Call it in the same transaction, after the call that
 * ended the enrolment (refund decide/record, transfer, branch move). Ids only, never an amount: the caller may be a
 * role that reads no request. Returns how many entries were written.
 */
export async function auditClosedDiscountRequests(tx: Tx, enrolmentIds: string[], request?: AuditRequest): Promise<number> {
  const ids = [...new Set(enrolmentIds)];
  if (ids.length === 0) return 0;
  const rows = (await tx.execute(
    sql`select request_id::text as request_id, branch_id::text as branch_id, enrolment_id::text as enrolment_id
          from app_discount_requests_closed_here(${`{${ids.join(",")}}`}::uuid[])`,
  )) as unknown as { request_id: string; branch_id: string; enrolment_id: string }[];
  for (const r of rows) {
    await writeAudit(tx, {
      action: "discount_request.closed",
      entityType: "discount_request",
      entityId: r.request_id,
      branchId: r.branch_id,
      metadata: { enrolmentId: r.enrolment_id },
      request,
    });
  }
  return rows.length;
}

/** The proposer or the owner withdraws a pending request (decisions are final). Audit `discount_request.withdrawn`. */
export async function withdrawDiscount(deps: DiscountDeps, ctx: PermissionContext, raw: unknown): Promise<Result<void>> {
  const { tx } = deps;
  authorize(ctx, "write", "discount_requests", null, { ownRows: true, entity: { type: "discount_request" } });
  const parsed = withdrawDiscountSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const id = parsed.data.id.toLowerCase();
  const [r] = await tx.select().from(discountRequest).where(eq(discountRequest.id, id));
  if (!r) return fail("not_found");
  authorize(ctx, "write", "discount_requests", r.branchId, { ownRows: true, entity: { type: "discount_request", id: r.id } });
  const refuse = () => new ForbiddenError({ ctx, action: "write", resource: "discount_requests", branchId: r.branchId, reason: "role", entity: { type: "discount_request", id: r.id } });
  if (ctx.role !== "owner" && r.proposedBy !== ctx.userId) throw refuse();
  if (r.status !== "pending") return fail("discount_request.final");
  if (r.version !== parsed.data.version) return fail("conflict.stale");
  try {
    return await tx.transaction(async (sp) => {
      const rows = await sp
        .update(discountRequest)
        .set({ status: "withdrawn", version: sql`${discountRequest.version} + 1` })
        .where(sql`${discountRequest.id} = ${id}::uuid and ${discountRequest.version} = ${parsed.data.version} and ${discountRequest.status} = 'pending'`)
        .returning({ id: discountRequest.id });
      if (rows.length === 0) throw Object.assign(new Error("stale"), { code: "40001", constraint_name: "discount_request_stale" });
      await writeAudit(sp, {
        action: "discount_request.withdrawn",
        entityType: "discount_request",
        entityId: id,
        branchId: r.branchId,
        metadata: { enrolmentId: r.enrolmentId, requestedAmountVnd: r.requestedAmountVnd },
        request: deps.request,
      });
      return ok(undefined);
    });
  } catch (err) {
    const c = pgError(err);
    if (c.constraint_name === "discount_request_withdraw_role") throw refuse();
    const mapped = mapDiscountError(err, refuse);
    if (mapped) return mapped;
    throw err;
  }
}

/**
 * Owner → Approvals: requests of the caller's branches, newest first, 50 a page (one statement; the
 * (tenant, branch, status, created_at) index). Sales get their own enrolments' requests only (the policies filter
 * too). `before` is "<created_at ISO>|<id>".
 */
export async function listDiscountRequests(
  deps: DiscountDeps,
  ctx: PermissionContext,
  raw: unknown,
): Promise<Result<{ items: DiscountRequestItem[]; nextBefore: string | null; counts: { pending: number } }>> {
  const { tx } = deps;
  const filter = listFilter(ctx, "read", "discount_requests");
  const parsed = listDiscountRequestsSchema.safeParse(raw ?? {});
  if (!parsed.success) return fail("validation.invalid");
  const q = parsed.data;
  let branchIds = filter.branchIds;
  if (q.branchId) {
    authorize(ctx, "read", "discount_requests", q.branchId.toLowerCase(), { ownRows: true });
    branchIds = [q.branchId.toLowerCase()];
  }
  const limit = q.limit ?? MAX_DISCOUNT_REQUESTS_PAGE;
  const parts = [sql`r.tenant_id = ${ctx.tenantId}::uuid`, sql`r.branch_id = any(${`{${branchIds.join(",")}}`}::uuid[])`];
  if (filter.ownUserId) parts.push(sql`e.salesperson_user_id = ${filter.ownUserId}::uuid`);
  if (q.status) parts.push(sql`r.status = ${q.status}`);
  if (q.id) parts.push(sql`r.id = ${q.id.toLowerCase()}::uuid`);
  if (q.before) {
    const [at, id] = q.before.split("|");
    if (!at || !id || Number.isNaN(Date.parse(at)) || !/^[0-9a-f-]{36}$/i.test(id)) return fail("validation.invalid");
    parts.push(sql`(r.created_at, r.id) < (${at}::timestamptz, ${id}::uuid)`);
  }
  const rows = await selectRows(tx, sql.join(parts, sql` and `), limit + 1);
  const rules = await decideRules(tx);
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const [count] = (await tx.execute(sql`
    select count(*)::int as n from discount_request r join enrolment e on e.tenant_id = r.tenant_id and e.id = r.enrolment_id
     where r.tenant_id = ${ctx.tenantId}::uuid and r.status = 'pending' and r.branch_id = any(${`{${branchIds.join(",")}}`}::uuid[])
       ${filter.ownUserId ? sql`and e.salesperson_user_id = ${filter.ownUserId}::uuid` : sql``}`)) as unknown as { n: number }[];
  return ok({
    items: page.map((r) => toItem(r, ctx, rules)),
    nextBefore: rows.length > limit && last ? `${last.created_at}|${last.id}` : null,
    counts: { pending: count?.n ?? 0 },
  });
}

/** The requests of one enrolment, newest first (the enrolment page: the waiting request and the history). */
export async function listEnrolmentDiscountRequests(tx: Tx, ctx: PermissionContext, enrolmentId: string): Promise<Result<DiscountRequestItem[]>> {
  authorize(ctx, "read", "discount_requests", null, { ownRows: true, entity: { type: "enrolment", id: enrolmentId } });
  const rows = await selectRows(tx, sql`r.tenant_id = ${ctx.tenantId}::uuid and r.enrolment_id = ${enrolmentId}::uuid`, 50);
  const rules = await decideRules(tx);
  return ok(rows.map((r) => toItem(r, ctx, rules)));
}

/**
 * AC3, read by slice A's pages: which of these enrolments (at most 1000) have a request waiting, and since
 * when (ISO UTC). Everyone who reads the branch's tuition sees the flag, without amount or reason
 * (`app_enrolment_discount_pending`, definer).
 */
export async function getPendingDiscounts(tx: Tx, enrolmentIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = [...new Set(enrolmentIds)];
  if (ids.length === 0) return out;
  const rows = (await tx.execute(
    sql`select enrolment_id::text as enrolment_id, to_char(requested_at at time zone 'UTC', ${sql.raw(ISO)}) as requested_at
          from app_enrolment_discount_pending(${`{${ids.join(",")}}`}::uuid[])`,
  )) as unknown as { enrolment_id: string; requested_at: string }[];
  for (const r of rows) out.set(r.enrolment_id, r.requested_at);
  return out;
}

export type EnrolmentDiscountScreen = {
  requests: DiscountRequestItem[];
  /** The caller may propose now: a role of `discounts.request_roles` (sales: their own enrolment), an active enrolment, none waiting. */
  canPropose: boolean;
  /** Someone with the decision (the owner) can open the approvals list from here. */
  canOpenApprovals: boolean;
};

/**
 * The enrolment page's discount card (AC3, AC5): the requests of the enrolment (the waiting one first in time) and
 * whether the caller may propose. Roles that read no request (HR, teachers) never get here: the page refuses them
 * before it reads anything.
 */
export async function getEnrolmentDiscountScreen(tx: Tx, ctx: PermissionContext, e: { id: string; branchId: string; status: string }): Promise<EnrolmentDiscountScreen> {
  const list = await listEnrolmentDiscountRequests(tx, ctx, e.id);
  const requests = list.ok ? list.data : [];
  const [row] = await tx.select({ salesperson: enrolment.salespersonUserId }).from(enrolment).where(eq(enrolment.id, e.id));
  const rules = await decideRules(tx);
  let allowed = rules.requestRoles.includes(ctx.role);
  try {
    authorize(ctx, "write", "discount_requests", e.branchId, { subjectUserId: row?.salesperson ?? null });
  } catch {
    allowed = false;
  }
  return {
    requests,
    canPropose: allowed && e.status === "active" && !requests.some((r) => r.status === "pending"),
    canOpenApprovals: ctx.role === "owner" || (ctx.role === "branch_manager" && rules.managerMax > 0),
  };
}
