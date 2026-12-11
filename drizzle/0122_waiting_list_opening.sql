-- ===== #145 waiting list for a planned class, minimum-to-open alert, opening ====================
-- Issue #145 (slice C; spec 03 "Opening new classes"; release-plan cut line item 3; defaults rows
-- 24, 41, 213, 275-280; architecture.md §4 "Migrated: waiting list and class opening (#145)").
-- Journal idx 97 (`when` 1796918000000), tag 0122_waiting_list_opening, after 0121_usage_counts
-- (#182, idx 96; snapshot chained after 0121's).
--
-- The table is 0087's waiting_list_entry (branch-scoped student records; its policies and grants
-- are unchanged apart from one column grant). No new table.
--
-- Generated part (drizzle-kit, from src/db/schema.ts):
-- * waiting_list_entry.offered_at / offered_by ("offered enrolment", AC3), the key of offered_by to
--   app_user, its partial index, and waiting_list_entry_offered_check (both or neither).
-- * notification kind waiting_list.minimum_reached and entity type class (0113's lists plus one).
-- * audit actions (0121's list plus) waiting_list.added, waiting_list.withdrawn,
--   waiting_list.offered, waiting_list.offer_cleared, waiting_list.placed and
--   class.opening_confirmed. Ids, statuses, dates and counts only: not restricted,
--   app_audit_action_category is unchanged.
--
-- Hand-written part (below the generated statements):
-- 1. GRANT UPDATE (offered_at) to the app. waiting_list_entry_guard (0087) is replaced: an insert
--    also clears offered_at / offered_by and stamps added_at with clock_timestamp() (not now()), so
--    entries added in one statement or transaction keep their insertion order; on update the status moves only from waiting (to placed
--    or withdrawn; 23514 waiting_list_entry_status_change); offered_at changes only while the
--    entry is and stays waiting (23514 waiting_list_entry_offer_not_waiting), and the database
--    stamps it: any non-NULL value the app sets becomes now() with offered_by = the context's
--    user; NULL clears both; setting it again keeps the first stamp. offered_by is never written
--    by the app (no grant). Still SECURITY INVOKER.
-- 2. waiting_list_entry_minimum_notify (AFTER INSERT ... FOR EACH STATEMENT, transition table
--    new_rows; SECURITY DEFINER: the app has no INSERT on notification). Only an insert can make
--    an entry waiting (item 1), so this is the only trigger. Per class of the inserted waiting
--    rows, in class order: a transaction advisory lock on the class ('waiting_list:<tenant>:<class>'),
--    then, for a `planned` class with a minimum to open, the class's waiting entries are counted
--    (a fresh snapshot after the lock, READ COMMITTED); when the count is at or over the minimum
--    and was under it without this statement's rows, one notification (kind
--    waiting_list.minimum_reached, entity the class) goes to every active branch manager and
--    sales of the class's branch (user_branch), and to every active owner when the branch has no
--    active branch manager; never to the user who added (defaults row 276). The lock makes
--    concurrent adds alert exactly once; the #145 service also locks the class row first
--    (lock order: class row, then the advisory lock, then notification rows).
-- 3. app_import_used_records: a student created by a students import who is on a waiting list
--    (any status) is reported as ('student', id, id, 'waiting_list') instead of the undo failing
--    on waiting_list_entry_student_fk (architecture.md §5 "Import undo and waiting lists").
--    Everything else is 0063's definition unchanged (marked "0122"); the rollback restores it.
--
-- Rollback: drizzle/down/0122_waiting_list_opening.sql. Refuses while audit_log holds an entry of
-- the six new actions (audit history is never rewritten by a rollback; the offered marks always
-- have such entries). Deletes the waiting_list.minimum_reached notifications (in-app notices),
-- drops the trigger, its function, the column grant and the two columns, restores 0087's guard,
-- 0063's app_import_used_records, 0113's notification lists and 0121's audit action list
-- verbatim. Deploy the previous app first: the #145 code writes offered_at.

ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "notification" DROP CONSTRAINT "notification_kind_check";--> statement-breakpoint
ALTER TABLE "notification" DROP CONSTRAINT "notification_entity_type_check";--> statement-breakpoint
ALTER TABLE "waiting_list_entry" ADD COLUMN "offered_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "waiting_list_entry" ADD COLUMN "offered_by" uuid;--> statement-breakpoint
ALTER TABLE "waiting_list_entry" ADD CONSTRAINT "waiting_list_entry_offered_by_fk" FOREIGN KEY ("tenant_id","offered_by") REFERENCES "public"."app_user"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "waiting_list_entry_tenant_offered_by_idx" ON "waiting_list_entry" USING btree ("tenant_id","offered_by") WHERE "waiting_list_entry"."offered_by" is not null;--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'class.student_moved', 'usage.recalculated', 'waiting_list.added', 'waiting_list.withdrawn', 'waiting_list.offered', 'waiting_list.offer_cleared', 'waiting_list.placed', 'class.opening_confirmed'));--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_kind_check" CHECK ("notification"."kind" in ('leave.requested', 'leave.withdrawn', 'leave.approved', 'leave.declined', 'waiting_list.minimum_reached'));--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_entity_type_check" CHECK ("notification"."entity_type" in ('leave_request_part', 'class'));--> statement-breakpoint
ALTER TABLE "waiting_list_entry" ADD CONSTRAINT "waiting_list_entry_offered_check" CHECK (("waiting_list_entry"."offered_at" is null) = ("waiting_list_entry"."offered_by" is null));
--> statement-breakpoint

-- ===== 1. Offered enrolment and status moves (AC3) =============================================
GRANT UPDATE (offered_at) ON waiting_list_entry TO iem_app;
--> statement-breakpoint
-- 0087's guard plus: insert clears the offer; the status moves only from waiting; the offer is
-- stamped by the database and changes only on a waiting entry.
CREATE OR REPLACE FUNCTION waiting_list_entry_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NOT EXISTS (SELECT 1 FROM public.student s WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.student_id) THEN
      RAISE EXCEPTION 'the student is not one of your students'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'waiting_list_entry_student_hidden';
    END IF;
    NEW.status := 'waiting';
    NEW.status_changed_at := NULL;
    NEW.offered_at := NULL; -- 0122
    NEW.offered_by := NULL; -- 0122
    NEW.added_by := public.app_current_user_id();
    -- 0122: the clock, not the transaction start, so the queue (added_at, id) keeps the insertion
    -- order inside a batch (the order of the VALUES list) and inside one transaction.
    NEW.added_at := pg_catalog.clock_timestamp();
    NEW.created_at := pg_catalog.now();
    NEW.updated_at := pg_catalog.now();
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.class_id, NEW.student_id, NEW.added_by, NEW.added_at, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.class_id, OLD.student_id, OLD.added_by,
                       OLD.added_at, OLD.created_at) THEN
    RAISE EXCEPTION 'a waiting list entry''s class and student never change'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'waiting_list_entry_immutable';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    -- 0122: placed and withdrawn are final (adding the student again makes a new entry).
    IF OLD.status <> 'waiting' THEN
      RAISE EXCEPTION 'only a waiting entry can be placed or withdrawn'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'waiting_list_entry_status_change';
    END IF;
    NEW.status_changed_at := pg_catalog.now();
  ELSE
    NEW.status_changed_at := OLD.status_changed_at;
  END IF;
  -- 0122: the offer of enrolment, stamped here.
  IF NEW.offered_at IS DISTINCT FROM OLD.offered_at THEN
    IF OLD.status <> 'waiting' OR NEW.status <> 'waiting' THEN
      RAISE EXCEPTION 'only a waiting entry can be offered enrolment or have the offer cleared'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'waiting_list_entry_offer_not_waiting';
    END IF;
    IF NEW.offered_at IS NULL THEN
      NEW.offered_by := NULL;
    ELSIF OLD.offered_at IS NULL THEN
      NEW.offered_at := pg_catalog.now();
      NEW.offered_by := public.app_current_user_id();
    ELSE
      NEW.offered_at := OLD.offered_at;
      NEW.offered_by := OLD.offered_by;
    END IF;
  ELSE
    NEW.offered_by := OLD.offered_by;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint

-- ===== 2. The minimum to open is reached (AC2) =================================================
CREATE FUNCTION waiting_list_entry_minimum_notify() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_me uuid := public.app_current_user_id();
  r record;
  v_min smallint;
  v_status text;
  v_total integer;
BEGIN
  FOR r IN
    SELECT n.tenant_id, n.class_id, n.branch_id, pg_catalog.count(*)::integer AS added
      FROM new_rows n
     WHERE n.status = 'waiting'
     GROUP BY n.tenant_id, n.class_id, n.branch_id
     ORDER BY n.tenant_id, n.class_id
  LOOP
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('waiting_list:' || r.tenant_id::text || ':' || r.class_id::text, 0));
    SELECT c.min_students, c.status INTO v_min, v_status
      FROM public.class c WHERE c.tenant_id = r.tenant_id AND c.id = r.class_id;
    CONTINUE WHEN v_status IS DISTINCT FROM 'planned' OR v_min IS NULL;
    SELECT pg_catalog.count(*)::integer INTO v_total
      FROM public.waiting_list_entry w
     WHERE w.tenant_id = r.tenant_id AND w.class_id = r.class_id AND w.status = 'waiting';
    CONTINUE WHEN v_total < v_min OR v_total - r.added >= v_min;
    INSERT INTO public.notification (tenant_id, recipient_user_id, kind, entity_type, entity_id)
    SELECT r.tenant_id, u.id, 'waiting_list.minimum_reached', 'class', r.class_id
      FROM public.app_user u
     WHERE u.tenant_id = r.tenant_id AND u.status = 'active' AND u.id IS DISTINCT FROM v_me
       AND ((u.role IN ('branch_manager', 'sales')
             AND EXISTS (SELECT 1 FROM public.user_branch ub
                          WHERE ub.tenant_id = u.tenant_id AND ub.user_id = u.id AND ub.branch_id = r.branch_id))
            OR (u.role = 'owner'
                AND NOT EXISTS (SELECT 1 FROM public.app_user m
                                  JOIN public.user_branch mb ON mb.tenant_id = m.tenant_id AND mb.user_id = m.id
                                 WHERE m.tenant_id = r.tenant_id AND mb.branch_id = r.branch_id
                                   AND m.role = 'branch_manager' AND m.status = 'active')));
  END LOOP;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION waiting_list_entry_minimum_notify() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER waiting_list_entry_minimum_notify AFTER INSERT ON waiting_list_entry
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION waiting_list_entry_minimum_notify();
--> statement-breakpoint

-- ===== 3. Import undo reports waiting lists (app_import_used_records, 0063) ====================
CREATE OR REPLACE FUNCTION app_import_used_records(p_job_id uuid)
  RETURNS TABLE (record_kind text, record_id uuid, student_id uuid, reason text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_role text := public.app_current_role();
  v_caller_branches text := pg_catalog.current_setting('app.branch_ids', true);
  v_all_branches text;
  v_kind text;
  v_xact xid8;
  v_course uuid;
  v_branch uuid;
  v_enrolment uuid;
BEGIN
  IF v_tenant IS NULL THEN
    RETURN;
  END IF;
  IF public.app_current_actor_type() IS DISTINCT FROM 'user'
     OR v_role IS NULL OR v_role NOT IN ('owner', 'branch_manager', 'sales', 'accountant') THEN
    RAISE EXCEPTION 'imports are undone by the owner, branch managers and sales only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- The job, under the caller's own branches (and tuition rights for a payment import, 0048).
  SELECT j.kind, j.committed_xact, j.course_id, j.branch_id INTO v_kind, v_xact, v_course, v_branch
    FROM public.import_job j WHERE j.tenant_id = v_tenant AND j.id = p_job_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'import job not found' USING ERRCODE = 'no_data_found';
  END IF;
  -- Payment imports (#87): the importer's rights (a tuition writer of the job's branch whose role
  -- is in payments.record_roles); the accountant for this kind only.
  IF v_kind = 'payments' THEN
    IF NOT public.app_can_write_tuition(v_branch)
       OR NOT (v_role = ANY (public.app_payment_roles_setting('payments.record_roles',
                                                             ARRAY['owner', 'branch_manager', 'accountant', 'sales']))) THEN
      RAISE EXCEPTION 'a payment import is undone by the roles that may import payments at its branch'
        USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'payment_import_role';
    END IF;
  ELSIF v_role = 'accountant' THEN
    RAISE EXCEPTION 'imports are undone by the owner, branch managers and sales only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- A syllabus job is checked (and so undone) only by its course's syllabus editors (#91 AC5),
  -- judged with the caller's own branches, before the widening below.
  IF v_kind = 'syllabus' AND NOT coalesce(public.app_can_manage_course(v_course), false) THEN
    RAISE EXCEPTION 'a syllabus import is undone only by a user who may edit the course''s syllabus'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  SELECT pg_catalog.string_agg(b.id::text, ',') INTO v_all_branches
    FROM public.branch b WHERE b.tenant_id = v_tenant;
  PERFORM pg_catalog.set_config('app.branch_ids', coalesce(v_all_branches, ''), true);

  IF v_kind = 'students' THEN
    PERFORM 1 FROM public.student s
      WHERE s.tenant_id = v_tenant
        AND (s.import_job_id = p_job_id
             OR s.id IN (SELECT r.student_id FROM public.import_row r
                         WHERE r.tenant_id = v_tenant AND r.import_job_id = p_job_id
                           AND r.student_id IS NOT NULL
                           AND pg_catalog.jsonb_typeof(r.undo_data -> 'filled') = 'array'
                           AND pg_catalog.jsonb_array_length(r.undo_data -> 'filled') > 0))
      ORDER BY s.id FOR UPDATE;
    PERFORM 1 FROM public.guardian g
      WHERE g.tenant_id = v_tenant AND g.import_job_id = p_job_id ORDER BY g.id FOR UPDATE;

    RETURN QUERY
    WITH
    created AS (
      SELECT s.id, s.last_write_xact FROM public.student s
       WHERE s.tenant_id = v_tenant AND s.import_job_id = p_job_id
    ),
    filled AS (
      SELECT DISTINCT s.id, s.last_write_xact FROM public.import_row r
        JOIN public.student s ON s.tenant_id = r.tenant_id AND s.id = r.student_id
       WHERE r.tenant_id = v_tenant AND r.import_job_id = p_job_id
         AND pg_catalog.jsonb_typeof(r.undo_data -> 'filled') = 'array'
         AND pg_catalog.jsonb_array_length(r.undo_data -> 'filled') > 0
    ),
    -- Guardians the undo deletes: created by the job, linked to no student outside it.
    doomed AS (
      SELECT g.id, g.last_write_xact FROM public.guardian g
       WHERE g.tenant_id = v_tenant AND g.import_job_id = p_job_id
         AND NOT EXISTS (SELECT 1 FROM public.student_guardian sg
                         WHERE sg.tenant_id = g.tenant_id AND sg.guardian_id = g.id
                           AND sg.student_id NOT IN (SELECT c.id FROM created c))
    ),
    doomed_students AS (
      SELECT d.id AS guardian_id, sg.student_id FROM doomed d
        LEFT JOIN public.student_guardian sg ON sg.tenant_id = v_tenant AND sg.guardian_id = d.id
    ),
    used AS (
      SELECT 'student'::text AS k, c.id AS rid, c.id AS sid, 'edited'::text AS why
        FROM created c
       WHERE v_xact IS NULL
          OR NOT public.app_import_student_stamp_excused(v_tenant, p_job_id, c.id, c.last_write_xact)
      UNION ALL
      SELECT 'student', c.id, c.id, 'edited' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.student_guardian sg
                     WHERE sg.tenant_id = v_tenant AND sg.student_id = c.id
                       AND (sg.last_write_xact IS DISTINCT FROM v_xact OR v_xact IS NULL))
      UNION ALL
      SELECT 'student', c.id, c.id, 'enrolment' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.enrolment e WHERE e.tenant_id = v_tenant AND e.student_id = c.id)
      UNION ALL
      SELECT 'student', c.id, c.id, 'class' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.class_enrolment ce WHERE ce.tenant_id = v_tenant AND ce.student_id = c.id)
      UNION ALL
      SELECT 'student', c.id, c.id, 'attendance' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.attendance a WHERE a.tenant_id = v_tenant AND a.student_id = c.id)
      UNION ALL
      SELECT 'student', c.id, c.id, 'consent' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.consent_record cr WHERE cr.tenant_id = v_tenant AND cr.student_id = c.id)
      UNION ALL
      SELECT 'student', c.id, c.id, 'portal_account' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.portal_account pa WHERE pa.tenant_id = v_tenant AND pa.student_id = c.id)
          OR EXISTS (SELECT 1 FROM public.portal_account_student ps WHERE ps.tenant_id = v_tenant AND ps.student_id = c.id)
      UNION ALL
      SELECT 'student', c.id, c.id, 'lead' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.lead l WHERE l.tenant_id = v_tenant AND l.student_id = c.id)
      UNION ALL
      SELECT 'student', c.id, c.id, 'waiting_list' FROM created c -- 0122
       WHERE EXISTS (SELECT 1 FROM public.waiting_list_entry w WHERE w.tenant_id = v_tenant AND w.student_id = c.id)
      UNION ALL
      SELECT 'student', f.id, f.id, 'edited' FROM filled f
       WHERE v_xact IS NULL
          OR NOT public.app_import_student_stamp_excused(v_tenant, p_job_id, f.id, f.last_write_xact)
      UNION ALL
      SELECT 'guardian', ds.guardian_id, ds.student_id, 'edited' FROM doomed d JOIN doomed_students ds ON ds.guardian_id = d.id
       WHERE d.last_write_xact IS DISTINCT FROM v_xact OR v_xact IS NULL OR ds.student_id IS NULL
      UNION ALL
      SELECT 'guardian', ds.guardian_id, ds.student_id, 'consent' FROM doomed_students ds
       WHERE EXISTS (SELECT 1 FROM public.consent_record cr WHERE cr.tenant_id = v_tenant AND cr.guardian_id = ds.guardian_id)
      UNION ALL
      SELECT 'guardian', ds.guardian_id, ds.student_id, 'portal_account' FROM doomed_students ds
       WHERE EXISTS (SELECT 1 FROM public.portal_account pa WHERE pa.tenant_id = v_tenant AND pa.guardian_id = ds.guardian_id)
    )
    SELECT DISTINCT u.k, u.rid, u.sid, u.why FROM used u ORDER BY 1, 2, 3, 4;

  ELSIF v_kind = 'enrolments' THEN
    PERFORM 1 FROM public.enrolment e
      WHERE e.tenant_id = v_tenant AND e.import_job_id = p_job_id ORDER BY e.id FOR UPDATE;
    PERFORM 1 FROM public.student s
      WHERE s.tenant_id = v_tenant
        AND s.id IN (SELECT r.student_id FROM public.import_row r
                     WHERE r.tenant_id = v_tenant AND r.import_job_id = p_job_id
                       AND r.student_id IS NOT NULL AND r.undo_data ? 'previousStudentStatus')
      ORDER BY s.id FOR UPDATE;

    RETURN QUERY
    WITH
    created AS (
      SELECT e.id, e.student_id, e.last_write_xact FROM public.enrolment e
       WHERE e.tenant_id = v_tenant AND e.import_job_id = p_job_id
    ),
    restored AS (
      SELECT DISTINCT s.id, s.last_write_xact FROM public.import_row r
        JOIN public.student s ON s.tenant_id = r.tenant_id AND s.id = r.student_id
       WHERE r.tenant_id = v_tenant AND r.import_job_id = p_job_id AND r.undo_data ? 'previousStudentStatus'
    ),
    used AS (
      SELECT 'enrolment'::text AS k, c.id AS rid, c.student_id AS sid, 'edited'::text AS why
        FROM created c WHERE c.last_write_xact IS DISTINCT FROM v_xact OR v_xact IS NULL
      UNION ALL
      SELECT 'enrolment', c.id, c.student_id, 'price_changed' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.enrolment_price p
                     WHERE p.tenant_id = v_tenant AND p.enrolment_id = c.id
                       AND (p.revision > 1 OR p.last_write_xact IS DISTINCT FROM v_xact OR v_xact IS NULL))
      UNION ALL
      SELECT 'enrolment', c.id, c.student_id, 'class' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.class_enrolment ce WHERE ce.tenant_id = v_tenant AND ce.enrolment_id = c.id)
      UNION ALL
      SELECT 'enrolment', c.id, c.student_id, 'payment' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.payment p WHERE p.tenant_id = v_tenant AND p.enrolment_id = c.id)
      UNION ALL
      SELECT 'enrolment', c.id, c.student_id, 'attendance' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.attendance a
                       JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
                      WHERE a.tenant_id = v_tenant AND ce.enrolment_id = c.id)
      UNION ALL
      SELECT 'enrolment', c.id, c.student_id, 'renewal' FROM created c -- 0063
       WHERE EXISTS (SELECT 1 FROM public.renewal rn
                     WHERE rn.tenant_id = v_tenant AND (rn.enrolment_id = c.id OR rn.renewed_enrolment_id = c.id))
      UNION ALL
      SELECT 'student', r.id, r.id, 'edited' FROM restored r
       WHERE v_xact IS NULL
          OR NOT public.app_import_student_stamp_excused(v_tenant, p_job_id, r.id, r.last_write_xact)
      UNION ALL
      SELECT 'student', r.id, r.id, 'enrolment' FROM restored r
       WHERE EXISTS (SELECT 1 FROM public.enrolment e
                     WHERE e.tenant_id = v_tenant AND e.student_id = r.id AND e.status = 'active'
                       AND e.import_job_id IS DISTINCT FROM p_job_id)
    )
    SELECT DISTINCT u.k, u.rid, u.sid, u.why FROM used u ORDER BY 1, 2, 3, 4;

  ELSIF v_kind = 'syllabus' THEN
    -- The syllabus row first (the lock the editor takes too), then the job's lessons.
    PERFORM 1 FROM public.syllabus s
      WHERE s.tenant_id = v_tenant AND s.course_id = v_course FOR UPDATE;
    PERFORM 1 FROM public.syllabus_lesson l
      WHERE l.tenant_id = v_tenant
        AND l.id IN (SELECT r.syllabus_lesson_id FROM public.import_row r
                     WHERE r.tenant_id = v_tenant AND r.import_job_id = p_job_id
                       AND r.syllabus_lesson_id IS NOT NULL)
      ORDER BY l.id FOR UPDATE;

    RETURN QUERY
    WITH
    syl AS (
      SELECT s.id, s.last_write_xact FROM public.syllabus s
       WHERE s.tenant_id = v_tenant AND s.course_id = v_course
    ),
    created AS (
      SELECT l.id, l.last_write_xact FROM public.import_row r
        JOIN public.syllabus_lesson l ON l.tenant_id = r.tenant_id AND l.id = r.syllabus_lesson_id
       WHERE r.tenant_id = v_tenant AND r.import_job_id = p_job_id
    ),
    used AS (
      SELECT 'syllabus'::text AS k, s.id AS rid, NULL::uuid AS sid, 'edited'::text AS why
        FROM syl s WHERE s.last_write_xact IS DISTINCT FROM v_xact OR v_xact IS NULL
      UNION ALL
      SELECT 'syllabus', s.id, NULL, 'edited' FROM syl s
       WHERE EXISTS (SELECT 1 FROM public.import_row r
                     WHERE r.tenant_id = v_tenant AND r.import_job_id = p_job_id
                       AND r.status = 'imported' AND r.syllabus_lesson_id IS NULL)
      UNION ALL
      SELECT 'course', v_course, NULL, 'edited' WHERE NOT EXISTS (SELECT 1 FROM syl)
      UNION ALL
      SELECT 'syllabus_lesson', c.id, NULL, 'edited' FROM created c
       WHERE c.last_write_xact IS DISTINCT FROM v_xact OR v_xact IS NULL
      UNION ALL
      SELECT 'syllabus_lesson', c.id, NULL, 'taught' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.class_session cs
                     WHERE cs.tenant_id = v_tenant AND cs.syllabus_lesson_id = c.id AND cs.status = 'taught')
      UNION ALL
      SELECT 'syllabus_lesson', c.id, NULL, 'lesson_report' FROM created c
       WHERE EXISTS (SELECT 1 FROM public.lesson_report lr
                     WHERE lr.tenant_id = v_tenant AND lr.syllabus_lesson_id = c.id)
    )
    SELECT DISTINCT u.k, u.rid, u.sid, u.why FROM used u ORDER BY 1, 2, 3, 4;

  ELSIF v_kind = 'payments' THEN
    -- The enrolment locks of 0038 first, in enrolment order (the order every multi-enrolment
    -- caller uses), then the job's payments, so a concurrent void or correction either finished
    -- before (and is reported) or waits for the undo.
    FOR v_enrolment IN SELECT DISTINCT p.enrolment_id FROM public.payment p
                        WHERE p.tenant_id = v_tenant AND p.import_job_id = p_job_id
                        ORDER BY p.enrolment_id LOOP
      PERFORM pg_catalog.pg_advisory_xact_lock(
        pg_catalog.hashtextextended('payment_schedule:' || v_tenant::text || ':' || v_enrolment::text, 0));
    END LOOP;
    PERFORM 1 FROM public.payment p
      WHERE p.tenant_id = v_tenant AND p.import_job_id = p_job_id ORDER BY p.id FOR UPDATE;

    RETURN QUERY
    WITH
    created AS (
      SELECT p.id, e.student_id, p.voided_at, p.last_write_xact FROM public.payment p
        JOIN public.enrolment e ON e.tenant_id = p.tenant_id AND e.id = p.enrolment_id
       WHERE p.tenant_id = v_tenant AND p.import_job_id = p_job_id
    ),
    used AS (
      SELECT 'payment'::text AS k, c.id AS rid, c.student_id AS sid, 'voided'::text AS why
        FROM created c WHERE c.voided_at IS NOT NULL
      UNION ALL
      SELECT 'payment', c.id, c.student_id, 'edited' FROM created c
       WHERE c.last_write_xact IS DISTINCT FROM v_xact OR v_xact IS NULL
    )
    SELECT DISTINCT u.k, u.rid, u.sid, u.why FROM used u ORDER BY 1, 2, 3, 4;
  END IF;

  PERFORM pg_catalog.set_config('app.branch_ids', coalesce(v_caller_branches, ''), true);
  RETURN;
END
$$;
