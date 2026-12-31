"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { endAdminSession } from "@/features/support-access/admin/session";
import { createRequest, endVisit, findCenter, isSupportId, openVisit, withdrawRequest } from "@/features/support-access/admin/visits";
import { clearAdminCookie } from "@/lib/auth/admin/cookie";
import { requireAdmin } from "@/lib/auth/admin/require";
import { isSameOriginRequest } from "@/lib/auth/origin";
import { clientIpFromHeaders } from "@/lib/request/client-ip";
import { ADMIN_PATH, ADMIN_SIGN_IN_PATH } from "@/lib/tenancy/routes";

const text = (form: unknown, name: string): string => {
  const value = form instanceof FormData ? form.get(name) : null;
  return typeof value === "string" ? value : "";
};

/** Ends the session and, with it, a running visit (ADR 0027 §5). */
export async function adminSignOut(): Promise<void> {
  const session = await requireAdmin();
  if (!isSameOriginRequest(await headers())) return;
  await endAdminSession(session);
  await clearAdminCookie();
  redirect(ADMIN_SIGN_IN_PATH);
}

export type FindCenterState = { typed: string; found: { name: string; subdomain: string } | null } | undefined;

/** By exact address only; a center that is not active is answered like an unknown one (§5). */
export async function findSupportCenter(_previous: FindCenterState, form: FormData): Promise<FindCenterState> {
  const session = await requireAdmin();
  const typed = text(form, "subdomain").slice(0, 100);
  if (!isSameOriginRequest(await headers())) return { typed, found: null };
  const center = await findCenter(session, typed);
  return { typed, found: center?.status === "active" ? { name: center.name, subdomain: center.subdomain } : null };
}

export type RequestState =
  | { error: "invalid" | "invalid_reason" | "already_open" | "too_many_requests" | "center_not_active"; reason: string; reasonCode: string; minutes: string }
  | undefined;

export async function requestSupportAccess(_previous: RequestState, form: FormData): Promise<RequestState> {
  const session = await requireAdmin();
  const input = {
    tenantId: text(form, "tenantId"),
    reasonCode: text(form, "reasonCode"),
    reason: text(form, "reason").slice(0, 2000),
    minutes: text(form, "minutes"),
  };
  const kept = { reason: input.reason, reasonCode: input.reasonCode, minutes: input.minutes };
  if (!isSameOriginRequest(await headers())) return { error: "invalid", ...kept };
  const outcome = await createRequest(session, input);
  if (outcome === "no_session") redirect(ADMIN_SIGN_IN_PATH);
  if (outcome !== "ok") return { error: outcome, ...kept };
  redirect(ADMIN_PATH);
}

export async function withdrawSupportRequest(form: FormData): Promise<void> {
  const session = await requireAdmin();
  if (!isSameOriginRequest(await headers())) return;
  const outcome = await withdrawRequest(session, text(form, "id"));
  if (outcome === "no_session") redirect(ADMIN_SIGN_IN_PATH);
  // Also when refused: the list then shows the state that refused it.
  revalidatePath(ADMIN_PATH);
}

export type OpenVisitState = { error: "refused" | "too_many_attempts" | "center_not_active" | "other_visit_open" } | undefined;

export async function openSupportVisit(_previous: OpenVisitState, form: FormData): Promise<OpenVisitState> {
  const session = await requireAdmin();
  const requestHeaders = await headers();
  if (!isSameOriginRequest(requestHeaders)) return { error: "refused" };
  const id = text(form, "id");
  const outcome = await openVisit(session, { id, code: text(form, "code").slice(0, 20), ip: clientIpFromHeaders(requestHeaders) });
  switch (outcome) {
    case "ok":
      redirect(`${ADMIN_PATH}/visits/${id}`);
    case "no_session":
      redirect(ADMIN_SIGN_IN_PATH);
    case "not_found":
    case "not_possible":
      redirect(isSupportId(id) ? `${ADMIN_PATH}/requests/${id}` : ADMIN_PATH);
    default:
      return { error: outcome };
  }
}

export async function endSupportVisit(form: FormData): Promise<void> {
  const session = await requireAdmin();
  if (!isSameOriginRequest(await headers())) return;
  const id = text(form, "id");
  const outcome = await endVisit(session, id);
  if (outcome === "no_session") redirect(ADMIN_SIGN_IN_PATH);
  redirect(isSupportId(id) ? `${ADMIN_PATH}/requests/${id}` : ADMIN_PATH);
}
