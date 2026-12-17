ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "enrolment_discount" DROP CONSTRAINT "enrolment_discount_source_check";--> statement-breakpoint
ALTER TABLE "notification" DROP CONSTRAINT "notification_kind_check";--> statement-breakpoint
ALTER TABLE "notification" DROP CONSTRAINT "notification_entity_type_check";--> statement-breakpoint
ALTER TABLE "enrolment_discount" ADD COLUMN "discount_request_id" uuid;--> statement-breakpoint
ALTER TABLE "enrolment_discount" ADD COLUMN "origin_revision" smallint;--> statement-breakpoint
ALTER TABLE "discount_request" ADD CONSTRAINT "discount_request_tenant_id_enrolment_key" UNIQUE("tenant_id","id","enrolment_id");--> statement-breakpoint
ALTER TABLE "enrolment_discount" ADD CONSTRAINT "enrolment_discount_request_fk" FOREIGN KEY ("tenant_id","discount_request_id","enrolment_id") REFERENCES "public"."discount_request"("tenant_id","id","enrolment_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "enrolment_discount_tenant_request_idx" ON "enrolment_discount" USING btree ("tenant_id","discount_request_id") WHERE "enrolment_discount"."discount_request_id" is not null;--> statement-breakpoint
ALTER TABLE "enrolment_discount" ADD CONSTRAINT "enrolment_discount_tenant_price_request_key" UNIQUE("tenant_id","enrolment_id","price_revision","discount_request_id");--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'message_setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'follow_up_task.escalated', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'renewal.reminder_previewed', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used', 'makeup_credit.released', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'class.student_moved', 'usage.recalculated', 'waiting_list.added', 'waiting_list.withdrawn', 'waiting_list.offered', 'waiting_list.offer_cleared', 'waiting_list.placed', 'class.opening_confirmed', 'class.next_level_confirmed', 'message_template.saved', 'message_template.reset', 'message.approved', 'message.discarded', 'placement_test.booked', 'placement_test.cancelled', 'placement_test.result_saved', 'placement_test.result_removed', 'voucher.created', 'voucher.updated', 'voucher.withdrawn', 'voucher.deleted', 'enrolment_gift.recorded', 'enrolment_gift.given', 'enrolment_gift.removed', 'referral.recorded', 'referral.guardian_changed', 'referral.removed', 'referral.rewarded', 'referral.list_viewed', 'discount_request.proposed', 'discount_request.approved', 'discount_request.declined', 'discount_request.withdrawn'));--> statement-breakpoint
ALTER TABLE "enrolment_discount" ADD CONSTRAINT "enrolment_discount_request_condition_check" CHECK ("enrolment_discount"."discount_request_id" is null or ("enrolment_discount"."condition_enrolment_id" is null and "enrolment_discount"."pay_by" is null));--> statement-breakpoint
ALTER TABLE "enrolment_discount" ADD CONSTRAINT "enrolment_discount_origin_revision_check" CHECK ("enrolment_discount"."origin_revision" is null or ("enrolment_discount"."origin_revision" > 0 and "enrolment_discount"."origin_revision" < "enrolment_discount"."price_revision"));--> statement-breakpoint
ALTER TABLE "enrolment_discount" ADD CONSTRAINT "enrolment_discount_source_check" CHECK (("enrolment_discount"."promotion_id" is not null)::int + ("enrolment_discount"."voucher_id" is not null)::int + ("enrolment_discount"."discount_request_id" is not null)::int = 1);--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_kind_check" CHECK ("notification"."kind" in ('leave.requested', 'leave.withdrawn', 'leave.approved', 'leave.declined', 'waiting_list.minimum_reached', 'tuition.overdue_escalated', 'referral.rewarded', 'discount_request.proposed', 'discount_request.approved', 'discount_request.declined'));--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_entity_type_check" CHECK ("notification"."entity_type" in ('leave_request_part', 'class', 'follow_up_task', 'discount_request'));--> statement-breakpoint
-- ===== #147 hand-written part ==================================================================
-- Manual discounts (issue #147, slice D; spec 05 "Manual discounts"; defaults rows 21, 36, 65 and
-- 360-364; architecture.md §4 "Migrated: manual discounts (#147)"). Builds on 0055's
-- discount_request (table, checks, policies, guard) and on slice A's price tables.
--
-- Generated above from src/db/schema.ts (one hand edit: discount_request_tenant_id_enrolment_key
-- is moved before enrolment_discount_request_fk, which needs it; drizzle-kit emits it after):
--   * enrolment_discount.discount_request_id (uuid) with FK (tenant_id, discount_request_id,
--     enrolment_id) -> discount_request (tenant_id, id, enrolment_id) (a manual line is always on its
--     request's enrolment), the partial index enrolment_discount_tenant_request_idx and the key
--     enrolment_discount_tenant_price_request_key (one line per request and revision);
--   * enrolment_discount.origin_revision (smallint): set on a line copied unchanged from the
--     previous revision by an approval, = the revision the line was first saved on
--     (enrolment_discount_origin_revision_check: 0 < origin_revision < price_revision);
--   * enrolment_discount_source_check: exactly one of promotion_id, voucher_id, discount_request_id;
--     enrolment_discount_request_condition_check: a manual line has no condition and no pay-by;
--   * discount_request_tenant_id_enrolment_key UNIQUE (tenant_id, id, enrolment_id);
--   * notification kinds discount_request.proposed | approved | declined, entity discount_request;
--   * notification kinds and audit actions keep 0149's referral entries (#149);
--   * audit actions discount_request.proposed | approved | declined | withdrawn (0149's list plus four).
--
-- Hand-written below (functions replaced carry "0151" on their new lines; the down script restores
-- the previous bodies verbatim):
--   1. Settings (registry, ADR 0013): discounts.request_roles (who proposes; role list, default owner
--      and branch manager; row 65) read by app_discount_request_may_propose() (definer, because
--      app_payment_roles_setting has no app EXECUTE); discounts.manager_approve_max_vnd (whole
--      đồng, 0 to 100,000,000, default 0 = every request goes to the owner; row 65) read by
--      app_discount_manager_approve_max_vnd() through app_setting_int.
--      app_discount_request_may_decide(branch, amount): the owner, or a branch manager of the
--      branch when the requested amount is at most that setting (and the setting is above 0).
--   2. discount_request: the read policy is narrowed to the app role and gets an owner-role twin
--      (tuition readers of the branch) for the "price pending" definer (5); insert by a signed-in
--      tuition writer of the branch (the guard decides who); update by owner, branch managers or
--      the proposer (the guard decides what). discount_request_guard (0055 + "0151"): proposer role
--      from the setting, sales only on enrolments credited to them, a current price with a list
--      price, requested amount at most the current agreed price; deciding by
--      app_discount_request_may_decide; price_revision set once by the decider and only to a
--      revision holding this request's manual line. Deferred discount_request_priced: an approval
--      has its price_revision at commit.
--   3. Notifications (discount_request_notify, definer trigger): proposed -> every active owner but
--      the proposer; approved / declined -> the proposer unless they decided it. Ids only.
--   4. Price revisions: enrolment_price_revision_guard (0004 + "0151") also admits the decider of an
--      approved, not yet priced request on the enrolment (the branch manager within the limit); the
--      deferred enrolment_price_manual_discount holds a non-owner's later revision to carry a new
--      manual line. enrolment_discount_guard (0148 + "0151"): a copied line must match a line of the
--      previous revision exactly and counts no use; a manual line must name an approved request
--      decided by the caller, not priced yet, for exactly its decided amount; manual lines count as
--      combinable. enrolment_discount_agreed_check (0051 + "0151"): a revision with a new manual line
--      keeps the previous list price, has agreed = previous agreed - the manual amount, copies every
--      line of the previous revision and adds no other new line, and its request names this
--      revision; any other revision with lines keeps the 0051 rule. enrolment_discount_stamp
--      (0051 + "0151"): a copied line keeps the original line's created_at (reports count it in the
--      month it was first given). enrolment_discount_release (0051 + "0151"): a copied line gives no
--      promotion use back.
--   5. app_enrolment_discount_pending(enrolment ids): enrolments with a pending request, for every
--      tuition reader of the branch ("price pending", the schedule flag), without amount or reason.
--   6. app_discount_request_decide(request, version, decision, amount, note): the only way to decide.
--      Approve writes the request, the next price revision, the copied lines and the manual line in
--      one call and checks the deferred rules before returning.
--   7. Audit: app_audit_action_category (0149 + the discount family) and app_can_read_audit_category
--      (0079 + discount: owner, branch manager, accountant of the entry's branch; not sales).
--
-- Numbering: journal idx 117 (`when` 1796960000000), tag 0151_manual_discounts, after
-- 0149_referral_rewards (idx 116, #149; 0150 is not used); snapshot 0151_snapshot.json chained
-- after 0149_snapshot.json. Rollback: drizzle/down/0151_manual_discounts.sql
-- (refuses while a manual or copied discount line, a decided discount request, a discount_request
-- notification or a discount_request.* audit entry exists).
--
-- Functions this migration replaces (a later migration that replaces one carries the "0151" lines
-- into its body; its down script restores this body):
--   discount_request_guard()            (0055's body + "0151")
--   enrolment_discount_guard()          (0148's body + "0151")
--   enrolment_discount_agreed_check()   (0051's body + "0151")
--   enrolment_discount_stamp()          (0051's body + "0151")
--   enrolment_discount_release()        (0051's body + "0151")
--   enrolment_price_revision_guard()    (0004's body + "0151")
--   app_audit_action_category(text)     (0149's body + "0151")
--   app_can_read_audit_category(text, uuid) (0079's body + "0151")

-- 1. Settings and permission helpers -------------------------------------------------------------
-- discounts.manager_approve_max_vnd (whole đồng, 0 to 100,000,000; 0, the default and the value
-- without a tenant, = branch managers decide nothing). app_setting_int raises 22023 on a value out
-- of range: read only by guards and functions, never by a policy, so a bad value refuses decisions
-- instead of hiding rows.
CREATE FUNCTION app_discount_manager_approve_max_vnd() RETURNS bigint
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT coalesce(public.app_setting_int('discounts.manager_approve_max_vnd', 0, 0, 100000000), 0)::bigint $$;
--> statement-breakpoint
-- discounts.request_roles (default owner and branch manager, row 65): may the signed-in user propose?
-- Definer only to call app_payment_roles_setting (22023 on a malformed value, as for payments).
CREATE FUNCTION app_discount_request_may_propose() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT coalesce(public.app_current_actor_type() = 'user'
                        AND public.app_current_role() = ANY (
                              public.app_payment_roles_setting('discounts.request_roles', ARRAY['owner', 'branch_manager'])),
                        false) $$;
--> statement-breakpoint
-- Who decides a request of p_amount_vnd at p_branch_id: the owner; a branch manager of the branch
-- when the amount is at most discounts.manager_approve_max_vnd and that is above 0 (row 65).
CREATE FUNCTION app_discount_request_may_decide(p_branch_id uuid, p_amount_vnd bigint) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT coalesce(public.app_current_actor_type() = 'user'
                        AND public.app_branch_allowed(p_branch_id)
                        AND (public.app_current_role() = 'owner'
                             OR (public.app_current_role() = 'branch_manager'
                                 AND p_amount_vnd <= public.app_discount_manager_approve_max_vnd()
                                 AND public.app_discount_manager_approve_max_vnd() > 0)), false) $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_discount_manager_approve_max_vnd(), app_discount_request_may_propose(),
  app_discount_request_may_decide(uuid, bigint) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_discount_manager_approve_max_vnd(), app_discount_request_may_propose(),
  app_discount_request_may_decide(uuid, bigint) TO iem_app;
--> statement-breakpoint

-- 2. discount_request policies and guard ---------------------------------------------------------
-- Read: unchanged for the app role (owner, branch managers, accountants of the branch; sales on
-- their own enrolments). The owner-role twin adds every tuition reader of the branch, for definers
-- only (app_enrolment_discount_pending returns enrolment ids and dates, never an amount or reason;
-- enrolment_discount_guard reads the request of a line the caller writes).
ALTER POLICY discount_request_select ON discount_request TO iem_app;
--> statement-breakpoint
CREATE POLICY discount_request_owner_select ON discount_request AS RESTRICTIVE FOR SELECT TO iem_owner
  USING (app_can_read_discount_request(branch_id, enrolment_id) OR app_can_read_tuition(branch_id));
--> statement-breakpoint
-- Insert: a signed-in tuition writer of the branch; who exactly is the guard's (setting, sales own).
DROP POLICY discount_request_insert ON discount_request;
--> statement-breakpoint
CREATE POLICY discount_request_insert ON discount_request AS RESTRICTIVE FOR INSERT
  WITH CHECK (app_current_actor_type() = 'user' AND app_can_write_tuition(branch_id));
--> statement-breakpoint
-- Update: owner and branch managers (deciding, within the guard's rules), or the proposer
-- (withdrawing their own request).
DROP POLICY discount_request_update ON discount_request;
--> statement-breakpoint
CREATE POLICY discount_request_update ON discount_request AS RESTRICTIVE FOR UPDATE
  USING (app_current_actor_type() = 'user'
         AND (app_current_role() IN ('owner', 'branch_manager') OR proposed_by = app_current_user_id()))
  WITH CHECK (app_current_actor_type() = 'user'
              AND (app_current_role() IN ('owner', 'branch_manager') OR proposed_by = app_current_user_id()));
--> statement-breakpoint
-- 0055's guard plus ("0151"): who proposes (setting; sales only on their own enrolments), the
-- current price checks at proposal, who decides (app_discount_request_may_decide), and the price
-- revision set by the decider, once, to a revision holding this request's manual line.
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
-- At commit, an approval has its price revision (app_discount_request_decide writes both; a bare
-- UPDATE to approved cannot commit). SECURITY INVOKER: the decider reads the request.
CREATE FUNCTION discount_request_priced_check() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.discount_request r
              WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.id
                AND r.status = 'approved' AND r.price_revision IS NULL) THEN
    RAISE EXCEPTION 'an approved discount request is written with its price revision'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'discount_request_priced';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION discount_request_priced_check() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER discount_request_priced AFTER UPDATE ON discount_request
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (OLD.status = 'pending' AND NEW.status = 'approved')
  EXECUTE FUNCTION discount_request_priced_check();
--> statement-breakpoint

-- 3. Notifications --------------------------------------------------------------------------------
-- Ids only (the screen reads the request under its own policies). Definer: the app has no INSERT
-- on notification. proposed -> every active owner except the proposer; approved / declined -> the
-- proposer, unless they decided it themselves. A withdrawal notifies nobody (the owner's list shows
-- the request as withdrawn).
CREATE FUNCTION discount_request_notify() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.notification (tenant_id, recipient_user_id, kind, entity_type, entity_id)
    SELECT NEW.tenant_id, u.id, 'discount_request.proposed', 'discount_request', NEW.id
      FROM public.app_user u
     WHERE u.tenant_id = NEW.tenant_id AND u.role = 'owner' AND u.status = 'active'
       AND u.id IS DISTINCT FROM NEW.proposed_by;
  ELSIF NEW.decided_by IS DISTINCT FROM NEW.proposed_by THEN
    INSERT INTO public.notification (tenant_id, recipient_user_id, kind, entity_type, entity_id)
    VALUES (NEW.tenant_id, NEW.proposed_by, 'discount_request.' || NEW.status, 'discount_request', NEW.id);
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION discount_request_notify() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER discount_request_notify_proposed AFTER INSERT ON discount_request
  FOR EACH ROW EXECUTE FUNCTION discount_request_notify();
--> statement-breakpoint
CREATE TRIGGER discount_request_notify_decided AFTER UPDATE OF status ON discount_request
  FOR EACH ROW
  WHEN (OLD.status = 'pending' AND NEW.status IN ('approved', 'declined'))
  EXECUTE FUNCTION discount_request_notify();
--> statement-breakpoint

-- 4. Price revisions and discount lines ----------------------------------------------------------
-- 0004's guard plus ("0151"): a later revision by someone other than the owner only for the
-- enrolment's approved request that this user decided and that has no price revision yet (inside
-- app_discount_request_decide; the deferred discount_request_priced makes that the deciding
-- transaction). What such a revision holds is checked at commit (enrolment_price_manual_discount,
-- enrolment_discount_agreed_price).
CREATE OR REPLACE FUNCTION enrolment_price_revision_guard() RETURNS trigger
  LANGUAGE plpgsql
  AS $$
BEGIN
  IF NEW.revision > 1 THEN
    IF public.app_current_role() IS DISTINCT FROM 'owner'
       AND NOT EXISTS (SELECT 1 FROM public.discount_request r                    -- 0151
                        WHERE r.tenant_id = NEW.tenant_id AND r.enrolment_id = NEW.enrolment_id
                          AND r.status = 'approved' AND r.price_revision IS NULL
                          AND r.decided_by = public.app_current_user_id()) THEN
      RAISE EXCEPTION 'only the owner may change an enrolment agreed price'
        USING ERRCODE = 'insufficient_privilege';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.enrolment_price p
      WHERE p.tenant_id = NEW.tenant_id AND p.enrolment_id = NEW.enrolment_id
        AND p.revision = NEW.revision - 1
    ) THEN
      RAISE EXCEPTION 'enrolment price revisions must be consecutive'
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- At commit: a later revision written by someone other than the owner holds a new manual line
-- (it is an approved manual discount, nothing else). SECURITY INVOKER: the writer reads its price.
CREATE FUNCTION enrolment_price_manual_discount_check() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF public.app_current_role() IS NOT DISTINCT FROM 'owner'
     OR NOT EXISTS (SELECT 1 FROM public.enrolment_price p WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.id) THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.enrolment_discount d
                  WHERE d.tenant_id = NEW.tenant_id AND d.enrolment_id = NEW.enrolment_id
                    AND d.price_revision = NEW.revision AND d.discount_request_id IS NOT NULL
                    AND d.origin_revision IS NULL) THEN
    RAISE EXCEPTION 'only the owner may change an enrolment agreed price'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'enrolment_price_manual_discount';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION enrolment_price_manual_discount_check() FROM PUBLIC;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER enrolment_price_manual_discount AFTER INSERT ON enrolment_price
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (NEW.revision > 1)
  EXECUTE FUNCTION enrolment_price_manual_discount_check();
--> statement-breakpoint
-- 0051's stamp plus ("0151"): a copied line keeps the created_at of the line it copies, so the
-- discounts report (getDiscountMonths, defaults row 282) keeps counting it in the month it was
-- first given. The copied line is matched as in enrolment_discount_guard; without a match it is
-- stamped now() and the guard refuses it.
CREATE OR REPLACE FUNCTION enrolment_discount_stamp() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_at timestamptz;  -- 0151
BEGIN
  NEW.created_by := public.app_current_user_id();
  NEW.created_at := now();
  IF NEW.origin_revision IS NOT NULL THEN  -- 0151
    SELECT d.created_at INTO v_at
      FROM public.enrolment_discount d
     WHERE d.tenant_id = NEW.tenant_id AND d.enrolment_id = NEW.enrolment_id
       AND d.price_revision = NEW.price_revision - 1
       AND d.promotion_id IS NOT DISTINCT FROM NEW.promotion_id
       AND d.voucher_id IS NOT DISTINCT FROM NEW.voucher_id
       AND d.discount_request_id IS NOT DISTINCT FROM NEW.discount_request_id;
    NEW.created_at := coalesce(v_at, now());
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- 0148's guard plus ("0151") two kinds of line, both still only in the transaction that wrote
-- their revision and only with a list price:
-- * a copied line (origin_revision set): the previous revision has a line with the same promotion,
--   voucher or request, amount, condition and pay-by, first saved on origin_revision
--   (23514 enrolment_discount_copy_mismatch). Nothing else is checked and no use is counted: it is
--   the same discount, carried to the new price;
-- * a manual line (discount_request_id set): the request is approved, decided by the caller, has
--   no price revision yet, and decided exactly this amount (23514
--   enrolment_discount_request_not_approved). Combinable with everything (the decider saw the
--   price); still within the list price (enrolment_discount_over_list_price).
-- Promotion and voucher lines: unchanged, except that manual lines count as combinable too.
CREATE OR REPLACE FUNCTION enrolment_discount_guard() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_stamp xid8;
  v_list bigint;
  v_course uuid;
  v_student uuid;
  v_today date;
  v_promo public.promotion%ROWTYPE;
  v_voucher public.voucher%ROWTYPE;  -- 0148
  v_combinable boolean;              -- 0148: this line's own flag (a voucher: true)
  v_others integer;
  v_others_combinable boolean;
  v_sum bigint;
  v_cap bigint;
  v_cond record;
  v_met boolean;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'user' THEN
    RAISE EXCEPTION 'discount lines are written by signed-in staff only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'enrolment_discount_actor';
  END IF;
  SELECT p.last_write_xact, p.list_price_vnd INTO v_stamp, v_list
    FROM public.enrolment_price p
   WHERE p.tenant_id = NEW.tenant_id AND p.enrolment_id = NEW.enrolment_id
     AND p.revision = NEW.price_revision AND p.branch_id = NEW.branch_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the price revision of a discount must exist at the same branch'
      USING ERRCODE = 'foreign_key_violation', CONSTRAINT = 'enrolment_discount_price_fk';
  END IF;
  IF NOT public.app_xact_wrote(v_stamp) THEN
    RAISE EXCEPTION 'a discount is written with its price revision, in the same transaction'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_price_decision';
  END IF;
  IF v_list IS NULL THEN
    RAISE EXCEPTION 'a discount needs a list price on its price revision'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_no_list_price';
  END IF;
  -- 0151: a line copied from the previous revision.
  IF NEW.origin_revision IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.enrolment_discount d
                    WHERE d.tenant_id = NEW.tenant_id AND d.enrolment_id = NEW.enrolment_id
                      AND d.price_revision = NEW.price_revision - 1
                      AND coalesce(d.origin_revision, d.price_revision) = NEW.origin_revision
                      AND d.promotion_id IS NOT DISTINCT FROM NEW.promotion_id
                      AND d.voucher_id IS NOT DISTINCT FROM NEW.voucher_id
                      AND d.discount_request_id IS NOT DISTINCT FROM NEW.discount_request_id
                      AND d.amount_vnd = NEW.amount_vnd
                      AND d.condition_enrolment_id IS NOT DISTINCT FROM NEW.condition_enrolment_id
                      AND d.pay_by IS NOT DISTINCT FROM NEW.pay_by) THEN
      RAISE EXCEPTION 'a copied discount line must match a line of the previous price revision'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_copy_mismatch';
    END IF;
    RETURN NULL;
  END IF;
  -- 0151: a manual line of an approved request, written by its decider before it is priced.
  IF NEW.discount_request_id IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.discount_request r
                    WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.discount_request_id
                      AND r.enrolment_id = NEW.enrolment_id AND r.status = 'approved'
                      AND r.price_revision IS NULL AND r.decided_amount_vnd = NEW.amount_vnd
                      AND r.decided_by = public.app_current_user_id()) THEN
      RAISE EXCEPTION 'a manual discount line needs its approved request, for the approved amount'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_request_not_approved';
    END IF;
    SELECT coalesce(sum(d.amount_vnd), 0) INTO v_sum
      FROM public.enrolment_discount d
     WHERE d.tenant_id = NEW.tenant_id AND d.enrolment_id = NEW.enrolment_id
       AND d.price_revision = NEW.price_revision AND d.id <> NEW.id;
    IF v_sum + NEW.amount_vnd > v_list THEN
      RAISE EXCEPTION 'the discounts exceed the list price'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_over_list_price';
    END IF;
    RETURN NULL;
  END IF;
  -- 0138: the student too (the conditions of sibling and early-renewal promotions).
  SELECT e.course_id, e.student_id INTO v_course, v_student
    FROM public.enrolment e
   WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.enrolment_id AND e.branch_id = NEW.branch_id;
  SELECT (now() AT TIME ZONE t.time_zone)::date INTO v_today
    FROM public.tenant t WHERE t.id = NEW.tenant_id;
  IF NEW.voucher_id IS NOT NULL THEN
    -- 0148 (#148): a voucher line. Locked, so concurrent enrolments take its uses one by one.
    SELECT * INTO v_voucher
      FROM public.voucher v
     WHERE v.tenant_id = NEW.tenant_id AND v.id = NEW.voucher_id AND v.branch_id = NEW.branch_id
       FOR UPDATE;
    IF NOT FOUND OR v_voucher.status <> 'active' OR v_today > v_voucher.expires_on THEN
      RAISE EXCEPTION 'the voucher cannot be used for this enrolment today'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_voucher_unavailable';
    END IF;
    IF v_voucher.used_count >= v_voucher.usage_limit THEN
      RAISE EXCEPTION 'the voucher''s usage limit is reached'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_voucher_used_up';
    END IF;
    -- 0148: the promotion cap of 0084, on the voucher's value.
    v_cap := CASE v_voucher.discount_type
               WHEN 'amount' THEN least(v_voucher.amount_vnd, v_list)
               ELSE least(((v_list * v_voucher.percent_bp + 9999999) / 10000000) * 1000, v_list)
             END;
    IF NEW.amount_vnd > v_cap THEN
      RAISE EXCEPTION 'the discount is more than the voucher gives on this list price'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_over_voucher_value',
              DETAIL = format('amount_vnd=%s max_vnd=%s', NEW.amount_vnd, v_cap);
    END IF;
    v_combinable := true;
  ELSE
    SELECT * INTO v_promo
      FROM public.promotion p
     WHERE p.tenant_id = NEW.tenant_id AND p.id = NEW.promotion_id
       FOR UPDATE;
    -- 0138: every kind (0084 allowed standard only); the condition is checked below.
    IF NOT FOUND OR v_promo.status <> 'active'
       OR v_today < v_promo.valid_from OR (v_promo.valid_to IS NOT NULL AND v_today > v_promo.valid_to)
       OR NOT EXISTS (SELECT 1 FROM public.promotion_branch pb
                       WHERE pb.tenant_id = NEW.tenant_id AND pb.promotion_id = NEW.promotion_id
                         AND pb.branch_id = NEW.branch_id)
       OR NOT (v_promo.all_courses
               OR EXISTS (SELECT 1 FROM public.promotion_course pc
                           WHERE pc.tenant_id = NEW.tenant_id AND pc.promotion_id = NEW.promotion_id
                             AND pc.course_id = v_course)) THEN
      RAISE EXCEPTION 'the promotion cannot be applied to this enrolment today'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_promotion_unavailable';
    END IF;
    -- 0138 (#112): the line's condition. A standard promotion has none; a sibling promotion names
    -- the sibling enrolment app_promotion_conditions_core finds; an early-renewal promotion names
    -- the current enrolment, its end date as pay_by, and today is inside the window.
    IF v_promo.kind = 'standard' THEN
      v_met := NEW.condition_enrolment_id IS NULL AND NEW.pay_by IS NULL;
    ELSE
      SELECT * INTO v_cond
        FROM public.app_promotion_conditions_core(v_student, NEW.branch_id, NEW.enrolment_id, v_today);
      IF v_promo.kind = 'sibling' THEN
        v_met := NEW.pay_by IS NULL AND NEW.condition_enrolment_id IS NOT NULL
                 AND NEW.condition_enrolment_id IS NOT DISTINCT FROM v_cond.sibling_enrolment_id;
      ELSE
        v_met := NEW.condition_enrolment_id IS NOT NULL
                 AND NEW.condition_enrolment_id IS NOT DISTINCT FROM v_cond.current_enrolment_id
                 AND NEW.pay_by IS NOT DISTINCT FROM v_cond.current_ends_on
                 AND v_today >= v_cond.current_ends_on - v_promo.renewal_window_days;
      END IF;
    END IF;
    IF NOT coalesce(v_met, false) THEN
      RAISE EXCEPTION 'the condition of this promotion is not met for this enrolment'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_condition_not_met',
              DETAIL = format('kind=%s', v_promo.kind);
    END IF;
    IF v_promo.usage_limit IS NOT NULL AND v_promo.times_used >= v_promo.usage_limit THEN
      RAISE EXCEPTION 'the promotion''s usage limit is reached'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_usage_limit';
    END IF;
    -- list < 10^12 and percent_bp <= 10^4: the product (plus 10^7) fits a bigint. 0084: a percent
    -- line rounded up to the next 1,000 đồng (the coarsest money.rounding_unit_vnd), at most the list.
    v_cap := CASE v_promo.discount_type
               WHEN 'amount' THEN least(v_promo.amount_vnd, v_list)
               ELSE least(((v_list * v_promo.percent_bp + 9999999) / 10000000) * 1000, v_list)
             END;
    IF NEW.amount_vnd > v_cap THEN
      RAISE EXCEPTION 'the discount is more than the promotion gives on this list price'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_over_promotion_value',
              DETAIL = format('amount_vnd=%s max_vnd=%s', NEW.amount_vnd, v_cap);
    END IF;
    v_combinable := v_promo.combinable;
  END IF;
  -- 0148: LEFT JOIN, so voucher lines count (combinable) and add to the total; a promotion line
  -- whose promotion is not readable counts as not combinable.
  -- 0151: a manual line (promotion_id NULL, like a voucher line) counts as combinable too.
  SELECT count(*), coalesce(bool_and(coalesce(p.combinable, d.promotion_id IS NULL)), true),
         coalesce(sum(d.amount_vnd), 0)
    INTO v_others, v_others_combinable, v_sum
    FROM public.enrolment_discount d
    LEFT JOIN public.promotion p ON p.tenant_id = d.tenant_id AND p.id = d.promotion_id
   WHERE d.tenant_id = NEW.tenant_id AND d.enrolment_id = NEW.enrolment_id
     AND d.price_revision = NEW.price_revision AND d.id <> NEW.id;
  IF v_others > 0 AND NOT (v_combinable AND v_others_combinable) THEN
    RAISE EXCEPTION 'these promotions cannot be combined'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_not_combinable';
  END IF;
  IF v_sum + NEW.amount_vnd > v_list THEN
    RAISE EXCEPTION 'the discounts exceed the list price'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_over_list_price';
  END IF;
  IF NEW.voucher_id IS NOT NULL THEN
    -- 0148: one use, under the caller's voucher policies and voucher_guard.
    UPDATE public.voucher SET used_count = used_count + 1
     WHERE tenant_id = NEW.tenant_id AND id = NEW.voucher_id;
  ELSE
    UPDATE public.promotion SET times_used = times_used + 1
     WHERE tenant_id = NEW.tenant_id AND id = NEW.promotion_id;
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
-- 0051's deferred check plus ("0151"): a revision with a new manual line (an approved manual
-- discount) is held to the previous revision instead of to its own lines: same list price, agreed
-- price = previous agreed - the manual amount, every line of the previous revision copied, no
-- other new line, and the request names this revision (so one approval is one revision). This also
-- covers a previous price the owner typed without lines. Every other revision with lines keeps
-- 0051's rule: agreed = list - the sum of its lines. 23514 enrolment_discount_manual_price (DETAIL
-- with the figures) / enrolment_discount_agreed_price.
CREATE OR REPLACE FUNCTION enrolment_discount_agreed_check() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_list bigint;
  v_agreed bigint;
  v_sum bigint;
  v_manual record;      -- 0151
  v_prev record;        -- 0151
  v_new integer;        -- 0151
  v_copied integer;     -- 0151
  v_prev_lines integer; -- 0151
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.enrolment_discount d
                  WHERE d.tenant_id = NEW.tenant_id AND d.id = NEW.id) THEN
    RETURN NULL;
  END IF;
  SELECT p.list_price_vnd, p.agreed_price_vnd INTO v_list, v_agreed
    FROM public.enrolment_price p
   WHERE p.tenant_id = NEW.tenant_id AND p.enrolment_id = NEW.enrolment_id
     AND p.revision = NEW.price_revision;
  -- 0151: an approved manual discount's revision.
  SELECT d.discount_request_id, d.amount_vnd, r.price_revision AS request_revision INTO v_manual
    FROM public.enrolment_discount d
    LEFT JOIN public.discount_request r ON r.tenant_id = d.tenant_id AND r.id = d.discount_request_id
   WHERE d.tenant_id = NEW.tenant_id AND d.enrolment_id = NEW.enrolment_id
     AND d.price_revision = NEW.price_revision AND d.discount_request_id IS NOT NULL
     AND d.origin_revision IS NULL
   LIMIT 1;
  IF FOUND THEN
    SELECT p.list_price_vnd, p.agreed_price_vnd INTO v_prev
      FROM public.enrolment_price p
     WHERE p.tenant_id = NEW.tenant_id AND p.enrolment_id = NEW.enrolment_id
       AND p.revision = NEW.price_revision - 1;
    SELECT count(*) FILTER (WHERE d.origin_revision IS NULL), count(*) FILTER (WHERE d.origin_revision IS NOT NULL)
      INTO v_new, v_copied
      FROM public.enrolment_discount d
     WHERE d.tenant_id = NEW.tenant_id AND d.enrolment_id = NEW.enrolment_id
       AND d.price_revision = NEW.price_revision;
    SELECT count(*) INTO v_prev_lines
      FROM public.enrolment_discount d
     WHERE d.tenant_id = NEW.tenant_id AND d.enrolment_id = NEW.enrolment_id
       AND d.price_revision = NEW.price_revision - 1;
    IF v_prev.list_price_vnd IS NULL OR v_list IS DISTINCT FROM v_prev.list_price_vnd
       OR v_agreed IS DISTINCT FROM v_prev.agreed_price_vnd - v_manual.amount_vnd
       OR v_new <> 1 OR v_copied <> v_prev_lines
       OR v_manual.request_revision IS DISTINCT FROM NEW.price_revision THEN
      RAISE EXCEPTION 'an approved manual discount takes its amount off the previous price and keeps its lines'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_manual_price',
              DETAIL = format('list_price_vnd=%s agreed_price_vnd=%s previous_agreed_price_vnd=%s manual_vnd=%s',
                              v_list, v_agreed, v_prev.agreed_price_vnd, v_manual.amount_vnd);
    END IF;
    RETURN NULL;
  END IF;
  SELECT coalesce(sum(d.amount_vnd), 0) INTO v_sum
    FROM public.enrolment_discount d
   WHERE d.tenant_id = NEW.tenant_id AND d.enrolment_id = NEW.enrolment_id
     AND d.price_revision = NEW.price_revision;
  IF v_list IS NULL OR v_agreed IS DISTINCT FROM v_list - v_sum THEN
    RAISE EXCEPTION 'the agreed price must be the list price less the discount lines'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'enrolment_discount_agreed_price',
            DETAIL = format('list_price_vnd=%s agreed_price_vnd=%s discounts_vnd=%s', v_list, v_agreed, v_sum);
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
-- 0051's release plus ("0151"): a copied line holds no use of its own (the line it copies does).
CREATE OR REPLACE FUNCTION enrolment_discount_release() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF OLD.origin_revision IS NULL THEN  -- 0151
    UPDATE public.promotion SET times_used = greatest(times_used - 1, 0)
     WHERE tenant_id = OLD.tenant_id AND id = OLD.promotion_id;
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint

-- 5. "Price pending" ------------------------------------------------------------------------------
-- The given enrolments (at most 1000) that have a pending request, with when it was proposed, for
-- every tuition reader of the enrolment's branch (owner, branch manager, accountant, sales): the
-- enrolment page's "price pending" and the payment schedule's flag (#147 AC3). Never the amount,
-- the reason or who proposed. Definer, so sales see the flag on enrolments that are not theirs
-- (whose requests they cannot read); signed-in staff only (42501 for any other actor).
CREATE FUNCTION app_enrolment_discount_pending(p_enrolment_ids uuid[])
  RETURNS TABLE (enrolment_id uuid, requested_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'user' THEN
    RAISE EXCEPTION 'signed-in staff only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'discount_request_pending_actor';
  END IF;
  IF pg_catalog.cardinality(p_enrolment_ids) > 1000 THEN
    RAISE EXCEPTION 'at most 1000 enrolments per call' USING ERRCODE = 'program_limit_exceeded';
  END IF;
  RETURN QUERY
  SELECT r.enrolment_id, r.created_at
    FROM public.discount_request r
   WHERE r.tenant_id = public.app_current_tenant_id()
     AND r.enrolment_id = ANY (p_enrolment_ids)
     AND r.status = 'pending'
     AND public.app_can_read_tuition(r.branch_id)
   ORDER BY r.enrolment_id;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_enrolment_discount_pending(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_enrolment_discount_pending(uuid[]) TO iem_app;
--> statement-breakpoint

-- 6. Deciding -------------------------------------------------------------------------------------
-- app_discount_request_decide(request, version, 'approved' | 'declined', amount, note): SECURITY
-- INVOKER, so every write is under the caller's policies and guards. Checks, in this order:
--   42501 discount_request_decide_role  not a signed-in user;
--   22023 discount_request_input         decision not approved/declined, request or version NULL;
--   P0002 discount_request_not_found     not visible to the caller (other branch, other center,
--                                        a role that reads no request);
--   40001 discount_request_stale         version differs (reload);
--   23514 discount_request_final         not pending any more;
--   42501 discount_request_decide_role  app_discount_request_may_decide refuses;
--   23514 discount_request_note_required declining without a note.
-- Decline: status, note. Approve (amount defaults to the requested one; at most that, else 23514
-- discount_request_decided_exceeds_requested from the guard):
--   23514 discount_request_enrolment_not_active  the enrolment is finished or cancelled;
--   23514 discount_request_no_price              no current price, or no list price on it;
--   23514 discount_request_exceeds_price         more than the current agreed price;
-- then the request (approved, version + 1), the next enrolment_price revision (same list price,
-- agreed = current agreed - amount, created_by the caller), the current revision's lines copied
-- (origin_revision = where each was first saved), the manual line, and the request's
-- price_revision; the deferred checks of these rows run before returning (they are set back to
-- deferred afterwards, so a later call in the same transaction works the same way). A concurrent price
-- change of the same enrolment fails on enrolment_price_tenant_enrolment_revision_key (23505).
-- Returns the request after the decision, with the agreed prices before and after (NULL when
-- declined).
CREATE FUNCTION app_discount_request_decide(p_request_id uuid, p_version integer, p_decision text,
                                            p_amount_vnd bigint DEFAULT NULL, p_note text DEFAULT NULL)
  RETURNS TABLE (request_id uuid, enrolment_id uuid, branch_id uuid, status text,
                 requested_amount_vnd bigint, decided_amount_vnd bigint, price_revision smallint,
                 previous_agreed_price_vnd bigint, agreed_price_vnd bigint, version integer)
  LANGUAGE plpgsql VOLATILE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_req public.discount_request%ROWTYPE;
  v_user uuid := public.app_current_user_id();
  v_enrolment_status text;
  v_rev smallint;
  v_list bigint;
  v_agreed bigint;
  v_amount bigint;
  v_note text := NULLIF(pg_catalog.btrim(p_note), '');
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'user' THEN
    RAISE EXCEPTION 'discount requests are decided by signed-in staff only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'discount_request_decide_role';
  END IF;
  IF p_request_id IS NULL OR p_version IS NULL OR p_decision IS NULL
     OR p_decision NOT IN ('approved', 'declined') THEN
    RAISE EXCEPTION 'request, version and a decision (approved or declined) are required'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'discount_request_input';
  END IF;
  SELECT * INTO v_req
    FROM public.discount_request r
   WHERE r.tenant_id = public.app_current_tenant_id() AND r.id = p_request_id
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'discount request not found'
      USING ERRCODE = 'no_data_found', CONSTRAINT = 'discount_request_not_found';
  END IF;
  IF v_req.version <> p_version THEN
    RAISE EXCEPTION 'the discount request changed meanwhile'
      USING ERRCODE = 'serialization_failure', CONSTRAINT = 'discount_request_stale';
  END IF;
  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'a decided discount request is final'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'discount_request_final';
  END IF;
  IF NOT public.app_discount_request_may_decide(v_req.branch_id, v_req.requested_amount_vnd) THEN
    RAISE EXCEPTION 'only the owner decides a discount request'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'discount_request_decide_role';
  END IF;
  IF p_decision = 'declined' THEN
    IF v_note IS NULL THEN
      RAISE EXCEPTION 'declining a discount request needs a note'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'discount_request_note_required';
    END IF;
    UPDATE public.discount_request r
       SET status = 'declined', decision_note = v_note, version = r.version + 1
     WHERE r.tenant_id = v_req.tenant_id AND r.id = v_req.id;
    RETURN QUERY
    SELECT r.id, r.enrolment_id, r.branch_id, r.status, r.requested_amount_vnd, r.decided_amount_vnd,
           r.price_revision, NULL::bigint, NULL::bigint, r.version
      FROM public.discount_request r
     WHERE r.tenant_id = v_req.tenant_id AND r.id = v_req.id;
    RETURN;
  END IF;
  v_amount := coalesce(p_amount_vnd, v_req.requested_amount_vnd);
  SELECT e.status INTO v_enrolment_status
    FROM public.enrolment e
   WHERE e.tenant_id = v_req.tenant_id AND e.id = v_req.enrolment_id;
  IF v_enrolment_status IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'a discount is approved for an active enrolment'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'discount_request_enrolment_not_active';
  END IF;
  SELECT p.revision, p.list_price_vnd, p.agreed_price_vnd INTO v_rev, v_list, v_agreed
    FROM public.enrolment_price p
   WHERE p.tenant_id = v_req.tenant_id AND p.enrolment_id = v_req.enrolment_id
   ORDER BY p.revision DESC LIMIT 1;
  IF NOT FOUND OR v_list IS NULL THEN
    RAISE EXCEPTION 'a manual discount needs a current price with a list price'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'discount_request_no_price';
  END IF;
  IF v_amount > v_agreed THEN
    RAISE EXCEPTION 'a manual discount is at most the current agreed price'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'discount_request_exceeds_price',
            DETAIL = format('agreed_price_vnd=%s', v_agreed);
  END IF;
  -- The rows below are consistent only together: their commit-time checks wait until all are
  -- written (also when an earlier call in this transaction left them immediate), then run below.
  SET CONSTRAINTS discount_request_priced, enrolment_price_manual_discount, enrolment_discount_agreed_price DEFERRED;
  UPDATE public.discount_request r
     SET status = 'approved', decided_amount_vnd = v_amount, decision_note = v_note, version = r.version + 1
   WHERE r.tenant_id = v_req.tenant_id AND r.id = v_req.id;
  INSERT INTO public.enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd,
                                      agreed_price_vnd, created_by)
  VALUES (v_req.tenant_id, v_req.branch_id, v_req.enrolment_id, v_rev + 1, v_list, v_agreed - v_amount, v_user);
  INSERT INTO public.enrolment_discount (tenant_id, branch_id, enrolment_id, price_revision, promotion_id,
                                         voucher_id, discount_request_id, origin_revision, amount_vnd,
                                         condition_enrolment_id, pay_by)
  SELECT d.tenant_id, d.branch_id, d.enrolment_id, v_rev + 1, d.promotion_id, d.voucher_id,
         d.discount_request_id, coalesce(d.origin_revision, d.price_revision), d.amount_vnd,
         d.condition_enrolment_id, d.pay_by
    FROM public.enrolment_discount d
   WHERE d.tenant_id = v_req.tenant_id AND d.enrolment_id = v_req.enrolment_id AND d.price_revision = v_rev
   ORDER BY d.created_at, d.id;
  INSERT INTO public.enrolment_discount (tenant_id, branch_id, enrolment_id, price_revision,
                                         discount_request_id, amount_vnd)
  VALUES (v_req.tenant_id, v_req.branch_id, v_req.enrolment_id, v_rev + 1, v_req.id, v_amount);
  UPDATE public.discount_request r
     SET price_revision = v_rev + 1
   WHERE r.tenant_id = v_req.tenant_id AND r.id = v_req.id;
  SET CONSTRAINTS discount_request_priced, enrolment_price_manual_discount, enrolment_discount_agreed_price IMMEDIATE;
  SET CONSTRAINTS discount_request_priced, enrolment_price_manual_discount, enrolment_discount_agreed_price DEFERRED;
  RETURN QUERY
  SELECT r.id, r.enrolment_id, r.branch_id, r.status, r.requested_amount_vnd, r.decided_amount_vnd,
         r.price_revision, v_agreed, v_agreed - v_amount, r.version
    FROM public.discount_request r
   WHERE r.tenant_id = v_req.tenant_id AND r.id = v_req.id;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_discount_request_decide(uuid, integer, text, bigint, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_discount_request_decide(uuid, integer, text, bigint, text) TO iem_app;
--> statement-breakpoint

-- 7. Audit categories ----------------------------------------------------------------------------
-- 0149's function plus the discount family ("0151").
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
                             'pay_report.exported')
             THEN 'pay'
           WHEN p_action IN ('commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted',
                             'commission_statement.built', 'commission_statement.discarded',
                             'commission_statement.approved', 'commission_statement.exported',
                             'sales_target.set', 'sales_target.cleared',
                             'commission_report.exported')
             THEN 'commission'
           WHEN p_action IN ('promotion.created', 'promotion.updated', 'promotion.activated',
                             'promotion.withdrawn', 'promotion.deleted')
             THEN 'promotion'
           WHEN p_action IN ('discount_request.proposed', 'discount_request.approved',     -- 0151
                             'discount_request.declined', 'discount_request.withdrawn')     -- 0151
             THEN 'discount'                                                                 -- 0151
         END $$;
--> statement-breakpoint
-- 0079's function plus the discount family ("0151"): owner, branch manager and accountant of the
-- entry's branch (the readers of every request there; sales read only their own enrolments'
-- requests, so not the branch's entries).
CREATE OR REPLACE FUNCTION app_can_read_audit_category(p_category text, p_branch_id uuid) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE
  AS $$ SELECT CASE
           WHEN p_category IS NULL THEN true
           WHEN p_category = 'tuition' AND p_branch_id IS NOT NULL
             THEN public.app_can_read_tuition(p_branch_id)
           WHEN p_branch_id IS NOT NULL AND NOT coalesce(public.app_branch_allowed(p_branch_id), false)
             THEN false
           WHEN public.app_current_actor_type() IS DISTINCT FROM 'user' THEN false
           WHEN p_branch_id IS NULL AND coalesce(cardinality(public.app_current_branch_ids()), 0) = 0
             THEN false
           ELSE coalesce(public.app_current_role() = ANY (CASE p_category
                  WHEN 'tuition' THEN ARRAY['owner', 'branch_manager', 'accountant', 'sales']
                  WHEN 'pay' THEN ARRAY['owner', 'branch_manager', 'accountant', 'hr']
                  WHEN 'commission' THEN ARRAY['owner', 'branch_manager', 'accountant']
                  WHEN 'promotion' THEN ARRAY['owner']
                  WHEN 'discount' THEN ARRAY['owner', 'branch_manager', 'accountant'] -- 0151
                END), false)
         END $$;
