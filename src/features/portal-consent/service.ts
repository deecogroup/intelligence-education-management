// Portal consent (issue #45): a parent confirms consent for their children at first sign-in.
// Runs as the anonymous actor of the center with the signed-in portal account id, through the
// definer functions of migration 0020 (architecture.md "Migrated: portal consent"); the app role
// never reads or writes consent_record directly here.
import "server-only";
import { sql } from "drizzle-orm";
import type { Tx } from "@/db";
import { anonymousContext } from "@/db";
import type { ConsentScope } from "@/db/schema";
import { audit, type AuditRequest } from "@/lib/audit";
import { fail, ok, type Result } from "@/lib/errors";
import {
  childrenToAsk,
  consentRows,
  PORTAL_CONSENT_WORDING_VERSION,
  portalConsentSchema,
  type ConsentChild,
  type ConsentDecision,
} from "./schema";

type StatusRow = {
  student_id: string;
  full_name: string;
  messages_decision: ConsentDecision | null;
  portal_decision: ConsentDecision | null;
  data_use_decision: ConsentDecision | null;
};

/** The account's children with their latest decision per scope; empty for a student account. */
export async function portalConsentStatus(tx: Tx, portalAccountId: string): Promise<ConsentChild[]> {
  const rows = (await tx.execute(
    sql`select * from app_portal_consent_status(${portalAccountId}::uuid)`,
  )) as unknown as StatusRow[];
  return rows.map((r) => ({
    studentId: r.student_id,
    fullName: r.full_name,
    decisions: { messages: r.messages_decision, portal: r.portal_decision, data_use: r.data_use_decision },
  }));
}

const sqlStateOf = (e: unknown): string | undefined => {
  const err = e as { code?: string; cause?: { code?: string } };
  return err.cause?.code ?? err.code;
};

type Written = { student_id: string; scope: ConsentScope; decision: ConsentDecision; guardian_id: string };

/**
 * AC3–AC5, AC7: records the parent's answers, one consent_record per child and scope (source
 * portal), and one `consent.recorded` audit entry per row, in the caller's transaction. Every
 * child still waiting for portal consent must be answered; a child not linked to the account
 * is not_found (404). Returns how many children the account can still see afterwards: none
 * left means the parent declined the portal for every child, and the caller signs them out.
 */
export async function recordPortalConsent(
  tx: Tx,
  session: { tenantId: string; portalAccountId: string },
  raw: unknown,
  request?: AuditRequest,
): Promise<Result<{ remaining: number }>> {
  const parsed = portalConsentSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const asked = childrenToAsk(await portalConsentStatus(tx, session.portalAccountId));
  const askedIds = new Set(asked.map((c) => c.studentId));
  const answered = parsed.data.answers.map((a) => a.studentId);
  if (answered.some((id) => !askedIds.has(id))) return fail("not_found");
  if (new Set(answered).size !== answered.length || answered.length !== askedIds.size) return fail("validation.invalid");

  const rows = consentRows(parsed.data);
  let written: Written[];
  try {
    // In a savepoint, so a refusal (P0002, 22023) becomes a result and not an aborted transaction.
    const list = <T,>(values: T[]) => sql.join(values.map((v) => sql`${v}`), sql`, `);
    written = await tx.transaction(
      async (sp) =>
        (await sp.execute(sql`select student_id, scope, decision, guardian_id from app_portal_record_consent(
          ${session.portalAccountId}::uuid,
          array[${list(rows.map((r) => r.studentId))}]::uuid[],
          array[${list(rows.map((r) => r.scope))}]::text[],
          array[${list(rows.map((r) => r.decision))}]::text[],
          ${PORTAL_CONSENT_WORDING_VERSION}
        )`)) as unknown as Written[],
    );
  } catch (e) {
    const state = sqlStateOf(e);
    if (state === "P0002") return fail("not_found");
    if (state === "22023") return fail("validation.invalid");
    throw e;
  }

  const ctx = anonymousContext(session.tenantId);
  for (const w of written) {
    await audit(ctx, "consent.recorded", "student", w.student_id, { scope: w.scope, decision: w.decision, source: "portal", guardianId: w.guardian_id }, {
      tx,
      request,
      actor: { type: "anonymous" },
    });
  }
  const [{ ids }] = (await tx.execute(
    sql`select coalesce(array_length(public.app_portal_account_student_ids(${session.portalAccountId}::uuid), 1), 0) as ids`,
  )) as unknown as [{ ids: number }];
  return ok({ remaining: Number(ids) });
}
