// Consent withdrawal (issue #175, ADR 0010 §5): the portal settings page reads and changes the
// `messages` and `portal` consent through the definers of migration 0154, as the anonymous actor of
// the center with the signed-in account id. The app role never touches consent_record here.
import "server-only";
import { sql } from "drizzle-orm";
import type { Tx } from "@/db";
import { anonymousContext } from "@/db";
import { audit, type AuditRequest } from "@/lib/audit";
import { fail, ok, type Result } from "@/lib/errors";
import { PORTAL_CONSENT_WORDING_VERSION } from "@/features/portal-consent/schema";
import { changeConsentSchema, type ConsentSettingsChild } from "./schema";

type SettingsRow = {
  student_id: string;
  full_name: string;
  is_self: boolean;
  is_adult: boolean;
  can_change: boolean;
  visible: boolean;
  messages_decision: "granted" | "withdrawn" | null;
  messages_decided_at: Date | string | null;
  portal_decision: "granted" | "withdrawn" | null;
  portal_decided_at: Date | string | null;
  data_use_decision: "granted" | "withdrawn" | null;
  data_use_decided_at: Date | string | null;
};

const iso = (v: Date | string | null): string | null => (v === null ? null : new Date(v).toISOString());

/** The children (or the student themselves) the account sees, with the latest decision per scope. */
export async function getConsentSettings(
  tx: Tx,
  session: { tenantId: string; portalAccountId: string },
): Promise<ConsentSettingsChild[]> {
  const rows = (await tx.execute(
    sql`select * from app_portal_consent_settings(${session.portalAccountId}::uuid)`,
  )) as unknown as SettingsRow[];
  return rows.map((r) => ({
    studentId: r.student_id,
    fullName: r.full_name,
    isSelf: r.is_self,
    isAdult: r.is_adult,
    canChange: r.can_change,
    visible: r.visible,
    scopes: {
      messages: { decision: r.messages_decision, decidedAt: iso(r.messages_decided_at) },
      portal: { decision: r.portal_decision, decidedAt: iso(r.portal_decided_at) },
      data_use: { decision: r.data_use_decision, decidedAt: iso(r.data_use_decided_at) },
    },
  }));
}

type ChangedRow = {
  consent_record_id: string | null;
  student_id: string;
  scope: "messages" | "portal";
  decision: "granted" | "withdrawn";
  guardian_id: string | null;
  changed: boolean;
  remaining: number;
};

const dbError = (e: unknown) => {
  const err = (e as { cause?: { code?: string; constraint_name?: string }; code?: string; constraint_name?: string }) ?? {};
  const c = err.cause ?? err;
  return { state: c.code, constraint: c.constraint_name };
};

/**
 * Withdraws or grants again one scope for one child. Not changed (the latest decision already
 * equals the new one): nothing is written and no audit entry. Changed: one audit entry in the
 * caller's transaction, never anything from the input but the validated fields.
 * `remaining` is how many children the account still sees; 0 means the caller signs the visitor out.
 */
export async function changeConsent(
  tx: Tx,
  session: { tenantId: string; portalAccountId: string; kind: "guardian" | "student" },
  raw: unknown,
  request?: AuditRequest,
): Promise<Result<{ changed: boolean; remaining: number }>> {
  const parsed = changeConsentSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const input = parsed.data;
  const withdrawing = input.decision === "withdrawn";
  const wording = withdrawing ? null : PORTAL_CONSENT_WORDING_VERSION;

  let row: ChangedRow | undefined;
  try {
    // In a savepoint, so a refusal becomes a result and not an aborted transaction.
    row = await tx.transaction(async (sp) => {
      const rows = (await sp.execute(sql`select * from app_portal_change_consent(
        ${session.portalAccountId}::uuid,
        ${input.studentId}::uuid,
        ${input.scope},
        ${input.decision},
        ${input.confirm === true},
        ${wording}
      )`)) as unknown as ChangedRow[];
      return rows[0];
    });
  } catch (e) {
    const { state, constraint } = dbError(e);
    if (state === "P0002") return fail("not_found");
    if (state === "22023") return fail(constraint === "consent_confirmation_required" ? "consent.confirmation_required" : "validation.invalid");
    throw e;
  }
  if (!row) return fail("not_found");
  const remaining = Number(row.remaining);
  if (!row.changed) return ok({ changed: false, remaining });

  const ctx = anonymousContext(session.tenantId);
  const options = { tx, request, actor: { type: "anonymous" as const } };
  if (withdrawing) {
    await audit(
      ctx,
      "consent.withdrawn",
      "student",
      row.student_id,
      {
        scope: input.scope,
        source: "portal",
        guardianId: row.guardian_id,
        selfDecided: session.kind === "student",
        explained: false,
        ...(input.scope === "portal" ? { accessRemains: remaining > 0 } : {}),
      },
      options,
    );
  } else {
    await audit(
      ctx,
      "consent.recorded",
      "student",
      row.student_id,
      { scope: input.scope, decision: "granted", source: "portal", guardianId: row.guardian_id },
      options,
    );
  }
  return ok({ changed: true, remaining });
}
