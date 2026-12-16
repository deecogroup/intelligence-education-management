// Approval queue (issue #130 AC4). Contract: architecture.md "Migrated: message templates, sending
// modes and the approval queue", ADR 0011 §3i. Rules:
// - Who (`message_approval`): the owner (all branches) and branch managers (their branches);
//   accountant, HR, sales and teachers: 403 (audited by the entry point). Row security repeats it.
// - The list never selects the text of a message (texts carry minors' data); the detail page of the
//   message log shows it and writes `message.viewed`.
// - Approve and discard are one UPDATE over the ids the person sees (never "everything"), guarded by
//   message_guard; approvals send the delivery job in the same transaction (as the retry).
import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { withTenant, type Tx } from "@/db";
import type { MessageType } from "@/db/schema";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { fail, ok, type Result } from "@/lib/errors";
import { appJobSender, type JobSender } from "@/lib/messaging/queue/jobs";
import { deliverPayload } from "@/lib/messaging/queue/queues";
import { authorize, type PermissionContext } from "@/lib/permissions/map";
import { APPROVAL_MAX_IDS, APPROVAL_PAGE_SIZE, type ApprovalCursor, type ApprovalOutcome, type WaitingMessage, type WaitingPage } from "./types";

export type ApprovalDeps = { tx?: Tx };

const run = <T>(ctx: PermissionContext, deps: ApprovalDeps, fn: (tx: Tx) => Promise<T>): Promise<T> =>
  deps.tx ? fn(deps.tx) : withTenant({ ...ctx, branchIds: [...ctx.branchIds] }, fn);

type Db = {
  id: string;
  created_at: string;
  created_at_key: string;
  send_after: string;
  branch_id: string;
  branch_name: string;
  message_type: MessageType;
  student_id: string;
  student_name: string;
  recipient_kind: "guardian" | "student";
  requested_by_name: string | null;
};

const MICRO = `'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'`;
const ISO_MS = `'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'`;

/**
 * Messages waiting for approval in the caller's branches, oldest first, without their text (AC4).
 * A `branchId` outside the caller's branches is a 403, never an empty page.
 */
export async function listWaitingMessages(
  ctx: PermissionContext,
  filter: { branchId?: string | null; cursor?: ApprovalCursor | null } = {},
  deps: ApprovalDeps = {},
  limit: number = APPROVAL_PAGE_SIZE,
): Promise<WaitingPage> {
  authorize(ctx, "read", "message_approval", filter.branchId ?? null);
  return run(ctx, deps, async (tx) => {
    const branch = filter.branchId ? sql` and m.branch_id = ${filter.branchId}::uuid` : sql``;
    const after = filter.cursor ? sql` and (m.created_at, m.id) > (${filter.cursor.createdAt}::timestamptz, ${filter.cursor.id}::uuid)` : sql``;
    const found = (await tx.execute(sql`
      select m.id,
             to_char(m.created_at at time zone 'UTC', ${sql.raw(ISO_MS)}) as created_at,
             to_char(m.created_at at time zone 'UTC', ${sql.raw(MICRO)}) as created_at_key,
             to_char(m.send_after at time zone 'UTC', ${sql.raw(ISO_MS)}) as send_after,
             m.branch_id, b.name as branch_name, m.message_type, m.student_id, s.full_name as student_name,
             m.recipient_kind, ru.full_name as requested_by_name
        from message m
        join branch b on b.tenant_id = m.tenant_id and b.id = m.branch_id
        join student s on s.tenant_id = m.tenant_id and s.id = m.student_id
        left join app_user ru on ru.tenant_id = m.tenant_id and ru.id = m.requested_by
       where m.tenant_id = ${ctx.tenantId}::uuid and m.status = 'waiting_approval'${branch}${after}
       order by m.created_at, m.id
       limit ${limit + 1}`)) as unknown as Db[];
    const shown = found.slice(0, limit);
    const last = shown[shown.length - 1];
    return {
      rows: shown.map(
        (r): WaitingMessage => ({
          id: r.id,
          createdAt: new Date(r.created_at),
          sendAfter: new Date(r.send_after),
          branchId: r.branch_id,
          branchName: r.branch_name,
          messageType: r.message_type,
          studentId: r.student_id,
          studentName: r.student_name,
          recipientKind: r.recipient_kind,
          requestedByName: r.requested_by_name,
        }),
      ),
      nextCursor: found.length > limit && last ? { createdAt: last.created_at_key, id: last.id } : null,
    };
  });
}

const idsSchema = z.strictObject({ ids: z.array(z.uuid()).min(1).max(APPROVAL_MAX_IDS) });

type Deps = { tx: Tx; request?: AuditRequest; jobs?: JobSender };

async function decide(deps: Deps, ctx: PermissionContext, raw: unknown, decision: "approved" | "discarded"): Promise<Result<ApprovalOutcome>> {
  authorize(ctx, "write", "message_approval");
  const parsed = idsSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const ids = [...new Set(parsed.data.ids.map((i) => i.toLowerCase()))];
  const { tx } = deps;
  const idList = sql`array[${sql.join(ids.map((i) => sql`${i}`), sql`, `)}]::uuid[]`;
  // One statement: only rows still waiting, in the caller's branches (row security), are decided; the
  // guard admits nothing else. A row decided meanwhile (or of another branch) simply is not returned.
  const decided = (await tx.execute(
    decision === "approved"
      ? sql`update message
               set status = 'queued', send_after = greatest(send_after, now()),
                   approval_decision = 'approved', approval_decided_by = app_current_user_id(), approval_decided_at = now()
             where tenant_id = ${ctx.tenantId}::uuid and id = any(${idList}) and status = 'waiting_approval'
             returning id, branch_id`
      : sql`update message
               set status = 'cancelled',
                   approval_decision = 'discarded', approval_decided_by = app_current_user_id(), approval_decided_at = now()
             where tenant_id = ${ctx.tenantId}::uuid and id = any(${idList}) and status = 'waiting_approval'
             returning id, branch_id`,
  )) as unknown as { id: string; branch_id: string }[];
  const jobs = deps.jobs ?? appJobSender();
  for (const row of decided) {
    // The branch is the message's own, so the entry follows the branch rule of the log.
    await writeAudit(tx, {
      action: decision === "approved" ? "message.approved" : "message.discarded",
      entityType: "message",
      entityId: row.id,
      branchId: row.branch_id,
      metadata: { bulk: ids.length > 1 },
      request: deps.request,
    });
    if (decision === "approved") await jobs.sendDeliver(tx, deliverPayload(ctx.tenantId, row.id));
  }
  return ok({ done: decided.length, skipped: ids.length - decided.length });
}

/** Approves the waiting messages among `ids` (1 to 200): back to `queued`, delivery job in the same transaction. */
export const approveMessages = (deps: Deps, ctx: PermissionContext, raw: unknown) => decide(deps, ctx, raw, "approved");
/** Discards the waiting messages among `ids`: `cancelled`, nothing is sent, kept in the log as discarded. */
export const discardMessages = (deps: Deps, ctx: PermissionContext, raw: unknown) => decide(deps, ctx, raw, "discarded");
