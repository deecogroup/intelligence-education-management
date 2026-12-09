-- Rollback of 0085_portal_attendance (#133). Applied by `pnpm db:rollback` as the owner role.
-- Drops app_portal_student_attendance, app_portal_student_makeup_credits and
-- makeup_credit_portal_read; restores verbatim 0063's makeup_credit_owner_select (no anonymous
-- actor) and 0054's app_portal_student_sessions (no is_makeup column, no make-up sessions). No data
-- involved.
DROP FUNCTION app_portal_student_attendance(uuid, uuid, timestamptz, uuid, integer);
DROP FUNCTION app_portal_student_makeup_credits(uuid, uuid);
DROP POLICY makeup_credit_portal_read ON makeup_credit;
DROP POLICY makeup_credit_owner_select ON makeup_credit;
CREATE POLICY makeup_credit_owner_select ON makeup_credit AS RESTRICTIVE FOR SELECT TO iem_owner
  USING (app_can_see_student_records() OR coalesce(app_current_actor_type() = 'system', false)
         OR (coalesce(app_current_role() = 'teacher', false)
             AND EXISTS (SELECT 1 FROM class_session s
                          WHERE s.tenant_id = makeup_credit.tenant_id AND s.id = makeup_credit.missed_class_session_id
                            AND coalesce(s.substitute_teacher_id, s.teacher_id) = app_current_teacher_id())));
DROP FUNCTION app_portal_student_sessions(uuid, uuid, integer);
CREATE FUNCTION public.app_portal_student_sessions(p_portal_account_id uuid, p_student_id uuid, p_limit integer)
 RETURNS TABLE(class_session_id uuid, class_id uuid, class_name text, starts_at timestamp with time zone, ends_at timestamp with time zone, status text, branch_name text, room_name text, teacher_display_name text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  -- Raises 42501 unless the context is the anonymous actor of a tenant.
  v_ids uuid[] := public.app_portal_account_student_ids(p_portal_account_id);
BEGIN
  IF p_limit > 50 THEN
    RAISE EXCEPTION 'at most 50 sessions per call'
      USING ERRCODE = 'program_limit_exceeded';
  END IF;
  IF p_student_id IS NULL OR p_limit IS NULL OR p_limit < 1 OR NOT p_student_id = ANY (v_ids) THEN
    RETURN;
  END IF;
  RETURN QUERY
    SELECT s.id, c.id, c.name, s.starts_at, s.ends_at, s.status, b.name, r.name,
           tc.display_name
      FROM public.class_enrolment ce
      JOIN public.tenant t ON t.id = ce.tenant_id
      JOIN public.class c ON c.tenant_id = ce.tenant_id AND c.id = ce.class_id
      JOIN public.class_session s ON s.tenant_id = ce.tenant_id AND s.class_id = ce.class_id
      JOIN public.branch b ON b.tenant_id = s.tenant_id AND b.id = s.branch_id
      LEFT JOIN public.room r ON r.tenant_id = s.tenant_id AND r.id = s.room_id
      LEFT JOIN public.teacher tc
        ON tc.tenant_id = s.tenant_id AND tc.id = coalesce(s.substitute_teacher_id, s.teacher_id)
     WHERE ce.tenant_id = v_tenant AND ce.student_id = p_student_id
       AND s.ends_at > now()
       AND c.status IN ('planned', 'open')
       AND (ce.left_on IS NULL OR ce.left_on >= (now() AT TIME ZONE t.time_zone)::date)
       AND ce.joined_on <= (s.starts_at AT TIME ZONE t.time_zone)::date
       AND (ce.left_on IS NULL OR ce.left_on >= (s.starts_at AT TIME ZONE t.time_zone)::date)
       AND NOT public.app_enrolment_paused_on(ce.enrolment_id, (s.starts_at AT TIME ZONE t.time_zone)::date)
     ORDER BY s.starts_at, s.id
     LIMIT p_limit;
END
$function$

;

REVOKE ALL ON FUNCTION app_portal_student_sessions(uuid, uuid, integer) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app_portal_student_sessions(uuid, uuid, integer) TO iem_app;
