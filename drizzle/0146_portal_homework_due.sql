-- ===== #377 item 1 hand-written part ============================================================
-- Portal home: the homework a child has due in a date range, in one call (issue #377 item 1, a
-- follow-up of #176; defaults rows 255, 354 and 355; architecture.md §4 "Migrated: portal homework
-- due (#377)"). No generated part: src/db/schema.ts does not change (snapshot 0146_snapshot.json is
-- 0144's, chained after it). No table, column, CHECK, policy, index or audit action.
--
--   1. app_portal_student_homework(account, student, from, to): for a portal session, the
--      exercises the student has due from `from` to `to` (both included, at most 31 days), with
--      the class name and the session id of the lesson page. It replaces the home's lookup of the
--      six newest lessons with exercises (one query per lesson), which missed an exercise of an
--      older lesson due later.
--
-- Which exercises: the homework reminders' rule, not a second copy of it. The function calls 0144's
-- internal app_homework_reminder_items(day, NULL, student) once per day of the range, so the home
-- lists exactly what the evening-before reminder lists (defaults rows 354, 355): exercises of
-- sessions not cancelled, of classes where the student has a regular place that began on or before
-- the lesson's day and did not end before that day nor before the due date, whose enrolment is
-- paused neither on the lesson's day nor on the due date, and only while the student has not left
-- the center. Trial and make-up places list no homework (the lesson page itself still shows the
-- lesson's exercises to a child who was in it). Every exercise belongs to a lesson report
-- (exercise.lesson_report_id NOT NULL) and the rule implies the lesson page's roster rule (0031),
-- so every class_session_id returned opens /portal/lessons/<id>.
--
-- Who may call (ADR 0010, the pattern of every app_portal_student_* definer since 0031): the
-- anonymous actor of a tenant with the signed-in portal account id; app_portal_account_student_ids
-- raises 42501 for any other context (staff, system, no tenant) and answers the account's eligible
-- students (active account, phone still matching the guardian or the student, link in
-- portal_account_student, student eligible: a guardian's linked child or the student themself).
-- A student that is not one of them (another family's child, another tenant's id, unknown id)
-- gets no rows, so the page answers 404 as for the other portal readers. The definer runs as the
-- owner role under FORCE RLS: exercise, lesson_report and attendance are read through the
-- *_portal_read policies of 0031, the rest through the portal policies of 0009 and 0015, all
-- limited to the current tenant. Only class-level fields of the child's own classes leave the
-- function: never another student, attendance, notes, staff names or money.
--
-- Numbering: 0146 at journal idx 113 (`when` 1796950000000), after 0144_homework_reminders (#129,
-- idx 112); 0145 is reserved by another thread and not in this branch's journal. If 0145 lands
-- first with a later idx, renumber this one; it replaces no function and adds no audit action, so
-- nothing has to be restated.
-- Functions this migration replaces: none. It calls, without replacing,
-- app_portal_account_student_ids (0009) and app_homework_reminder_items (0144); whoever replaces
-- app_homework_reminder_items changes what the portal home lists too (intended: one rule).
-- Rollback: drizzle/down/0146_portal_homework_due.sql (refuses nothing; drops the function).

-- ===== 1. A portal child's homework due in a date range =========================================
-- app_portal_student_homework(p_portal_account_id, p_student_id, p_from, p_to): one row per
-- exercise of the student due on a day from p_from to p_to (dates in the center's calendar),
-- ordered by due date, then the lesson's start, the exercise's sort order and id (the reminders'
-- list order). Empty when the student is not one of the account's eligible students, when an
-- argument is NULL or when p_to is before p_from. More than 31 days (p_to - p_from > 30): 54000
-- portal_homework_range (the home asks for 7).
CREATE FUNCTION app_portal_student_homework(p_portal_account_id uuid, p_student_id uuid, p_from date, p_to date)
  RETURNS TABLE (exercise_id uuid, class_session_id uuid, class_id uuid, class_name text, title text, due_date date)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  -- Raises 42501 unless the context is the anonymous actor of a tenant.
  v_ids uuid[] := public.app_portal_account_student_ids(p_portal_account_id);
BEGIN
  IF p_to - p_from > 30 THEN
    RAISE EXCEPTION 'at most 31 days of homework per call'
      USING ERRCODE = 'program_limit_exceeded', CONSTRAINT = 'portal_homework_range';
  END IF;
  IF p_student_id IS NULL OR p_from IS NULL OR p_to IS NULL OR p_to < p_from
     OR NOT p_student_id = ANY (v_ids) THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT i.exercise_id, i.class_session_id, i.class_id, c.name, i.title, d.day
      FROM (SELECT g::date AS day FROM pg_catalog.generate_series(p_from, p_to, interval '1 day') g) d
      CROSS JOIN LATERAL public.app_homework_reminder_items(d.day, NULL, p_student_id) i
      JOIN public.class c ON c.tenant_id = v_tenant AND c.id = i.class_id
     ORDER BY d.day, i.branch_id, i.rn;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_portal_student_homework(uuid, uuid, date, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_portal_student_homework(uuid, uuid, date, date) TO iem_app;
