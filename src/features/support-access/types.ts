// Platform support access (#185, ADR 0027 §11, migration 0194): what the builders code against. Types and constants only;
// nothing uses them yet. The admin side (src/features/support-access/admin/) reaches the database through src/db/support.ts
// alone, the center side (.../center/) through withTenant() as the owner.
import type { StaffRole, SupportDecision, SupportEndReason, SupportReasonCode, SupportViewCode, SupportVisitMinutes } from "@/db/schema";

/** app_support_access_state(): the times decide, so a lapsed request or a visit out of time is not a stored state. */
export const SUPPORT_ACCESS_STATES = [
  "requested",
  "approved",
  "declined",
  /** 24 hours passed, unanswered or approved but not opened. */
  "lapsed",
  "withdrawn",
  "approval_cancelled",
  "open",
  /** Ended before its time. */
  "ended",
  /** The time ran out. */
  "expired",
] as const;
export type SupportAccessState = (typeof SUPPORT_ACCESS_STATES)[number];

// ---- Database functions of the support login (iem_support). Rows as returned: snake_case. -----------------------------
// Every one refuses another login (42501) and any isolation level but READ COMMITTED (25000).

/** app_admin_setup_check(token_hash). The admin id is the authenticated data of the encrypted TOTP secret. */
export type SetupCheckRow =
  | { outcome: "ok"; admin_id: string; email: string; expires_at: Date }
  | { outcome: "invalid"; admin_id: null; email: null; expires_at: null };
/** app_admin_setup_complete(token_hash, password_hash, totp_secret_encrypted, step), after the first code was checked. */
export type SetupCompleteOutcome = "ok" | "invalid";
/**
 * app_admin_sign_in_begin(email, email_hmac, ip_key). `ok` with NULLs: unknown email or an account that cannot sign in;
 * check a dummy hash and a dummy code, then call finish with verified = false, as for a wrong password.
 */
export type SignInBeginRow = {
  attempt_id: string | null;
  outcome: "ok" | "too_many_attempts";
  admin_id: string | null;
  password_hash: string | null;
  totp_secret: string | null;
};
/** app_admin_sign_in_finish(attempt_id, verified, step, token_hash). `refused` is one answer for every cause. */
export type SignInFinishOutcome = "ok" | "refused";
/** app_admin_session_touch(): no row without a live session. */
export type AdminSessionRow = { admin_id: string; support_code: string; expires_at: Date };
/** app_admin_step_up_begin(ip_key) */
export type StepUpBeginRow = { attempt_id: string | null; outcome: "ok" | "too_many_attempts" | "no_session"; totp_secret: string | null };
/** app_support_center_find(subdomain): no row when there is no such center or no session. */
export type SupportCenterRow = { tenant_id: string; name: string; status: "active" | "suspended" | "closed" };
/** app_support_request_create(tenant_id, reason_code, reason_text, minutes) */
export type RequestCreateRow = {
  outcome: "ok" | "no_session" | "invalid" | "center_not_active" | "already_open" | "too_many_requests";
  id: string | null;
};
/** app_support_request_list(): the caller's own, newest first, at most 50. */
export type SupportRequestRow = {
  id: string;
  tenant_id: string;
  center_name: string;
  reason_code: SupportReasonCode;
  reason_text: string;
  minutes: SupportVisitMinutes;
  state: SupportAccessState;
  created_at: Date;
  request_expires_at: Date;
  decided_at: Date | null;
  opened_at: Date | null;
  expires_at: Date | null;
  ended_at: Date | null;
  end_reason: SupportEndReason | null;
};
/** app_support_request_withdraw(id), app_support_visit_end(id) */
export type SupportStepOutcome = "ok" | "no_session" | "not_found" | "not_possible";
/** app_support_visit_open(id, attempt_id, verified, step). `refused`: the code. `not_possible`: not approved, or no longer. */
export type VisitOpenRow = {
  outcome: "ok" | "no_session" | "not_found" | "refused" | "not_possible" | "center_not_active" | "other_visit_open";
  expires_at: Date | null;
};
/** app_support_view_open(id, view_code): commit before reading. The read must start within 30 seconds. */
export type ViewOpenRow = { outcome: "ok" | "no_session" | "not_found" | "refused"; view_id: string | null };

// The read functions take no argument: withTenant(platformContext) sets app.tenant_id, app.admin_session_hash,
// app.support_access_id and app.support_view_id, in a READ ONLY transaction. 42501: no open visit for this view.

/** app_support_read_overview(): one row. */
export type SupportOverviewRow = {
  center_name: string;
  subdomain: string;
  status: "active";
  time_zone: string;
  branches: { code: string; name: string; status: "active" | "closed" }[];
  classes: { status: string; count: number }[];
  staff: { role: StaffRole; status: "invited" | "active" | "disabled"; count: number }[];
  /** The last 12 months, this one included; `month` = YYYY-MM. */
  active_students: { branchCode: string; month: string; count: number }[];
};
/** app_support_read_delivery(): messages filed in the last 7 days. */
export type SupportDeliveryRow = {
  audience: "family" | "staff";
  message_type: string;
  status: string;
  error_code: string | null;
  message_count: number;
  /** The oldest message of the group that is still to be sent. */
  oldest_waiting_at: Date | null;
};
/** app_support_read_imports(): the last 30 days, newest first, at most 200; never payment imports. */
export type SupportImportRow = {
  kind: string;
  branch_code: string;
  status: string;
  created_at: Date;
  committed_at: Date | null;
  undone_at: Date | null;
  total_rows: number;
};
export type SupportViewRows = { overview: SupportOverviewRow; delivery: SupportDeliveryRow; imports: SupportImportRow };
export type SupportViewRow<V extends SupportViewCode> = SupportViewRows[V];

// ---- The center's owner (iem_app, withTenant). Anyone else: 42501. -----------------------------------------------------

/** app_support_access_decide(id, decision), app_support_access_cancel_approval(id), app_support_access_end(id) */
export type OwnerStepOutcome = "ok" | "not_found" | "not_possible";
/**
 * A row of `support_access` as the owner reads it: name the columns, `opened_session_id` is not granted. `state` comes from
 * app_support_access_state(decision, request_expires_at, opened_at, expires_at, ended_at, end_reason). The screens opened
 * are the `support.viewed` audit entries whose entity is the row.
 */
export type CenterSupportAccess = {
  id: string;
  supportCode: string;
  reasonCode: SupportReasonCode;
  reasonText: string;
  minutes: SupportVisitMinutes;
  state: SupportAccessState;
  createdAt: Date;
  requestExpiresAt: Date;
  decision: SupportDecision | null;
  decidedAt: Date | null;
  openedAt: Date | null;
  expiresAt: Date | null;
  endedAt: Date | null;
  endReason: SupportEndReason | null;
};
