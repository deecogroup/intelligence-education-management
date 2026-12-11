-- Rollback of 0128_makeup_scheduling (#126). Applied by `pnpm db:rollback` as the owner role.
-- Refuses while audit_log holds a makeup_credit.scheduled, .unscheduled, .used or .released entry, a
-- make-up credit is booked into a room booking, or a make-up place names a credit (make-up history is
-- never deleted or rewritten by a rollback; remove it by hand, an owner decision, first). Then drops
-- the #126 functions and triggers and the two columns with their keys, index and CHECKs, and restores
-- verbatim: 0063's makeup_credit_scheduled_check, 0082's app_makeup_credit_transition_ok and
-- makeup_credit_guard, 0063's app_enrolment_sessions_left and app_earned_tuition_inputs, 0103's
-- app_earned_tuition_inputs_months, 0099's app_audit_action_category and 0125's audit action list.
-- A credit used through a make-up place keeps status `used` (0082 allows it; it then counts through
-- the make-up's attendance mark again, as before 0128). Deploy the previous app first: the #126
-- code calls the functions and writes the columns.
-- FORCE RLS applies to the owner too; lifted for the checks only (same transaction).
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "makeup_credit" NO FORCE ROW LEVEL SECURITY;
ALTER TABLE "class_enrolment" NO FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "audit_log" WHERE "action" IN ('makeup_credit.scheduled', 'makeup_credit.unscheduled',
                                                          'makeup_credit.used', 'makeup_credit.released')) THEN
    RAISE EXCEPTION 'audit_log has #126 make-up scheduling entries; remove them by hand before rolling back 0128';
  END IF;
  IF EXISTS (SELECT 1 FROM "makeup_credit" WHERE "scheduled_room_booking_id" IS NOT NULL) THEN
    RAISE EXCEPTION 'make-up credits are booked into separate make-up sessions (room bookings); unbook them before rolling back 0128';
  END IF;
  IF EXISTS (SELECT 1 FROM "class_enrolment" WHERE "makeup_credit_id" IS NOT NULL) THEN
    RAISE EXCEPTION 'make-up places were booked from credits; remove them by hand before rolling back 0128';
  END IF;
END $$;
ALTER TABLE "class_enrolment" FORCE ROW LEVEL SECURITY;
ALTER TABLE "makeup_credit" FORCE ROW LEVEL SECURITY;
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;

REVOKE UPDATE (scheduled_room_booking_id) ON makeup_credit FROM iem_app;

DROP TRIGGER room_booking_makeup_release ON room_booking;
DROP FUNCTION room_booking_makeup_release();
DROP TRIGGER class_session_makeup_release_delete ON class_session;
DROP TRIGGER class_session_makeup_release ON class_session;
DROP FUNCTION class_session_makeup_release();
DROP FUNCTION app_makeup_booking_mark(uuid, uuid, boolean);
DROP FUNCTION app_makeup_booking_roster(uuid);
DROP FUNCTION app_makeup_credit_sync_places(uuid, uuid[]);
DROP TRIGGER class_enrolment_makeup_credit_guard ON class_enrolment;
DROP FUNCTION class_enrolment_makeup_credit_guard();

-- 0082's lifecycle, verbatim (before the CHECK goes back, so no row is left with a booking).
CREATE OR REPLACE FUNCTION app_makeup_credit_transition_ok(p_from text, p_to text) RETURNS boolean
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT coalesce((p_from, p_to) IN (('available', 'scheduled'), ('available', 'expired'),
                                           ('scheduled', 'used'), ('scheduled', 'available'),
                                           ('scheduled', 'expired'), ('scheduled', 'scheduled'),
                                           ('available', 'available'), ('available', 'cancelled')), false) $$;

CREATE OR REPLACE FUNCTION makeup_credit_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
DECLARE
  v_role text := public.app_current_role();
  v_system boolean := coalesce(public.app_current_actor_type() = 'system', false);
  v_definer boolean := current_user = 'iem_owner';
  v_manager boolean := coalesce(v_role IN ('owner', 'branch_manager'), false);
BEGIN
  IF NEW.expires_at IS NOT NULL AND (TG_OP = 'INSERT' OR NEW.expires_at IS DISTINCT FROM OLD.expires_at)
     AND EXISTS (SELECT 1 FROM public.class_session s
                  WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.missed_class_session_id
                    AND NEW.expires_at < s.starts_at) THEN
    RAISE EXCEPTION 'a make-up credit does not expire before the session it makes up for'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'makeup_credit_expires_before_session';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status IS DISTINCT FROM 'available' THEN
      RAISE EXCEPTION 'a make-up credit starts available'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'makeup_credit_initial_status';
    END IF;
    IF NEW.kind = 'exception' THEN
      IF NOT v_manager THEN
        RAISE EXCEPTION 'the owner or a branch manager grants a make-up credit as an exception'
          USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'makeup_credit_exception_role';
      END IF;
      NEW.granted_by := public.app_current_user_id();
    ELSE
      NEW.granted_by := NULL;
    END IF;
    NEW.scheduled_class_session_id := NULL;
    NEW.scheduled_at := NULL;
    NEW.scheduled_by := NULL;
    NEW.used_at := NULL;
    NEW.expired_at := NULL;
    NEW.cancelled_at := NULL;
    NEW.created_by := public.app_current_user_id();
    NEW.created_at := pg_catalog.now();
    NEW.updated_at := pg_catalog.now();
    RETURN NEW;
  END IF;

  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.enrolment_id, NEW.student_id, NEW.missed_class_session_id, NEW.kind,
      NEW.exception_reason, NEW.granted_by, NEW.created_by, NEW.created_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.enrolment_id, OLD.student_id, OLD.missed_class_session_id,
                       OLD.kind, OLD.exception_reason, OLD.granted_by, OLD.created_by, OLD.created_at) THEN
    RAISE EXCEPTION 'a make-up credit keeps its enrolment and missed session'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'makeup_credit_immutable';
  END IF;
  IF OLD.status IN ('used', 'expired', 'cancelled') THEN
    RAISE EXCEPTION 'a used, expired or cancelled make-up credit does not change'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'makeup_credit_final';
  END IF;
  IF NOT public.app_makeup_credit_transition_ok(OLD.status, NEW.status) THEN
    RAISE EXCEPTION 'a make-up credit cannot go from % to %', OLD.status, NEW.status
      USING ERRCODE = 'check_violation', CONSTRAINT = 'makeup_credit_transition';
  END IF;
  IF NEW.status IN ('used', 'expired') AND NOT (v_system OR v_definer OR v_manager) THEN
    RAISE EXCEPTION 'credits are marked used or expired by the system or a manager'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'makeup_credit_role';
  END IF;
  IF NEW.status = 'cancelled' AND NOT (v_system AND v_definer) THEN
    RAISE EXCEPTION 'a credit is cancelled only when its attendance mark is corrected'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'makeup_credit_role';
  END IF;
  IF NEW.expires_at IS DISTINCT FROM OLD.expires_at AND NOT (v_definer OR v_manager) THEN
    RAISE EXCEPTION 'the owner or a branch manager changes a credit''s expiry'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'makeup_credit_role';
  END IF;

  IF NEW.status IN ('expired', 'cancelled') THEN
    NEW.scheduled_class_session_id := NULL;
    NEW.scheduled_at := NULL;
    NEW.scheduled_by := NULL;
    IF NEW.status = 'expired' THEN
      NEW.expired_at := pg_catalog.now();
    ELSE
      NEW.cancelled_at := pg_catalog.now();
    END IF;
  ELSIF NEW.status = 'available' THEN
    NEW.scheduled_class_session_id := NULL;
    NEW.scheduled_at := NULL;
    NEW.scheduled_by := NULL;
  ELSIF NEW.status = 'used' THEN
    NEW.scheduled_class_session_id := OLD.scheduled_class_session_id;
    NEW.scheduled_at := OLD.scheduled_at;
    NEW.scheduled_by := OLD.scheduled_by;
    NEW.used_at := pg_catalog.now();
  ELSIF NEW.scheduled_class_session_id IS DISTINCT FROM OLD.scheduled_class_session_id OR OLD.status <> 'scheduled' THEN
    IF NEW.scheduled_class_session_id IS NOT NULL
       AND EXISTS (SELECT 1 FROM public.class_session s
                    WHERE s.tenant_id = NEW.tenant_id AND s.id = NEW.scheduled_class_session_id AND s.status = 'cancelled') THEN
      RAISE EXCEPTION 'a make-up is not scheduled into a cancelled session'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'makeup_credit_session_cancelled';
    END IF;
    NEW.scheduled_at := pg_catalog.now();
    NEW.scheduled_by := public.app_current_user_id();
  ELSE
    NEW.scheduled_at := OLD.scheduled_at;
    NEW.scheduled_by := OLD.scheduled_by;
  END IF;
  IF NEW.status <> 'used' THEN
    NEW.used_at := NULL;
  END IF;
  IF NEW.status <> 'expired' THEN
    NEW.expired_at := NULL;
  END IF;
  IF NEW.status <> 'cancelled' THEN
    NEW.cancelled_at := NULL;
  END IF;
  RETURN NEW;
END
$$;

ALTER TABLE "class_enrolment" DROP CONSTRAINT "class_enrolment_makeup_credit_check";
DROP INDEX "class_enrolment_tenant_makeup_credit_idx";
ALTER TABLE "class_enrolment" DROP CONSTRAINT "class_enrolment_makeup_credit_fk";
ALTER TABLE "class_enrolment" DROP COLUMN "makeup_credit_id";
ALTER TABLE "makeup_credit" DROP CONSTRAINT "makeup_credit_tenant_id_id_enrolment_student_key";
ALTER TABLE "makeup_credit" DROP CONSTRAINT "makeup_credit_scheduled_check";
DROP INDEX "makeup_credit_tenant_scheduled_booking_idx";
ALTER TABLE "makeup_credit" DROP CONSTRAINT "makeup_credit_scheduled_booking_fk";
ALTER TABLE "makeup_credit" DROP COLUMN "scheduled_room_booking_id";
-- 0063's CHECK, verbatim.
ALTER TABLE "makeup_credit" ADD CONSTRAINT "makeup_credit_scheduled_check" CHECK (("makeup_credit"."status" in ('scheduled', 'used')) = ("makeup_credit"."scheduled_class_session_id" is not null)
          and ("makeup_credit"."scheduled_class_session_id" is null) = ("makeup_credit"."scheduled_at" is null)
          and "makeup_credit"."scheduled_class_session_id" is distinct from "makeup_credit"."missed_class_session_id");

-- 0063's sessions left (CREATE OR REPLACE: it exists; grants kept) and earned tuition inputs, verbatim.
CREATE OR REPLACE FUNCTION app_enrolment_sessions_left(p_enrolment_ids uuid[])
  RETURNS TABLE (enrolment_id uuid, sessions_purchased integer, sessions_used integer, sessions_left integer)
  LANGUAGE plpgsql STABLE
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
BEGIN
  IF NOT (public.app_can_see_student_records()
          OR (coalesce(public.app_current_actor_type() = 'system', false) AND current_user = 'iem_owner')) THEN
    RAISE EXCEPTION 'sessions left are read by the student-records roles'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'sessions_left_role';
  END IF;
  RETURN QUERY
  SELECT u.id, u.bought, u.used,
         CASE WHEN u.bought IS NULL THEN NULL ELSE GREATEST(0, u.bought - u.used) END
    FROM (SELECT e.id,
                 CASE WHEN c.billing_unit = 'sessions'
                      THEN coalesce(e.sessions_purchased::integer, c.session_count::integer) END AS bought,
                 ((SELECT count(*) FROM public.attendance a
                     JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
                     JOIN public.class_session cs ON cs.tenant_id = a.tenant_id AND cs.id = a.class_session_id
                    WHERE ce.tenant_id = e.tenant_id AND ce.enrolment_id = e.id
                      AND a.status IN ('present', 'late', 'absent') AND cs.status <> 'cancelled')
                  + (SELECT count(*) FROM public.makeup_credit m
                      WHERE m.tenant_id = e.tenant_id AND m.enrolment_id = e.id AND m.status = 'expired'
                        AND EXISTS (SELECT 1 FROM public.attendance a
                                      JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
                                      JOIN public.class_session cs ON cs.tenant_id = a.tenant_id AND cs.id = a.class_session_id
                                     WHERE a.tenant_id = m.tenant_id AND a.class_session_id = m.missed_class_session_id
                                       AND ce.enrolment_id = m.enrolment_id AND a.status = 'excused'
                                       AND cs.status <> 'cancelled')))::integer AS used
            FROM public.enrolment e
            JOIN public.course c ON c.tenant_id = e.tenant_id AND c.id = e.course_id
           WHERE e.tenant_id = public.app_current_tenant_id() AND e.id = ANY (p_enrolment_ids)) u;
END
$$;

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
  -- Expired make-up credits (defaults rows 5, 29, 162): counted only while the missed session is
  -- still marked 'excused' through a place of the same enrolment and is not cancelled, whatever
  -- the credit's kind, so a missed session is in att or here, never both and never neither
  -- (same rule as app_enrolment_sessions_left). Dated by expired_at, the moment it was marked
  -- expired, in the tenant calendar: never earlier than that, so a late expiry job does not move
  -- earned tuition into a month already reported (a credit planned to expire on the last day of a
  -- month and marked the next day counts in the next month). The credit and its missed session are
  -- at the enrolment's branch (makeup_credit_enrolment_fk, makeup_credit_missed_session_fk), so a
  -- home-branch-only caller sees both.
  ex AS (
    SELECT mc.enrolment_id,
           pg_catalog.count(*) FILTER (WHERE x.local_day <= v_open)::integer AS expired_open,
           pg_catalog.count(*)::integer AS expired_close
      FROM public.makeup_credit mc
      CROSS JOIN LATERAL (SELECT (mc.expired_at AT TIME ZONE v_tz)::date AS local_day) x
      CROSS JOIN ids
      LEFT JOIN ev ON ev.enrolment_id = mc.enrolment_id
     WHERE mc.tenant_id = v_tenant AND mc.enrolment_id = ANY (ids.a)
       AND mc.status = 'expired'
       AND EXISTS (SELECT 1 FROM public.attendance a
                     JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
                     JOIN public.class_session cs ON cs.tenant_id = a.tenant_id AND cs.id = a.class_session_id
                    WHERE a.tenant_id = v_tenant AND a.class_session_id = mc.missed_class_session_id
                      AND ce.enrolment_id = mc.enrolment_id AND a.status = 'excused'
                      AND cs.status <> 'cancelled')
       AND x.local_day <= p_to
       AND (ev.end_on IS NULL OR x.local_day < ev.end_on)
     GROUP BY mc.enrolment_id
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
         coalesce(ex.expired_open, 0), coalesce(ex.expired_close, 0),
         m.paid_open, m.paid_close, m.released_open, m.released_close
    FROM en
    JOIN m ON m.id = en.id
    LEFT JOIN pr ON pr.enrolment_id = en.id
    LEFT JOIN ev ON ev.enrolment_id = en.id
    LEFT JOIN att ON att.enrolment_id = en.id
    LEFT JOIN ex ON ex.enrolment_id = en.id
    LEFT JOIN pa ON pa.enrolment_id = en.id
   WHERE en.start_date <= p_to
      OR m.paid_open <> 0 OR m.paid_close <> 0 OR m.released_open <> 0 OR m.released_close <> 0
   ORDER BY en.branch_id, en.id;
END
$$;

-- 0103's months function, verbatim but for CREATE OR REPLACE (it exists; grants kept).
CREATE OR REPLACE FUNCTION app_earned_tuition_inputs_months(p_branch_ids uuid[], p_from date, p_to date)
  RETURNS TABLE (month_from date, month_to date,
                 enrolment_id uuid, branch_id uuid, student_id uuid, course_id uuid,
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
  v_last date;
  v_tz text;
BEGIN
  IF public.app_current_actor_type() IS DISTINCT FROM 'user'
     OR public.app_current_role() IS NULL
     OR public.app_current_role() NOT IN ('owner', 'branch_manager', 'accountant') THEN
    RAISE EXCEPTION 'earned tuition is read by the owner, branch managers and accountants only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'earned_tuition_role';
  END IF;
  IF p_from IS NULL OR p_to IS NULL OR p_from > p_to
     OR pg_catalog.date_part('day', p_from) <> 1 OR pg_catalog.date_part('day', p_to) <> 1
     OR p_to > (p_from + pg_catalog.make_interval(months => 23))::date
     OR pg_catalog.array_position(p_branch_ids, NULL) IS NOT NULL
     OR pg_catalog.cardinality(p_branch_ids) > 1000 THEN
    RAISE EXCEPTION 'months need first days in order, at most 24 months, and at most 1000 branches without empty ids'
      USING ERRCODE = 'invalid_parameter_value', CONSTRAINT = 'earned_tuition_filter';
  END IF;
  v_last := (p_to + pg_catalog.make_interval(months => 1))::date - 1;
  SELECT t.time_zone INTO v_tz FROM public.tenant t WHERE t.id = v_tenant;

  RETURN QUERY
  WITH mo AS (
    -- Month starts as dates (date + interval is a timestamp without time zone: no session zone).
    SELECT (p_from + pg_catalog.make_interval(months => k))::date AS month_from,
           ((p_from + pg_catalog.make_interval(months => k + 1))::date - 1) AS month_to,
           ((p_from + pg_catalog.make_interval(months => k))::date - 1) AS open_day
      FROM pg_catalog.generate_series(0, ((pg_catalog.date_part('year', p_to) - pg_catalog.date_part('year', p_from)) * 12
                                          + pg_catalog.date_part('month', p_to) - pg_catalog.date_part('month', p_from))::integer) k
  ),
  en AS (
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
  -- Sessions used per enrolment and tenant-calendar month (bucket = first day of the local month),
  -- with the single-month function's conditions; one pass over attendance for the whole range.
  att_m AS (
    SELECT ce.enrolment_id, (s.local_day - (pg_catalog.date_part('day', s.local_day)::integer - 1)) AS bucket,
           pg_catalog.count(*)::integer AS n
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
       AND s.local_day <= v_last
       AND (ev.end_on IS NULL OR s.local_day < ev.end_on)
     GROUP BY 1, 2
  ),
  att AS (
    SELECT am.enrolment_id, mo.month_from,
           coalesce(pg_catalog.sum(am.n) FILTER (WHERE am.bucket < mo.month_from), 0)::integer AS attended_open,
           pg_catalog.sum(am.n)::integer AS attended_close
      FROM att_m am JOIN mo ON am.bucket <= mo.month_from
     GROUP BY am.enrolment_id, mo.month_from
  ),
  -- Expired make-up credits: the single-month function's rule (0063 §8b), per local month of
  -- expired_at, then summed up to each month end as att.
  ex_m AS (
    SELECT mc.enrolment_id, (x.local_day - (pg_catalog.date_part('day', x.local_day)::integer - 1)) AS bucket,
           pg_catalog.count(*)::integer AS n
      FROM public.makeup_credit mc
      CROSS JOIN LATERAL (SELECT (mc.expired_at AT TIME ZONE v_tz)::date AS local_day) x
      CROSS JOIN ids
      LEFT JOIN ev ON ev.enrolment_id = mc.enrolment_id
     WHERE mc.tenant_id = v_tenant AND mc.enrolment_id = ANY (ids.a)
       AND mc.status = 'expired'
       AND EXISTS (SELECT 1 FROM public.attendance a
                     JOIN public.class_enrolment ce ON ce.tenant_id = a.tenant_id AND ce.id = a.class_enrolment_id
                     JOIN public.class_session cs ON cs.tenant_id = a.tenant_id AND cs.id = a.class_session_id
                    WHERE a.tenant_id = v_tenant AND a.class_session_id = mc.missed_class_session_id
                      AND ce.enrolment_id = mc.enrolment_id AND a.status = 'excused'
                      AND cs.status <> 'cancelled')
       AND x.local_day <= v_last
       AND (ev.end_on IS NULL OR x.local_day < ev.end_on)
     GROUP BY 1, 2
  ),
  ex AS (
    SELECT xm.enrolment_id, mo.month_from,
           coalesce(pg_catalog.sum(xm.n) FILTER (WHERE xm.bucket < mo.month_from), 0)::integer AS expired_open,
           pg_catalog.sum(xm.n)::integer AS expired_close
      FROM ex_m xm JOIN mo ON xm.bucket <= mo.month_from
     GROUP BY xm.enrolment_id, mo.month_from
  ),
  pa AS (
    SELECT p.enrolment_id,
           pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('startsOn', p.starts_on, 'endsOn', p.ends_on)
                                ORDER BY p.starts_on) AS pauses
      FROM public.pause p, ids
     WHERE p.tenant_id = v_tenant AND p.enrolment_id = ANY (ids.a) AND p.status = 'active'
     GROUP BY p.enrolment_id
  ),
  pd_d AS (
    SELECT p.enrolment_id, (p.paid_at AT TIME ZONE v_tz)::date AS d, p.amount_vnd
      FROM public.payment p, ids
     WHERE p.tenant_id = v_tenant AND p.enrolment_id = ANY (ids.a) AND p.voided_at IS NULL
  ),
  pd AS (
    SELECT pd_d.enrolment_id, mo.month_from,
           pg_catalog.sum(pd_d.amount_vnd) FILTER (WHERE pd_d.d <= mo.open_day) AS open_amount,
           pg_catalog.sum(pd_d.amount_vnd) AS close_amount
      FROM pd_d JOIN mo ON pd_d.d <= mo.month_to
     GROUP BY pd_d.enrolment_id, mo.month_from
  ),
  rf_d AS (
    SELECT r.enrolment_id, (r.paid_at AT TIME ZONE v_tz)::date AS d, r.amount_vnd, r.price_released_vnd
      FROM public.refund r, ids
     WHERE r.tenant_id = v_tenant AND r.enrolment_id = ANY (ids.a) AND r.status = 'approved'
  ),
  rf AS (
    SELECT rf_d.enrolment_id, mo.month_from,
           pg_catalog.sum(rf_d.amount_vnd) FILTER (WHERE rf_d.d <= mo.open_day) AS open_amount,
           pg_catalog.sum(rf_d.amount_vnd) AS close_amount,
           pg_catalog.sum(rf_d.price_released_vnd) FILTER (WHERE rf_d.d <= mo.open_day) AS open_released,
           pg_catalog.sum(rf_d.price_released_vnd) AS close_released
      FROM rf_d JOIN mo ON rf_d.d <= mo.month_to
     GROUP BY rf_d.enrolment_id, mo.month_from
  ),
  -- No join to `transfer`: it is visible at the old branch only (0052 section 1).
  tr AS (
    SELECT ta.enrolment_id, mo.month_from,
           pg_catalog.sum(CASE ta.direction WHEN 'in' THEN ta.amount_vnd ELSE -ta.amount_vnd END)
             FILTER (WHERE ta.transfer_on <= mo.open_day) AS open_amount,
           pg_catalog.sum(CASE ta.direction WHEN 'in' THEN ta.amount_vnd ELSE -ta.amount_vnd END) AS close_amount,
           pg_catalog.sum(ta.price_released_vnd) FILTER (WHERE ta.transfer_on <= mo.open_day) AS open_released,
           pg_catalog.sum(ta.price_released_vnd) AS close_released
      FROM public.transfer_amount ta
      CROSS JOIN ids
      JOIN mo ON ta.transfer_on <= mo.month_to
     WHERE ta.tenant_id = v_tenant AND ta.enrolment_id = ANY (ids.a)
     GROUP BY ta.enrolment_id, mo.month_from
  ),
  m AS (
    SELECT en.id, mo.month_from, mo.month_to,
           (coalesce(pd.open_amount, 0) - coalesce(rf.open_amount, 0) + coalesce(tr.open_amount, 0))::bigint AS paid_open,
           (coalesce(pd.close_amount, 0) - coalesce(rf.close_amount, 0) + coalesce(tr.close_amount, 0))::bigint AS paid_close,
           (coalesce(rf.open_released, 0) + coalesce(tr.open_released, 0))::bigint AS released_open,
           (coalesce(rf.close_released, 0) + coalesce(tr.close_released, 0))::bigint AS released_close
      FROM en
      CROSS JOIN mo
      LEFT JOIN pd ON pd.enrolment_id = en.id AND pd.month_from = mo.month_from
      LEFT JOIN rf ON rf.enrolment_id = en.id AND rf.month_from = mo.month_from
      LEFT JOIN tr ON tr.enrolment_id = en.id AND tr.month_from = mo.month_from
  )
  SELECT m.month_from, m.month_to,
         en.id, en.branch_id, en.student_id, en.course_id, en.status, en.billing_unit, en.start_date,
         pr.agreed_price_vnd, en.sessions_purchased, en.period_days,
         coalesce(pa.pauses, '[]'::jsonb), ev.end_on, ev.end_reason,
         coalesce(att.attended_open, 0), coalesce(att.attended_close, 0),
         coalesce(ex.expired_open, 0), coalesce(ex.expired_close, 0),
         m.paid_open, m.paid_close, m.released_open, m.released_close
    FROM en
    JOIN m ON m.id = en.id
    LEFT JOIN pr ON pr.enrolment_id = en.id
    LEFT JOIN ev ON ev.enrolment_id = en.id
    LEFT JOIN att ON att.enrolment_id = en.id AND att.month_from = m.month_from
    LEFT JOIN ex ON ex.enrolment_id = en.id AND ex.month_from = m.month_from
    LEFT JOIN pa ON pa.enrolment_id = en.id
   WHERE en.start_date <= m.month_to
      OR m.paid_open <> 0 OR m.paid_close <> 0 OR m.released_open <> 0 OR m.released_close <> 0
   ORDER BY m.month_from, en.branch_id, en.id;
END
$$;

-- 0099's audit categories, verbatim.
CREATE OR REPLACE FUNCTION app_audit_action_category(p_action text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  AS $$ SELECT CASE
           WHEN p_action IN ('course.fee_changed', 'enrolment.created', 'payment.recorded', 'payment.voided',
                             'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported',
                             'finance_report.exported', 'registration_form.printed', 'refund.requested', 'refund.approved',
                             'refund.rejected', 'enrolment.transferred', 'follow_up_task.created',
                             'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override',
                             'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed',
                             'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened',
                             'renewal.closed', 'renewal.contacted', 'renewal.updated',
                             'student_report.list_viewed', 'student_report.exported',
                             'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted',
                             'makeup_credit.expired', 'makeup_credit.cancelled')
             THEN 'tuition'
           WHEN p_action IN ('pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted',
                             'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted',
                             'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded',
                             'pay_statement.approved', 'pay_statement.adjustment_added',
                             'pay_statement.adjustment_removed', 'pay_statement.exported',
                             'pay_report.exported')
             THEN 'pay'
           WHEN p_action IN ('commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted',
                             'commission_statement.built', 'commission_statement.discarded',
                             'commission_statement.approved', 'commission_statement.exported',
                             'sales_target.set', 'sales_target.cleared',
                             'commission_report.exported')
             THEN 'commission'
           WHEN p_action IN ('promotion.created', 'promotion.updated', 'promotion.activated',
                             'promotion.withdrawn', 'promotion.deleted')
             THEN 'promotion'
         END $$;

-- 0125's audit action list, verbatim.
ALTER TABLE "audit_log" DROP CONSTRAINT "audit_log_action_check";
ALTER TABLE "audit_log" ADD CONSTRAINT "audit_log_action_check" CHECK ("audit_log"."action" in ('auth.sign_in', 'auth.sign_out', 'auth.sign_in_failed', 'permission.denied', 'seed.created', 'import.uploaded', 'import.checked', 'import.error_file_downloaded', 'import.committed', 'import.student_filled', 'import.student_enrolled', 'import.undone', 'course.created', 'course.updated', 'course.fee_changed', 'portal.sign_in', 'portal.sign_in_failed', 'portal.sign_out', 'portal.phone_moved', 'portal.account_detached', 'portal.link_sign_in', 'room.created', 'room.updated', 'room.deleted', 'holiday.created', 'holiday.updated', 'holiday.deleted', 'teacher.created', 'teacher.updated', 'class.created', 'class.updated', 'class.sessions_generated', 'class.student_added', 'class.student_updated', 'class.student_removed', 'attendance.recorded', 'attendance.corrected', 'student.list_viewed', 'student.viewed', 'student.created', 'student.parent_looked_up', 'student.updated', 'student.guardian_linked', 'student.guardian_unlinked', 'student.guardian_changed', 'guardian.updated', 'consent.recorded', 'enrolment.created', 'absence.recorded', 'absence.deleted', 'syllabus.changed', 'class.lessons_relinked', 'lesson_report.saved', 'lesson_report.corrected', 'payment.recorded', 'payment.voided', 'payment_schedule.changed', 'receipt.downloaded', 'ledger.exported', 'finance_report.exported', 'message.send_unknown', 'message.send_resolved', 'message.rate_limited', 'message.viewed', 'message.retried', 'setting.changed', 'registration_form.printed', 'refund.requested', 'refund.approved', 'refund.rejected', 'enrolment.transferred', 'enrolment.paused', 'enrolment.pause_changed', 'follow_up_task.created', 'follow_up_task.updated', 'follow_up_task.closed', 'enrolment.overdue_override', 'commission_rule.created', 'commission_rule.ended', 'commission_rule.deleted', 'lead.created', 'lead.moved', 'lead.list_viewed', 'lead.assigned', 'renewal_rule.saved', 'renewal_rule.deleted', 'renewal.list_viewed', 'renewal.created', 'renewal.renewed', 'renewal.marked_lost', 'renewal.reopened', 'renewal.closed', 'renewal.contacted', 'renewal.updated', 'commission_statement.built', 'commission_statement.discarded', 'commission_statement.approved', 'commission_statement.exported', 'sales_target.set', 'sales_target.cleared', 'student_report.list_viewed', 'student_report.exported', 'promotion.created', 'promotion.updated', 'promotion.activated', 'promotion.withdrawn', 'promotion.deleted', 'makeup_credit.created', 'makeup_credit.withheld', 'makeup_credit.granted', 'makeup_credit.expired', 'makeup_credit.cancelled', 'pay_rate.created', 'pay_rate.changed', 'pay_rate.deleted', 'room_booking.created', 'room_booking.updated', 'room_booking.cancelled', 'class.clash_overridden', 'payroll_period.created', 'payroll_period.status_changed', 'payroll_period.deleted', 'pay_statement.built', 'pay_statement.rebuilt', 'pay_statement.discarded', 'trial.booked', 'trial.cancelled', 'pay_statement.approved', 'pay_statement.adjustment_added', 'pay_statement.adjustment_removed', 'pay_statement.exported', 'pay_report.exported', 'commission_report.exported', 'class_session.moved', 'class_session.cancelled', 'class_session.added', 'availability.saved', 'leave.requested', 'leave.withdrawn', 'audit_log.viewed', 'leave.decided', 'auth.password_reset_requested', 'auth.password_reset', 'substitute.assigned', 'substitute.removed', 'class_assessment.created', 'class_assessment.updated', 'class_assessment.deleted', 'class_assessment.results_saved', 'holiday.sessions_replanned', 'holiday.sessions_restored', 'class_session.flag_cleared', 'user.invited', 'user.invitation_resent', 'user.invitation_accepted', 'user.updated', 'user.role_changed', 'user.branches_changed', 'user.deactivated', 'user.reactivated', 'class.student_moved', 'usage.recalculated', 'waiting_list.added', 'waiting_list.withdrawn', 'waiting_list.offered', 'waiting_list.offer_cleared', 'waiting_list.placed', 'class.opening_confirmed', 'class.next_level_confirmed'));
