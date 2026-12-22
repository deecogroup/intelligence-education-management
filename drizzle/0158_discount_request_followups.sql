ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "discount_request" DROP CONSTRAINT "discount_request_status_check";--> statement-breakpoint
ALTER TABLE "discount_request" DROP CONSTRAINT "discount_request_decision_check";--> statement-breakpoint
ALTER TABLE "notification" DROP CONSTRAINT "notification_kind_check";--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'message_setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'follow_up_task.escalated', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'renewal.reminder_previewed', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used', 'makeup_credit.released', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'class.student_moved', 'usage.recalculated', 'waiting_list.added', 'waiting_list.withdrawn', 'waiting_list.offered', 'waiting_list.offer_cleared', 'waiting_list.placed', 'class.opening_confirmed', 'class.next_level_confirmed', 'message_template.saved', 'message_template.reset', 'message.approved', 'message.discarded', 'placement_test.booked', 'placement_test.cancelled', 'placement_test.result_saved', 'placement_test.result_removed', 'voucher.created', 'voucher.updated', 'voucher.withdrawn', 'voucher.deleted', 'enrolment_gift.recorded', 'enrolment_gift.given', 'enrolment_gift.removed', 'referral.recorded', 'referral.guardian_changed', 'referral.removed', 'referral.rewarded', 'referral.list_viewed', 'discount_request.proposed', 'discount_request.approved', 'discount_request.declined', 'discount_request.withdrawn', 'discount_request.closed', 'data_export.requested', 'data_export.completed', 'data_export.failed', 'data_export.downloaded', 'student.merged', 'guardian.merged', 'consent.withdrawn', 'pay_report.people_viewed', 'commission_report.people_viewed'));--> statement-breakpoint
ALTER TABLE "discount_request" ADD CONSTRAINT "discount_request_status_check" CHECK ("discount_request"."status" in ('pending', 'approved', 'declined', 'withdrawn', 'closed'));--> statement-breakpoint
ALTER TABLE "discount_request" ADD CONSTRAINT "discount_request_decision_check" CHECK (("discount_request"."status" = 'pending') = ("discount_request"."decided_at" is null)
          and ("discount_request"."status" in ('pending', 'closed') or "discount_request"."decided_by" is not null)
          and ("discount_request"."status" = 'approved') = ("discount_request"."decided_amount_vnd" is not null)
          and ("discount_request"."decided_amount_vnd" is null or "discount_request"."decided_amount_vnd" between 1 and 999999999999)
          and ("discount_request"."decision_note" is null or char_length(btrim("discount_request"."decision_note")) between 1 and 500)
          and ("discount_request"."status" <> 'declined' or "discount_request"."decision_note" is not null)
          and ("discount_request"."status" <> 'closed' or "discount_request"."decision_note" is null)
          and ("discount_request"."price_revision" is null or "discount_request"."status" = 'approved'));--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_kind_check" CHECK ("notification"."kind" in ('leave.requested', 'leave.withdrawn', 'leave.approved', 'leave.declined', 'waiting_list.minimum_reached', 'tuition.overdue_escalated', 'referral.rewarded', 'discount_request.proposed', 'discount_request.approved', 'discount_request.declined', 'discount_request.closed', 'owner_alert.opened'));
--> statement-breakpoint
-- ===== #487, #488, #489 hand-written part ======================================================
-- Manual discount follow-ups (issues #487, #488, #489; follow-ups of #147 / PR 486 / 0151;
-- architecture.md "Migrated: manual discount follow-ups (#487-#489)"; defaults rows 65, 364, 402).
--
-- Generated above from src/db/schema.ts:
--   * discount_request_status_check: plus 'closed' (#489);
--   * discount_request_decision_check: a closed request has a decided_at, may have no decided_by
--     (a system job ended the enrolment) and never a note; everything else as 0055;
--   * notification kind discount_request.closed (0155's list plus one);
--   * audit action discount_request.closed (0157's list plus one).
--
-- Hand-written below (functions replaced carry "0158" on their new lines; the down script restores
-- the previous bodies verbatim: 0151's, and 0157's audit categories):
--   1. #487 discounts.request_roles no longer offers the accountant (the permission map gives the
--      accountant no write on discount_requests, so the option did nothing).
--      app_discount_request_may_propose (0151 + "0158") admits only owner, branch manager and sales,
--      whatever the stored list says; stored lists lose 'accountant' (data clean-up, so the app,
--      which reads a list holding a role outside the options as the default, and the database
--      agree). Not reversible: the down script cannot know which lists held it; it had no effect.
--   2. #488 discounts.allow_self_approval (JSON boolean, default false, defaults row 402), read by
--      app_discount_allow_self_approval() (22023 on a malformed value, like
--      refunds.allow_self_approval in 0050). discount_request_guard (0151 + "0158"): while it is
--      off, a user other than the owner neither approves nor declines a request they proposed
--      (42501 discount_request_self_approval); they may still withdraw it. The owner always decides
--      their own requests (the final authority; a center with one owner would otherwise be stuck).
--   3. #489 a waiting request is closed when its enrolment stops being active (finished by a refund,
--      a transfer or a branch move through app_enrolment_end, or any later path that changes
--      enrolment.status): AFTER UPDATE OF status trigger enrolment_discount_request_close on
--      enrolment -> discount_request_close_on_end() (definer) sets status 'closed'. The guard
--      admits pending -> closed only inside a definer (current_user = the owner role) and only in
--      the transaction that ended the enrolment (app_discount_request_enrolment_ended, the 0050
--      app_enrolment_ended_here pattern without the role test, so a system job also closes);
--      decided_by = the user whose action ended it (NULL for a system job). The update policy keeps
--      0151's rule for the app role (TO iem_app) and gets an owner-role twin that also admits that
--      closing. The notify trigger also fires on 'closed': the proposer gets
--      discount_request.closed unless they ended the enrolment themselves (function unchanged).
--      app_discount_requests_closed_here(enrolment ids) (definer, EXECUTE to the app): the requests
--      of these enrolments closed in this transaction (ids only), for the audit entries
--      (discount_request.closed) written by the service that ended the enrolment.
--   4. Audit: app_audit_action_category (0157 + "0158"): discount_request.closed is `discount`.
--
-- No backfill of closures: a request already waiting on an ended enrolment (none expected: the
-- feature is behind FEATURE_MANUAL_DISCOUNTS, off by default) stays pending and is withdrawn by
-- hand as before.
--
-- Numbering: journal idx 124 (`when` 1797520000000), tag 0158_discount_request_followups, after
-- 0157_pay_commission_report_people (#414, idx 123); snapshot 0158_snapshot.json chained after
-- 0157_snapshot.json.
-- Rollback: drizzle/down/0158_discount_request_followups.sql (refuses while a closed request, a
-- discount_request.closed notification or audit entry exists).
--
-- Functions this migration replaces (a later migration that replaces one carries the "0158" lines
-- into its body; its down script restores this body):
--   discount_request_guard()            (0151's body + "0158")
--   app_discount_request_may_propose()  (0151's body + "0158")
--   app_audit_action_category(text)     (0157's body + "0158")

-- 1. #487: who proposes -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_discount_request_may_propose() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT coalesce(public.app_current_actor_type() = 'user'
                        AND public.app_current_role() IN ('owner', 'branch_manager', 'sales') -- 0158
                        AND public.app_current_role() = ANY (
                              public.app_payment_roles_setting('discounts.request_roles', ARRAY['owner', 'branch_manager'])),
                        false) $$;
--> statement-breakpoint
-- FORCE RLS applies to the owner too; lifted for this one clean-up (same transaction).
ALTER TABLE tenant_setting NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
UPDATE tenant_setting SET value = value - 'accountant'
 WHERE key = 'discounts.request_roles' AND jsonb_typeof(value) = 'array' AND value ? 'accountant';
--> statement-breakpoint
ALTER TABLE tenant_setting FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- 2. #488: self-approval setting -----------------------------------------------------------------
-- discounts.allow_self_approval: JSON boolean, default false (defaults row 402). Read by
-- discount_request_guard, which runs as the app role (app_discount_request_decide is an invoker).
CREATE FUNCTION app_discount_allow_self_approval() RETURNS boolean
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_value jsonb;
BEGIN
  SELECT s.value INTO v_value FROM public.tenant_setting s
   WHERE s.tenant_id = public.app_current_tenant_id() AND s.key = 'discounts.allow_self_approval';
  IF v_value IS NULL THEN
    RETURN false;
  END IF;
  IF pg_catalog.jsonb_typeof(v_value) <> 'boolean' THEN
    RAISE EXCEPTION 'tenant setting discounts.allow_self_approval must be true or false'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  RETURN (v_value #>> '{}')::boolean;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_discount_allow_self_approval() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_discount_allow_self_approval() TO iem_app;
--> statement-breakpoint

-- 3. #489: closing a waiting request when its enrolment ends -----------------------------------------
-- The enrolment was set to a non-active status by the current transaction at a branch of the
-- caller (0050's app_enrolment_ended_here without the tuition-role test: a system job ending an
-- enrolment also closes its request). Used by the owner-role update policy and the guard only.
CREATE FUNCTION app_discount_request_enrolment_ended(p_enrolment_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT EXISTS (SELECT 1 FROM public.enrolment e
                        WHERE e.tenant_id = public.app_current_tenant_id() AND e.id = p_enrolment_id
                          AND e.status <> 'active' AND public.app_xact_wrote(e.last_write_xact)
                          AND public.app_branch_allowed(e.branch_id)) $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_discount_request_enrolment_ended(uuid) FROM PUBLIC;
--> statement-breakpoint
-- 0151's update rule stays for the app role; definers (owner role) also close a waiting request of
-- an enrolment ended in this transaction (the guard checks the rest).
ALTER POLICY discount_request_update ON discount_request TO iem_app;
--> statement-breakpoint
CREATE POLICY discount_request_owner_update ON discount_request AS RESTRICTIVE FOR UPDATE TO iem_owner
  USING ((app_current_actor_type() = 'user'
          AND (app_current_role() IN ('owner', 'branch_manager') OR proposed_by = app_current_user_id()))
         OR app_discount_request_enrolment_ended(enrolment_id))
  WITH CHECK ((app_current_actor_type() = 'user'
               AND (app_current_role() IN ('owner', 'branch_manager') OR proposed_by = app_current_user_id()))
              OR (status = 'closed' AND app_discount_request_enrolment_ended(enrolment_id)));
--> statement-breakpoint
-- 0151's guard plus ("0158"): no self-decision unless the setting (#488); pending -> closed by the
-- database only, when the enrolment ended in this transaction (#489).
CREATE OR REPLACE FUNCTION discount_request_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_role text := public.app_current_role();
  v_user uuid := public.app_current_user_id();
  v_list bigint;    -- 0151
  v_agreed bigint;  -- 0151
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.reason := pg_catalog.btrim(NEW.reason);
    NEW.status := 'pending';
    NEW.proposed_by := v_user;
    NEW.decided_by := NULL;
    NEW.decided_at := NULL;
    NEW.decided_amount_vnd := NULL;
    NEW.decision_note := NULL;
    NEW.price_revision := NULL;
    NEW.created_at := pg_catalog.now();
    NEW.updated_at := pg_catalog.now();
    -- 0151: who proposes (discounts.request_roles); sales only on enrolments credited to them.
    IF NOT public.app_discount_request_may_propose()
       OR (v_role = 'sales'
           AND NOT EXISTS (SELECT 1 FROM public.enrolment e
                            WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.enrolment_id
                              AND e.salesperson_user_id = v_user)) THEN
      RAISE EXCEPTION 'this role may not propose a manual discount here'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'discount_request_propose_role';
    END IF;
    -- Only a visible enrolment that is not active is refused here; one at a branch the proposer
    -- cannot see is left to the policies (42501) and the composite foreign key.
    IF EXISTS (SELECT 1 FROM public.enrolment e
                WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.enrolment_id AND e.status <> 'active') THEN
      RAISE EXCEPTION 'a discount is requested for an active enrolment'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'discount_request_enrolment_not_active';
    END IF;
    -- 0151: a visible enrolment needs a current price with a list price, and the discount is at
    -- most the current agreed price (the approval checks both again).
    IF EXISTS (SELECT 1 FROM public.enrolment e WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.enrolment_id) THEN
      SELECT p.list_price_vnd, p.agreed_price_vnd INTO v_list, v_agreed
        FROM public.enrolment_price p
       WHERE p.tenant_id = NEW.tenant_id AND p.enrolment_id = NEW.enrolment_id
       ORDER BY p.revision DESC LIMIT 1;
      IF v_list IS NULL THEN
        RAISE EXCEPTION 'a manual discount needs a current price with a list price'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'discount_request_no_price';
      END IF;
      IF NEW.requested_amount_vnd > v_agreed THEN
        RAISE EXCEPTION 'a manual discount is at most the current agreed price'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'discount_request_exceeds_price',
                DETAIL = format('agreed_price_vnd=%s', v_agreed);
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.enrolment_id, NEW.requested_amount_vnd, NEW.reason,
      NEW.proposed_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.enrolment_id, OLD.requested_amount_vnd,
                       OLD.reason, OLD.proposed_by, OLD.created_at) THEN
    RAISE EXCEPTION 'a discount request never changes; decide it or withdraw it'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'discount_request_immutable';
  END IF;
  IF OLD.status = 'pending' AND NEW.status IN ('approved', 'declined') THEN
    -- 0151: the owner, or a branch manager of the branch within discounts.manager_approve_max_vnd.
    IF NOT public.app_discount_request_may_decide(OLD.branch_id, OLD.requested_amount_vnd) THEN
      RAISE EXCEPTION 'only the owner decides a discount request'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'discount_request_decide_role';
    END IF;
    -- 0158 (#488): someone other than the owner never decides their own request unless
    -- 0158 discounts.allow_self_approval is on (default off): it goes to the owner, or to another
    -- 0158 branch manager of the branch within discounts.manager_approve_max_vnd.
    IF v_user = OLD.proposed_by AND v_role IS DISTINCT FROM 'owner'         -- 0158
       AND NOT public.app_discount_allow_self_approval() THEN                -- 0158
      RAISE EXCEPTION 'the proposer does not decide their own discount request'  -- 0158
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'discount_request_self_approval';  -- 0158
    END IF;                                                                  -- 0158
    IF NEW.status = 'approved' THEN
      NEW.decided_amount_vnd := coalesce(NEW.decided_amount_vnd, OLD.requested_amount_vnd);
      -- The owner may grant less than was asked, not more: a larger discount is a new request
      -- (its reason is what the owner approves).
      IF NEW.decided_amount_vnd > OLD.requested_amount_vnd THEN
        RAISE EXCEPTION 'an approved discount is at most the requested amount'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'discount_request_decided_exceeds_requested';
      END IF;
    ELSE
      NEW.decided_amount_vnd := NULL;
    END IF;
    NEW.decision_note := NULLIF(pg_catalog.btrim(NEW.decision_note), '');
    NEW.decided_by := v_user;
    NEW.decided_at := pg_catalog.now();
    -- 0151: the price revision is set afterwards, once its manual line exists (below).
    IF NEW.price_revision IS NOT NULL THEN
      RAISE EXCEPTION 'the price revision is recorded after the decision'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'discount_request_final';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'pending' AND NEW.status = 'withdrawn' THEN
    IF v_role IS DISTINCT FROM 'owner' AND v_user IS DISTINCT FROM OLD.proposed_by THEN
      RAISE EXCEPTION 'only the proposer or the owner withdraws a discount request'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'discount_request_withdraw_role';
    END IF;
    IF NEW.decided_amount_vnd IS NOT NULL OR NEW.price_revision IS NOT NULL THEN
      RAISE EXCEPTION 'a withdrawn request has no decision'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'discount_request_final';
    END IF;
    NEW.decision_note := NULLIF(pg_catalog.btrim(NEW.decision_note), '');
    NEW.decided_by := v_user;
    NEW.decided_at := pg_catalog.now();
    RETURN NEW;
  END IF;
  -- 0158 (#489): a waiting request is closed by the database only (discount_request_close_on_end,
  -- 0158 a definer: current_user is the owner role), in the transaction that ended its enrolment.
  -- 0158 decided_by = the user whose action ended it (NULL for a system job); no amount, no note.
  IF OLD.status = 'pending' AND NEW.status = 'closed' THEN                   -- 0158
    IF current_user <> 'iem_owner' THEN                                      -- 0158
      RAISE EXCEPTION 'a discount request is closed only when its enrolment ends'  -- 0158
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'discount_request_close_on_end';  -- 0158
    END IF;                                                                  -- 0158
    IF NOT public.app_discount_request_enrolment_ended(OLD.enrolment_id) THEN  -- 0158
      RAISE EXCEPTION 'a discount request is closed only when its enrolment ends'  -- 0158
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'discount_request_close_on_end';  -- 0158
    END IF;                                                                  -- 0158
    IF NEW.decided_amount_vnd IS NOT NULL OR NEW.price_revision IS NOT NULL THEN  -- 0158
      RAISE EXCEPTION 'a closed request has no decision'                    -- 0158
        USING ERRCODE = 'check_violation', CONSTRAINT = 'discount_request_final';  -- 0158
    END IF;                                                                  -- 0158
    NEW.decision_note := NULL;                                               -- 0158
    NEW.decided_by := v_user;                                                -- 0158
    NEW.decided_at := pg_catalog.now();                                      -- 0158
    RETURN NEW;                                                              -- 0158
  END IF;                                                                    -- 0158
  -- No status change: only an approved request's price revision, set once, by its decider (0151:
  -- was the owner), to a revision that holds this request's own manual line.
  IF NEW.status IS DISTINCT FROM OLD.status
     OR (NEW.decided_amount_vnd, NEW.decision_note, NEW.decided_by, NEW.decided_at)
        IS DISTINCT FROM (OLD.decided_amount_vnd, OLD.decision_note, OLD.decided_by, OLD.decided_at)
     OR (NEW.price_revision IS DISTINCT FROM OLD.price_revision
         AND (OLD.status <> 'approved' OR OLD.price_revision IS NOT NULL OR v_user IS DISTINCT FROM OLD.decided_by)) THEN
    RAISE EXCEPTION 'a decided discount request is final'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'discount_request_final';
  END IF;
  -- 0151
  IF NEW.price_revision IS DISTINCT FROM OLD.price_revision
     AND NOT EXISTS (SELECT 1 FROM public.enrolment_discount d
                      WHERE d.tenant_id = NEW.tenant_id AND d.enrolment_id = NEW.enrolment_id
                        AND d.price_revision = NEW.price_revision AND d.discount_request_id = NEW.id
                        AND d.origin_revision IS NULL) THEN
    RAISE EXCEPTION 'the price revision of an approved discount must hold its discount line'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'discount_request_price_revision';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- Definer: the caller who ends the enrolment (an accountant recording a refund, a system job) may
-- not write discount_request under the app role's policies. Uses the pending key
-- (discount_request_tenant_enrolment_pending_key): at most one row.
CREATE FUNCTION discount_request_close_on_end() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  UPDATE public.discount_request r
     SET status = 'closed', version = r.version + 1
   WHERE r.tenant_id = NEW.tenant_id AND r.enrolment_id = NEW.id AND r.status = 'pending';
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION discount_request_close_on_end() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER enrolment_discount_request_close AFTER UPDATE OF status ON enrolment
  FOR EACH ROW
  WHEN (OLD.status = 'active' AND NEW.status <> 'active')
  EXECUTE FUNCTION discount_request_close_on_end();
--> statement-breakpoint
-- 0151's notice trigger, also on 'closed' (discount_request_notify writes 'discount_request.' ||
-- status to the proposer unless decided_by, here the user who ended the enrolment, is the proposer).
DROP TRIGGER discount_request_notify_decided ON discount_request;
--> statement-breakpoint
CREATE TRIGGER discount_request_notify_decided AFTER UPDATE OF status ON discount_request
  FOR EACH ROW
  WHEN (OLD.status = 'pending' AND NEW.status IN ('approved', 'declined', 'closed'))
  EXECUTE FUNCTION discount_request_notify();
--> statement-breakpoint
-- The requests of these enrolments (at most 1000) closed in this transaction, ids only (no amount:
-- the caller may be a role that reads no request, e.g. sales recording a refund on someone else's
-- enrolment). For the discount_request.closed audit entries of the service that ended them.
CREATE FUNCTION app_discount_requests_closed_here(p_enrolment_ids uuid[])
  RETURNS TABLE (request_id uuid, branch_id uuid, enrolment_id uuid)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
BEGIN
  IF p_enrolment_ids IS NULL OR coalesce(cardinality(p_enrolment_ids), 0) > 1000 THEN
    RAISE EXCEPTION 'between 0 and 1000 enrolment ids'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'discount_request_input';
  END IF;
  RETURN QUERY
  SELECT r.id, r.branch_id, r.enrolment_id
    FROM public.discount_request r
   WHERE r.tenant_id = public.app_current_tenant_id() AND r.enrolment_id = ANY (p_enrolment_ids)
     AND r.status = 'closed' AND r.decided_at = pg_catalog.now()
     AND public.app_discount_request_enrolment_ended(r.enrolment_id)
   ORDER BY r.id;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_discount_requests_closed_here(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_discount_requests_closed_here(uuid[]) TO iem_app;
--> statement-breakpoint

-- 4. Audit categories -------------------------------------------------------------------------------
-- 0157's function plus discount_request.closed ("0158").
CREATE OR REPLACE FUNCTION app_audit_action_category(p_action text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT CASE
           WHEN p_action IN ('course.fee_changed', 'enrolment.created', 'payment.recorded', 'payment.voided',
                             'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported',
                             'finance_report.exported', 'registration_form.printed', 'refund.requested', 'refund.approved',
                             'refund.rejected', 'enrolment.transferred', 'follow_up_task.created',
                             'follow_up_task.updated', 'follow_up_task.closed', 'follow_up_task.escalated',
                             'enrolment.overdue_override',
                             'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed',
                             'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened',
                             'renewal.closed', 'renewal.contacted', 'renewal.updated',
                             'renewal.reminder_previewed', -- 0139
                             'student_report.list_viewed', 'student_report.exported',
                             'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted',
                             'makeup_credit.expired', 'makeup_credit.cancelled',
                             'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used',
                             'makeup_credit.released',
                             'voucher.created', 'voucher.updated', 'voucher.withdrawn', 'voucher.deleted', -- 0148
                             'enrolment_gift.recorded', 'enrolment_gift.given', 'enrolment_gift.removed', -- 0148
                             'referral.recorded', 'referral.guardian_changed', 'referral.removed', -- 0149
                             'referral.rewarded', 'referral.list_viewed') -- 0149
             THEN 'tuition'
           WHEN p_action IN ('pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted',
                             'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted',
                             'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded',
                             'pay_statement.approved', 'pay_statement.adjustment_added',
                             'pay_statement.adjustment_removed', 'pay_statement.exported',
                             'pay_report.exported',
                             'pay_report.people_viewed') -- 0157
             THEN 'pay'
           WHEN p_action IN ('commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted',
                             'commission_statement.built', 'commission_statement.discarded',
                             'commission_statement.approved', 'commission_statement.exported',
                             'sales_target.set', 'sales_target.cleared',
                             'commission_report.exported',
                             'commission_report.people_viewed') -- 0157
             THEN 'commission'
           WHEN p_action IN ('promotion.created', 'promotion.updated', 'promotion.activated',
                             'promotion.withdrawn', 'promotion.deleted')
             THEN 'promotion'
           WHEN p_action IN ('discount_request.proposed', 'discount_request.approved',     -- 0151
                             'discount_request.declined', 'discount_request.withdrawn',     -- 0151
                             'discount_request.closed')                                      -- 0158
             THEN 'discount'                                                                 -- 0151
         END $$;
