CREATE TABLE "owner_alert" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"branch_id" uuid,
	"kind" text NOT NULL,
	"opened_on" date NOT NULL,
	"last_seen_on" date NOT NULL,
	"cleared_on" date,
	"clear_reason" text,
	"accountant_visible" boolean DEFAULT false NOT NULL,
	"opened_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cleared_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "owner_alert_tenant_id_id_key" UNIQUE("tenant_id","id"),
	CONSTRAINT "owner_alert_kind_check" CHECK ("owner_alert"."kind" in ('behind_target', 'renewals_drop', 'overdue_high', 'class_under_minimum', 'leavers_spike', 'approvals_waiting')),
	CONSTRAINT "owner_alert_clear_reason_check" CHECK ("owner_alert"."clear_reason" is null or "owner_alert"."clear_reason" in ('condition_ended', 'turned_off')),
	CONSTRAINT "owner_alert_branch_check" CHECK (("owner_alert"."kind" = 'approvals_waiting') = ("owner_alert"."branch_id" is null)),
	CONSTRAINT "owner_alert_cleared_check" CHECK (("owner_alert"."cleared_at" is null) = ("owner_alert"."cleared_on" is null) and ("owner_alert"."cleared_at" is null) = ("owner_alert"."clear_reason" is null)),
	CONSTRAINT "owner_alert_days_check" CHECK ("owner_alert"."last_seen_on" >= "owner_alert"."opened_on" and ("owner_alert"."cleared_on" is null or "owner_alert"."cleared_on" >= "owner_alert"."last_seen_on")),
	CONSTRAINT "owner_alert_accountant_check" CHECK ("owner_alert"."branch_id" is not null or not "owner_alert"."accountant_visible")
);
--> statement-breakpoint
ALTER TABLE "notification" DROP CONSTRAINT "notification_kind_check";--> statement-breakpoint
ALTER TABLE "notification" DROP CONSTRAINT "notification_entity_type_check";--> statement-breakpoint
ALTER TABLE "owner_alert" ADD CONSTRAINT "owner_alert_tenant_id_tenant_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenant"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "owner_alert" ADD CONSTRAINT "owner_alert_branch_fk" FOREIGN KEY ("tenant_id","branch_id") REFERENCES "public"."branch"("tenant_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "owner_alert_tenant_open_branch_key" ON "owner_alert" USING btree ("tenant_id","kind","branch_id") WHERE "owner_alert"."cleared_at" is null and "owner_alert"."branch_id" is not null;--> statement-breakpoint
CREATE UNIQUE INDEX "owner_alert_tenant_open_center_key" ON "owner_alert" USING btree ("tenant_id","kind") WHERE "owner_alert"."cleared_at" is null and "owner_alert"."branch_id" is null;--> statement-breakpoint
CREATE INDEX "owner_alert_tenant_branch_opened_idx" ON "owner_alert" USING btree ("tenant_id","branch_id","opened_at");--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_kind_check" CHECK ("notification"."kind" in ('leave.requested', 'leave.withdrawn', 'leave.approved', 'leave.declined', 'waiting_list.minimum_reached', 'tuition.overdue_escalated', 'referral.rewarded', 'discount_request.proposed', 'discount_request.approved', 'discount_request.declined', 'owner_alert.opened'));--> statement-breakpoint
ALTER TABLE "notification" ADD CONSTRAINT "notification_entity_type_check" CHECK ("notification"."entity_type" in ('leave_request_part', 'class', 'follow_up_task', 'discount_request', 'owner_alert'));--> statement-breakpoint
-- ===== #161 hand-written part ==================================================================
-- Owner alerts (issue #161, slice D; spec 07 "Alerts and weekly summary"; defaults rows 72 and
-- 388-390; architecture.md §4 "Migrated: owner alerts (#161)").
--
-- Generated above from src/db/schema.ts:
--   * owner_alert: one row per alert condition, from the day the daily job first sees it until the
--     day it sees it end. Kind (six, OWNER_ALERT_KINDS), branch (NULL only for the center-level
--     kind approvals_waiting, owner_alert_branch_check), opened_on / last_seen_on / cleared_on
--     (tenant calendar days), opened_at / cleared_at, clear_reason (condition_ended | turned_off),
--     accountant_visible (the center's alerts.accountant_access as last applied by the job). No
--     figure: no amount, rate or count. At most one open row per center, kind and branch
--     (owner_alert_tenant_open_branch_key / owner_alert_tenant_open_center_key, partial on
--     cleared_at IS NULL): "once per condition until it clears" is a database rule;
--   * notification kind owner_alert.opened, entity type owner_alert (0151's lists plus one each).
--
-- Hand-written below:
--   1. owner_alert RLS and grants. Tenant policy (branch_id may be NULL) plus restrictive policies:
--      read by the system actor, the owner (every row), branch managers of the row's branch and,
--      when accountant_visible, its accountants (never a center-level row); insert and update by the
--      system actor only, within its branches (app_can_write_owner_alert); no delete. SELECT,
--      INSERT and a column-level UPDATE (last_seen_on, cleared_on, cleared_at, clear_reason,
--      accountant_visible) for the app.
--   2. owner_alert_guard (BEFORE INSERT OR UPDATE): an insert is open (stamps opened_at,
--      last_seen_on = opened_on, updated_at); an update never changes what the alert is about, a
--      cleared alert is final, clearing stamps cleared_at. owner_alert_touch_updated_at (ADR 0005).
--   3. owner_alert_notify (AFTER INSERT, definer): one in-app notification per recipient, ids
--      only: every active owner; for a branch alert also the active branch managers of the branch
--      and, when accountant_visible, its active accountants. Clearing notifies nobody.
--   4. Owner-role read twins for the system actor, used only by the measures definer (5):
--      discount_request_owner_select (0151) and payroll_period (0087's payroll_period_select is
--      narrowed to the app role and gets an owner-role twin). The app role's own reads are
--      unchanged: a system job still reads neither table directly.
--   5. app_owner_alert_measures(p_today, p_class_days_ahead) (definer, system actor only): the raw
--      per-branch measures the job compares with the center's thresholds (TypeScript, pure), one
--      row per active branch plus one center row (branch_id NULL) for approvals. Grouped queries
--      only, a fixed number whatever the number of branches. Returns figures to the job, never to
--      a signed-in user (refused for every actor but system).
--
-- Numbering: journal idx 121 (`when` 1797280000000), tag 0155_owner_alerts, after
-- 0154_consent_withdrawal (idx 120, #175); snapshot 0155_snapshot.json chained after
-- 0154_snapshot.json. Rollback: drizzle/down/0155_owner_alerts.sql (deletes owner_alert
-- notifications and the alerts: they hold no business record, only the job's state; the next
-- run after a re-apply opens the alerts that still hold, notifying again).

-- ===== 1. owner_alert: RLS and grants ==========================================================
ALTER TABLE owner_alert ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE owner_alert FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- The center-level kind has no branch, so the permissive policy is the tenant one; branches are
-- checked by the restrictive policies below (tests/db/catalog.ts TENANT_WIDE_BRANCH_TABLES).
CREATE POLICY tenant_isolation ON owner_alert
  USING (tenant_id = app_current_tenant_id())
  WITH CHECK (tenant_id = app_current_tenant_id());
--> statement-breakpoint
CREATE POLICY owner_alert_select ON owner_alert AS RESTRICTIVE FOR SELECT
  USING (coalesce(
    CASE app_current_actor_type()
      WHEN 'system' THEN branch_id IS NULL OR app_branch_allowed(branch_id)
      WHEN 'user' THEN
        CASE WHEN branch_id IS NULL THEN app_current_role() = 'owner'
             ELSE app_branch_allowed(branch_id)
                  AND (app_current_role() IN ('owner', 'branch_manager')
                       OR (app_current_role() = 'accountant' AND accountant_visible)) END
      ELSE false
    END, false));
--> statement-breakpoint
-- Who writes an alert of p_branch_id (NULL: the center-level kind): the system actor (the alerts
-- job), within its branches. A function, so the isolation suite sees the branch check
-- (tests/db/catalog.ts, branchCheckedWriteGaps).
CREATE FUNCTION app_can_write_owner_alert(p_branch_id uuid) RETURNS boolean
  LANGUAGE sql STABLE PARALLEL SAFE
  SET search_path = pg_catalog, public, pg_temp
  AS $$ SELECT coalesce(public.app_current_actor_type() = 'system'
                        AND (p_branch_id IS NULL OR public.app_branch_allowed(p_branch_id)), false) $$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_can_write_owner_alert(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_can_write_owner_alert(uuid) TO iem_app;
--> statement-breakpoint
CREATE POLICY owner_alert_insert ON owner_alert AS RESTRICTIVE FOR INSERT
  WITH CHECK (app_can_write_owner_alert(branch_id));
--> statement-breakpoint
CREATE POLICY owner_alert_update ON owner_alert AS RESTRICTIVE FOR UPDATE
  USING (app_can_write_owner_alert(branch_id))
  WITH CHECK (app_can_write_owner_alert(branch_id));
--> statement-breakpoint
CREATE POLICY owner_alert_no_delete ON owner_alert AS RESTRICTIVE FOR DELETE
  USING (false);
--> statement-breakpoint
GRANT SELECT, INSERT ON owner_alert TO iem_app;
--> statement-breakpoint
GRANT UPDATE (last_seen_on, cleared_on, cleared_at, clear_reason, accountant_visible) ON owner_alert TO iem_app;
--> statement-breakpoint

-- ===== 2. owner_alert_guard ====================================================================
CREATE FUNCTION owner_alert_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.cleared_at IS NOT NULL OR NEW.cleared_on IS NOT NULL OR NEW.clear_reason IS NOT NULL THEN
      RAISE EXCEPTION 'an owner alert is opened, never inserted cleared'
        USING ERRCODE = 'check_violation', CONSTRAINT = 'owner_alert_opened';
    END IF;
    NEW.opened_at := pg_catalog.now();
    NEW.last_seen_on := NEW.opened_on;
    NEW.updated_at := pg_catalog.now();
    RETURN NEW;
  END IF;
  IF (NEW.id, NEW.tenant_id, NEW.branch_id, NEW.kind, NEW.opened_on, NEW.opened_at)
     IS DISTINCT FROM (OLD.id, OLD.tenant_id, OLD.branch_id, OLD.kind, OLD.opened_on, OLD.opened_at) THEN
    RAISE EXCEPTION 'an owner alert never changes what it is about'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'owner_alert_immutable';
  END IF;
  IF OLD.cleared_at IS NOT NULL THEN
    RAISE EXCEPTION 'a cleared owner alert is final'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'owner_alert_final';
  END IF;
  IF NEW.cleared_on IS NOT NULL THEN
    NEW.cleared_at := pg_catalog.now();
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION owner_alert_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER owner_alert_guard BEFORE INSERT OR UPDATE ON owner_alert
  FOR EACH ROW EXECUTE FUNCTION owner_alert_guard();
--> statement-breakpoint
-- ADR 0005: updated_at by the shared trigger.
CREATE TRIGGER owner_alert_touch_updated_at BEFORE UPDATE ON owner_alert
  FOR EACH ROW EXECUTE FUNCTION app_touch_updated_at();
--> statement-breakpoint

-- ===== 3. owner_alert_notify ===================================================================
-- Ids only (the screen reads the alert under the reader's own policies). Definer: the app has no
-- INSERT on notification. A person with two of these roles is notified once.
CREATE FUNCTION owner_alert_notify() RETURNS trigger
  LANGUAGE plpgsql SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  INSERT INTO public.notification (tenant_id, recipient_user_id, kind, entity_type, entity_id)
  SELECT NEW.tenant_id, u.id, 'owner_alert.opened', 'owner_alert', NEW.id
    FROM public.app_user u
   WHERE u.tenant_id = NEW.tenant_id AND u.status = 'active'
     AND (u.role = 'owner'
          OR (NEW.branch_id IS NOT NULL
              AND (u.role = 'branch_manager' OR (u.role = 'accountant' AND NEW.accountant_visible))
              AND EXISTS (SELECT 1 FROM public.user_branch ub
                           WHERE ub.tenant_id = u.tenant_id AND ub.user_id = u.id AND ub.branch_id = NEW.branch_id)));
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION owner_alert_notify() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER owner_alert_notify AFTER INSERT ON owner_alert
  FOR EACH ROW EXECUTE FUNCTION owner_alert_notify();
--> statement-breakpoint

-- ===== 4. Owner-role read twins for the system actor ===========================================
-- 0151's twin plus the system actor (the measures definer counts pending requests; it returns
-- their oldest time and count, never an amount or reason).
ALTER POLICY discount_request_owner_select ON discount_request
  USING (app_can_read_discount_request(branch_id, enrolment_id) OR app_can_read_tuition(branch_id)
         OR coalesce(app_current_actor_type() = 'system', false));
--> statement-breakpoint
-- 0087's read rule stays for the app role; definers (owner role) also admit the system actor.
ALTER POLICY payroll_period_select ON payroll_period TO iem_app;
--> statement-breakpoint
CREATE POLICY payroll_period_owner_select ON payroll_period AS RESTRICTIVE FOR SELECT TO iem_owner
  USING (app_can_read_payroll_period() OR coalesce(app_current_actor_type() = 'system', false));
--> statement-breakpoint

-- ===== 5. app_owner_alert_measures =============================================================
-- Per active branch of the tenant (the system actor holds every branch), as of p_today (NULL =
-- the tenant's today; another day only for tests and replays, still the system actor only):
--   sales_month_vnd       money credited to salespeople from the 1st of p_today's month to p_today
--                         (commission_line base, payments less voids and refunds: the sales
--                         figure of #157, defaults row 382);
--   sales_target_vnd      the branch's revenue target for that month: its own row, else the sum of
--                         its people's rows, NULL when none (defaults row 67, branchTotals);
--   renewals_*_last       renewal outcomes of the last complete month, counted as #157 does
--                         (defaults row 380, getRenewalOutcomeMonths): renewed, lost, open;
--   renewals_*_before     the same for the three months before it, together;
--   overdue_vnd / _count  overdue tuition as of p_today (the money rule, as listOverdueFigures);
--   classes_under_minimum open classes, and planned classes starting within p_class_days_ahead
--                         days, that have a minimum and fewer regular students on the roster than
--                         it (on p_today, or on the start day of a class that has not started);
--   leavers_last / _before students who left the branch in the last complete month / in the
--                         three months before (distinct per month, as #157's leavers figure).
-- The center row (branch_id NULL) carries approvals_waiting and approvals_oldest_at: what waits in
-- the owner's approvals inbox (#163): pending discount requests, requested refunds, draft
-- commission statements of ended months, payroll periods in review (one each, whatever the number
-- of branches) and draft promotions; the time each has waited from (created, or last updated for
-- statements and periods, as the inbox shows). Its other columns are NULL, as approvals columns are
-- on branch rows.
CREATE FUNCTION app_owner_alert_measures(p_today date, p_class_days_ahead integer)
  RETURNS TABLE (branch_id uuid,
                 sales_month_vnd bigint, sales_target_vnd bigint,
                 renewals_renewed_last integer, renewals_lost_last integer, renewals_open_last integer,
                 renewals_renewed_before integer, renewals_lost_before integer, renewals_open_before integer,
                 overdue_vnd bigint, overdue_count integer,
                 classes_under_minimum integer,
                 leavers_last integer, leavers_before integer,
                 approvals_waiting integer, approvals_oldest_at timestamptz)
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
  AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
  v_zone text;
  v_today date;
  v_month date;   -- 1st of p_today's month
  v_last date;    -- 1st of the last complete month
  v_before date;  -- 1st of the month three months before v_last
BEGIN
  IF v_tenant IS NULL OR NOT coalesce(public.app_current_actor_type() = 'system', false) THEN
    RAISE EXCEPTION 'owner alert measures are read by the alerts job only'
      USING ERRCODE = 'insufficient_privilege', CONSTRAINT = 'owner_alert_measures_actor';
  END IF;
  IF p_class_days_ahead IS NULL OR p_class_days_ahead < 0 OR p_class_days_ahead > 366 THEN
    RAISE EXCEPTION 'days before a class starts must be a whole number from 0 to 366'
      USING ERRCODE = 'invalid_parameter_value';
  END IF;
  SELECT t.time_zone, (pg_catalog.now() AT TIME ZONE t.time_zone)::date INTO v_zone, v_today
    FROM public.tenant t WHERE t.id = v_tenant;
  v_today := coalesce(p_today, v_today);
  v_month := pg_catalog.date_trunc('month', v_today)::date;
  v_last := (v_month - interval '1 month')::date;
  v_before := (v_month - interval '4 months')::date;

  RETURN QUERY
  WITH br AS (
    SELECT b.id FROM public.branch b
     WHERE b.tenant_id = v_tenant AND b.status = 'active' AND public.app_branch_allowed(b.id)
  ), sales AS (
    SELECT l.branch_id, pg_catalog.sum(l.base_vnd)::bigint AS v
      FROM public.commission_line l
     WHERE l.tenant_id = v_tenant AND l.earned_on >= v_month AND l.earned_on <= v_today
     GROUP BY l.branch_id
  ), targets AS (
    SELECT t.branch_id,
           coalesce(pg_catalog.max(t.revenue_target_vnd) FILTER (WHERE t.sales_user_id IS NULL),
                    pg_catalog.sum(t.revenue_target_vnd) FILTER (WHERE t.sales_user_id IS NOT NULL))::bigint AS v
      FROM public.sales_target t
     WHERE t.tenant_id = v_tenant AND t.month = v_month
     GROUP BY t.branch_id
  ), ren AS (
    SELECT g.branch_id,
           (pg_catalog.count(*) FILTER (WHERE g.m = v_last AND g.outcome = 'renewed'))::int AS renewed_last,
           (pg_catalog.count(*) FILTER (WHERE g.m = v_last AND g.outcome = 'lost'))::int AS lost_last,
           (pg_catalog.count(*) FILTER (WHERE g.m = v_last AND g.outcome = 'open'))::int AS open_last,
           (pg_catalog.count(*) FILTER (WHERE g.m < v_last AND g.outcome = 'renewed'))::int AS renewed_before,
           (pg_catalog.count(*) FILTER (WHERE g.m < v_last AND g.outcome = 'lost'))::int AS lost_before,
           (pg_catalog.count(*) FILTER (WHERE g.m < v_last AND g.outcome = 'open'))::int AS open_before
      FROM (SELECT r.branch_id, r.student_id,
                   pg_catalog.date_trunc('month', coalesce(e.end_date, r.due_on))::date AS m,
                   CASE WHEN pg_catalog.bool_or(r.status = 'renewed') THEN 'renewed'
                        WHEN pg_catalog.bool_or(r.status IN ('due', 'reminded')) THEN 'open'
                        ELSE 'lost' END AS outcome
              FROM public.renewal r
              JOIN public.enrolment e ON e.tenant_id = r.tenant_id AND e.id = r.enrolment_id AND e.branch_id = r.branch_id
             WHERE r.tenant_id = v_tenant AND r.status <> 'closed'
               AND coalesce(e.end_date, r.due_on) >= v_before AND coalesce(e.end_date, r.due_on) < v_month
             GROUP BY r.branch_id, r.student_id, pg_catalog.date_trunc('month', coalesce(e.end_date, r.due_on))) g
     GROUP BY g.branch_id
  ), od AS (
    SELECT o.branch_id, pg_catalog.sum(o.overdue_vnd)::bigint AS v, (pg_catalog.count(*))::int AS n
      FROM (SELECT coalesce(pg_catalog.array_agg(st.enrolment_id), '{}'::uuid[]) AS a
              FROM public.enrolment_overdue_state st
             WHERE st.tenant_id = v_tenant AND st.enrolment_status = 'active'
               AND st.oldest_unpaid_due_date < public.app_tuition_overdue_before(v_today)) ids
     CROSS JOIN LATERAL public.app_tuition_overdue_rows(ids.a, v_today) o
     GROUP BY o.branch_id
  ), cls AS (
    SELECT c.branch_id, (pg_catalog.count(*))::int AS n
      FROM public.class c
     WHERE c.tenant_id = v_tenant AND c.min_students IS NOT NULL
       AND (c.status = 'open' OR (c.status = 'planned' AND c.start_date <= v_today + p_class_days_ahead))
       AND (SELECT pg_catalog.count(*) FROM public.class_enrolment ce
             WHERE ce.tenant_id = c.tenant_id AND ce.class_id = c.id AND ce.tag = 'regular'
               AND ce.joined_on <= greatest(v_today, c.start_date)
               AND (ce.left_on IS NULL OR ce.left_on >= greatest(v_today, c.start_date))) < c.min_students
     GROUP BY c.branch_id
  ), lv AS (
    SELECT x.branch_id,
           (pg_catalog.count(*) FILTER (WHERE x.m = v_last))::int AS last_n,
           (pg_catalog.count(*) FILTER (WHERE x.m < v_last))::int AS before_n
      FROM (SELECT DISTINCT l.branch_id, l.student_id,
                   pg_catalog.date_trunc('month', l.left_at AT TIME ZONE v_zone)::date AS m
              FROM public.student_leaving l
             WHERE l.tenant_id = v_tenant
               AND l.left_at >= (v_before::timestamp AT TIME ZONE v_zone)
               AND l.left_at < (v_month::timestamp AT TIME ZONE v_zone)) x
     GROUP BY x.branch_id
  )
  SELECT br.id,
         coalesce(sales.v, 0)::bigint, targets.v,
         coalesce(ren.renewed_last, 0), coalesce(ren.lost_last, 0), coalesce(ren.open_last, 0),
         coalesce(ren.renewed_before, 0), coalesce(ren.lost_before, 0), coalesce(ren.open_before, 0),
         coalesce(od.v, 0)::bigint, coalesce(od.n, 0),
         coalesce(cls.n, 0),
         coalesce(lv.last_n, 0), coalesce(lv.before_n, 0),
         NULL::integer, NULL::timestamptz
    FROM br
    LEFT JOIN sales ON sales.branch_id = br.id
    LEFT JOIN targets ON targets.branch_id = br.id
    LEFT JOIN ren ON ren.branch_id = br.id
    LEFT JOIN od ON od.branch_id = br.id
    LEFT JOIN cls ON cls.branch_id = br.id
    LEFT JOIN lv ON lv.branch_id = br.id
  UNION ALL
  SELECT NULL::uuid,
         NULL::bigint, NULL::bigint,
         NULL::integer, NULL::integer, NULL::integer, NULL::integer, NULL::integer, NULL::integer,
         NULL::bigint, NULL::integer, NULL::integer, NULL::integer, NULL::integer,
         (pg_catalog.count(*))::int, pg_catalog.min(a.at)
    FROM (SELECT d.created_at AS at FROM public.discount_request d
           WHERE d.tenant_id = v_tenant AND d.status = 'pending'
          UNION ALL
          SELECT f.created_at FROM public.refund f
           WHERE f.tenant_id = v_tenant AND f.status = 'requested'
          UNION ALL
          SELECT s.updated_at FROM public.commission_statement s
           WHERE s.tenant_id = v_tenant AND s.status = 'draft' AND s.period_month < v_month
          UNION ALL
          SELECT p.updated_at FROM public.payroll_period p
           WHERE p.tenant_id = v_tenant AND p.status = 'in_review'
          UNION ALL
          SELECT pr.created_at FROM public.promotion pr
           WHERE pr.tenant_id = v_tenant AND pr.status = 'draft') a;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION app_owner_alert_measures(date, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION app_owner_alert_measures(date, integer) TO iem_app;
