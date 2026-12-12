// Staff preview of a renewal reminder (issue #128 AC3; ADR 0011 §3h). Before a reminder goes out
// under "staff approval", the renewal list shows the text the family would get: the active
// template, the same offer the worker computes (renewalOffer), and a placeholder link.
// - Who: permission `renewals` write for the renewal's branch (owner, branch managers, sales);
//   the accountant, HR and teachers get an audited 403. The offer's inputs come from
//   app_renewal_offer_inputs, which repeats the role check in the database.
// - Only while the type's sending mode is staff approval (app_message_rules); otherwise
//   `renewals.preview_not_needed`.
// - Read-only apart from one audit entry (`renewal.reminder_previewed`, ids and flags only): it
//   inserts no message, mints no link and never stores the price.
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { portalLinkUrl, PORTAL_LINK_PLACEHOLDER_TOKEN } from "@/lib/auth/portal/link-contract";
import { fail, ok, type Result } from "@/lib/errors";
import { authorize, type PermissionContext } from "@/lib/permissions/map";
import { renderMessage, templateValues, type RenderValues } from "@/lib/messaging/queue/values";
import { renewalOffer } from "./offer";
import { readRenewalOfferInputs, readRoundingRule } from "./offer-read";

export const previewReminderSchema = z.strictObject({ renewalId: z.uuid() });

export type RenewalPreviewDeps = {
  tx: Tx;
  request?: AuditRequest;
  /** The center's own origin (scheme and host), for the placeholder link. */
  origin: string;
};

export type RenewalReminderPreview = { text: string };

const entity = (id?: string) => ({ entity: { type: "enrolment" as const, id } });
type Rows<T> = T[];

/** True when renewal reminders wait for staff approval (the preview's condition). Any signed-in staff may ask. */
export async function renewalReminderNeedsApproval(tx: Tx): Promise<boolean> {
  const rows = (await tx.execute(sql`select sending_mode, enabled from app_message_rules('renewal_reminder')`)) as unknown as Rows<{
    sending_mode: string;
    enabled: boolean;
  }>;
  return rows[0]?.enabled === true && rows[0]?.sending_mode === "staff_approval";
}

export async function previewRenewalReminder(deps: RenewalPreviewDeps, ctx: PermissionContext, raw: unknown): Promise<Result<RenewalReminderPreview>> {
  authorize(ctx, "write", "renewals", null, entity());
  const parsed = previewReminderSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const { tx } = deps;
  const [r] = (await tx.execute(
    sql`select id, branch_id, enrolment_id, student_id from renewal where tenant_id = ${ctx.tenantId}::uuid and id = ${parsed.data.renewalId.toLowerCase()}::uuid`,
  )) as unknown as { id: string; branch_id: string; enrolment_id: string; student_id: string }[];
  if (!r) return fail("not_found");
  authorize(ctx, "write", "renewals", r.branch_id, entity(r.enrolment_id));
  if (!(await renewalReminderNeedsApproval(tx))) return fail("renewals.preview_not_needed");

  const inputs = await readRenewalOfferInputs(tx, r.enrolment_id);
  if (!inputs) return fail("not_found");
  const offer = renewalOffer(inputs, await readRoundingRule(tx));
  const [names] = (await tx.execute(
    sql`select t.name as center, t.time_zone as zone, s.full_name as student, s.message_recipient as recipient, c.name as course, b.name as branch
          from tenant t
          join student s on s.tenant_id = t.id and s.id = ${r.student_id}::uuid
          join course c on c.tenant_id = t.id and c.id = ${inputs.currentCourseId}::uuid
          join branch b on b.tenant_id = t.id and b.id = ${r.branch_id}::uuid
         where t.id = ${ctx.tenantId}::uuid`,
  )) as unknown as { center: string; zone: string; student: string; recipient: string; course: string; branch: string }[];
  const [template] = (await tx.execute(
    sql`select body from (
          select body, 0 as rank from message_template where message_type = 'renewal_reminder' and channel = 'zalo' and active
          union all
          select body, 1 from message_template_default where message_type = 'renewal_reminder' and channel = 'zalo' and active
        ) t order by rank limit 1`,
  )) as unknown as { body: string }[];

  let text: string | null = null;
  if (offer && names && template) {
    const values: RenderValues = {
      relatedOk: true,
      cancelled: false,
      centerName: names.center,
      studentName: names.student,
      className: null,
      branchName: names.branch,
      sessionStartsAt: null,
      previousStartsAt: null,
      dueDate: null,
      absenceFrom: null,
      absenceTo: null,
      courseName: names.course,
      amountDueVnd: offer.amountVnd,
      paymentDueDate: null,
      sessionsLeft: inputs.sessionsLeft,
      portalAccountId: null,
      classSessionId: null,
      changeKind: null,
      changeCount: null,
      roomName: null,
      previousClassName: null,
      nextCourseName: offer.offerCourseName,
      courseEndsOn: inputs.endsOn,
      offerFrom: offer.offerFrom,
      offerTo: offer.offerTo,
      offerOpensLater: offer.opensLater,
    };
    const rendered = renderMessage(
      template.body,
      templateValues(values, { recipientKind: names.recipient === "student" ? "student" : "guardian", timeZone: names.zone, params: {}, link: portalLinkUrl(deps.origin, PORTAL_LINK_PLACEHOLDER_TOKEN) }),
    );
    if (rendered.ok) text = rendered.text;
  }
  if (text === null) return fail("renewals.preview_failed");

  await writeAudit(tx, {
    action: "renewal.reminder_previewed",
    entityType: "renewal",
    entityId: r.id,
    branchId: r.branch_id,
    metadata: { enrolmentId: r.enrolment_id, offerCourseId: offer?.offerCourseId ?? null, approvalMode: true },
    request: deps.request,
  });
  return ok({ text });
}
