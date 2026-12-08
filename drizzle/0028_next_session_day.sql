-- Exercise due date default (issue #93 AC2): app_next_session_day(), the local date of the class's
-- next session, for teachers who cannot see that session. Hand-written; no table, column or
-- audit action changes (the exercise names in lesson_report.saved/corrected metadata.fields are
-- TS-only, LESSON_REPORT_AUDIT_FIELDS "exercises").
-- architecture.md §4, "Migrated: exercise due date default".
-- Rollback: drizzle/down/0028_next_session_day.sql (reversible; drops the function).
--
-- AC2: the due date defaults to the next session's date. The next session may be another
-- teacher's (the caller is the substitute of this session, or the class teacher and the next one
-- is covered): class_session_teacher_select hides it. So, as app_lesson_report_prefill (0027),
-- SECURITY DEFINER with the same gate and the same context switch, used for that one read only:
-- after the caller's own context has shown that the caller may read this session's report (a
-- signed-in user of the tenant, app_can_read_lesson_report: student-records roles of the
-- branch, the teacher or substitute of the session; not HR, not other teachers) and that the
-- session is visible under the caller's policies, it switches to role branch_manager with
-- branch_ids = the session's branch only, reads the next session's start and restores the
-- caller's settings (an error aborts the (sub)transaction, which restores them too).
--
-- "Next" = the nearest later session of the same class in the walk order of 0026 (starts_at,
-- sequence_no, id) that is not cancelled (taught or scheduled). Returned: only its start as a
-- local date in the tenant's time zone (tenant.time_zone, read as the caller), the same day
-- exercise_guard compares the due date with. NULL when there is no later session, or when the
-- caller may not read this session's report (HR, other teachers, other branches or tenants,
-- system or anonymous actors, unknown id). VOLATILE: it changes settings, even though it
-- restores them.
CREATE FUNCTION app_next_session_day(p_class_session_id uuid) RETURNS date
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_class uuid;
  v_branch uuid;
  v_starts timestamptz;
  v_seq integer;
  v_zone text;
  v_next timestamptz;
  v_actor text := current_setting('app.actor_type', true);
  v_role text := current_setting('app.role', true);
  v_branch_ids text := current_setting('app.branch_ids', true);
BEGIN
  IF v_tenant IS NULL OR public.app_current_user_id() IS NULL
     OR public.app_current_actor_type() IS DISTINCT FROM 'user'
     OR NOT coalesce(public.app_can_read_lesson_report(p_class_session_id), false) THEN
    RETURN NULL;
  END IF;
  SELECT s.class_id, s.branch_id, s.starts_at, s.sequence_no, t.time_zone
    INTO v_class, v_branch, v_starts, v_seq, v_zone
    FROM public.class_session s
    JOIN public.tenant t ON t.id = s.tenant_id
   WHERE s.tenant_id = v_tenant AND s.id = p_class_session_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  PERFORM set_config('app.actor_type', 'user', true), set_config('app.role', 'branch_manager', true),
          set_config('app.branch_ids', v_branch::text, true);
  SELECT s.starts_at INTO v_next
    FROM public.class_session s
   WHERE s.tenant_id = v_tenant AND s.class_id = v_class AND s.status <> 'cancelled'
     AND (s.starts_at, s.sequence_no, s.id) > (v_starts, v_seq, p_class_session_id)
   ORDER BY s.starts_at, s.sequence_no, s.id
   LIMIT 1;
  PERFORM set_config('app.actor_type', coalesce(v_actor, ''), true),
          set_config('app.role', coalesce(v_role, ''), true),
          set_config('app.branch_ids', coalesce(v_branch_ids, ''), true);

  RETURN (v_next AT TIME ZONE v_zone)::date;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_next_session_day(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_next_session_day(uuid) TO iem_app;
