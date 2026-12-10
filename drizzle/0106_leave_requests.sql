CREATE TABLE "notification" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"recipient_user_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" uuid NOT NULL,
	"read_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notification_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "notification_kind_check" CHECK ("notification"."kind" in ('leave.requested', 'leave.withdrawn')),
	CONSTRAINT "notification_entity_type_check" CHECK ("notification"."entity_type" in ('leave_request_part'))
);
--> statement-breakpoint
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "leave_request" ADD COLUMN "starts_time" time;--> statement-breakpoint
ALTER TABLE "leave_request" ADD COLUMN "ends_time" time;--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_recipient_fk" FOREIGN KEY ("tenant_id","recipient_user_id") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "notification_tenant_recipient_created_idx" ON "notification" USING btree ("tenant_id","recipient_user_id","created_at");--> statement-breakpoint
CREATE INDEX "notification_tenant_recipient_unread_idx" ON "notification" USING btree ("tenant_id","recipient_user_id") WHERE "notification"."read_at" is null;--> statement-breakpoint
CREATE INDEX "notification_tenant_entity_idx" ON "notification" USING btree ("tenant_id","entity_type","entity_id");--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn'));--> statement-breakpoint
ALTER TABLE "leave_request" ADD CONSTRAINT "leave_request_times_check" CHECK (("leave_request"."ends_time" is null or "leave_request"."ends_time" > time '00:00')
          and ("leave_request"."ends_on" > "leave_request"."starts_on" or "leave_request"."starts_time" is null or "leave_request"."ends_time" is null or "leave_request"."ends_time" > "leave_request"."starts_time"));--> statement-breakpoint
-- ===== #104 hand-written part ==================================================================
-- Teacher leave requests (#104, slice C). Builds on 0086 (#76): leave_request, leave_request_part,
-- their policies, guards, the withdrawal lock and app_leave_request_parts() are unchanged.
--
-- In short:
-- 1. Part days (AC1): leave_request.starts_time (on the first day) and ends_time (on the last day),
--    local times, NULL = the whole day (generated above, leave_request_times_check). The app has no
--    INSERT or UPDATE grant on them (only app_leave_request_submit writes a request). The leave
--    covers [starts_on + starts_time, ends_on + ends_time) in the tenant's zone:
--    app_leave_bounds(date, date, time, time), a new overload (the two-argument one stays).
--    leave_request_part_busy_sync is redefined to use it, so an approved part day blocks only those
--    hours (defaults row 245). Its down script restores 0086's text.
-- 2. In-app notifications (AC2, AC3): the notification table (generated above): recipient (a staff
--    login), kind, the row it is about; no text. Tenant-level; read and marked read only by the
--    recipient; written only by the definers below (no app INSERT grant).
-- 3. app_leave_request_submit gains the two times (the 0086 four-argument form is dropped) and
--    notifies the managers of each part's branch (owners when the branch has no active manager;
--    never the submitter; defaults rows 54 and 246). app_leave_request_sessions() lists the same
--    sessions before submitting (AC1); both use one internal query, app_leave_sessions().
-- 4. Withdrawal (AC4): who may withdraw is unchanged (the teacher, or the owner or HR holding the
--    home branch; leave_request_withdraw, 0086). New: the managers of the branch of every part not
--    declined are notified (leave_request_withdraw_notify). Parts keep their status: a pending
--    part of a withdrawn request reads as withdrawn (the part guard already freezes it).
-- 5. Audit actions leave.requested and leave.withdrawn (the CHECK above, generated from
--    AUDIT_ACTIONS). Not restricted, so app_audit_action_category is unchanged.
--
-- Rollback: drizzle/down/0106_leave_requests.sql. It refuses while audit_log holds a leave.* entry
-- or a part-day leave exists (it would silently become whole days), then drops the notification
-- table with its rows, the new functions and triggers and the two columns, restores 0086's
-- app_leave_request_submit and leave_request_part_busy_sync verbatim and 0105's audit action list.
-- Deploy the previous app first: the #104 service calls the six-argument submit.

-- ===== 2. notification: RLS and grants ========================================================
-- Tenant-level (no branch_id): a recipient sees their own rows whatever branch the event is at;
-- the row holds only ids, the screen reads the entity under that entity's own policies.
ALTER TABLE notification ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE notification FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_isolation ON notification
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());
--> statement-breakpoint
CREATE POLICY notification_recipient_read ON notification AS RESTRICTIVE FOR SELECT
  USING (coalesce(recipient_user_id = app_current_user_id(), false));
--> statement-breakpoint
CREATE POLICY notification_recipient_update ON notification AS RESTRICTIVE FOR UPDATE
  USING (coalesce(recipient_user_id = app_current_user_id(), false))
  WITH CHECK (coalesce(recipient_user_id = app_current_user_id(), false));
--> statement-breakpoint
GRANT SELECT ON notification TO iem_app;
--> statement-breakpoint
GRANT UPDATE (read_at) ON notification TO iem_app;
--> statement-breakpoint

-- ===== 1. Part days ===========================================================================
-- The instants of a leave: [first day + start time (00:00 when NULL), last day + end time (the
-- next day 00:00 when NULL)) in the tenant's time zone. NULL without a tenant context.
CREATE FUNCTION app_leave_bounds(p_starts_on date, p_ends_on date, p_starts_time time, p_ends_time time)
  RETURNS TABLE (starts_at timestamptz, ends_at timestamptz)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT ((p_starts_on + coalesce(p_starts_time, time '00:00')) AT TIME ZONE t.time_zone),
               ((CASE WHEN p_ends_time IS NULL THEN (p_ends_on + 1)::timestamp
                      ELSE p_ends_on + p_ends_time END) AT TIME ZONE t.time_zone)
          FROM public.tenant t WHERE t.id = public.app_current_tenant_id() $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_leave_bounds(date, date, time, time) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_leave_bounds(date, date, time, time) TO iem_app;
--> statement-breakpoint
-- 0086's function with one change: the slot covers the request's hours (part days), not always
-- whole days.
CREATE OR REPLACE FUNCTION leave_request_part_busy_sync() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_from timestamptz;
  v_to timestamptz;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.status = OLD.status THEN
    RETURN NULL;
  END IF;
  IF TG_OP IN ('UPDATE', 'DELETE') THEN
    DELETE FROM public.teacher_busy_slot b
     WHERE b.tenant_id = OLD.tenant_id AND b.source_type = 'leave_request_part' AND b.source_id = OLD.id;
  END IF;
  IF TG_OP IN ('INSERT', 'UPDATE') AND NEW.status = 'approved' THEN
    SELECT lb.starts_at, lb.ends_at INTO v_from, v_to
      FROM public.leave_request r
      CROSS JOIN LATERAL public.app_leave_bounds(r.starts_on, r.ends_on, r.starts_time, r.ends_time) lb
     WHERE r.tenant_id = NEW.tenant_id AND r.id = NEW.leave_request_id AND r.status = 'active';
    IF v_from IS NOT NULL THEN
      INSERT INTO public.teacher_busy_slot
        (tenant_id, teacher_id, branch_id, starts_at, ends_at, source_type, source_id)
      VALUES (NEW.tenant_id, NEW.teacher_id, NEW.branch_id, v_from, v_to, 'leave_request_part', NEW.id);
    END IF;
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint

-- ===== 3. Internal helpers (owner role only; never granted to the app) =========================
-- app_leave_request_check(teacher, first day, last day, start time, end time)
--   -> (home_branch_id, starts_at, ends_at): the caller and argument checks of a leave request,
--   shared by app_leave_request_sessions and app_leave_request_submit so they refuse alike.
--   Caller: a signed-in user who is the teacher (active profile linked to the login), or
--   app_can_manage_teacher(home branch) (owner, HR, home-branch manager); else 42501
--   leave_submit_role. Unknown or inactive teacher: 23514 leave_submit_teacher. Days missing, in
--   the wrong order or 366 days or more apart, an end time of 00:00, or on a one-day leave an end
--   time not after the start time: 22023 leave_submit_dates.
CREATE FUNCTION app_leave_request_check(p_teacher_id uuid, p_starts_on date, p_ends_on date,
                                        p_starts_time time, p_ends_time time)
  RETURNS TABLE (home_branch_id uuid, starts_at timestamptz, ends_at timestamptz)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_home uuid;
  v_active boolean;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'user' OR v_tenant IS NULL THEN
    RAISE EXCEPTION 'leave is requested by a signed-in user'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'leave_submit_role';
  END IF;
  SELECT t.home_branch_id, t.is_active INTO v_home, v_active
    FROM public.teacher t WHERE t.tenant_id = v_tenant AND t.id = p_teacher_id;
  IF NOT FOUND OR NOT v_active THEN
    RAISE EXCEPTION 'the teacher was not found or is not active'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'leave_submit_teacher';
  END IF;
  -- coalesce: app_current_teacher_id() is NULL for every other role, and NOT (NULL OR false) is NULL.
  IF NOT coalesce(p_teacher_id = public.app_current_teacher_id() OR public.app_can_manage_teacher(v_home), false) THEN
    RAISE EXCEPTION 'leave is requested by the teacher, or by the owner, HR or a manager of the home branch'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'leave_submit_role';
  END IF;
  IF p_starts_on IS NULL OR p_ends_on IS NULL OR p_ends_on < p_starts_on OR p_ends_on - p_starts_on >= 366
     OR p_ends_time = time '00:00'
     OR (p_ends_on = p_starts_on AND p_ends_time <= p_starts_time) THEN
    RAISE EXCEPTION 'a leave request needs a first and a last day, in order, less than a year apart, and an end after its start'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'leave_submit_dates';
  END IF;
  RETURN QUERY
  SELECT v_home, lb.starts_at, lb.ends_at
    FROM public.app_leave_bounds(p_starts_on, p_ends_on, p_starts_time, p_ends_time) lb;
END
$$;
--> statement-breakpoint
-- app_leave_sessions(teacher, from, to) -> (class_session_id, branch_id, starts_at, ends_at): the
-- sessions the teacher teaches or covers that overlap [from, to) (teacher_busy_slot of source
-- class_session: not cancelled, the substitute when one is set, so a session handed to a
-- substitute is not the teacher's). The one query behind the preview and the parts.
CREATE FUNCTION app_leave_sessions(p_teacher_id uuid, p_from timestamptz, p_to timestamptz)
  RETURNS TABLE (class_session_id uuid, branch_id uuid, starts_at timestamptz, ends_at timestamptz)
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT b.source_id, b.branch_id, b.starts_at, b.ends_at
          FROM public.teacher_busy_slot b
         WHERE b.tenant_id = public.app_current_tenant_id() AND b.teacher_id = p_teacher_id
           AND b.source_type = 'class_session' AND b.starts_at < p_to AND b.ends_at > p_from
         ORDER BY b.starts_at, b.branch_id, b.source_id $$;
--> statement-breakpoint
-- app_notify_branch_managers(branch, kind, entity type, entity id) -> recipients written.
-- One notification per active branch manager holding the branch (user_branch); when the branch has
-- no active manager, one per active owner. The caller (app_current_user_id()) is never notified of
-- their own act. Inserts without RETURNING (the recipient policy hides the rows from the caller).
CREATE FUNCTION app_notify_branch_managers(p_branch_id uuid, p_kind text, p_entity_type text, p_entity_id uuid)
  RETURNS integer
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_me uuid := public.app_current_user_id();
  v_n integer;
BEGIN
  IF EXISTS (SELECT 1 FROM public.app_user u
               JOIN public.user_branch ub ON ub.tenant_id = u.tenant_id AND ub.user_id = u.id
              WHERE u.tenant_id = v_tenant AND ub.branch_id = p_branch_id
                AND u.role = 'branch_manager' AND u.status = 'active') THEN
    INSERT INTO public.notification (tenant_id, recipient_user_id, kind, entity_type, entity_id)
    SELECT v_tenant, u.id, p_kind, p_entity_type, p_entity_id
      FROM public.app_user u
      JOIN public.user_branch ub ON ub.tenant_id = u.tenant_id AND ub.user_id = u.id
     WHERE u.tenant_id = v_tenant AND ub.branch_id = p_branch_id
       AND u.role = 'branch_manager' AND u.status = 'active' AND u.id IS DISTINCT FROM v_me;
  ELSE
    INSERT INTO public.notification (tenant_id, recipient_user_id, kind, entity_type, entity_id)
    SELECT v_tenant, u.id, p_kind, p_entity_type, p_entity_id
      FROM public.app_user u
     WHERE u.tenant_id = v_tenant AND u.role = 'owner' AND u.status = 'active' AND u.id IS DISTINCT FROM v_me;
  END IF;
  GET DIAGNOSTICS v_n = ROW_COUNT;
  RETURN v_n;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_leave_request_check(uuid, date, date, time, time),
  app_leave_sessions(uuid, timestamptz, timestamptz),
  app_notify_branch_managers(uuid, text, text, uuid) FROM PUBLIC;
--> statement-breakpoint

-- ===== 3. Preview and submit (#104 AC1-AC3) ===================================================
-- app_leave_request_sessions(teacher, first day, last day, start time, end time)
--   -> (class_session_id, branch_id, starts_at, ends_at), by start time: the sessions the request
--   would cover, i.e. exactly those whose branches get a part on submit (AC1: listed by branch
--   before submitting). Same caller and argument rules as the submit (app_leave_request_check).
--   Ids, branch and times only: the screen reads class names under the caller's own policies (a
--   session at a branch the caller does not hold shows as a session at that branch, nothing more).
--   SECURITY DEFINER: teacher_busy_slot.source_id is not readable by the app (0086).
CREATE FUNCTION app_leave_request_sessions(p_teacher_id uuid, p_starts_on date, p_ends_on date,
                                           p_starts_time time, p_ends_time time)
  RETURNS TABLE (class_session_id uuid, branch_id uuid, starts_at timestamptz, ends_at timestamptz)
  LANGUAGE plpgsql STABLE
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_from timestamptz;
  v_to timestamptz;
BEGIN
  SELECT c.starts_at, c.ends_at INTO v_from, v_to
    FROM public.app_leave_request_check(p_teacher_id, p_starts_on, p_ends_on, p_starts_time, p_ends_time) c;
  RETURN QUERY SELECT s.class_session_id, s.branch_id, s.starts_at, s.ends_at
                 FROM public.app_leave_sessions(p_teacher_id, v_from, v_to) s;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_leave_request_sessions(uuid, date, date, time, time) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_leave_request_sessions(uuid, date, date, time, time) TO iem_app;
--> statement-breakpoint
-- app_leave_request_submit(teacher, first day, last day, start time, end time, reason)
--   -> (leave_request_id, leave_request_part_id, branch_id), one row per part, by branch.
-- 0086's function with the two times (NULL = whole day) and notifications: creates the request
-- and one pending part per branch of app_leave_sessions() in the leave's hours; none -> one part
-- at the home branch, for the record (defaults row 54). For each part, app_notify_branch_managers
-- (kind leave.requested). Errors: app_leave_request_check. The reason is trimmed; empty = none.
-- No overlap check with the teacher's other requests (the service warns). SECURITY DEFINER: the
-- parts and notifications are written through owner-role policies (the caller may not hold every
-- branch); no RETURNING, so a caller who may not read a part it created still gets its id.
DROP FUNCTION app_leave_request_submit(uuid, date, date, text);
--> statement-breakpoint
CREATE FUNCTION app_leave_request_submit(p_teacher_id uuid, p_starts_on date, p_ends_on date,
                                         p_starts_time time, p_ends_time time, p_reason text)
  RETURNS TABLE (leave_request_id uuid, leave_request_part_id uuid, branch_id uuid)
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_home uuid;
  v_request uuid := gen_random_uuid();
  v_from timestamptz;
  v_to timestamptz;
  v_branches uuid[];
  v_branch uuid;
  v_part uuid;
BEGIN
  SELECT c.home_branch_id, c.starts_at, c.ends_at INTO v_home, v_from, v_to
    FROM public.app_leave_request_check(p_teacher_id, p_starts_on, p_ends_on, p_starts_time, p_ends_time) c;
  SELECT coalesce(pg_catalog.array_agg(DISTINCT s.branch_id ORDER BY s.branch_id), '{}'::uuid[]) INTO v_branches
    FROM public.app_leave_sessions(p_teacher_id, v_from, v_to) s;
  IF pg_catalog.cardinality(v_branches) = 0 THEN
    v_branches := ARRAY[v_home];
  END IF;
  INSERT INTO public.leave_request
    (id, tenant_id, teacher_id, home_branch_id, starts_on, ends_on, starts_time, ends_time, reason, created_by)
  VALUES (v_request, v_tenant, p_teacher_id, v_home, p_starts_on, p_ends_on, p_starts_time, p_ends_time,
          NULLIF(pg_catalog.btrim(p_reason), ''), public.app_current_user_id());
  FOREACH v_branch IN ARRAY v_branches LOOP
    v_part := gen_random_uuid();
    INSERT INTO public.leave_request_part (id, tenant_id, leave_request_id, teacher_id, home_branch_id, branch_id)
    VALUES (v_part, v_tenant, v_request, p_teacher_id, v_home, v_branch);
    PERFORM public.app_notify_branch_managers(v_branch, 'leave.requested', 'leave_request_part', v_part);
    leave_request_id := v_request;
    leave_request_part_id := v_part;
    branch_id := v_branch;
    RETURN NEXT;
  END LOOP;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_leave_request_submit(uuid, date, date, time, time, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_leave_request_submit(uuid, date, date, time, time, text) TO iem_app;
--> statement-breakpoint

-- ===== 4. Withdrawal (#104 AC4) ===============================================================
-- leave_request_withdraw_notify (AFTER UPDATE OF status, SECURITY DEFINER): on a withdrawal, the
-- managers of the branch of every part that is pending or approved get a leave.withdrawn
-- notification for that part (a declined part needs nothing). The withdrawers may see every part
-- (leave_request_withdraw), so the parts are read through leave_request_part_reader (marker on for
-- that query, then put back), as leave_request_busy_sync does.
CREATE FUNCTION leave_request_withdraw_notify() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_reader text := pg_catalog.current_setting('app.leave_request_reader', true);
  v_parts record;
BEGIN
  IF NEW.status = 'withdrawn' AND OLD.status IS DISTINCT FROM 'withdrawn' THEN
    PERFORM pg_catalog.set_config('app.leave_request_reader', 'on', true);
    FOR v_parts IN
      SELECT p.id, p.branch_id FROM public.leave_request_part p
       WHERE p.tenant_id = NEW.tenant_id AND p.leave_request_id = NEW.id AND p.status <> 'declined'
       ORDER BY p.branch_id
    LOOP
      PERFORM public.app_notify_branch_managers(v_parts.branch_id, 'leave.withdrawn', 'leave_request_part', v_parts.id);
    END LOOP;
    PERFORM pg_catalog.set_config('app.leave_request_reader', coalesce(v_reader, ''), true);
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION leave_request_withdraw_notify() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER leave_request_withdraw_notify AFTER UPDATE OF status ON leave_request
  FOR EACH ROW EXECUTE FUNCTION leave_request_withdraw_notify();
