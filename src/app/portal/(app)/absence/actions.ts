"use server";

// Portal absence form (issue #97): the preview and the report. requirePortal() first (0007);
// the center and the account come from the session, never from the input. Both run in the
// portal request's anonymous transaction (ADR 0010); the service checks the child against the
// account's children (another family's child: not_found).
import { getTranslations } from "next-intl/server";
import { headers } from "next/headers";
import { anonymousContext, withTenant } from "@/db";
import type { ReasonChoice } from "@/features/portal-absence/schema";
import {
  previewPortalAbsence,
  submitPortalAbsence,
  type PortalAbsencePreview,
  type PortalAbsenceSubmitted,
} from "@/features/portal-absence/service";
import { portalConsentPending } from "@/features/portal-consent/guard";
import { portalTimetableEnabled } from "@/features/portal-timetable/flag";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requirePortal } from "@/lib/auth/portal";
import { fail, type Result } from "@/lib/errors";

export async function previewPortalAbsenceAction(input: unknown): Promise<Result<PortalAbsencePreview>> {
  const session = await requirePortal();
  // Child data only while the consent step is on (portal-timetable/flag.ts).
  if (!portalTimetableEnabled()) return fail("not_found");
  // The page redirects to the consent screen; a direct post is refused the same way (as a Result).
  if (await portalConsentPending(session)) return fail("portal.consent_pending");
  return withTenant(anonymousContext(session.tenantId), (tx) => previewPortalAbsence(tx, session, input));
}

export async function submitPortalAbsenceAction(input: unknown): Promise<Result<PortalAbsenceSubmitted>> {
  const session = await requirePortal();
  if (!portalTimetableEnabled()) return fail("not_found");
  // The page redirects to the consent screen; a direct post is refused the same way (as a Result).
  if (await portalConsentPending(session)) return fail("portal.consent_pending");
  const request = auditRequestFromHeaders(await headers());
  const t = await getTranslations("portalAbsence");
  const reasonText = {
    label: (choice: ReasonChoice) => t(`reasons.${choice}`),
    withNote: (reason: string, note: string) => t("reasonWithNote", { reason, note }),
  };
  return withTenant(anonymousContext(session.tenantId), (tx) => submitPortalAbsence(tx, session, input, { reasonText, request }));
}
