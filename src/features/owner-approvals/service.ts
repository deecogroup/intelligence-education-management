// The owner's approvals inbox "Cần duyệt" (issue #163, slice D; plan in the issue). One list and one decision per item
// over five kinds of waiting work. Nothing here writes a rule of its own: every decision calls the existing function
// of its module unchanged (decideDiscount, decideEnrolmentRefund, approveCommissionStatement, approvePayStatements,
// activatePromotion), which keeps its role, amount, month and self-approval rules and its audit entries.
// - Who: the owner only (resource `owner_approvals`). The first line of the list, the detail and every decision is
//   that check, so any other role gets an audited 403 (the entry point writes `permission.denied`) before anything is
//   looked up.
// - What the owner sees: the list payload carries the one key amount of each item, no other restricted figure. The
//   detail adds the proposer's free text for discounts and refunds (the screens of those modules show it too).
// - Items of a kind whose feature flag is off are left out (discounts: FEATURE_MANUAL_DISCOUNTS).
// - Stale: each item carries the record's version; a decision on an older one answers `conflict.stale`.
import { sql } from "drizzle-orm";
import type { Tx } from "@/db";
import type { AuditRequest } from "@/lib/audit";
import { fail, ok, type Result } from "@/lib/errors";
import { authorize, ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { tenantToday } from "@/lib/tenancy/today";
import { approveCommissionStatement, listStatementApprovals, type CommissionStatementSummary } from "@/features/commission-statements/service";
import { manualDiscountsEnabled } from "@/features/manual-discounts/flag";
import { decideDiscount, listDiscountRequests } from "@/features/manual-discounts/service";
import type { DiscountRequestItem } from "@/features/manual-discounts/types";
import { approvePayStatements } from "@/features/payroll/review";
import { listPayStatementsAwaitingApproval, type PayApprovalGroup } from "@/features/payroll/service";
import { activatePromotion, listPromotions, type PromotionItem } from "@/features/promotions/service";
import { decideEnrolmentRefund, listPendingRefunds, type PendingRefundItem } from "@/features/refunds/service";
import { decideApprovalSchema, detailSchema, listApprovalsSchema, splitPayItemId } from "./form";
import {
  approvalHref,
  MAX_APPROVAL_ITEMS_PER_TYPE,
  OWNER_APPROVAL_TYPES,
  type ApprovalFact,
  type OwnerApprovalCounts,
  type OwnerApprovalDecided,
  type OwnerApprovalDetail,
  type OwnerApprovalItem,
  type OwnerApprovalList,
  type OwnerApprovalType,
} from "./types";

export type OwnerApprovalDeps = {
  tx: Tx;
  request?: AuditRequest;
  now?: () => Date;
  /** Whether discount requests are in (FEATURE_MANUAL_DISCOUNTS); read from the environment when omitted. */
  discountsEnabled?: boolean;
};

const refuse = (ctx: PermissionContext, action: "read" | "write", branchId: string | null = null) =>
  new ForbiddenError({ ctx, action, resource: "owner_approvals", branchId, reason: branchId ? "branch" : "role" });

/** The first line of every entry: the owner only, and a branch of the owner's center (others: audited 403). */
function authorizeOwner(ctx: PermissionContext, action: "read" | "write", branchId: string | null = null): void {
  authorize(ctx, action, "owner_approvals", branchId);
  // authorize() lets the owner through; keep the role rule explicit so a map change cannot widen the inbox silently.
  if (ctx.role !== "owner") throw refuse(ctx, action, branchId);
}

const byAge = (a: OwnerApprovalItem, b: OwnerApprovalItem) => (a.requestedAt < b.requestedAt ? -1 : a.requestedAt > b.requestedAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const monthOfDay = (day: string) => day.slice(0, 7);

// ---------------------------------------------------------------------------------------------
// Items of each kind
// ---------------------------------------------------------------------------------------------

function discountItem(r: DiscountRequestItem): OwnerApprovalItem {
  return {
    type: "discount",
    id: r.id,
    version: r.version,
    branchId: r.branchId,
    branchName: r.branchName,
    branchCount: 1,
    allBranches: false,
    subject: r.studentName,
    context: r.courseName,
    requestedByName: r.proposedBy.name || null,
    requestedAt: r.proposedAt,
    keyAmountVnd: r.requestedAmountVnd,
    keyPercentBp: null,
    actions: { approve: r.canDecide, change: r.canDecide, decline: r.canDecide },
    href: approvalHref("discount", r.id),
  };
}

function refundItem(r: PendingRefundItem): OwnerApprovalItem {
  return {
    type: "refund",
    id: r.id,
    version: null,
    branchId: r.branchId,
    branchName: r.branchName,
    branchCount: 1,
    allBranches: false,
    subject: r.studentName,
    context: r.courseName,
    requestedByName: r.requestedByName,
    requestedAt: r.requestedAt,
    keyAmountVnd: r.amountVnd,
    keyPercentBp: null,
    actions: { approve: r.canDecide && !r.approveBlockedSelf, change: false, decline: r.canDecide },
    href: approvalHref("refund", r.id),
  };
}

function commissionItem(s: CommissionStatementSummary): OwnerApprovalItem {
  return {
    type: "commission_statement",
    id: s.id,
    version: s.version,
    branchId: s.branchId,
    branchName: s.branchName,
    branchCount: 1,
    allBranches: false,
    subject: s.salesName,
    context: s.month,
    requestedByName: null,
    requestedAt: s.builtAt,
    keyAmountVnd: s.totalVnd,
    keyPercentBp: null,
    // The list holds drafts of ended months only; approving is the owner's alone.
    actions: { approve: s.status === "draft", change: false, decline: false },
    href: approvalHref("commission_statement", s.id),
  };
}

const payItemId = (g: Pick<PayApprovalGroup, "periodId" | "branchId">) => `${g.periodId}_${g.branchId}`;

function payItem(g: PayApprovalGroup): OwnerApprovalItem {
  const id = payItemId(g);
  return {
    type: "pay_statement",
    id,
    version: null,
    branchId: g.branchId,
    branchName: g.branchName,
    branchCount: 1,
    allBranches: false,
    subject: null,
    context: monthOfDay(g.startsOn),
    requestedByName: null,
    requestedAt: g.requestedAt,
    keyAmountVnd: g.totalVnd,
    keyPercentBp: null,
    actions: { approve: g.canApprove, change: false, decline: false },
    href: approvalHref("pay_statement", id),
  };
}

type PromotionMeta = { createdAt: string; createdByName: string | null };

function promotionItem(p: PromotionItem, meta: PromotionMeta | undefined): OwnerApprovalItem {
  const single = p.branches.length === 1 ? p.branches[0] : null;
  return {
    type: "promotion_draft",
    id: p.id,
    version: p.version,
    branchId: single?.id ?? null,
    branchName: single?.name ?? null,
    branchCount: p.branches.length,
    allBranches: p.allBranches,
    subject: p.name,
    context: null,
    requestedByName: meta?.createdByName ?? null,
    requestedAt: meta?.createdAt ?? new Date(0).toISOString(),
    keyAmountVnd: p.discountType === "amount" ? p.amountVnd : null,
    keyPercentBp: p.discountType === "percent" ? p.percentBp : null,
    actions: { approve: p.canActivate, change: false, decline: false },
    href: approvalHref("promotion_draft", p.id),
  };
}

/** Who made each draft and when (the promotion list does not say). Read-only, one statement. */
async function promotionMeta(tx: Tx, tenantId: string, ids: string[]): Promise<Map<string, PromotionMeta>> {
  if (ids.length === 0) return new Map();
  const rows = (await tx.execute(sql`
    select p.id::text as id, to_char(p.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as created_at, u.full_name as created_by_name
      from promotion p left join app_user u on u.tenant_id = p.tenant_id and u.id = p.created_by
     where p.tenant_id = ${tenantId}::uuid and p.id = any(${`{${ids.join(",")}}`}::uuid[])`)) as unknown as { id: string; created_at: string; created_by_name: string | null }[];
  return new Map(rows.map((r) => [r.id, { createdAt: r.created_at, createdByName: r.created_by_name }]));
}

/** Every waiting discount request of the caller's branches (pages of 50), newest first as the module lists them. */
async function allPendingDiscounts(deps: OwnerApprovalDeps, ctx: PermissionContext, branchId: string | null): Promise<Result<{ items: DiscountRequestItem[]; total: number }>> {
  const items: DiscountRequestItem[] = [];
  let before: string | undefined;
  let total = 0;
  for (let page = 0; page < 10; page++) {
    const r = await listDiscountRequests({ tx: deps.tx }, ctx, { status: "pending", ...(branchId ? { branchId } : {}), ...(before ? { before } : {}) });
    if (!r.ok) return r;
    items.push(...r.data.items);
    total = r.data.counts.pending;
    if (!r.data.nextBefore) break;
    before = r.data.nextBefore;
  }
  return ok({ items, total });
}

type Gathered = { items: OwnerApprovalItem[]; counts: OwnerApprovalCounts };

async function gather(deps: OwnerApprovalDeps, ctx: PermissionContext, branchId: string | null): Promise<Result<Gathered>> {
  const { tx } = deps;
  const items: OwnerApprovalItem[] = [];
  const counts: OwnerApprovalCounts = { discount: 0, refund: 0, commission_statement: 0, pay_statement: 0, promotion_draft: 0 };
  const branch = branchId ? { branchId } : {};

  if (deps.discountsEnabled ?? manualDiscountsEnabled()) {
    const d = await allPendingDiscounts(deps, ctx, branchId);
    if (!d.ok) return d;
    items.push(...d.data.items.map(discountItem));
    counts.discount = d.data.total;
  }
  const refunds = await listPendingRefunds(deps, ctx, { ...branch });
  if (!refunds.ok) return refunds;
  items.push(...refunds.data.items.map(refundItem));
  counts.refund = refunds.data.total;

  const statements = await listStatementApprovals({ tx, request: deps.request, now: deps.now }, ctx, { ...branch });
  if (!statements.ok) return statements;
  items.push(...statements.data.statements.map(commissionItem));
  counts.commission_statement = statements.data.statements.length;

  const pay = await listPayStatementsAwaitingApproval(deps, ctx, { ...branch });
  if (!pay.ok) return pay;
  items.push(...pay.data.groups.map(payItem));
  counts.pay_statement = pay.data.groups.length;

  const promos = await listPromotions({ tx, request: deps.request, now: deps.now }, ctx, { state: "draft", ...branch });
  if (!promos.ok) return promos;
  const drafts = promos.data.promotions.filter((p) => p.status === "draft");
  const meta = await promotionMeta(tx, ctx.tenantId, drafts.map((p) => p.id));
  items.push(...drafts.map((p) => promotionItem(p, meta.get(p.id))));
  counts.promotion_draft = drafts.length;
  return ok({ items, counts });
}

/**
 * The waiting work of the owner's branches, oldest first, at most MAX_APPROVAL_ITEMS_PER_TYPE of each type with the
 * types that have more in `more`. `type` narrows the items (the counts stay complete); `branchId` narrows to a branch
 * of the center (any other: audited 403).
 */
export async function listOwnerApprovals(deps: OwnerApprovalDeps, ctx: PermissionContext, raw: unknown = {}): Promise<Result<OwnerApprovalList>> {
  authorizeOwner(ctx, "read");
  const parsed = listApprovalsSchema.safeParse(raw ?? {});
  if (!parsed.success) return fail("validation.invalid");
  const branchId = parsed.data.branchId ? parsed.data.branchId.toLowerCase() : null;
  if (branchId) authorizeOwner(ctx, "read", branchId);
  const g = await gather(deps, ctx, branchId);
  if (!g.ok) return g;
  const more: OwnerApprovalType[] = [];
  const shown: OwnerApprovalItem[] = [];
  for (const type of OWNER_APPROVAL_TYPES) {
    if (parsed.data.type && parsed.data.type !== type) continue;
    const ofType = g.data.items.filter((i) => i.type === type).sort(byAge);
    if (ofType.length > MAX_APPROVAL_ITEMS_PER_TYPE || g.data.counts[type] > ofType.length) more.push(type);
    shown.push(...ofType.slice(0, MAX_APPROVAL_ITEMS_PER_TYPE));
  }
  return ok({ items: shown.sort(byAge), counts: g.data.counts, more });
}

// ---------------------------------------------------------------------------------------------
// One item
// ---------------------------------------------------------------------------------------------

/** One waiting item with what its decision screen shows; `not_found` when it is no longer waiting or not the caller's. */
export async function getOwnerApproval(deps: OwnerApprovalDeps, ctx: PermissionContext, raw: unknown): Promise<Result<OwnerApprovalDetail>> {
  authorizeOwner(ctx, "read");
  const parsed = detailSchema.safeParse(raw);
  if (!parsed.success) return fail("not_found");
  const { type } = parsed.data;
  const id = parsed.data.id.toLowerCase();
  const { tx } = deps;
  const { today, timeZone } = await tenantToday({ tx, now: deps.now }, ctx.tenantId);
  const detail = (item: OwnerApprovalItem, o: { reason?: string | null; facts: ApprovalFact[]; discount?: OwnerApprovalDetail["discount"]; payParts?: OwnerApprovalDetail["payParts"] }): Result<OwnerApprovalDetail> =>
    ok({ item, reason: o.reason ?? null, facts: o.facts, discount: o.discount ?? null, payParts: o.payParts ?? null, today, timeZone });

  switch (type) {
    case "discount": {
      if (!(deps.discountsEnabled ?? manualDiscountsEnabled())) return fail("not_found");
      const r = await listDiscountRequests({ tx }, ctx, { id, status: "pending" });
      if (!r.ok) return r;
      const d = r.data.items[0];
      if (!d) return fail("not_found");
      return detail(discountItem(d), {
        reason: d.reason,
        facts: [
          { key: "student", format: "text", value: d.studentName },
          { key: "course", format: "text", value: d.courseName },
          ...(d.currentAgreedPriceVnd !== null
            ? ([
                { key: "currentPrice", format: "vnd", value: d.currentAgreedPriceVnd },
                { key: "after", format: "vnd", value: Math.max(d.currentAgreedPriceVnd - d.requestedAmountVnd, 0) },
              ] satisfies ApprovalFact[])
            : []),
        ],
        discount: { requestedAmountVnd: d.requestedAmountVnd, currentPriceVnd: d.currentAgreedPriceVnd },
      });
    }
    case "refund": {
      const r = await listPendingRefunds(deps, ctx, { refundId: id });
      if (!r.ok) return r;
      const f = r.data.items[0];
      if (!f) return fail("not_found");
      return detail(refundItem(f), {
        reason: f.reason,
        facts: [
          { key: "student", format: "text", value: f.studentName },
          { key: "course", format: "text", value: f.courseName },
          ...(f.sessionsReturned !== null ? ([{ key: "sessionsReturned", format: "count", value: f.sessionsReturned }] satisfies ApprovalFact[]) : []),
          { key: "effectiveOn", format: "date", value: f.effectiveOn },
          { key: "endsEnrolment", format: "yesNo", value: f.endsEnrolment },
        ],
      });
    }
    case "commission_statement": {
      const r = await listStatementApprovals({ tx, request: deps.request, now: deps.now }, ctx, {});
      if (!r.ok) return r;
      const s = r.data.statements.find((x) => x.id === id);
      if (!s) return fail("not_found");
      return detail(commissionItem(s), {
        facts: [
          { key: "month", format: "month", value: s.month },
          { key: "salesperson", format: "text", value: s.salesName },
          { key: "lineCount", format: "count", value: s.lineCount },
        ],
      });
    }
    case "pay_statement": {
      const ids = splitPayItemId(id);
      if (!ids) return fail("not_found");
      const r = await listPayStatementsAwaitingApproval(deps, ctx, ids);
      if (!r.ok) return r;
      const g = r.data.groups[0];
      if (!g) return fail("not_found");
      return detail(payItem(g), {
        payParts: g.parts,
        facts: [
          { key: "period", format: "dateRange", value: `${g.startsOn}|${g.endsOn}` },
          { key: "teachers", format: "count", value: g.partCount },
          ...(g.unpricedLineCount > 0 ? ([{ key: "unpriced", format: "count", value: g.unpricedLineCount }] satisfies ApprovalFact[]) : []),
        ],
      });
    }
    case "promotion_draft": {
      const r = await listPromotions({ tx, request: deps.request, now: deps.now }, ctx, { state: "draft" });
      if (!r.ok) return r;
      const p = r.data.promotions.find((x) => x.id === id && x.status === "draft");
      if (!p) return fail("not_found");
      const meta = await promotionMeta(tx, ctx.tenantId, [p.id]);
      return detail(promotionItem(p, meta.get(p.id)), {
        facts: [
          { key: "offer", format: "text", value: p.name },
          { key: "value", format: "percentOrVnd", value: p.discountType === "percent" ? `p:${p.percentBp ?? 0}` : `v:${p.amountVnd ?? 0}` },
          { key: "valid", format: "dateRange", value: `${p.validFrom}|${p.validTo ?? ""}` },
          { key: "scope", format: "text", value: p.allBranches ? "" : p.branches.map((b) => b.name).join(", ") },
          { key: "limit", format: "text", value: p.usageLimit === null ? "" : String(p.usageLimit) },
          { key: "combinable", format: "yesNo", value: p.combinable },
        ],
      });
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Decisions
// ---------------------------------------------------------------------------------------------

/**
 * One decision, delegated unchanged to the module that owns the rule; then what waits now (for "next task"). The
 * owner check comes first, so every other role is refused and audited whatever the input. A failure of the module
 * (stale version, a rule, not found) is returned as its own answer.
 */
export async function decideOwnerApproval(deps: OwnerApprovalDeps, ctx: PermissionContext, raw: unknown): Promise<Result<OwnerApprovalDecided>> {
  authorizeOwner(ctx, "write");
  const parsed = decideApprovalSchema.safeParse(raw);
  if (!parsed.success) {
    const fields: Record<string, "validation.invalid"> = {};
    for (const i of parsed.error.issues) fields[String(i.path[0] ?? "form")] = "validation.invalid";
    return fail("validation.invalid", { fields });
  }
  const input = parsed.data;
  const { tx, request } = deps;
  const base = { type: input.type, amountVnd: null, requestedAmountVnd: null, method: null, paidOn: null } as const;
  let done: Result<Omit<OwnerApprovalDecided, "remaining" | "nextHref">>;

  switch (input.type) {
    case "discount": {
      if (!(deps.discountsEnabled ?? manualDiscountsEnabled())) return fail("not_found");
      const before = await listDiscountRequests({ tx }, ctx, { id: input.id, status: "pending" });
      if (!before.ok) return before;
      const asked = before.data.items[0]?.requestedAmountVnd ?? null;
      const r = await decideDiscount({ tx, request }, ctx, { id: input.id, version: input.version, decision: input.decision, amountVnd: input.amountVnd, note: input.note });
      if (!r.ok) return r;
      const granted = input.decision === "approved" ? (input.amountVnd ?? asked) : null;
      done = ok({
        ...base,
        outcome: input.decision === "declined" ? "declined" : granted !== null && asked !== null && granted < asked ? "changed" : "approved",
        amountVnd: granted,
        requestedAmountVnd: asked,
      });
      break;
    }
    case "refund": {
      const before = await listPendingRefunds(deps, ctx, { refundId: input.id });
      if (!before.ok) return before;
      const refund = before.data.items[0];
      if (!refund) return fail("not_found");
      // A refund has no version of its own to check: the database refuses one that was decided meanwhile.
      const r = await decideEnrolmentRefund({ tx, request, now: deps.now }, ctx, {
        refundId: input.id,
        approve: input.approve,
        method: input.approve ? input.method : undefined,
        paidOn: input.approve ? input.paidOn : undefined,
        note: input.note,
      });
      if (!r.ok) return r;
      done = ok({
        ...base,
        outcome: input.approve ? "approved" : "declined",
        amountVnd: input.approve ? refund.amountVnd : null,
        requestedAmountVnd: refund.amountVnd,
        method: input.approve ? (input.method ?? null) : null,
        paidOn: input.approve ? (input.paidOn ?? null) : null,
      });
      break;
    }
    case "commission_statement": {
      const r = await approveCommissionStatement({ tx, request, now: deps.now }, ctx, { statementId: input.id, version: input.version });
      if (!r.ok) return r;
      done = ok({ ...base, outcome: "approved", amountVnd: r.data.totalVnd });
      break;
    }
    case "pay_statement": {
      const ids = splitPayItemId(input.id.toLowerCase());
      if (!ids) return fail("not_found");
      const list = await listPayStatementsAwaitingApproval(deps, ctx, ids);
      if (!list.ok) return list;
      const group = list.data.groups[0];
      if (!group) return fail("not_found");
      if (!group.canApprove) throw refuse(ctx, "write", group.branchId);
      // The decision carries the parts the screen showed. A different set of draft parts now (one discarded, another
      // created, ...) or a part edited since is stale; exactly the shown parts are approved, never a newer set.
      const shown = new Map(input.parts.map((p) => [p.statementId.toLowerCase(), p.version]));
      const same = shown.size === group.parts.length && group.parts.every((p) => shown.get(p.statementId.toLowerCase()) === p.version);
      if (!same) return fail("conflict.stale");
      const r = await approvePayStatements({ tx, request, now: deps.now }, ctx, { parts: input.parts });
      if (!r.ok) return r;
      done = ok({ ...base, outcome: "approved", amountVnd: r.data.approved.reduce((n, p) => n + p.totalVnd, 0) });
      break;
    }
    case "promotion_draft": {
      const r = await activatePromotion({ tx, request, now: deps.now }, ctx, { promotionId: input.id, version: input.version });
      if (!r.ok) return r;
      done = ok({ ...base, outcome: "activated" });
      break;
    }
  }
  if (!done.ok) return done;
  const left = await gather(deps, ctx, null);
  if (!left.ok) return left;
  const waiting = left.data.items.sort(byAge);
  const remaining = OWNER_APPROVAL_TYPES.reduce((n, t) => n + left.data.counts[t], 0);
  return ok({ ...done.data, remaining, nextHref: waiting[0]?.href ?? null });
}
