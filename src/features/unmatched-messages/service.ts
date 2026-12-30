// Incoming Zalo messages that matched no parent (issue #135, ADR 0028 §9): the owner only (they belong to no
// branch and may name a child or an illness; defaults row 470). Row security repeats it. The sender's Zalo id is
// never selected. Opening the list and marking a message handled are audited, without text or names.
import "server-only";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { withTenant, type Tx } from "@/db";
import type { InboundMessageStatus } from "@/db/schema";
import { auditPageView, writeAudit, type AuditRequest, type PageViewRequest } from "@/lib/audit";
import { fail, ok, type Result } from "@/lib/errors";
import type { AbsenceQuickReplyPayload } from "@/lib/messaging/inbound/quick-reply";
import type { ContactProblem, LinkCodeProblem } from "@/lib/messaging/inbound/store";
import { authorize, type PermissionContext } from "@/lib/permissions/map";
import { UNMATCHED_PAGE_SIZE, type UnmatchedContent, type UnmatchedCursor, type UnmatchedPage } from "./types";

type Deps = { tx?: Tx; request?: PageViewRequest };

const run = <T>(ctx: PermissionContext, deps: Deps, fn: (tx: Tx) => Promise<T>): Promise<T> =>
  deps.tx ? fn(deps.tx) : withTenant({ ...ctx, branchIds: [...ctx.branchIds] }, fn);

type Db = {
  id: string;
  received_at: string;
  received_at_key: string;
  status: InboundMessageStatus;
  body: string | null;
  sender_phone: string | null;
  payload:
    | AbsenceQuickReplyPayload
    | { kind: "unsupported" }
    | { kind: "contact"; outcome: ContactProblem }
    | { kind: "link_code"; outcome: LinkCodeProblem }
    | null;
};

function contentOf(r: Db): UnmatchedContent {
  if (r.payload?.kind === "unsupported") return { kind: "unsupported", caption: r.body };
  if (r.payload?.kind === "contact") return { kind: "contact", outcome: r.payload.outcome, phone: r.sender_phone };
  if (r.payload?.kind === "link_code") return { kind: "linkCode", outcome: r.payload.outcome };
  if (r.payload?.kind === "absence") {
    // The student id of a quick reply is untrusted input and is not resolved for an unknown sender.
    const { fromDate = null, toDate = null, reason = null } = r.payload;
    return { kind: "absence", fromDate, toDate, reason };
  }
  return { kind: "text", text: r.body ?? "" };
}

/** Newest first, a page at a time (keyset). Writes `inbound_message.list_viewed`. */
export async function listUnmatchedMessages(
  ctx: PermissionContext,
  cursor: UnmatchedCursor | null,
  deps: Deps = {},
  limit: number = UNMATCHED_PAGE_SIZE,
): Promise<UnmatchedPage> {
  authorize(ctx, "read", "unmatched_messages");
  return run(ctx, deps, async (tx) => {
    const before = cursor ? sql` and (received_at, id) < (${cursor.createdAt}::timestamptz, ${cursor.id}::uuid)` : sql``;
    const found = (await tx.execute(sql`
      select id, status, body, payload, sender_phone,
             to_char(received_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') as received_at,
             to_char(received_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as received_at_key
        from inbound_message
       where tenant_id = ${ctx.tenantId}::uuid and channel = 'zalo' and matched_guardian_id is null${before}
       order by inbound_message.received_at desc, id desc
       limit ${limit + 1}`)) as unknown as Db[];
    const shown = found.slice(0, limit);
    const last = shown[shown.length - 1];
    await auditPageView(tx, deps.request, {
      action: "inbound_message.list_viewed",
      entityType: "inbound_message",
      entityId: ctx.tenantId,
      metadata: { rows: shown.length },
    });
    return {
      rows: shown.map((r) => ({ id: r.id, receivedAt: new Date(r.received_at), status: r.status, content: contentOf(r) })),
      nextCursor: found.length > limit && last ? { createdAt: last.received_at_key, id: last.id } : null,
    };
  });
}

const input = z.strictObject({ id: z.uuid() });

/** "Đã xử lý": status `dismissed`. `done: false` when the message is gone from the list or already handled. */
export async function dismissUnmatchedMessage(
  deps: { tx: Tx; request?: AuditRequest },
  ctx: PermissionContext,
  raw: unknown,
): Promise<Result<{ done: boolean }>> {
  authorize(ctx, "write", "unmatched_messages");
  const parsed = input.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const changed = (await deps.tx.execute(sql`
    update inbound_message set status = 'dismissed', version = version + 1
     where tenant_id = ${ctx.tenantId}::uuid and id = ${parsed.data.id}::uuid and channel = 'zalo'
       and matched_guardian_id is null and status in ('received', 'needs_review')
    returning id`)) as unknown as { id: string }[];
  if (changed.length === 0) return ok({ done: false });
  await writeAudit(deps.tx, {
    action: "inbound_message.reviewed",
    entityType: "inbound_message",
    entityId: changed[0].id,
    metadata: { status: "dismissed" },
    request: deps.request,
  });
  return ok({ done: true });
}
