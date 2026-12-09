-- Rollback of 0063_student_care_renewals (#115). Applied by `pnpm db:rollback` as the owner role.
-- Refuses while any make-up credit, renewal rule, renewal (including the renewals 0063 created for
-- older renewal tasks), assessment, inbound message or absence conversation exists: student-care
-- history is never deleted by a rollback; export and remove it by hand (an owner decision) first,
-- with the renewal tasks that name those renewals. FORCE RLS applies to the owner too; lifted for
-- the check. Then drops the enrolment and attendance triggers, the six tables,
-- follow_up_task.renewal_id (its check, key and index) and the functions, and restores verbatim
-- from 0050 follow_up_task_guard and the follow_up_task_select / follow_up_task_update policies
-- for every role, from 0052 app_earned_tuition_inputs and from 0051 app_import_used_records. No
-- audit actions or settings were added.
ALTER TABLE "makeup_credit" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "renewal_rule" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "renewal" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "assessment" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "inbound_message" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "absence_conversation" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "makeup_credit") OR EXISTS (SELECT 1 FROM "renewal_rule") OR EXISTS (SELECT 1 FROM "renewal")
     OR EXISTS (SELECT 1 FROM "assessment") OR EXISTS (SELECT 1 FROM "inbound_message")
     OR EXISTS (SELECT 1 FROM "absence_conversation") THEN
    RAISE EXCEPTION 'make-up credits, renewal rules, renewals, assessments, inbound messages or absence conversations exist; export and remove them by hand before rolling back 0063';
  END IF;
END $$;

DROP TRIGGER enrolment_renewal_match ON enrolment;
DROP FUNCTION app_renewal_match_enrolment();
DROP TRIGGER attendance_makeup_credit_guard ON attendance;
DROP FUNCTION attendance_makeup_credit_guard();
DROP FUNCTION app_renewal_sync(date);
DROP FUNCTION app_enrolment_sessions_left(uuid[]);

-- app_earned_tuition_inputs back to 0052 (expired credits returned as 0), verbatim.
CREATE OR REPLACE FUNCTION app_earned_tuition_inputs(p_branch_ids uuid[], p_from date, p_to date)
  RETURNS TABLE (enrolment_id uuid, branch_id uuid, student_id uuid, course_id uuid,
                 enrolment_status text, billing_unit text, start_date date,
                 agreed_price_vnd bigint, sessions_purchased integer, period_days integer,
                 pauses jsonb, end_on date, end_reason text,
                 attended_open integer, attended_close integer,
                 expired_credits_open integer, expired_credits_close integer,
                 paid_open_vnd bigint, paid_close_vnd bigint,
                 released_open_vnd bigint, released_close_vnd bigint)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_open date;
  v_tz text;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'user'
     OR public.app_current_role() IS NULL
     OR public.app_current_role() NOT IN ('owner', 'branch_manager', 'accountant') THEN
    RAISE EXCEPTION 'earned tuition is read by the owner, branch managers and accountants only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'earned_tuition_role';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_from > p_to
     OR pg_catalog.array_position(p_branch_ids, NULL) IS NOT NULL
     OR pg_catalog.cardinality(p_branch_ids) > 1000 THEN
    RAISE EXCEPTION 'a period needs both dates in order, and at most 1000 branches without empty ids'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'earned_tuition_filter';
  END IF;
  v_open := p_from - 1;
  SELECT t.time_zone INTO v_tz FROM public.tenant t WHERE t.id = v_tenant;

  RETURN QUERY
  WITH en AS (
    SELECT e.id, e.branch_id, e.student_id, e.course_id, e.status, c.billing_unit, e.start_date,
           CASE WHEN c.billing_unit = 'sessions'
                THEN coalesce(e.sessions_purchased::integer, c.session_count::integer) END AS sessions_purchased,
           CASE WHEN c.billing_unit = 'months'
                THEN ((e.start_date + pg_catalog.make_interval(months => c.month_count::integer))::date
                      - e.start_date) END AS period_days
      FROM public.enrolment e
      JOIN public.course c ON c.tenant_id = e.tenant_id AND c.id = e.course_id
     WHERE e.tenant_id = v_tenant
       AND (p_branch_ids IS NULL OR e.branch_id = ANY (p_branch_ids))
       AND public.app_can_read_finance(e.branch_id)
  ),
  ids AS (
    SELECT coalesce(pg_catalog.array_agg(en.id), '{}'::uuid[]) AS a FROM en
  ),
  pr AS (
    SELECT DISTINCT ON (ep.enrolment_id) ep.enrolment_id, ep.agreed_price_vnd
      FROM public.enrolment_price ep, ids
     WHERE ep.tenant_id = v_tenant AND ep.enrolment_id = ANY (ids.a)
     ORDER BY ep.enrolment_id, ep.revision DESC
  ),
  ev AS (
    SELECT DISTINCT ON (x.enrolment_id) x.enrolment_id, x.end_on, x.end_reason
      FROM (SELECT r.enrolment_id, r.effective_on AS end_on, 'refund'::text AS end_reason
              FROM public.refund r, ids
             WHERE r.tenant_id = v_tenant AND r.enrolment_id = ANY (ids.a)
               AND r.status = 'approved' AND r.ends_enrolment
            UNION ALL
            SELECT t.from_enrolment_id, t.transfer_on, 'transfer'::text
              FROM public.transfer t, ids
             WHERE t.tenant_id = v_tenant AND t.from_enrolment_id = ANY (ids.a)) x
     ORDER BY x.enrolment_id, x.end_on, x.end_reason
  ),
  att AS (
    SELECT ce.enrolment_id,
           pg_catalog.count(*) FILTER (WHERE s.local_day <= v_open)::integer AS attended_open,
           pg_catalog.count(*)::integer AS attended_close
      FROM public.attendance a
      JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
      JOIN public.class_session cs ON cs.tenant_id = a.tenant_id AND cs.id = a.class_session_id
      CROSS JOIN LATERAL (SELECT (cs.starts_at AT TIME ZONE v_tz)::date AS local_day) s
      CROSS JOIN ids
      LEFT JOIN ev ON ev.enrolment_id = ce.enrolment_id
     WHERE a.tenant_id = v_tenant
       AND ce.tenant_id = v_tenant AND ce.enrolment_id = ANY (ids.a)
       AND a.status IN ('present', 'late', 'absent')
       AND cs.status <> 'cancelled'
       AND s.local_day <= p_to
       AND (ev.end_on IS NULL OR s.local_day < ev.end_on)
     GROUP BY ce.enrolment_id
  ),
  pa AS (
    SELECT p.enrolment_id,
           pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('startsOn', p.starts_on, 'endsOn', p.ends_on)
                                ORDER BY p.starts_on) AS pauses
      FROM public.pause p, ids
     WHERE p.tenant_id = v_tenant AND p.enrolment_id = ANY (ids.a) AND p.status = 'active'
     GROUP BY p.enrolment_id
  ),
  pd AS (
    SELECT p.enrolment_id,
           pg_catalog.sum(p.amount_vnd) FILTER (WHERE (p.paid_at AT TIME ZONE v_tz)::date <= v_open) AS open_amount,
           pg_catalog.sum(p.amount_vnd) FILTER (WHERE (p.paid_at AT TIME ZONE v_tz)::date <= p_to) AS close_amount
      FROM public.payment p, ids
     WHERE p.tenant_id = v_tenant AND p.enrolment_id = ANY (ids.a) AND p.voided_at IS NULL
     GROUP BY p.enrolment_id
  ),
  rf AS (
    SELECT r.enrolment_id,
           pg_catalog.sum(r.amount_vnd) FILTER (WHERE (r.paid_at AT TIME ZONE v_tz)::date <= v_open) AS open_amount,
           pg_catalog.sum(r.amount_vnd) FILTER (WHERE (r.paid_at AT TIME ZONE v_tz)::date <= p_to) AS close_amount,
           pg_catalog.sum(r.price_released_vnd) FILTER (WHERE (r.paid_at AT TIME ZONE v_tz)::date <= v_open) AS open_released,
           pg_catalog.sum(r.price_released_vnd) FILTER (WHERE (r.paid_at AT TIME ZONE v_tz)::date <= p_to) AS close_released
      FROM public.refund r, ids
     WHERE r.tenant_id = v_tenant AND r.enrolment_id = ANY (ids.a) AND r.status = 'approved'
     GROUP BY r.enrolment_id
  ),
  -- No join to `transfer`: it is visible at the old branch only (section 1).
  tr AS (
    SELECT ta.enrolment_id,
           pg_catalog.sum(CASE ta.direction WHEN 'in' THEN ta.amount_vnd ELSE -ta.amount_vnd END)
             FILTER (WHERE ta.transfer_on <= v_open) AS open_amount,
           pg_catalog.sum(CASE ta.direction WHEN 'in' THEN ta.amount_vnd ELSE -ta.amount_vnd END)
             FILTER (WHERE ta.transfer_on <= p_to) AS close_amount,
           pg_catalog.sum(ta.price_released_vnd) FILTER (WHERE ta.transfer_on <= v_open) AS open_released,
           pg_catalog.sum(ta.price_released_vnd) FILTER (WHERE ta.transfer_on <= p_to) AS close_released
      FROM public.transfer_amount ta, ids
     WHERE ta.tenant_id = v_tenant AND ta.enrolment_id = ANY (ids.a)
     GROUP BY ta.enrolment_id
  ),
  m AS (
    SELECT en.id,
           (coalesce(pd.open_amount, 0) - coalesce(rf.open_amount, 0) + coalesce(tr.open_amount, 0))::bigint AS paid_open,
           (coalesce(pd.close_amount, 0) - coalesce(rf.close_amount, 0) + coalesce(tr.close_amount, 0))::bigint AS paid_close,
           (coalesce(rf.open_released, 0) + coalesce(tr.open_released, 0))::bigint AS released_open,
           (coalesce(rf.close_released, 0) + coalesce(tr.close_released, 0))::bigint AS released_close
      FROM en
      LEFT JOIN pd ON pd.enrolment_id = en.id
      LEFT JOIN rf ON rf.enrolment_id = en.id
      LEFT JOIN tr ON tr.enrolment_id = en.id
  )
  SELECT en.id, en.branch_id, en.student_id, en.course_id, en.status, en.billing_unit, en.start_date,
         pr.agreed_price_vnd, en.sessions_purchased, en.period_days,
         coalesce(pa.pauses, '[]'::jsonb), ev.end_on, ev.end_reason,
         coalesce(att.attended_open, 0), coalesce(att.attended_close, 0),
         0, 0,
         m.paid_open, m.paid_close, m.released_open, m.released_close
    FROM en
    JOIN m ON m.id = en.id
    LEFT JOIN pr ON pr.enrolment_id = en.id
    LEFT JOIN ev ON ev.enrolment_id = en.id
    LEFT JOIN att ON att.enrolment_id = en.id
    LEFT JOIN pa ON pa.enrolment_id = en.id
   WHERE en.start_date <= p_to
      OR m.paid_open <> 0 OR m.paid_close <> 0 OR m.released_open <> 0 OR m.released_close <> 0
   ORDER BY en.branch_id, en.id;
END
$$;

-- app_import_used_records back to 0051, verbatim.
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

-- follow_up_task back to 0050.
DROP POLICY follow_up_task_owner_select ON follow_up_task;
DROP POLICY follow_up_task_owner_update ON follow_up_task;
DROP POLICY follow_up_task_renewal_insert ON follow_up_task;
DROP POLICY follow_up_task_renewal_update ON follow_up_task;
ALTER POLICY follow_up_task_select ON follow_up_task TO public;
ALTER POLICY follow_up_task_update ON follow_up_task TO public;
ALTER TABLE "follow_up_task" DROP CONSTRAINT "follow_up_task_renewal_check";
ALTER TABLE "follow_up_task" DROP CONSTRAINT "follow_up_task_renewal_fk";
DROP INDEX "follow_up_task_tenant_renewal_idx";
ALTER TABLE "follow_up_task" DROP COLUMN "renewal_id";
CREATE OR REPLACE FUNCTION follow_up_task_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_role text := public.app_current_role();
  v_system boolean := coalesce(public.app_current_actor_type() = 'system', false);
BEGIN
  IF TG_OP = 'INSERT' AND NEW.kind = 'overdue' AND current_user IS DISTINCT FROM 'iem_owner' THEN
    RAISE EXCEPTION 'overdue tasks are opened by the overdue job only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'follow_up_task_kind';
  END IF;
  IF NEW.assigned_user_id IS NOT NULL
     AND (TG_OP = 'INSERT' OR NEW.assigned_user_id IS DISTINCT FROM OLD.assigned_user_id)
     AND NOT public.app_follow_up_assignable(NEW.assigned_user_id, NEW.branch_id) THEN
    RAISE EXCEPTION 'a task is assigned to an active tuition role of its branch'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'follow_up_task_assignee';
  END IF;
  IF TG_OP = 'INSERT' THEN
    NEW.status := 'open';
    NEW.outcome := NULL;
    NEW.outcome_at := NULL;
    NEW.outcome_by := NULL;
    NEW.done_at := NULL;
    NEW.done_by := NULL;
    NEW.closed_at := NULL;
    NEW.created_by := public.app_current_user_id();
    NEW.created_at := pg_catalog.now();
    NEW.updated_at := pg_catalog.now();
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.enrolment_id, NEW.student_id, NEW.kind, NEW.overdue_since,
      NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.enrolment_id, OLD.student_id, OLD.kind,
                       OLD.overdue_since, OLD.created_by, OLD.created_at) THEN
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
  IF v_role = 'sales' AND (NEW.assigned_user_id IS DISTINCT FROM OLD.assigned_user_id
                           OR NEW.due_on IS DISTINCT FROM OLD.due_on OR NEW.status = 'closed') THEN
    RAISE EXCEPTION 'sales record the outcome and mark their own task done only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'follow_up_task_sales';
  END IF;
  IF NEW.status = 'closed' AND NOT (v_system OR coalesce(v_role IN ('owner', 'branch_manager', 'accountant'), false)) THEN
    RAISE EXCEPTION 'tasks are closed by the system or a manager'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'follow_up_task_sales';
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

-- The six tables (their policies and triggers go with them).
DROP TABLE "inbound_message";
DROP TABLE "absence_conversation";
DROP TABLE "assessment";
DROP TABLE "makeup_credit";
DROP TABLE "renewal";
DROP TABLE "renewal_rule";

DROP FUNCTION app_renewal_close_tasks();
DROP FUNCTION renewal_guard();
DROP FUNCTION renewal_rule_stamp();
DROP FUNCTION app_enrolment_is_transfer_target(uuid);
DROP FUNCTION app_renewal_assignable(uuid, uuid);
DROP FUNCTION app_can_read_renewal(uuid);
DROP FUNCTION app_can_write_renewal(uuid);
DROP FUNCTION app_can_manage_renewal_rule(uuid);
DROP FUNCTION makeup_credit_guard();
DROP FUNCTION makeup_credit_missed();
DROP FUNCTION app_makeup_credit_transition_ok(text, text);
DROP FUNCTION assessment_stamp();
DROP FUNCTION assessment_student();
DROP FUNCTION app_can_read_assessment(uuid);
DROP FUNCTION app_can_change_assessment(text, uuid, uuid, uuid);
DROP FUNCTION app_can_write_assessment(text, uuid, uuid);
DROP FUNCTION app_teacher_teaches_student(uuid);
DROP FUNCTION app_teacher_class_student(uuid, uuid);
DROP FUNCTION app_teacher_teaches_class(uuid);
DROP FUNCTION inbound_message_stamp();
DROP FUNCTION absence_conversation_guard();
DROP FUNCTION absence_conversation_links();
DROP FUNCTION app_can_see_family_message(uuid, uuid);
