-- Rollback of 0155_owner_alerts (#161). Applied by `pnpm db:rollback` as the owner role.
-- owner_alert holds no business record, only the alerts job's state (which conditions are open and
-- since when), so the rollback deletes the owner_alert notifications and drops the table instead of
-- refusing; after a re-apply the next run opens the alerts that still hold and notifies again.
-- Restores 0151's discount_request_owner_select and 0087's payroll_period_select (every role),
-- 0151's notification kinds and entity types, and drops the measures function, the triggers and
-- their functions. Deploy the previous app first: the #161 job calls app_owner_alert_measures and
-- writes owner_alert.
-- FORCE RLS applies to the owner too; lifted for the delete only (same transaction).
ALTER TABLE "notification" NO FORCE ROW LEVEL SECURITY;
DELETE FROM "notification" WHERE "entity_type" = 'owner_alert' OR "kind" = 'owner_alert.opened';
ALTER TABLE "notification" FORCE ROW LEVEL SECURITY;

DROP FUNCTION IF EXISTS app_owner_alert_measures(date, integer);

-- 0087's read policy for every role, 0151's owner-role discount twin.
DROP POLICY IF EXISTS payroll_period_owner_select ON payroll_period;
ALTER POLICY payroll_period_select ON payroll_period TO public;
ALTER POLICY discount_request_owner_select ON discount_request
  USING (app_can_read_discount_request(branch_id, enrolment_id) OR app_can_read_tuition(branch_id));

DROP TRIGGER IF EXISTS owner_alert_notify ON owner_alert;
DROP FUNCTION IF EXISTS owner_alert_notify();
DROP TRIGGER IF EXISTS owner_alert_touch_updated_at ON owner_alert;
DROP TRIGGER IF EXISTS owner_alert_guard ON owner_alert;
DROP FUNCTION IF EXISTS owner_alert_guard();
DROP POLICY IF EXISTS owner_alert_no_delete ON owner_alert;
DROP POLICY IF EXISTS owner_alert_update ON owner_alert;
DROP POLICY IF EXISTS owner_alert_insert ON owner_alert;
DROP POLICY IF EXISTS owner_alert_select ON owner_alert;
DROP POLICY IF EXISTS tenant_isolation ON owner_alert;
REVOKE ALL ON owner_alert FROM iem_app;
DROP TABLE "owner_alert";
DROP FUNCTION IF EXISTS app_can_write_owner_alert(uuid);

-- 0151's notification kinds and entity types, verbatim.
ALTER TABLE "notification" DROP CONSTRAINT "notification_kind_check";
ALTER TABLE "notification" DROP CONSTRAINT "notification_entity_type_check";
ALTER TABLE "notification" ADD CONSTRAINT "notification_kind_check" CHECK ("notification"."kind" in ('leave.requested', 'leave.withdrawn', 'leave.approved', 'leave.declined', 'waiting_list.minimum_reached', 'tuition.overdue_escalated', 'referral.rewarded', 'discount_request.proposed', 'discount_request.approved', 'discount_request.declined'));
ALTER TABLE "notification" ADD CONSTRAINT "notification_entity_type_check" CHECK ("notification"."entity_type" in ('leave_request_part', 'class', 'follow_up_task', 'discount_request'));
