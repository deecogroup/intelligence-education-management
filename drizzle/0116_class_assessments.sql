CREATE TABLE "class_assessment" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid NOT NULL,
	"class_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"assessed_on" date NOT NULL,
	"max_score" numeric(6, 2) NOT NULL,
	"scale" text NOT NULL,
	"created_by" uuid NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "class_assessment_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "class_assessment_result_key" UNIQUE("tenant_id","id","class_id","branch_id","kind","assessed_on","max_score","scale"),
	CONSTRAINT "class_assessment_kind_check" CHECK ("class_assessment"."kind" in ('mid_course', 'end_of_course')),
	CONSTRAINT "class_assessment_max_score_check" CHECK ("class_assessment"."max_score" > 0),
	CONSTRAINT "class_assessment_scale_check" CHECK ("class_assessment"."scale" = btrim("class_assessment"."scale") and char_length("class_assessment"."scale") between 1 and 50)
);
--> statement-breakpoint
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "assessment" ADD COLUMN "class_assessment_id" uuid;--> statement-breakpoint
ALTER TABLE "class_assessment" ADD CONSTRAINT "class_assessment_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "class_assessment" ADD CONSTRAINT "class_assessment_class_fk" FOREIGN KEY ("tenant_id","class_id","branch_id") REFERENCES "public"."class"("tenant_id","id","branch_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "class_assessment" ADD CONSTRAINT "class_assessment_created_by_fk" FOREIGN KEY ("tenant_id","created_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "class_assessment_tenant_class_idx" ON "class_assessment" USING btree ("tenant_id","class_id","assessed_on");--> statement-breakpoint
CREATE INDEX "class_assessment_tenant_branch_idx" ON "class_assessment" USING btree ("tenant_id","branch_id","assessed_on");--> statement-breakpoint
CREATE INDEX "class_assessment_tenant_created_by_idx" ON "class_assessment" USING btree ("tenant_id","created_by");--> statement-breakpoint
ALTER TABLE "assessment" ADD CONSTRAINT "assessment_class_assessment_fk" FOREIGN KEY ("tenant_id","class_assessment_id","class_id","branch_id","kind","assessed_on","max_score","scale") REFERENCES "public"."class_assessment"("tenant_id","id","class_id","branch_id","kind","assessed_on","max_score","scale") ON DELETE no action ON UPDATE cascade;--> statement-breakpoint
CREATE UNIQUE INDEX "assessment_tenant_sheet_student_key" ON "assessment" USING btree ("tenant_id","class_assessment_id","student_id") WHERE "assessment"."class_assessment_id" is not null;--> statement-breakpoint
ALTER TABLE "assessment" ADD CONSTRAINT "assessment_class_assessment_check" CHECK ("assessment"."class_assessment_id" is null or ("assessment"."class_id" is not null and "assessment"."max_score" is not null and "assessment"."scale" is not null));--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved'));--> statement-breakpoint
-- ===== #173 hand-written part ==================================================================
-- Class test sheets and scores (#173, slice B; spec 01 "Assessments"; defaults rows 23, 73, 160;
-- read path for the portal results page of #174). Builds on 0063 (#115): the per-student
-- `assessment` row, its readers and writers (app_can_read_assessment, app_can_write_assessment,
-- app_can_change_assessment), assessment_stamp and assessment_student are unchanged.
--
-- In short:
-- 1. class_assessment (generated above): one test of a class (mid_course | end_of_course, a CHECK
--    list), its day and one scale: max_score numeric(6,2) > 0 and a free label `scale` (defaults
--    row 73: "a numeric score with a free scale label, plus level and comment"). Scores are exact
--    decimals, not money (ADR 0005's integer rule is for amounts; 0063 already stores scores as
--    numeric(6,2) so half and quarter points such as 6.5 or 7.25 are exact). The results are
--    0063's assessment rows with class_assessment_id set: assessment_class_assessment_fk makes a
--    linked row carry the sheet's class, branch, kind, day, max score and scale, ON UPDATE
--    CASCADE, so changing the sheet changes every result (referential actions are not subject to
--    row security) and a scale smaller than a stored score fails on assessment_score_check
--    (23514). ON DELETE NO ACTION: a sheet with results cannot be deleted (23503); results are
--    removed first under their own policies. One result per student and sheet
--    (assessment_tenant_sheet_student_key). Score outside 0..max_score: assessment_score_check
--    (0063) refuses it.
-- 2. Who: read = the student-records roles of the branch (owner, branch manager, accountant,
--    sales) or a teacher of the class (app_teacher_teaches_class: class teacher, or teacher or
--    substitute of one of its sessions, 0063); HR, the portal and jobs none. Insert = the owner
--    and branch managers of the branch, or a teacher of the class. Update and delete = the owner
--    and branch managers, or a teacher of the class who created the sheet (as 0063's rule for a
--    result: a teacher never changes what the owner or another teacher entered).
-- 3. app_class_assessment_sheet(sheet) (definer): the score sheet, one row per student on the
--    class's roster on the test day (trial places excluded) plus any student with a result, with
--    the student's code and name, the result and whether the caller may change or add it.
-- 4. Portal read path (#174, ADR 0010, as 0031 and 0085): assessment_select is narrowed TO iem_app
--    (unchanged rule), a restrictive assessment_owner_select TO iem_owner keeps the rule OR the
--    anonymous actor, and a permissive assessment_portal_read TO iem_owner (SELECT, current tenant,
--    anonymous actor). The only definer that reads assessment as the anonymous actor is
--    app_portal_student_assessments(account, student): class tests only (never a placement: it
--    may carry a salesperson's remark; defaults row 250), never entered_by. The app role gains
--    nothing.
-- 5. Audit actions class_assessment.created / .updated / .deleted / .results_saved (the CHECK
--    above, generated from AUDIT_ACTIONS; entity class_assessment, branch the class's). Not
--    restricted. Metadata never holds a score, level, comment, scale label or student id.
--
-- Numbering: follows 0114_password_reset (#179; journal idx 89), rechained after it merged; this
-- is idx 90. 0115 is on an open branch at idx 90 too; whichever merges later is rechained (its
-- audit action list then includes the other's actions). The audit action list above is 0114's
-- plus the four actions.
--
-- Rollback: drizzle/down/0116_class_assessments.sql. It refuses while audit_log holds a
-- class_assessment.* entry, then drops the two definers, the portal policies (assessment_select
-- back to all roles, verbatim 0063), the link (results stay as unlinked class results with their
-- own day and scale), class_assessment with its rows and the helper functions, and restores
-- 0114's audit action list. Deploy the previous app first: the #173 service writes sheets.

-- ===== 2. Helpers ==============================================================================
-- app_can_read_class_assessment(class): student-records roles, or a teacher of the class.
-- app_can_write_class_assessment(class): owner and branch managers, or a teacher of the class.
-- app_can_change_class_assessment(class, created_by): owner and branch managers, or a teacher of
-- the class who created the sheet. Branches are checked by tenant_branch_isolation. SECURITY
-- INVOKER (a teacher reads their classes and sessions).
CREATE FUNCTION app_can_read_class_assessment(p_class_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT public.app_can_see_student_records()
               OR coalesce(public.app_teacher_teaches_class(p_class_id), false) $$;
--> statement-breakpoint
CREATE FUNCTION app_can_write_class_assessment(p_class_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT coalesce(public.app_current_actor_type() = 'user'
                        AND (public.app_current_role() IN ('owner', 'branch_manager')
                             OR public.app_teacher_teaches_class(p_class_id)), false) $$;
--> statement-breakpoint
CREATE FUNCTION app_can_change_class_assessment(p_class_id uuid, p_created_by uuid) RETURNS boolean
  LANGUAGE sql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT coalesce(public.app_current_actor_type() = 'user'
                        AND (public.app_current_role() IN ('owner', 'branch_manager')
                             OR (public.app_teacher_teaches_class(p_class_id)
                                 AND p_created_by = public.app_current_user_id())), false) $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_can_read_class_assessment(uuid), app_can_write_class_assessment(uuid),
  app_can_change_class_assessment(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_can_read_class_assessment(uuid), app_can_write_class_assessment(uuid),
  app_can_change_class_assessment(uuid, uuid) TO iem_app;
--> statement-breakpoint

-- ===== 1. class_assessment: RLS, grants, stamp ==================================================
ALTER TABLE class_assessment ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE class_assessment FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY tenant_branch_isolation ON class_assessment
  USING (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id))
  WITH CHECK (tenant_id = app_current_tenant_id() AND app_branch_allowed(branch_id));
--> statement-breakpoint
CREATE POLICY class_assessment_select ON class_assessment AS RESTRICTIVE FOR SELECT
  USING (app_can_read_class_assessment(class_id));
--> statement-breakpoint
CREATE POLICY class_assessment_insert ON class_assessment AS RESTRICTIVE FOR INSERT
  WITH CHECK (app_can_write_class_assessment(class_id));
--> statement-breakpoint
CREATE POLICY class_assessment_update ON class_assessment AS RESTRICTIVE FOR UPDATE
  USING (app_can_change_class_assessment(class_id, created_by))
  WITH CHECK (app_can_change_class_assessment(class_id, created_by));
--> statement-breakpoint
CREATE POLICY class_assessment_delete ON class_assessment AS RESTRICTIVE FOR DELETE
  USING (app_can_change_class_assessment(class_id, created_by));
--> statement-breakpoint
GRANT SELECT, INSERT, DELETE ON class_assessment TO iem_app;
--> statement-breakpoint
-- The class and branch never change; created_by is stamped.
GRANT UPDATE (kind, assessed_on, max_score, scale, version, updated_at) ON class_assessment TO iem_app;
--> statement-breakpoint
-- class_assessment_stamp (BEFORE): created_by is the signed-in user (NULL for any other actor,
-- which the NOT NULL refuses) and never changes.
CREATE FUNCTION class_assessment_stamp() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.created_by := public.app_current_user_id();
  ELSE
    NEW.created_by := OLD.created_by;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION class_assessment_stamp() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER class_assessment_stamp BEFORE INSERT OR UPDATE ON class_assessment
  FOR EACH ROW EXECUTE FUNCTION class_assessment_stamp();
--> statement-breakpoint
CREATE TRIGGER class_assessment_touch_updated_at BEFORE UPDATE ON class_assessment
  FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint

-- ===== 4. Portal read policies on assessment =====================================================
ALTER POLICY assessment_select ON assessment TO iem_app;
--> statement-breakpoint
CREATE POLICY assessment_owner_select ON assessment AS RESTRICTIVE FOR SELECT TO iem_owner
  USING (app_can_read_assessment(student_id) OR app_current_actor_type() = 'anonymous');
--> statement-breakpoint
CREATE POLICY assessment_portal_read ON assessment FOR SELECT TO iem_owner
  USING (tenant_id = app_current_tenant_id() AND app_current_actor_type() = 'anonymous');
--> statement-breakpoint

-- ===== 3. The score sheet (#173 AC1) ===========================================================
-- app_class_assessment_sheet(sheet) -> (student_id, student_code, full_name, on_roster,
--   assessment_id, score, level, teacher_comment, version, entered_by_me, can_write), by name:
--   the students holding a place (not a trial) in the sheet's class on its day (tenant calendar,
--   joined_on <= day <= left_on), and any other student with a result on the sheet (on_roster
--   false). The result columns are NULL where none was entered. can_write: the caller may change
--   that result (app_can_change_assessment) or, without one, add it (app_can_write_assessment).
--   Empty unless the caller is a signed-in user who reads the sheet (student-records roles of the
--   branch, or a teacher of the class: AC4, the page answers 404). SECURITY DEFINER: teachers do
--   not read class_enrolment or student (TO iem_app policies), as app_class_roster; the owner role
--   is still bound by the tenant and branch policies and by class_assessment_select and
--   assessment_owner_select, and the caller's right is also checked here. full_name and
--   student_code are NULL for a student of another branch the caller does not hold.
CREATE FUNCTION app_class_assessment_sheet(p_class_assessment_id uuid)
  RETURNS TABLE (student_id uuid, student_code text, full_name text, on_roster boolean,
                 assessment_id uuid, score numeric, level text, teacher_comment text, version integer,
                 entered_by_me boolean, can_write boolean)
  LANGUAGE sql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$ WITH h AS (
          SELECT ca.tenant_id, ca.id, ca.class_id, ca.kind, ca.assessed_on
            FROM public.class_assessment ca
           WHERE ca.tenant_id = public.app_current_tenant_id() AND ca.id = p_class_assessment_id
             AND public.app_current_actor_type() = 'user'
             AND public.app_can_read_class_assessment(ca.class_id)),
        roster AS (
          SELECT DISTINCT ce.student_id
            FROM h JOIN public.class_enrolment ce
              ON ce.tenant_id = h.tenant_id AND ce.class_id = h.class_id AND ce.tag <> 'trial'
             AND ce.joined_on <= h.assessed_on AND (ce.left_on IS NULL OR ce.left_on >= h.assessed_on)),
        res AS (
          SELECT a.* FROM h JOIN public.assessment a
              ON a.tenant_id = h.tenant_id AND a.class_assessment_id = h.id),
        ids AS (SELECT r.student_id FROM roster r UNION SELECT x.student_id FROM res x)
        SELECT i.student_id, st.student_code, st.full_name,
               EXISTS (SELECT 1 FROM roster r WHERE r.student_id = i.student_id),
               x.id, x.score, x.level, x.teacher_comment, x.version,
               coalesce(x.entered_by = public.app_current_user_id(), false),
               CASE WHEN x.id IS NOT NULL
                    THEN public.app_can_change_assessment(x.kind, x.class_id, x.student_id, x.entered_by)
                    ELSE public.app_can_write_assessment(h.kind, h.class_id, i.student_id) END
          FROM h CROSS JOIN ids i
          LEFT JOIN res x ON x.student_id = i.student_id
          LEFT JOIN public.student st ON st.tenant_id = h.tenant_id AND st.id = i.student_id
         ORDER BY st.full_name NULLS LAST, st.student_code, i.student_id $$;
--> statement-breakpoint

-- ===== 4. Portal results (#174 AC1, AC2) =======================================================
-- app_portal_student_assessments(account, student) -> (assessment_id, kind, assessed_on, class_id,
--   class_code, class_name, score, max_score, scale, level, teacher_comment), newest test first
--   (assessed_on DESC, id DESC): the student's class test results (mid_course, end_of_course,
--   linked to a sheet or entered before sheets existed), at any branch and of any class (the
--   child's history). Never a placement (defaults row 250), who entered a result, or another
--   student's row. Unpaged: a student has few tests. Empty when the student is not one of the
--   account's eligible students (AC2: the page answers 404). No audit entry: a family reads its own
--   child's results, as the portal lessons (0031) and attendance (0085).
CREATE FUNCTION app_portal_student_assessments(p_portal_account_id uuid, p_student_id uuid)
  RETURNS TABLE (assessment_id uuid, kind text, assessed_on date, class_id uuid, class_code text,
                 class_name text, score numeric, max_score numeric, scale text, level text,
                 teacher_comment text)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  -- Raises 42501 unless the context is the anonymous actor of a tenant.
  v_ids uuid[] := public.app_portal_account_student_ids(p_portal_account_id);
BEGIN
  IF p_student_id IS NULL OR NOT p_student_id = ANY (v_ids) THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT a.id, a.kind, a.assessed_on, c.id, c.code, c.name, a.score, a.max_score, a.scale,
           a.level, a.teacher_comment
      FROM public.assessment a
      LEFT JOIN public.class c ON c.tenant_id = a.tenant_id AND c.id = a.class_id
     WHERE a.tenant_id = v_tenant AND a.student_id = p_student_id AND a.kind <> 'placement'
     ORDER BY a.assessed_on DESC, a.id DESC;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_class_assessment_sheet(uuid), app_portal_student_assessments(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_class_assessment_sheet(uuid), app_portal_student_assessments(uuid, uuid) TO iem_app;
