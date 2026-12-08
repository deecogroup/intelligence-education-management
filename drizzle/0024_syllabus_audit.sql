-- Issue #90: the syllabus.changed audit action (syllabus editor), and app_can_manage_course()
-- refuses a branch manager while the course still has a class at a branch outside their list
-- (a course withdrawn from a branch keeps its running classes, class_guard): row security hides
-- those classes' sessions and lesson reports from them, so they could not keep the syllabus
-- consistent there (taught lessons, lesson n = session n). The owner is unchanged.
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";--> statement-breakpoint
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed'));--> statement-breakpoint
-- Whether the course has a class at a branch the caller may not use. The caller cannot see
-- those classes (tenant_branch_isolation), and the definer iem_owner is bound by the same FORCE
-- RLS. No new policy is added: a TO iem_owner read policy matching a staff context would also
-- open other branches' classes to every other definer function (e.g. app_class_roster), and any
-- flag it keyed on would be a setting the app role can set itself. Instead the function captures
-- the caller's branch list, switches to the anonymous context of the same tenant (where the
-- existing read-only class_portal_read policy of 0015 lets iem_owner see the tenant's classes),
-- runs one EXISTS and restores the caller's context before returning. (A function-level SET
-- clause would be neater but needs superuser for app.* placeholders.) An error in between aborts
-- the (sub)transaction, which rolls the settings back too. Answers only a boolean, for the
-- caller's tenant only. VOLATILE: it changes settings, even though it restores them.
CREATE FUNCTION app_course_has_class_outside(p_course_id uuid) RETURNS boolean
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  -- As app_branch_allowed() sees them: none without a valid actor.
  v_branches uuid[] := CASE WHEN public.app_current_actor_type() IS NULL THEN '{}'::uuid[]
                            ELSE public.app_current_branch_ids() END;
  v_actor text := current_setting('app.actor_type', true);
  v_user text := current_setting('app.user_id', true);
  v_role text := current_setting('app.role', true);
  v_branch_ids text := current_setting('app.branch_ids', true);
  v_found boolean;
BEGIN
  IF v_tenant IS NULL THEN
    RETURN false;
  END IF;
  PERFORM set_config('app.actor_type', 'anonymous', true), set_config('app.user_id', '', true),
          set_config('app.role', '', true), set_config('app.branch_ids', '', true);
  SELECT public.app_current_actor_type() = 'anonymous' AND EXISTS (
           SELECT 1 FROM public.class k
            WHERE k.tenant_id = v_tenant AND k.course_id = p_course_id
              AND NOT (k.branch_id = ANY (v_branches)))
    INTO v_found;
  PERFORM set_config('app.actor_type', coalesce(v_actor, ''), true),
          set_config('app.user_id', coalesce(v_user, ''), true),
          set_config('app.role', coalesce(v_role, ''), true),
          set_config('app.branch_ids', coalesce(v_branch_ids, ''), true);
  RETURN coalesce(v_found, false);
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_course_has_class_outside(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_course_has_class_outside(uuid) TO iem_app;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION app_can_manage_course(p_course_id uuid) RETURNS boolean
  LANGUAGE sql STABLE
  AS $$ SELECT coalesce(
          public.app_current_role() = 'owner'
          OR (public.app_current_role() = 'branch_manager'
              AND NOT EXISTS (
                SELECT 1 FROM public.course_branch cb
                WHERE cb.tenant_id = public.app_current_tenant_id() AND cb.course_id = p_course_id
                  AND NOT coalesce(public.app_branch_allowed(cb.branch_id), false))
              AND NOT public.app_course_has_class_outside(p_course_id)
              AND (EXISTS (
                     SELECT 1 FROM public.course_branch cb
                     WHERE cb.tenant_id = public.app_current_tenant_id() AND cb.course_id = p_course_id)
                   OR NOT EXISTS (
                     SELECT 1 FROM public.course c
                     WHERE c.tenant_id = public.app_current_tenant_id() AND c.id = p_course_id
                       AND NOT public.app_xact_wrote(c.last_write_xact)))),
          false) $$;
