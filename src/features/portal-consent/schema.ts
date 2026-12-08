// Portal consent (issue #45): input schema and pure helpers, shared by the service, the form and
// the unit tests.
import { z } from "zod";
import { CONSENT_DECISIONS, CONSENT_SCOPES, type ConsentScope } from "@/db/schema";

export type ConsentDecision = (typeof CONSENT_DECISIONS)[number];

/** A child the parent is asked about, with the latest decision per scope (null = none yet). */
export type ConsentChild = {
  studentId: string;
  fullName: string;
  decisions: Record<ConsentScope, ConsentDecision | null>;
};

/**
 * Version label stored with each portal consent row (consent_record.wording_version), so the
 * center knows which text the parent saw. Change it whenever docs/content/portal-consent.md
 * changes.
 */
export const PORTAL_CONSENT_WORDING_VERSION = "placeholder-2026-12-07";

/** AC1, AC6: the screen is shown while any child lacks a granted portal consent. */
export function consentPending(children: ConsentChild[]): boolean {
  return children.some((c) => c.decisions.portal !== "granted");
}

/** The children to ask about: those without a granted portal consent. */
export function childrenToAsk(children: ConsentChild[]): ConsentChild[] {
  return children.filter((c) => c.decisions.portal !== "granted");
}

const decision = z.enum(CONSENT_DECISIONS, "validation.required");

/** One answer per child: a separate choice for each scope (AC2), none pre-selected. */
export const portalConsentSchema = z.strictObject({
  answers: z
    .array(
      z.strictObject({
        studentId: z.uuid(),
        messages: decision,
        portal: decision,
        data_use: decision,
      }),
    )
    .min(1)
    .max(20),
});
export type PortalConsentInput = z.input<typeof portalConsentSchema>;

/** The (student, scope, decision) rows of a parsed submission, in a fixed scope order. */
export function consentRows(input: z.output<typeof portalConsentSchema>) {
  return input.answers.flatMap((a) => CONSENT_SCOPES.map((scope) => ({ studentId: a.studentId, scope, decision: a[scope] })));
}
