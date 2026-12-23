-- ===== #369 item 3 ================================================================================
-- A session cancelled with reason `center_closed` names the closure it was cancelled for, so the
-- restore offer (#102) brings back only sessions a closure took away (slice C; defaults rows 253,
-- 254, 411; architecture.md section 4 "Migrated: closure of a cancelled session (#369)"). Journal idx
-- 130 (`when` 1798000000000), tag 0164_cancel_closure_link, after 0163_schedule_notice_room_teacher
-- (#399, idx 129; snapshot chained after 0163's).
--
--   1. schedule_change.holiday_id (uuid, NULL), only on a `cancelled` row with reason `center_closed`
--      (schedule_change_holiday_check). NO foreign key: a closure is deleted for good and the restore
--      is offered after that, so ON DELETE SET NULL would wipe the link just when it is needed. No
--      index: nothing looks rows up by it (the restore reads them by session).
--   2. Backfill from the audit log: the re-plan always wrote the closure in its
--      `class_session.cancelled` entry (`holidayId`, next to `changeId`). Hand cancels made before
--      this migration have none and stay NULL: no longer offered, as nothing says which closure, if
--      any, they were for.
--      If the previous app still served requests after this file was applied, closures it re-planned
--      in between have the entry but a NULL holiday_id. Once the new app runs, run the backfill again
--      as the migration owner: the UPDATE below with the two NO FORCE lines before it and the two
--      FORCE lines after it, in one transaction (without them row security hides every row and it
--      updates none). Safe to repeat. Hand cancels made in between stay NULL.
--   3. schedule_change_holiday_guard (AFTER INSERT, only for rows with holiday_id; SECURITY INVOKER,
--      so row security refuses first): the closure exists in the row's tenant, is center-wide or of
--      the row's branch, and covers the session's day in the tenant's time zone. The log is
--      append-only for the app (0104: no UPDATE grant), so the link cannot change afterwards.
-- No policy, grant or audit action changes.
--
-- Rollback: drizzle/down/0164_cancel_closure_link.sql. Never refuses: the links are also in the
-- audit log, for hand cancels too from now on, so applying this file again fills them back in.
-- Deploy the previous app first: it writes holiday_id.

ALTER TABLE "schedule_change" ADD COLUMN "holiday_id" uuid;
--> statement-breakpoint
-- FORCE RLS applies to the owner too; lifted for the backfill only (same transaction).
ALTER TABLE "schedule_change" NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "audit_log" NO FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
UPDATE "schedule_change" c SET "holiday_id" = (a.data ->> 'holidayId')::uuid
  FROM "audit_log" a
 WHERE a.action = 'class_session.cancelled' AND a.data ? 'holidayId'
   AND a.tenant_id = c.tenant_id AND a.data ->> 'changeId' = c.id::text
   AND c.kind = 'cancelled' AND c.reason_code = 'center_closed';
--> statement-breakpoint
ALTER TABLE "audit_log" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "schedule_change" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "schedule_change" ADD CONSTRAINT "schedule_change_holiday_check" CHECK ("schedule_change"."holiday_id" is null or ("schedule_change"."kind" = 'cancelled' and "schedule_change"."reason_code" is not distinct from 'center_closed'));
--> statement-breakpoint
CREATE FUNCTION schedule_change_holiday_guard() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path = pg_catalog, public, pg_temp
  AS $$
BEGIN
  IF NOT EXISTS (
       SELECT 1
         FROM public.class_session cs
         JOIN public.tenant t ON t.id = cs.tenant_id
         JOIN public.holiday h ON h.tenant_id = cs.tenant_id AND h.id = NEW.holiday_id
        WHERE cs.tenant_id = NEW.tenant_id AND cs.id = NEW.class_session_id
          AND (h.branch_id IS NULL OR h.branch_id = NEW.branch_id)
          AND (cs.starts_at AT TIME ZONE t.time_zone)::date BETWEEN h.start_date AND h.end_date) THEN
    RAISE EXCEPTION 'the closure of a cancelled session must cover its day and branch'
      USING ERRCODE = 'check_violation', CONSTRAINT = 'schedule_change_holiday_guard';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
REVOKE ALL ON FUNCTION schedule_change_holiday_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER schedule_change_holiday_guard AFTER INSERT ON schedule_change
  FOR EACH ROW WHEN (NEW.holiday_id IS NOT NULL) EXECUTE FUNCTION schedule_change_holiday_guard();
