ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "follow_up_task" DROP CONSTRAINT "follow_up_task_kind_check";--> statement-breakpoint
ALTER TABLE "notification" DROP CONSTRAINT "notification_kind_check";--> statement-breakpoint
ALTER TABLE "referral" DROP CONSTRAINT "referral_reward_check";--> statement-breakpoint
ALTER TABLE "follow_up_task" ADD COLUMN "referral_id" uuid;--> statement-breakpoint
ALTER TABLE "referral" ADD COLUMN "reward_voucher_id" uuid;--> statement-breakpoint
ALTER TABLE "follow_up_task" ADD CONSTRAINT "follow_up_task_referral_fk" FOREIGN KEY ("tenant_id","referral_id") REFERENCES "public"."referral"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "referral" ADD CONSTRAINT "referral_reward_voucher_fk" FOREIGN KEY ("tenant_id","reward_voucher_id","branch_id") REFERENCES "public"."voucher"("tenant_id","id","branch_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "follow_up_task_tenant_referral_key" ON "follow_up_task" USING btree ("tenant_id","referral_id") WHERE "follow_up_task"."referral_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "referral_tenant_reward_voucher_key" ON "referral" USING btree ("tenant_id","reward_voucher_id") WHERE "referral"."reward_voucher_id" is not null;--> statement-breakpoint
CREATE INDEX "referral_tenant_recorded_idx" ON "referral" USING btree ("tenant_id","created_at") WHERE "referral"."status" = 'recorded';--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'message_setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'follow_up_task.escalated', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'renewal.reminder_previewed', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used', 'makeup_credit.released', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'class.student_moved', 'usage.recalculated', 'waiting_list.added', 'waiting_list.withdrawn', 'waiting_list.offered', 'waiting_list.offer_cleared', 'waiting_list.placed', 'class.opening_confirmed', 'class.next_level_confirmed', 'message_template.saved', 'message_template.reset', 'message.approved', 'message.discarded', 'placement_test.booked', 'placement_test.cancelled', 'placement_test.result_saved', 'placement_test.result_removed', 'voucher.created', 'voucher.updated', 'voucher.withdrawn', 'voucher.deleted', 'enrolment_gift.recorded', 'enrolment_gift.given', 'enrolment_gift.removed', 'referral.recorded', 'referral.guardian_changed', 'referral.removed', 'referral.rewarded', 'referral.list_viewed'));--> statement-breakpoint
ALTER TABLE "follow_up_task" ADD CONSTRAINT "follow_up_task_referral_check" CHECK (("follow_up_task"."kind" = 'referral') = ("follow_up_task"."referral_id" is not null));--> statement-breakpoint
ALTER TABLE "follow_up_task" ADD CONSTRAINT "follow_up_task_kind_check" CHECK ("follow_up_task"."kind" in ('overdue', 'renewal', 'referral'));--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_kind_check" CHECK ("notification"."kind" in ('leave.requested', 'leave.withdrawn', 'leave.approved', 'leave.declined', 'waiting_list.minimum_reached', 'tuition.overdue_escalated', 'referral.rewarded'));--> statement-breakpoint
ALTER TABLE "referral" ADD CONSTRAINT "referral_reward_check" CHECK (("referral"."reward_kind" is null or "referral"."reward_kind" in ('discount', 'gift'))
          and ("referral"."reward_value_vnd" is null or "referral"."reward_value_vnd" between 0 and 999999999999)
          and ("referral"."reward_note" is null or char_length("referral"."reward_note") between 1 and 500)
          and ("referral"."status" = 'rewarded'
               or ("referral"."reward_kind" is null and "referral"."reward_value_vnd" is null and "referral"."reward_note" is null
                   and "referral"."reward_voucher_id" is null))
          and ("referral"."status" = 'recorded' or "referral"."reward_kind" is not null)
          and ("referral"."reward_kind" is distinct from 'discount'
               or ("referral"."reward_value_vnd" > 0 and "referral"."reward_voucher_id" is not null))
          and ("referral"."reward_voucher_id" is null or "referral"."reward_kind" = 'discount'));--> statement-breakpoint
-- ===== #149 hand-written part ==================================================================
-- Referral rewards (issue #149, slice D; spec 05 "Referrals"; defaults rows 10 and 142;
-- architecture.md §4 "Migrated: referral rewards (#149)"). Above: generated by drizzle-kit from
-- src/db/schema.ts:
--   * referral.reward_voucher_id, FK (tenant_id, reward_voucher_id, branch_id) -> voucher
--     (tenant_id, id, branch_id) (the reward voucher is at the referral's own branch), the partial
--     unique index referral_tenant_reward_voucher_key (one referral per voucher; also the FK's
--     index) and the partial index referral_tenant_recorded_idx (the reward job's scan);
--   * referral_reward_check replaced: a `discount` reward names its voucher and a voucher only goes
--     with a `discount`; a `gift` no longer needs a note (the job records the tenant's reward kind,
--     the gift itself is handed over through the follow-up task); a recorded referral has no voucher;
--   * follow_up_task.referral_id, FK (tenant_id, referral_id) -> referral (tenant_id, id), the
--     partial unique index follow_up_task_tenant_referral_key (one task per referral) and
--     follow_up_task_referral_check (kind 'referral' <=> referral_id set); kind 'referral' added to
--     follow_up_task_kind_check;
--   * notification kind referral.rewarded (entity: the follow-up task);
--   * the audit action list: 0148's plus referral.recorded | guardian_changed | removed | rewarded |
--     list_viewed (all `tuition`, section 6).
-- No backfill: no code has rewarded a referral before this migration (the 0055 contract allowed a
-- staff or system UPDATE, which no service used); a rewarded `discount` row without a voucher would
-- make the new CHECK fail loudly here, which is what we want.
--
-- Hand-written below:
--   1. Settings readers (definer-internal, no app EXECUTE; a missing or invalid value reads as the
--      registry default, as the 0055 readers, because they run inside the job):
--      app_referral_reward_kind() ('gift' | 'discount', default 'gift'),
--      app_referral_reward_discount_vnd() (1000..100000000, default 200000),
--      app_referral_reward_valid_days() (7..730, default 180).
--   2. referral_guard: 0055's body plus ("0149"):
--      * insert: reward_voucher_id forced NULL; refused once the referred student has a payment that
--        is not voided (23514 referral_student_paid): a referral is recorded before the first payment,
--        which is the payment that rewards it (defaults row 10);
--      * the move to `rewarded` is the reward job's only (current_user = the owner role, i.e. inside
--        app_referral_reward_pending, AND the system actor; 42501 referral_reward_by_job otherwise),
--        so the reward always follows the tenant's settings and a discount always has its voucher;
--      * a rewarded referral also keeps its reward_voucher_id (referral_rewarded_final).
--   3. voucher_insert: the owner (as before) or the system actor inside a definer (the reward job).
--   4. follow_up_task_guard: 0136's body plus ("0149"): kind 'referral' is inserted only inside a
--      definer (the reward job), like overdue tasks (42501 follow_up_task_kind); referral_id never
--      changes (follow_up_task_immutable).
--   5. app_referral_reward_pending(p_limit): the reward job (system actor only).
--   6. app_audit_action_category: 0148's body plus the five referral actions as `tuition`.
--
-- Unchanged on purpose: the referral policies of 0055 (read: tuition roles of the branch or the
-- system actor; insert: student-record writers; update: the same or the system actor, now narrowed
-- by the guard; delete: owner or branch manager while recorded), the follow-up task policies (a
-- referral task is read like an overdue task: owner, branch managers and accountants of the branch,
-- sales only their own; HR and teachers never), voucher_guard, enrolment_discount_guard (a reward
-- voucher is used at enrolment exactly like any voucher, #148).
--
-- Numbering: journal idx 116 (`when` 1796956000000), tag 0149_referral_rewards, after
-- 0148_voucher_discounts (idx 115); snapshot 0149_snapshot.json chained after 0148_snapshot.json.
-- Rollback: drizzle/down/0149_referral_rewards.sql (refuses while a rewarded referral, a referral
-- task, a referral notification or a referral.* audit entry exists).
--
-- Functions this migration replaces (a later migration that replaces one carries the "0149" lines
-- into its body; its down script restores this body):
--   referral_guard()                  (0055's body + "0149")
--   follow_up_task_guard()            (0136's body + "0149")
--   app_audit_action_category(text)   (0148's body + "0149")

-- 1. Settings readers --------------------------------------------------------------------------
-- referrals.reward_kind: JSON string 'gift' (default) or 'discount' (defaults row 10, a guess).
CREATE FUNCTION app_referral_reward_kind() RETURNS text
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_value jsonb;
BEGIN
  SELECT s.value INTO v_value FROM public.tenant_setting s
   WHERE s.tenant_id = public.app_current_tenant_id() AND s.key = 'referrals.reward_kind';
  IF v_value IS NULL OR pg_catalog.jsonb_typeof(v_value) <> 'string'
     OR (v_value #>> '{}') NOT IN ('gift', 'discount') THEN
    RETURN 'gift';
  END IF;
  RETURN v_value #>> '{}';
END
$$;
--> statement-breakpoint
-- referrals.reward_discount_vnd: JSON whole number 1000..100000000, default 200000 (a guess).
CREATE FUNCTION app_referral_reward_discount_vnd() RETURNS bigint
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_value jsonb;
  v_num numeric;
BEGIN
  SELECT s.value INTO v_value FROM public.tenant_setting s
   WHERE s.tenant_id = public.app_current_tenant_id() AND s.key = 'referrals.reward_discount_vnd';
  IF v_value IS NULL OR pg_catalog.jsonb_typeof(v_value) <> 'number' THEN
    RETURN 200000;
  END IF;
  v_num := (v_value #>> '{}')::numeric;
  IF v_num <> pg_catalog.trunc(v_num) OR v_num NOT BETWEEN 1000 AND 100000000 THEN
    RETURN 200000;
  END IF;
  RETURN v_num::bigint;
END
$$;
--> statement-breakpoint
-- referrals.reward_valid_days: JSON whole number 7..730, default 180 (a guess).
CREATE FUNCTION app_referral_reward_valid_days() RETURNS integer
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_value jsonb;
  v_num numeric;
BEGIN
  SELECT s.value INTO v_value FROM public.tenant_setting s
   WHERE s.tenant_id = public.app_current_tenant_id() AND s.key = 'referrals.reward_valid_days';
  IF v_value IS NULL OR pg_catalog.jsonb_typeof(v_value) <> 'number' THEN
    RETURN 180;
  END IF;
  v_num := (v_value #>> '{}')::numeric;
  IF v_num <> pg_catalog.trunc(v_num) OR v_num NOT BETWEEN 7 AND 730 THEN
    RETURN 180;
  END IF;
  RETURN v_num::integer;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_referral_reward_kind(), app_referral_reward_discount_vnd(),
  app_referral_reward_valid_days() FROM PUBLIC;
--> statement-breakpoint

-- 2. referral_guard ----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION referral_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.status := 'recorded';
    NEW.reward_kind := NULL;
    NEW.reward_value_vnd := NULL;
    NEW.reward_note := NULL;
    NEW.reward_voucher_id := NULL; -- 0149
    NEW.rewarded_at := NULL;
    NEW.rewarded_by := NULL;
    NEW.created_by := public.app_current_user_id();
    NEW.created_at := pg_catalog.now();
    NEW.updated_at := pg_catalog.now();
    -- Writers the policies refuse anyway are left to them (42501), so the guard's reads of rows they
    -- cannot see never turn a permission failure into a misleading check failure.
    IF NOT (public.app_can_write_student_records() AND public.app_branch_allowed(NEW.branch_id)) THEN
      RETURN NEW;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.student s
                    WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.student_id AND s.branch_id = NEW.branch_id) THEN
      RAISE EXCEPTION 'a referral is recorded at the referred student''s branch'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'referral_student_branch';
    END IF;
    -- 0149: before the referred student's first payment (the one that rewards it, defaults row 10).
    -- The writers (owner, branch manager, sales of the branch) read the branch's payments.
    IF EXISTS (SELECT 1 FROM public.payment p
                 JOIN public.enrolment e ON e.tenant_id = p.tenant_id AND e.id = p.enrolment_id
                WHERE p.tenant_id = NEW.tenant_id AND e.student_id = NEW.student_id
                  AND p.voided_at IS NULL) THEN
      RAISE EXCEPTION 'a referral is recorded before the referred student''s first payment'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'referral_student_paid';
    END IF;
  ELSE
    IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.student_id, NEW.created_by, NEW.created_at)
       IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.student_id, OLD.created_by, OLD.created_at) THEN
      RAISE EXCEPTION 'a referral''s student and branch never change'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'referral_immutable';
    END IF;
    IF OLD.status = 'rewarded' THEN
      IF (NEW.status, NEW.referring_guardian_id, NEW.reward_kind, NEW.reward_value_vnd, NEW.reward_note,
          NEW.reward_voucher_id) -- 0149
         IS DISTINCT FROM (OLD.status, OLD.referring_guardian_id, OLD.reward_kind, OLD.reward_value_vnd, OLD.reward_note,
                           OLD.reward_voucher_id) THEN -- 0149
        RAISE EXCEPTION 'a rewarded referral is final'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'referral_rewarded_final';
      END IF;
      NEW.rewarded_at := OLD.rewarded_at;
      NEW.rewarded_by := OLD.rewarded_by;
      RETURN NEW;
    END IF;
    IF NEW.status = 'rewarded' THEN
      -- 0149: only the reward job (app_referral_reward_pending: the owner role, system actor).
      IF current_user IS DISTINCT FROM 'iem_owner'
         OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
        RAISE EXCEPTION 'a referral is rewarded by the reward job only'
          USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'referral_reward_by_job';
      END IF;
      NEW.rewarded_at := pg_catalog.now();
      NEW.rewarded_by := public.app_current_user_id();
    ELSE
      NEW.rewarded_at := NULL;
      NEW.rewarded_by := NULL;
    END IF;
    IF NEW.referring_guardian_id IS NOT DISTINCT FROM OLD.referring_guardian_id THEN
      RETURN NEW;
    END IF;
  END IF;
  IF EXISTS (SELECT 1 FROM public.student_guardian sg
              WHERE sg.tenant_id = NEW.tenant_id AND sg.student_id = NEW.student_id
                AND sg.guardian_id = NEW.referring_guardian_id) THEN
    RAISE EXCEPTION 'a student''s own guardian cannot refer them'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'referral_own_guardian';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint

-- 3. voucher_insert ----------------------------------------------------------------------------
-- 0055: the owner only. 0149: also the system actor inside a definer (current_user = the owner
-- role), i.e. app_referral_reward_pending creating a referral's single-use voucher. The app role
-- under the system actor still cannot insert a voucher directly.
ALTER POLICY voucher_insert ON voucher
  WITH CHECK ((app_current_role() = 'owner' AND app_current_actor_type() = 'user')
              OR (app_current_actor_type() = 'system' AND current_user = 'iem_owner'));
--> statement-breakpoint

-- 4. follow_up_task_guard ----------------------------------------------------------------------
CREATE OR REPLACE FUNCTION follow_up_task_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_role text := public.app_current_role();
  v_system boolean := coalesce(public.app_current_actor_type() = 'system', false);
  v_definer boolean := current_user = 'iem_owner'; -- 0063
BEGIN
  IF TG_OP = 'INSERT' AND NEW.kind IN ('overdue', 'referral') -- 0149: 'referral'
     AND current_user IS DISTINCT FROM 'iem_owner' THEN
    RAISE EXCEPTION 'overdue and referral tasks are opened by their jobs only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'follow_up_task_kind';
  END IF;
  IF NEW.assigned_user_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.assigned_user_id IS DISTINCT FROM OLD.assigned_user_id)
     AND NOT (CASE WHEN NEW.kind = 'renewal' THEN public.app_renewal_assignable(NEW.assigned_user_id, NEW.branch_id) -- 0063
                   ELSE public.app_follow_up_assignable(NEW.assigned_user_id, NEW.branch_id) END) THEN
    RAISE EXCEPTION 'a task is assigned to an active tuition role of its branch'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'follow_up_task_assignee';
  END IF;
  IF TG_OP = 'INSERT' THEN
    -- 0063: a renewal task follows up an open renewal.
    IF NEW.kind = 'renewal' AND NOT EXISTS (SELECT 1 FROM public.renewal r
                                             WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.renewal_id
                                               AND r.status IN ('due', 'reminded')) THEN
      RAISE EXCEPTION 'a renewal task follows up an open renewal'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'follow_up_task_renewal_closed';
    END IF;
    NEW.status := 'open';
    NEW.outcome := NULL;
    NEW.outcome_at := NULL;
    NEW.outcome_by := NULL;
    NEW.done_at := NULL;
    NEW.done_by := NULL;
    NEW.closed_at := NULL;
    NEW.escalated_at := NULL; -- 0136
    NEW.created_by := public.app_current_user_id();
    NEW.created_at := pg_catalog.now();
    NEW.updated_at := pg_catalog.now();
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.enrolment_id, NEW.student_id, NEW.kind, NEW.overdue_since,
      NEW.renewal_id, NEW.referral_id, NEW.created_by, NEW.created_at) -- 0149: referral_id
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.enrolment_id, OLD.student_id, OLD.kind,
                       OLD.overdue_since, OLD.renewal_id, OLD.referral_id, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'a follow-up task keeps its enrolment and kind'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'follow_up_task_immutable';
  END IF;
  IF OLD.status <> 'open' THEN
    RAISE EXCEPTION 'a done or closed task does not change'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'follow_up_task_final';
  END IF;
  IF NEW.kind = 'overdue' AND NEW.status = 'done'
     AND NEW.overdue_since > (SELECT (pg_catalog.now() AT TIME ZONE t.time_zone)::date
                                FROM public.tenant t WHERE t.id = NEW.tenant_id) THEN
    RAISE EXCEPTION 'an overdue task is not done before its instalment is overdue'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'follow_up_task_not_yet_overdue';
  END IF;
  IF v_role = 'sales' AND NOT v_definer
     AND (NEW.assigned_user_id IS DISTINCT FROM OLD.assigned_user_id
          OR NEW.due_on IS DISTINCT FROM OLD.due_on OR NEW.status = 'closed') THEN
    RAISE EXCEPTION 'sales record the outcome and mark their own task done only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'follow_up_task_sales';
  END IF;
  IF NEW.status = 'closed' AND NOT (v_system OR v_definer OR coalesce(v_role IN ('owner', 'branch_manager', 'accountant'), false)) THEN
    RAISE EXCEPTION 'tasks are closed by the system or a manager'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'follow_up_task_sales';
  END IF;
  -- 0136: escalated_at is set once, by the escalation definer under the system actor (stamped
  -- here), and never changes afterwards.
  IF NEW.escalated_at IS DISTINCT FROM OLD.escalated_at THEN
    IF NOT (OLD.escalated_at IS NULL AND NEW.escalated_at IS NOT NULL AND NEW.kind = 'overdue'
            AND v_definer AND v_system) THEN
      RAISE EXCEPTION 'an overdue task is escalated once, by the overdue job'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'follow_up_task_escalation';
    END IF;
    NEW.escalated_at := pg_catalog.now();
  END IF;
  IF NEW.outcome IS DISTINCT FROM OLD.outcome THEN
    NEW.outcome_at := pg_catalog.now();
    NEW.outcome_by := public.app_current_user_id();
  ELSE
    NEW.outcome_at := OLD.outcome_at;
    NEW.outcome_by := OLD.outcome_by;
  END IF;
  NEW.done_at := CASE WHEN NEW.status = 'done' THEN pg_catalog.now() END;
  NEW.done_by := CASE WHEN NEW.status = 'done' THEN public.app_current_user_id() END;
  NEW.closed_at := CASE WHEN NEW.status = 'closed' THEN pg_catalog.now() END;
  RETURN NEW;
END
$$;
--> statement-breakpoint

-- 5. The reward job (#149 AC2) -----------------------------------------------------------------
-- app_referral_reward_pending(p_limit) is called by the worker's referral.reward job
-- (src/jobs/referral-reward.ts, every 5 minutes, per active tenant under withSystemActor, only
-- while FEATURE_REFERRALS is on). System actor only (42501 referral_reward_actor); p_limit 1..10000
-- (22023). Takes the per-tenant advisory lock `referral_reward:<tenant>`, then handles up to
-- p_limit `recorded` referrals (oldest first; rows locked by a staff edit are skipped and taken
-- next run) whose referred student has a payment that is not voided and not imported (the first by
-- paid_at, created_at, id is the trigger: defaults row 10). Each one, in this transaction:
-- * reward kind = referrals.reward_kind. `discount`: a single-use voucher (amount
--   referrals.reward_discount_vnd, usage limit 1, expires referrals.reward_valid_days after today
--   in the tenant's time zone, code 'GT-' + 10 random hex characters, retried on the rare clash) at
--   the referral's branch, for the referring family's next enrolment (#148's voucher path, so the
--   same caps and combinability apply); `gift`: no voucher;
-- * the referral moves to `rewarded` with reward_kind, reward_value_vnd (the discount; NULL for a
--   gift), reward_voucher_id; rewarded_at stamped, rewarded_by NULL (referral_guard);
-- * a follow-up task of kind 'referral' on the referred student's paying enrolment (its branch),
--   due today, assigned to the referring family's salesperson: the credited salesperson of the
--   newest enrolment of another student of the referring guardian, else the salesperson of the
--   newest lead of such a student, else the paying enrolment's credited salesperson; each only if
--   app_follow_up_assignable at the task's branch, else unassigned (the branch's managers see it);
-- * a referral.rewarded notification for the assignee, if any.
-- Returns one row per rewarded referral (ids, kind and value, never a name, phone or voucher code)
-- for the job's referral.rewarded audit entries. A failure rolls the tenant's batch back and is
-- re-raised with its SQLSTATE and constraint and a message naming only the referral id.
CREATE FUNCTION app_referral_reward_pending(p_limit integer)
  RETURNS TABLE (referral_id uuid, branch_id uuid, student_id uuid, referring_guardian_id uuid,
                 payment_id uuid, reward_kind text, reward_value_vnd bigint, voucher_id uuid,
                 follow_up_task_id uuid, assigned_user_id uuid)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_today date;
  v_kind text;
  v_amount bigint;
  v_days integer;
  v_voucher uuid;
  v_task uuid;
  v_assignee uuid;
  v_attempt integer;
  v_current uuid;
  v_state text;
  v_constraint text;
  r record;
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'referrals are rewarded by the system job only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'referral_reward_actor';
  END IF;
  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 10000 THEN
    RAISE EXCEPTION 'the batch size must be 1 to 10000' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('referral_reward:' || v_tenant::text, 0));
  SELECT (pg_catalog.now() AT TIME ZONE t.time_zone)::date INTO v_today
    FROM public.tenant t WHERE t.id = v_tenant;
  v_kind := public.app_referral_reward_kind();
  v_amount := public.app_referral_reward_discount_vnd();
  v_days := public.app_referral_reward_valid_days();
  BEGIN
    FOR r IN
      SELECT f.id, f.branch_id, f.student_id, f.referring_guardian_id,
             pay.id AS payment_id, pay.enrolment_id, pay.branch_id AS task_branch_id, pay.salesperson_user_id
        FROM public.referral f
        CROSS JOIN LATERAL (
          SELECT p.id, p.enrolment_id, p.branch_id, e.salesperson_user_id
            FROM public.payment p
            JOIN public.enrolment e ON e.tenant_id = p.tenant_id AND e.id = p.enrolment_id
           WHERE p.tenant_id = v_tenant AND e.student_id = f.student_id
             AND p.voided_at IS NULL AND p.import_job_id IS NULL
           ORDER BY p.paid_at, p.created_at, p.id
           LIMIT 1) pay
       WHERE f.tenant_id = v_tenant AND f.status = 'recorded'
       ORDER BY f.created_at, f.id
       LIMIT p_limit
         FOR UPDATE OF f SKIP LOCKED
    LOOP
      v_current := r.id;
      -- The referring family's salesperson, holding the task's branch.
      SELECT e2.salesperson_user_id INTO v_assignee
        FROM public.student_guardian sg
        JOIN public.enrolment e2 ON e2.tenant_id = sg.tenant_id AND e2.student_id = sg.student_id
       WHERE sg.tenant_id = v_tenant AND sg.guardian_id = r.referring_guardian_id
         AND sg.student_id <> r.student_id AND e2.salesperson_user_id IS NOT NULL
         AND public.app_follow_up_assignable(e2.salesperson_user_id, r.task_branch_id)
       ORDER BY e2.created_at DESC, e2.id DESC
       LIMIT 1;
      IF v_assignee IS NULL THEN
        SELECT l.assigned_user_id INTO v_assignee
          FROM public.student_guardian sg
          JOIN public.lead l ON l.tenant_id = sg.tenant_id AND l.student_id = sg.student_id
         WHERE sg.tenant_id = v_tenant AND sg.guardian_id = r.referring_guardian_id
           AND sg.student_id <> r.student_id AND l.assigned_user_id IS NOT NULL
           AND public.app_follow_up_assignable(l.assigned_user_id, r.task_branch_id)
         ORDER BY l.created_at DESC, l.student_id DESC
         LIMIT 1;
      END IF;
      IF v_assignee IS NULL AND r.salesperson_user_id IS NOT NULL
         AND public.app_follow_up_assignable(r.salesperson_user_id, r.task_branch_id) THEN
        v_assignee := r.salesperson_user_id;
      END IF;
      v_voucher := NULL;
      IF v_kind = 'discount' THEN
        v_voucher := pg_catalog.gen_random_uuid();
        v_attempt := 0;
        LOOP
          v_attempt := v_attempt + 1;
          BEGIN
            INSERT INTO public.voucher (id, tenant_id, branch_id, code, discount_type, percent_bp, amount_vnd,
                                        expires_on, usage_limit, status)
            VALUES (v_voucher, v_tenant, r.branch_id,
                    'GT-' || pg_catalog.upper(pg_catalog.substr(pg_catalog.replace(pg_catalog.gen_random_uuid()::text, '-', ''), 1, 10)),
                    'amount', NULL, v_amount, v_today + v_days, 1, 'active');
            EXIT;
          EXCEPTION WHEN unique_violation THEN
            IF v_attempt >= 5 THEN
              RAISE;
            END IF;
          END;
        END LOOP;
      END IF;
      UPDATE public.referral f
         SET status = 'rewarded', reward_kind = v_kind,
             reward_value_vnd = CASE WHEN v_kind = 'discount' THEN v_amount END,
             reward_voucher_id = v_voucher, version = f.version + 1
       WHERE f.tenant_id = v_tenant AND f.id = r.id;
      v_task := pg_catalog.gen_random_uuid();
      INSERT INTO public.follow_up_task (id, tenant_id, branch_id, enrolment_id, student_id, kind, referral_id,
                                         assigned_user_id, due_on)
      VALUES (v_task, v_tenant, r.task_branch_id, r.enrolment_id, r.student_id, 'referral', r.id,
              v_assignee, v_today);
      IF v_assignee IS NOT NULL THEN
        INSERT INTO public.notification (tenant_id, recipient_user_id, kind, entity_type, entity_id)
        VALUES (v_tenant, v_assignee, 'referral.rewarded', 'follow_up_task', v_task);
      END IF;
      referral_id := r.id;
      branch_id := r.branch_id;
      student_id := r.student_id;
      referring_guardian_id := r.referring_guardian_id;
      payment_id := r.payment_id;
      reward_kind := v_kind;
      reward_value_vnd := CASE WHEN v_kind = 'discount' THEN v_amount END;
      voucher_id := v_voucher;
      follow_up_task_id := v_task;
      assigned_user_id := v_assignee;
      RETURN NEXT;
    END LOOP;
  EXCEPTION WHEN OTHERS THEN
    GET STACKED DIAGNOSTICS v_state = RETURNED_SQLSTATE, v_constraint = CONSTRAINT_NAME;
    IF v_current IS NULL THEN
      RAISE;
    END IF;
    RAISE EXCEPTION 'referral reward % failed', v_current
      USING ERRCODE = v_state, CONSTRAINT = coalesce(v_constraint, '');
  END;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_referral_reward_pending(integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_referral_reward_pending(integer) TO iem_app;
--> statement-breakpoint

-- 6. app_audit_action_category -----------------------------------------------------------------
-- 0148's function plus the #149 referral actions (tuition: the referral readers are the tuition
-- readers of the referral's branch).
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
         END $$;
