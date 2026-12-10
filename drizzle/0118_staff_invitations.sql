CREATE TABLE "staff_invitation_token" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" uuid NOT NULL,
	"staff_message_id" uuid NOT NULL,
	"token_hash" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"used_at" timestamp with time zone,
	"ended_at" timestamp with time zone,
	"end_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "staff_invitation_token_token_hash_key" UNIQUE("token_hash"),
	CONSTRAINT "staff_invitation_token_token_hash_check" CHECK ("staff_invitation_token"."token_hash" ~ '^[0-9a-f]{64}$'),
	CONSTRAINT "staff_invitation_token_expires_check" CHECK ("staff_invitation_token"."expires_at" > "staff_invitation_token"."created_at" and "staff_invitation_token"."expires_at" <= "staff_invitation_token"."created_at" + interval '72 hours'),
	CONSTRAINT "staff_invitation_token_end_reason_check" CHECK ("staff_invitation_token"."end_reason" is null or "staff_invitation_token"."end_reason" in ('used', 'replaced', 'resent', 'revoked')),
	CONSTRAINT "staff_invitation_token_ended_check" CHECK (("staff_invitation_token"."ended_at" is null) = ("staff_invitation_token"."end_reason" is null) and ("staff_invitation_token"."used_at" is null) = ("staff_invitation_token"."end_reason" is distinct from 'used') and ("staff_invitation_token"."used_at" is null or "staff_invitation_token"."used_at" = "staff_invitation_token"."ended_at"))
);
--> statement-breakpoint
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "staff_invitation_token" ADD CONSTRAINT "staff_invitation_token_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_invitation_token" ADD CONSTRAINT "staff_invitation_token_user_fk" FOREIGN KEY ("tenant_id","user_id") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "staff_invitation_token" ADD CONSTRAINT "staff_invitation_token_staff_message_fk" FOREIGN KEY ("tenant_id","staff_message_id") REFERENCES "public"."staff_message"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "staff_invitation_token_one_live_per_user_key" ON "staff_invitation_token" USING btree ("tenant_id","user_id") WHERE "staff_invitation_token"."ended_at" is null;--> statement-breakpoint
CREATE INDEX "staff_invitation_token_tenant_user_idx" ON "staff_invitation_token" USING btree ("tenant_id","user_id");--> statement-breakpoint
CREATE INDEX "staff_invitation_token_tenant_message_idx" ON "staff_invitation_token" USING btree ("tenant_id","staff_message_id");--> statement-breakpoint
CREATE INDEX "staff_invitation_token_tenant_expires_idx" ON "staff_invitation_token" USING btree ("tenant_id","expires_at");--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated'));--> statement-breakpoint
-- ===== #77 hand-written part ===================================================================
-- Staff user administration and invitations (issue #77, ADR 0004 §10, ADR 0011 §9). Generated
-- above from src/db/schema.ts: the table staff_invitation_token and the audit actions user.*
-- (AUDIT_ACTIONS). Hand-written below:
--
--   1. staff_invitation_token: RLS, grants, the "only ends, once" guard (as password_reset_token).
--   2. app_user: who may write (owner only for the app role; the signed-out sign-in context may
--      only stamp last_login_at), the last-active-owner guard, and what a status or email change
--      does (sessions end at once, the live invitation link ends).
--   3. user_branch: owner, or HR / a branch manager for a teacher login at a branch they hold
--      (the teacher-profile sync of #36 / #106); no UPDATE.
--   4. staff_message: a new invitation ends the login's live link at once (resend), and only the
--      login's newest invitation may be delivered (app_staff_message_recipient).
--   5. Four SECURITY DEFINER functions (pinned search_path, EXECUTE for iem_app only), the only
--      way the app reaches the token table:
--        app_staff_invitation_mint     system     the staff email worker's link minter
--        app_staff_invitation_check    anonymous  the set-password page: is this link still good?
--        app_staff_invitation_redeem   anonymous  set the password, activate the login, end the link
--        app_staff_invitation_cleanup  anonymous  housekeeping: links ended or expired 30+ days ago
--
-- Defaults row 59 (open): only the owner creates and changes staff logins. The rule lives in one
-- place per layer: `users` in src/lib/permissions/map.ts (OWNER_ONLY) for the app, and the
-- app_user_* policies below for the database.
--
-- Numbering: 0118 at journal idx 93, after 0117_closure_replan (idx 92, #102). The audit action
-- list is 0117's plus the eight user.* actions.
--
-- Rollback: drizzle/down/0118_staff_invitations.sql (see its header).

-- ===== 1. staff_invitation_token: RLS, grants, guard ===========================================
-- Every write is a definer's or a definer trigger's (current_user = 'iem_owner'). The app role
-- holds SELECT on tenant_id only, for the anonymous actor (isolation suites), as password_reset_token.
ALTER TABLE staff_invitation_token ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE staff_invitation_token FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON staff_invitation_token
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());
--> statement-breakpoint
-- The anonymous actor (app role: tenant_id only), or any actor inside a definer (the resend and
-- deactivation triggers run as the owner's request, and must find the rows they end).
CREATE POLICY staff_invitation_token_select ON staff_invitation_token AS RESTRICTIVE FOR SELECT
  USING (coalesce(app_current_actor_type() = 'anonymous'
                  OR (current_user = 'iem_owner' AND app_current_actor_type() IS NOT NULL), false));
--> statement-breakpoint
-- Minted by the worker only (app_staff_invitation_mint).
CREATE POLICY staff_invitation_token_insert ON staff_invitation_token AS RESTRICTIVE FOR INSERT
  WITH CHECK (coalesce(current_user = 'iem_owner' AND app_current_actor_type() = 'system', false));
--> statement-breakpoint
-- Ended by a newer mint (system), a redeem (anonymous), a resend or a deactivation (the owner's
-- request, inside the definer triggers); staff_invitation_token_guard limits how.
CREATE POLICY staff_invitation_token_update ON staff_invitation_token AS RESTRICTIVE FOR UPDATE
  USING (coalesce(current_user = 'iem_owner' AND app_current_actor_type() IS NOT NULL, false))
  WITH CHECK (coalesce(current_user = 'iem_owner' AND app_current_actor_type() IS NOT NULL, false));
--> statement-breakpoint
-- The 30-day cleanup (app_staff_invitation_cleanup).
CREATE POLICY staff_invitation_token_delete ON staff_invitation_token AS RESTRICTIVE FOR DELETE
  USING (coalesce(current_user = 'iem_owner' AND app_current_actor_type() = 'anonymous', false));
--> statement-breakpoint
GRANT SELECT (tenant_id) ON staff_invitation_token TO iem_app;
--> statement-breakpoint
-- A link only ends: ended_at / end_reason (and used_at with `used`) go from NULL to set, once;
-- nothing else ever changes. Every role.
CREATE FUNCTION staff_invitation_token_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF OLD.ended_at IS NOT NULL
     OR NEW.ended_at IS NULL
     OR (to_jsonb(NEW) - 'ended_at' - 'end_reason' - 'used_at')
        IS DISTINCT FROM (to_jsonb(OLD) - 'ended_at' - 'end_reason' - 'used_at') THEN
    RAISE EXCEPTION 'an invitation link may only end, once'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION staff_invitation_token_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER staff_invitation_token_guard BEFORE UPDATE ON staff_invitation_token
  FOR EACH ROW EXECUTE FUNCTION staff_invitation_token_guard();
--> statement-breakpoint

-- ===== 2. app_user: owner-only writes, last active owner, status and email effects ==============
-- Until now app_user had tenant isolation only: any staff role of the center could write it.
-- Restrictive policies TO iem_app (the app role; the owner role runs migrations, the seed,
-- provisioning and the reviewed definers, and keeps tenant isolation only):
--   INSERT, DELETE: the owner (a signed-in `user` actor with role owner). The app never deletes a
--     login (deactivation keeps its history, #77 AC4); DELETE is kept for the owner so a mistaken
--     invitation can be withdrawn later without a migration.
--   UPDATE: the owner, or the anonymous actor (sign-in stamps last_login_at; app_user_guard
--     allows it nothing else).
CREATE POLICY app_user_owner_insert ON app_user AS RESTRICTIVE FOR INSERT TO iem_app
  WITH CHECK (coalesce(app_current_actor_type() = 'user' AND app_current_role() = 'owner', false));
--> statement-breakpoint
CREATE POLICY app_user_owner_update ON app_user AS RESTRICTIVE FOR UPDATE TO iem_app
  USING (coalesce((app_current_actor_type() = 'user' AND app_current_role() = 'owner')
                  OR app_current_actor_type() = 'anonymous', false))
  WITH CHECK (coalesce((app_current_actor_type() = 'user' AND app_current_role() = 'owner')
                       OR app_current_actor_type() = 'anonymous', false));
--> statement-breakpoint
CREATE POLICY app_user_owner_delete ON app_user AS RESTRICTIVE FOR DELETE TO iem_app
  USING (coalesce(app_current_actor_type() = 'user' AND app_current_role() = 'owner', false));
--> statement-breakpoint
-- Every role: id, tenant_id and created_at never change. The app role outside the owner (i.e.
-- the anonymous sign-in context) changes last_login_at only (updated_at follows by trigger).
CREATE FUNCTION app_user_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'a login keeps its id, center and creation time'
      USING ERRCODE = 'check_violation';
  END IF;
  IF current_user <> 'iem_owner'
     AND NOT coalesce(public.app_current_actor_type() = 'user' AND public.app_current_role() = 'owner', false)
     AND (to_jsonb(NEW) - 'last_login_at' - 'updated_at') IS DISTINCT FROM (to_jsonb(OLD) - 'last_login_at' - 'updated_at') THEN
    RAISE EXCEPTION 'only the owner changes a login'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_user_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER app_user_guard BEFORE UPDATE ON app_user
  FOR EACH ROW EXECUTE FUNCTION app_user_guard();
--> statement-breakpoint
-- #77 AC5: a center always keeps at least one active owner. Any change that takes the last
-- active owner out (role changed, status no longer active, row deleted) is refused with
-- check_violation and constraint name `app_user_last_active_owner`, for every role. A
-- transaction-level advisory lock per center serialises such changes, so two owners demoting
-- each other at the same time cannot both pass. A center being deleted (its tenant row already
-- gone, the cascade removing its logins) is not checked. A center that never had an active owner
-- (provisioning, all logins still invited) is not blocked either: only a row that WAS an active
-- owner is checked.
CREATE FUNCTION app_user_last_owner_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF OLD.role = 'owner' AND OLD.status = 'active'
     AND (TG_OP = 'DELETE' OR NEW.role IS DISTINCT FROM 'owner' OR NEW.status IS DISTINCT FROM 'active')
     AND EXISTS (SELECT 1 FROM public.tenant t WHERE t.id = OLD.tenant_id) THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(('x' || pg_catalog.substr(pg_catalog.encode(pg_catalog.sha256(
              pg_catalog.convert_to('iem:last_owner:' || OLD.tenant_id::text, 'UTF8')), 'hex'), 1, 16))::bit(64)::bigint);
    IF NOT EXISTS (SELECT 1 FROM public.app_user u
                    WHERE u.tenant_id = OLD.tenant_id AND u.id <> OLD.id
                      AND u.role = 'owner' AND u.status = 'active') THEN
      RAISE EXCEPTION 'a center keeps at least one active owner'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'app_user_last_active_owner';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_user_last_owner_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER app_user_last_owner_guard BEFORE UPDATE OF role, status OR DELETE ON app_user
  FOR EACH ROW EXECUTE FUNCTION app_user_last_owner_guard();
--> statement-breakpoint
-- #77 AC4 and the invitation lifecycle, in the database so no caller can forget them:
--   * status leaves `active` (deactivated, or back to invited): every session of the login is
--     deleted at once (role and branch changes need nothing: every request re-reads them,
--     validateSessionToken);
--   * status becomes `disabled`, or the email changes: the live invitation link ends as `revoked`
--     (it went to an address that is no longer the login's, or the login may no longer join).
-- A definer (owned by iem_owner) because the app role cannot write staff_invitation_token. The
-- session delete is still bound by session's policies: it reaches the login's sessions for the
-- owner and the anonymous actor (the only actors that may update app_user through the app role).
CREATE FUNCTION app_user_status_effects() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.status IS DISTINCT FROM 'active' AND OLD.status IS DISTINCT FROM NEW.status THEN
    DELETE FROM public.session s WHERE s.tenant_id = NEW.tenant_id AND s.user_id = NEW.id;
  END IF;
  IF (NEW.status = 'disabled' AND OLD.status IS DISTINCT FROM 'disabled')
     OR NEW.email IS DISTINCT FROM OLD.email THEN
    UPDATE public.staff_invitation_token t
       SET ended_at = now(), end_reason = 'revoked'
     WHERE t.tenant_id = NEW.tenant_id AND t.user_id = NEW.id AND t.ended_at IS NULL;
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_user_status_effects() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER app_user_status_effects AFTER UPDATE OF status, email ON app_user
  FOR EACH ROW EXECUTE FUNCTION app_user_status_effects();
--> statement-breakpoint

-- ===== 3. user_branch: owner, or the teacher-profile sync ======================================
-- Until now user_branch had tenant isolation only. A row gives a login access to a branch, so
-- for the app role an INSERT or DELETE needs: the owner, or HR / a branch manager for a login
-- with role `teacher` at a branch they hold themselves (the teacher service keeps a linked
-- teacher login's branches in step with the profile, #36, #106, defaults row 85). Rows are never
-- updated (insert and delete only), so the UPDATE grant goes.
CREATE FUNCTION app_user_branch_write_allowed(p_user_id uuid, p_branch_id uuid)
  RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
  SELECT coalesce(public.app_current_actor_type() = 'user'
           AND (public.app_current_role() = 'owner'
                OR (public.app_current_role() IN ('hr', 'branch_manager')
                    AND public.app_branch_allowed(p_branch_id)
                    AND EXISTS (SELECT 1 FROM public.app_user u
                                 WHERE u.tenant_id = public.app_current_tenant_id()
                                   AND u.id = p_user_id AND u.role = 'teacher'))), false)
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_user_branch_write_allowed(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_user_branch_write_allowed(uuid, uuid) TO iem_app;
--> statement-breakpoint
CREATE POLICY user_branch_write_insert ON user_branch AS RESTRICTIVE FOR INSERT TO iem_app
  WITH CHECK (app_user_branch_write_allowed(user_id, branch_id));
--> statement-breakpoint
CREATE POLICY user_branch_write_delete ON user_branch AS RESTRICTIVE FOR DELETE TO iem_app
  USING (app_user_branch_write_allowed(user_id, branch_id));
--> statement-breakpoint
REVOKE UPDATE ON user_branch FROM iem_app;
--> statement-breakpoint

-- ===== 4. staff_message: resend ends the previous link; only the newest invitation goes out =====
-- When an invitation is filed for a login (the owner's resend or re-invite), the login's live
-- link ends at once as `resent`, before the new email is even sent (#77: "resend ends the
-- previous link"). A definer: the owner's request cannot write staff_invitation_token.
CREATE FUNCTION staff_message_invitation_resent() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
BEGIN
  IF NEW.message_type = 'staff_invitation' THEN
    UPDATE public.staff_invitation_token t
       SET ended_at = now(), end_reason = 'resent'
     WHERE t.tenant_id = NEW.tenant_id AND t.user_id = NEW.user_id AND t.ended_at IS NULL;
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION staff_message_invitation_resent() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER staff_message_invitation_resent AFTER INSERT ON staff_message
  FOR EACH ROW EXECUTE FUNCTION staff_message_invitation_resent();
--> statement-breakpoint
-- 0112's recipient check, with one more rule for invitations: the message must be the login's
-- newest staff_invitation. An older invitation still queued (or retrying) when the owner resends
-- would otherwise be minted later and end the newer link; now the worker fails it as
-- `recipient_not_allowed` and only the newest email carries a working link. Everything else as 0112.
CREATE OR REPLACE FUNCTION app_staff_message_recipient(p_staff_message_id uuid)
  RETURNS TABLE (message_type text, email text, user_status text, recipient_allowed boolean, center_name text)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'staff message recipients are read by the message worker (system actor) only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    SELECT m.message_type,
           u.email,
           u.status,
           (m.message_type = 'staff_invitation' AND u.status = 'invited'
              AND NOT EXISTS (SELECT 1 FROM public.staff_message n
                               WHERE n.tenant_id = m.tenant_id AND n.user_id = m.user_id
                                 AND n.message_type = 'staff_invitation' AND n.created_at > m.created_at))
             OR (m.message_type = 'password_reset' AND u.status = 'active'),
           t.name
      FROM public.staff_message m
      JOIN public.app_user u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
      JOIN public.tenant t ON t.id = m.tenant_id
     WHERE m.tenant_id = v_tenant
       AND m.id = p_staff_message_id
       AND m.status NOT IN ('sent', 'failed', 'cancelled');
END
$$;
--> statement-breakpoint

-- ===== 5a. app_staff_invitation_mint(): the worker mints the link (#77 AC1, ADR 0011 §9) ========
-- The `staff_invitation` link minter calls it inside the delivery transaction (system actor, the
-- staff message row locked by the worker, still `queued`), with sha256(token) as hex; the token
-- never reaches the database. The message must be a `staff_invitation` of this center, still
-- `queued`, the login's newest invitation, to a login that is still `invited`; otherwise P0002
-- (the worker records an unexpected error; recipient_allowed normally fails such a message first).
-- One live link per login: an earlier live link ends as `replaced` (a retry of the same message).
-- The link expires STAFF_INVITATION_TTL_HOURS (72) after now; returns that expiry.
-- 42501 outside the system actor of a tenant; 22023 for a malformed hash.
CREATE FUNCTION app_staff_invitation_mint(p_staff_message_id uuid, p_token_hash text)
  RETURNS timestamptz
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_user uuid;
  v_expires timestamptz := now() + interval '72 hours';
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'invitation links are minted by the staff email worker (system actor) only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'a link needs the sha256 hex of its token'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT m.user_id INTO v_user
    FROM public.staff_message m
    JOIN public.app_user u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
   WHERE m.tenant_id = v_tenant AND m.id = p_staff_message_id
     AND m.message_type = 'staff_invitation' AND m.status = 'queued' AND u.status = 'invited'
     AND NOT EXISTS (SELECT 1 FROM public.staff_message n
                      WHERE n.tenant_id = m.tenant_id AND n.user_id = m.user_id
                        AND n.message_type = 'staff_invitation' AND n.created_at > m.created_at);
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'no queued newest invitation to an invited login with this id'
      USING ERRCODE = 'no_data_found';
  END IF;
  UPDATE public.staff_invitation_token t
     SET ended_at = now(), end_reason = 'replaced'
   WHERE t.tenant_id = v_tenant AND t.user_id = v_user AND t.ended_at IS NULL;
  INSERT INTO public.staff_invitation_token (tenant_id, user_id, staff_message_id, token_hash, expires_at)
  VALUES (v_tenant, v_user, p_staff_message_id, p_token_hash, v_expires);
  RETURN v_expires;
END
$$;
--> statement-breakpoint

-- ===== 5b. app_staff_invitation_check(): may this link still set a password? ==================
-- The set-password page calls it before showing the form (anonymous context of the center from
-- the host, sha256(token) as hex). Writes nothing and returns no personal data. 'valid';
-- 'invalid' (unknown or malformed hash, another center's link, or the login is deactivated, or
-- no longer invited while the link was not used); 'used' (this link set the password); 'expired'
-- (past its 72 hours, or ended by a newer link, a resend, a deactivation or an email change).
-- 42501 outside the anonymous actor of a tenant.
CREATE FUNCTION app_staff_invitation_check(p_token_hash text)
  RETURNS text
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  l record;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'anonymous' OR v_tenant IS NULL THEN
    RAISE EXCEPTION 'invitation links are checked by the anonymous actor of a tenant only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN 'invalid';
  END IF;
  SELECT t.end_reason, t.expires_at, u.status INTO l
    FROM public.staff_invitation_token t
    JOIN public.app_user u ON u.tenant_id = t.tenant_id AND u.id = t.user_id
   WHERE t.tenant_id = v_tenant AND t.token_hash = p_token_hash;
  IF NOT FOUND OR l.status = 'disabled' THEN
    RETURN 'invalid';
  END IF;
  IF l.end_reason = 'used' THEN
    RETURN 'used';
  END IF;
  IF l.status IS DISTINCT FROM 'invited' THEN
    RETURN 'invalid';
  END IF;
  RETURN CASE WHEN l.end_reason IS NOT NULL OR l.expires_at <= now() THEN 'expired' ELSE 'valid' END;
END
$$;
--> statement-breakpoint

-- ===== 5c. app_staff_invitation_redeem(): set the password, activate the login (#77 AC1) ========
-- Called by the set-password form's action in the anonymous context of the center from the host,
-- with sha256(token) as hex and the password's argon2id PHC string (hashPassword(); the password
-- never reaches the database). The link row is locked, then the login's row; unless the link is
-- good the answer is the check's ('invalid', 'used', 'expired') with nothing written. Otherwise,
-- in the caller's transaction:
--   * the link ends as `used` (used_at = ended_at = now()): single use;
--   * user_credential gets the hash, password_changed_at = now() (a re-invited login that had a
--     password gets the new one);
--   * the login becomes `active`;
--   * every session of the login is deleted (none can exist for an invited login; kept so the
--     rule does not depend on it);
-- and 'accepted' is returned with the login and the number of sessions ended. The caller writes
-- user.invitation_accepted in the same transaction (actor = the user) and then signs the user in
-- or sends them to the sign-in page (the builder's choice; ADR 0004 §10).
-- 42501 outside the anonymous actor of a tenant; 22023 when the hash is not an argon2id PHC string.
CREATE FUNCTION app_staff_invitation_redeem(p_token_hash text, p_password_hash text)
  RETURNS TABLE (outcome text, user_id uuid, sessions_ended integer)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  l record;
  v_status text;
  v_sessions integer;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'anonymous' OR v_tenant IS NULL THEN
    RAISE EXCEPTION 'invitation links are redeemed by the anonymous actor of a tenant only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  IF p_password_hash IS NULL OR char_length(p_password_hash) > 512
     OR p_password_hash !~ '^\$argon2id\$v=19\$m=[0-9]+,t=[0-9]+,p=[0-9]+\$[A-Za-z0-9+/]+\$[A-Za-z0-9+/]+$' THEN
    RAISE EXCEPTION 'a password is stored as an argon2id PHC string'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF p_token_hash IS NULL OR p_token_hash !~ '^[0-9a-f]{64}$' THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, 0;
    RETURN;
  END IF;
  SELECT t.id, t.user_id, t.end_reason, t.expires_at INTO l
    FROM public.staff_invitation_token t
   WHERE t.tenant_id = v_tenant AND t.token_hash = p_token_hash
     FOR UPDATE;
  IF NOT FOUND THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, 0;
    RETURN;
  END IF;
  -- Locked, so a deactivation or a second redeem in parallel waits for this one.
  SELECT u.status INTO v_status FROM public.app_user u
   WHERE u.tenant_id = v_tenant AND u.id = l.user_id
     FOR UPDATE;
  IF v_status IS NULL OR v_status = 'disabled' THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, 0;
    RETURN;
  END IF;
  IF l.end_reason = 'used' THEN
    RETURN QUERY SELECT 'used'::text, NULL::uuid, 0;
    RETURN;
  END IF;
  IF v_status IS DISTINCT FROM 'invited' THEN
    RETURN QUERY SELECT 'invalid'::text, NULL::uuid, 0;
    RETURN;
  END IF;
  IF l.end_reason IS NOT NULL OR l.expires_at <= now() THEN
    RETURN QUERY SELECT 'expired'::text, NULL::uuid, 0;
    RETURN;
  END IF;

  UPDATE public.staff_invitation_token t
     SET used_at = now(), ended_at = now(), end_reason = 'used'
   WHERE t.tenant_id = v_tenant AND t.id = l.id;
  INSERT INTO public.user_credential AS c (tenant_id, user_id, password_hash, password_changed_at)
  VALUES (v_tenant, l.user_id, p_password_hash, now())
  ON CONFLICT (tenant_id, user_id)
    DO UPDATE SET password_hash = EXCLUDED.password_hash, password_changed_at = EXCLUDED.password_changed_at;
  UPDATE public.app_user u SET status = 'active', version = u.version + 1
   WHERE u.tenant_id = v_tenant AND u.id = l.user_id;
  DELETE FROM public.session s WHERE s.tenant_id = v_tenant AND s.user_id = l.user_id;
  GET DIAGNOSTICS v_sessions = ROW_COUNT;
  RETURN QUERY SELECT 'accepted'::text, l.user_id, v_sessions;
END
$$;
--> statement-breakpoint

-- ===== 5d. app_staff_invitation_cleanup(): housekeeping =========================================
-- Called by the per-center housekeeping (anonymous actor), next to app_password_reset_cleanup:
-- links that ended or expired more than 30 days ago. Returns how many went.
-- 42501 outside the anonymous actor of a tenant.
CREATE FUNCTION app_staff_invitation_cleanup()
  RETURNS integer
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_tokens integer;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'anonymous' OR v_tenant IS NULL THEN
    RAISE EXCEPTION 'invitation housekeeping runs as the anonymous actor of a tenant only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  DELETE FROM public.staff_invitation_token t
   WHERE t.tenant_id = v_tenant AND coalesce(t.ended_at, t.expires_at) < now() - interval '30 days';
  GET DIAGNOSTICS v_tokens = ROW_COUNT;
  RETURN v_tokens;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_staff_invitation_mint(uuid, text), app_staff_invitation_check(text),
  app_staff_invitation_redeem(text, text), app_staff_invitation_cleanup() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_staff_invitation_mint(uuid, text), app_staff_invitation_check(text),
  app_staff_invitation_redeem(text, text), app_staff_invitation_cleanup() TO iem_app;
