CREATE TABLE "placement_test" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"student_id" uuid NOT NULL,
	"room_booking_id" uuid NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "placement_test_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "placement_test_result_key" UNIQUE("tenant_id","id","student_id","branch_id"),
	CONSTRAINT "placement_test_tenant_booking_key" UNIQUE("tenant_id","room_booking_id")
);
--> statement-breakpoint
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "assessment" ADD COLUMN "placement_test_id" uuid;--> statement-breakpoint
ALTER TABLE "placement_test" ADD CONSTRAINT "placement_test_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "placement_test" ADD CONSTRAINT "placement_test_lead_fk" FOREIGN KEY ("tenant_id","student_id") REFERENCES "public"."lead"("tenant_id","student_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "placement_test" ADD CONSTRAINT "placement_test_room_booking_fk" FOREIGN KEY ("tenant_id","room_booking_id","branch_id") REFERENCES "public"."room_booking"("tenant_id","id","branch_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "placement_test" ADD CONSTRAINT "placement_test_created_by_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "placement_test_tenant_student_idx" ON "placement_test" USING btree ("tenant_id","student_id","created_at");--> statement-breakpoint
CREATE INDEX "placement_test_tenant_branch_idx" ON "placement_test" USING btree ("tenant_id","branch_id","created_at");--> statement-breakpoint
CREATE INDEX "placement_test_tenant_created_by_idx" ON "placement_test" USING btree ("tenant_id","created_by");--> statement-breakpoint
ALTER TABLE "assessment" ADD CONSTRAINT "assessment_placement_test_fk" FOREIGN KEY ("tenant_id","placement_test_id","student_id","branch_id") REFERENCES "public"."placement_test"("tenant_id","id","student_id","branch_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "assessment_tenant_placement_test_key" ON "assessment" USING btree ("tenant_id","placement_test_id") WHERE "assessment"."placement_test_id" is not null;--> statement-breakpoint
ALTER TABLE "assessment" ADD CONSTRAINT "assessment_placement_test_check" CHECK ("assessment"."placement_test_id" is null or "assessment"."kind" = 'placement');--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'message_setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'follow_up_task.escalated', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'renewal.reminder_previewed', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'makeup_credit.scheduled', 'makeup_credit.unscheduled', 'makeup_credit.used', 'makeup_credit.released', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'class.student_moved', 'usage.recalculated', 'waiting_list.added', 'waiting_list.withdrawn', 'waiting_list.offered', 'waiting_list.offer_cleared', 'waiting_list.placed', 'class.opening_confirmed', 'class.next_level_confirmed', 'message_template.saved', 'message_template.reset', 'message.approved', 'message.discarded', 'placement_test.booked', 'placement_test.cancelled', 'placement_test.result_saved', 'placement_test.result_removed'));--> statement-breakpoint

-- ===== #165 hand-written part ==================================================================
-- Placement tests (issue #165, slice D; spec 02 "Stages", spec 01 "Assessments", spec 03 "Rooms";
-- defaults rows 6, 23, 73 and 356-361; architecture.md §4 "Migrated: placement tests (#165)").
-- Above: generated by drizzle-kit from src/db/schema.ts: the table placement_test (a lead booked
-- into a room_booking, one lead per booking), assessment.placement_test_id with its key to the
-- test (the result carries the test's student and branch), one result per test, a placement
-- only, and the audit action list (0143's plus placement_test.booked | cancelled | result_saved |
-- result_removed). Journal idx 114 (`when` 1796952000000), tag 0147_placement_tests, after
-- 0146_portal_homework_due (idx 113; snapshot 0147_snapshot.json chained after 0146's). 0145 is
-- reserved by another thread and is not used. A migration that lands before this one and changes
-- the audit action list rechains this one after it, as a union of both.
-- app_audit_action_category stays 0139's: the four actions carry no restricted figure.
--
-- In short:
-- 1. Who (#165 AC3): placement_test is read by the student-records roles of the branch (owner,
--    branch manager, accountant, sales) and by the teacher of its booking; inserted by the owner,
--    branch managers and sales (app_can_write_student_records); never updated or deleted by the
--    app (cancel = cancel the booking). HR, the portal and jobs nothing.
-- 2. app_teacher_placement_writer(test, student): the signed-in teacher is the teacher of the
--    test's booking, the booking is not cancelled and the test is the student's. The assessment
--    policies admit that teacher for the test's result: read it, enter it (kind placement with
--    placement_test_id), change or delete it when they entered it themselves. Every other rule of
--    0063/0116 stays (sales: placements; teachers: class tests of their classes; owner, branch
--    managers: any).
-- 3. Consistency triggers: a test needs a booked placement_test booking at the lead's branch
--    (23514 placement_test_booking, placement_test_lead_branch); a result needs its test's booking
--    not cancelled (23514 assessment_placement_test_cancelled); a booking holding a test keeps its
--    purpose (23514 room_booking_placement_purpose) and cannot be cancelled once the test has a
--    result (23514 room_booking_placement_result).
-- 4. app_teacher_placement_tests(from, to) (definer): the signed-in teacher's own tests in a time
--    window with the lead's code and name (a teacher reads no lead otherwise), for the result
--    screen. 42501 placement_test_teacher_only for any other role.
-- Rollback: drizzle/down/0147_placement_tests.sql (refuses while a placement test or a
-- placement_test.* audit entry exists).

-- ===== 1. placement_test: row security =========================================================
ALTER TABLE placement_test ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE placement_test FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_branch_isolation ON placement_test
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
--> statement-breakpoint
-- A teacher reads the tests of bookings they lead (room_booking_teacher_select hides the others).
CREATE POLICY placement_test_select ON placement_test AS RESTRICTIVE FOR SELECT
  USING (app_can_see_student_records()
         OR (app_current_role() = 'teacher'
             AND EXISTS (SELECT 1 FROM room_booking b
                          WHERE b.tenant_id = placement_test.tenant_id AND b.id = placement_test.room_booking_id
                            AND b.teacher_id = app_current_teacher_id())));
--> statement-breakpoint
CREATE POLICY placement_test_insert ON placement_test AS RESTRICTIVE FOR INSERT
  WITH CHECK (app_can_write_student_records());
--> statement-breakpoint
GRANT SELECT, INSERT ON placement_test TO iem_app;
--> statement-breakpoint
-- created_by is the signed-in user (NULL for any other actor, which the NOT NULL refuses).
CREATE FUNCTION placement_test_stamp() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  NEW.created_by := public.app_current_user_id();
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION placement_test_stamp() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER placement_test_stamp BEFORE INSERT ON placement_test
  FOR EACH ROW EXECUTE FUNCTION placement_test_stamp();
--> statement-breakpoint
-- placement_test_check (AFTER INSERT, so row security refuses another branch or role first): the
-- booking (same branch by the key) has purpose placement_test and is booked (23514
-- placement_test_booking); the lead and its student are at the test's branch (23514
-- placement_test_lead_branch). SECURITY INVOKER: the writer reads the booking, lead and student.
CREATE FUNCTION placement_test_check() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.room_booking b
                  WHERE b.tenant_id = NEW.tenant_id AND b.id = NEW.room_booking_id
                    AND b.purpose = 'placement_test' AND b.status = 'booked') THEN
    RAISE EXCEPTION 'a placement test needs a booked room booking with purpose placement_test'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'placement_test_booking';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.lead l
                   JOIN public.student s ON s.tenant_id = l.tenant_id AND s.id = l.student_id
                  WHERE l.tenant_id = NEW.tenant_id AND l.student_id = NEW.student_id
                    AND l.branch_id = NEW.branch_id AND s.branch_id = NEW.branch_id) THEN
    RAISE EXCEPTION 'the lead belongs to the placement test''s branch'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'placement_test_lead_branch';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION placement_test_check() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER placement_test_check AFTER INSERT ON placement_test
  FOR EACH ROW EXECUTE FUNCTION placement_test_check();
--> statement-breakpoint

-- ===== 2. The assigned teacher and the result ===================================================
-- app_teacher_placement_writer(test, student): true when the signed-in user is a teacher, the
-- test is the student's and its booking is led by that teacher and not cancelled. Invoker: a
-- teacher reads their own bookings and the tests on them (placement_test_select). NULL test: false.
CREATE FUNCTION app_teacher_placement_writer(p_placement_test_id uuid, p_student_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT coalesce(public.app_current_role() = 'teacher' AND p_placement_test_id IS NOT NULL AND EXISTS (
           SELECT 1 FROM public.placement_test pt
             JOIN public.room_booking b ON b.tenant_id = pt.tenant_id AND b.id = pt.room_booking_id
            WHERE pt.tenant_id = public.app_current_tenant_id() AND pt.id = p_placement_test_id
              AND pt.student_id = p_student_id
              AND b.teacher_id = public.app_current_teacher_id() AND b.status = 'booked'), false) $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_teacher_placement_writer(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_teacher_placement_writer(uuid, uuid) TO iem_app;
--> statement-breakpoint
-- 0063's and 0116's assessment policies, each OR the assigned teacher (same roles as before).
DROP POLICY assessment_select ON assessment;
--> statement-breakpoint
CREATE POLICY assessment_select ON assessment AS RESTRICTIVE FOR SELECT TO iem_app
  USING (app_can_read_assessment(student_id) OR app_teacher_placement_writer(placement_test_id, student_id));
--> statement-breakpoint
DROP POLICY assessment_owner_select ON assessment;
--> statement-breakpoint
CREATE POLICY assessment_owner_select ON assessment AS RESTRICTIVE FOR SELECT TO iem_owner
  USING (app_can_read_assessment(student_id) OR app_teacher_placement_writer(placement_test_id, student_id)
         OR app_current_actor_type() = 'anonymous');
--> statement-breakpoint
DROP POLICY assessment_insert ON assessment;
--> statement-breakpoint
CREATE POLICY assessment_insert ON assessment AS RESTRICTIVE FOR INSERT
  WITH CHECK (app_can_write_assessment(kind, class_id, student_id)
              OR (kind = 'placement' AND app_teacher_placement_writer(placement_test_id, student_id)));
--> statement-breakpoint
DROP POLICY assessment_update ON assessment;
--> statement-breakpoint
CREATE POLICY assessment_update ON assessment AS RESTRICTIVE FOR UPDATE
  USING (app_can_change_assessment(kind, class_id, student_id, entered_by)
         OR (kind = 'placement' AND entered_by = app_current_user_id()
             AND app_teacher_placement_writer(placement_test_id, student_id)))
  WITH CHECK (app_can_change_assessment(kind, class_id, student_id, entered_by)
              OR (kind = 'placement' AND entered_by = app_current_user_id()
                  AND app_teacher_placement_writer(placement_test_id, student_id)));
--> statement-breakpoint
DROP POLICY assessment_delete ON assessment;
--> statement-breakpoint
CREATE POLICY assessment_delete ON assessment AS RESTRICTIVE FOR DELETE
  USING (app_can_change_assessment(kind, class_id, student_id, entered_by)
         OR (kind = 'placement' AND entered_by = app_current_user_id()
             AND app_teacher_placement_writer(placement_test_id, student_id)));
--> statement-breakpoint
-- assessment_placement_test (AFTER INSERT of a result with a test): the test's booking is not
-- cancelled (23514 assessment_placement_test_cancelled). Invoker: every writer that passed the
-- insert policy reads the test and its booking.
-- Concurrency: this check and room_booking_placement_test's result check both take the
-- transaction advisory lock hashtextextended('placement_test:<tenant>:<test>', 0) before reading,
-- so a result insert and a cancel of the same test are serialised: the second waits for the first
-- to commit, then (a fresh READ COMMITTED snapshot per statement) sees its write and fails with
-- 23514. Neither side reads the other's row under a row lock (a teacher has no UPDATE on bookings,
-- so FOR SHARE is not open to them); the advisory lock needs no table right.
CREATE FUNCTION assessment_placement_test() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('placement_test:' || NEW.tenant_id::text || ':' || NEW.placement_test_id::text, 0));
  IF NOT EXISTS (SELECT 1 FROM public.placement_test pt
                   JOIN public.room_booking b ON b.tenant_id = pt.tenant_id AND b.id = pt.room_booking_id
                  WHERE pt.tenant_id = NEW.tenant_id AND pt.id = NEW.placement_test_id AND b.status = 'booked') THEN
    RAISE EXCEPTION 'the placement test was cancelled'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'assessment_placement_test_cancelled';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION assessment_placement_test() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER assessment_placement_test AFTER INSERT ON assessment
  FOR EACH ROW WHEN (NEW.placement_test_id IS NOT NULL) EXECUTE FUNCTION assessment_placement_test();
--> statement-breakpoint

-- ===== 3. The booking of a placement test =======================================================
-- room_booking_placement_test (AFTER UPDATE): a booking holding a placement test keeps the
-- purpose placement_test (23514 room_booking_placement_purpose) and is not cancelled once the
-- test has a result (23514 room_booking_placement_result; remove the result first). Moving the
-- booking (room, times) or changing its teacher keeps the test. Invoker: the planners (owner,
-- branch manager, sales) read the tests and results of their branches. The cancel check first
-- takes the test's advisory lock (see assessment_placement_test), so a result being entered
-- concurrently is either seen (23514 here) or sees the cancel (23514 there). The test row is never
-- updated or deleted by the app, so finding it without a lock is stable.
CREATE FUNCTION room_booking_placement_test() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_test uuid;
BEGIN
  IF NEW.purpose IS DISTINCT FROM OLD.purpose AND OLD.purpose = 'placement_test'
     AND EXISTS (SELECT 1 FROM public.placement_test pt
                  WHERE pt.tenant_id = NEW.tenant_id AND pt.room_booking_id = NEW.id) THEN
    RAISE EXCEPTION 'this booking is a lead''s placement test; it keeps its purpose'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'room_booking_placement_purpose';
  END IF;
  IF NEW.status = 'cancelled' AND OLD.status IS DISTINCT FROM 'cancelled' THEN
    SELECT pt.id INTO v_test FROM public.placement_test pt
     WHERE pt.tenant_id = NEW.tenant_id AND pt.room_booking_id = NEW.id;
    IF v_test IS NOT NULL THEN
      PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('placement_test:' || NEW.tenant_id::text || ':' || v_test::text, 0));
      IF EXISTS (SELECT 1 FROM public.assessment a
                  WHERE a.tenant_id = NEW.tenant_id AND a.placement_test_id = v_test) THEN
        RAISE EXCEPTION 'this placement test has a result; remove it before cancelling'
          USING ERRCODE = 'check_violation', CONSTRAINT = 'room_booking_placement_result';
      END IF;
    END IF;
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION room_booking_placement_test() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER room_booking_placement_test AFTER UPDATE OF purpose, status ON room_booking
  FOR EACH ROW EXECUTE FUNCTION room_booking_placement_test();
--> statement-breakpoint

-- ===== 4. The assigned teacher's tests ==========================================================
-- app_teacher_placement_tests(p_from, p_to): the signed-in teacher's placement tests whose booking
-- starts in [p_from, p_to) (at most 62 days, else 54000 placement_test_range), cancelled ones too
-- (status), oldest first, with the lead's code and name (nothing else of the lead: no phone, date
-- of birth, family or stage) and the result's id when one exists. Any other role or actor: 42501
-- placement_test_teacher_only. NULL bounds or p_to <= p_from: no rows. SECURITY DEFINER (owner
-- iem_owner, pinned search_path): a teacher reads no lead's student row; the owner role is still
-- bound by tenant_branch_isolation (the teacher's branches) and by room_booking_teacher_select
-- and placement_test_select (their own bookings only), which apply to every role.
CREATE FUNCTION app_teacher_placement_tests(p_from timestamptz, p_to timestamptz)
  RETURNS TABLE (placement_test_id uuid, room_booking_id uuid, branch_id uuid, room_id uuid,
                 starts_at timestamptz, ends_at timestamptz, status text, student_id uuid,
                 student_code text, full_name text, assessment_id uuid)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_teacher uuid := public.app_current_teacher_id();
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'user' OR public.app_current_role() IS DISTINCT FROM 'teacher'
     OR v_tenant IS NULL OR v_teacher IS NULL THEN
    RAISE EXCEPTION 'only the teacher of a placement test lists it here'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'placement_test_teacher_only';
  END IF;
  IF p_to - p_from > interval '62 days' THEN
    RAISE EXCEPTION 'at most 62 days of placement tests per call'
      USING ERRCODE = 'program_limit_exceeded', CONSTRAINT = 'placement_test_range';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_to <= p_from THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT pt.id, b.id, b.branch_id, b.room_id, b.starts_at, b.ends_at, b.status, s.id,
           s.student_code, s.full_name, a.id
      FROM public.room_booking b
      JOIN public.placement_test pt ON pt.tenant_id = b.tenant_id AND pt.room_booking_id = b.id
      JOIN public.student s ON s.tenant_id = pt.tenant_id AND s.id = pt.student_id
      LEFT JOIN public.assessment a ON a.tenant_id = pt.tenant_id AND a.placement_test_id = pt.id
     WHERE b.tenant_id = v_tenant AND b.teacher_id = v_teacher AND b.purpose = 'placement_test'
       AND b.starts_at >= p_from AND b.starts_at < p_to
     ORDER BY b.starts_at, b.id;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_teacher_placement_tests(timestamptz, timestamptz) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_teacher_placement_tests(timestamptz, timestamptz) TO iem_app;
