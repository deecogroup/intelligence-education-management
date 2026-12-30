-- Families linked to Zalo on the owner's overview (issue #514): one read function, no table, column, policy
-- or stored data.
-- Journal idx 157 (`when` 1800400000000), tag 0193_zalo_linked_students, after 0192_zalo_link_code_cleanup.
-- Hand-written; the snapshot equals 0192's.
-- Rollback: drizzle/down/0193_zalo_linked_students.sql (drops the function; never refuses).

-- The students with at least one parent who is linked to the center's Zalo account now and has not unfollowed
-- it: the state `linked` of app_guardian_zalo_status (0187), for every student at once instead of one call each.
-- Ids of students only: no Zalo id, no parent, no number of links, no date. 42501 for HR, teachers and every
-- non-staff context; row security on student binds this definer, so only the caller's branches come back.
CREATE FUNCTION app_zalo_linked_students() RETURNS TABLE (student_id uuid)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'user'
     OR NOT public.app_can_see_student_records() THEN
    RAISE EXCEPTION 'this role may not see whether a parent is linked'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'zalo_link_role';
  END IF;
  RETURN QUERY
    SELECT DISTINCT s.id
      FROM public.guardian_channel_link l
      JOIN public.student_guardian sg ON sg.tenant_id = l.tenant_id AND sg.guardian_id = l.guardian_id
      JOIN public.student s ON s.tenant_id = sg.tenant_id AND s.id = sg.student_id
     WHERE l.tenant_id = v_tenant AND l.channel = 'zalo' AND l.unfollowed_at IS NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_zalo_linked_students() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_zalo_linked_students() TO iem_app;
