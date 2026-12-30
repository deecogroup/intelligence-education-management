-- Rollback of 0182_owner_weekly_summary (#162). Applied by `pnpm db:rollback` as the owner role.
-- Deletes the owner_weekly_summary staff messages, sent or waiting, instead of refusing: they hold
-- delivery facts only, a center writes one per owner every week, and 0152's type list cannot hold
-- them. After a re-apply on the sending day a summary of the same week may go out once more. Then
-- drops the measures function, restores 0152's app_staff_message_recipient and 0087's
-- restricted_pay_select (every role), and drops period_start with its check and index. Deploy the
-- previous app first: the #162 job writes these rows.
-- FORCE RLS applies to the owner too; lifted for the delete only (same transaction).
ALTER TABLE "staff_message" NO FORCE ROW LEVEL SECURITY;
DELETE FROM "staff_message" WHERE "message_type" = 'owner_weekly_summary';
ALTER TABLE "staff_message" FORCE ROW LEVEL SECURITY;

DROP FUNCTION IF EXISTS app_owner_weekly_summary_measures(date);

-- 0152's app_staff_message_recipient, verbatim.
CREATE OR REPLACE FUNCTION app_staff_message_recipient(p_staff_message_id uuid)
  RETURNS TABLE (message_type text, email text, user_status text, recipient_allowed boolean, center_name text)
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = pg_catalog, public, pg_temp
AS $$
#variable_conflict use_column
DECLARE
  v_tenant uuid := public.app_current_tenant_id();
BEGIN
  IF v_tenant IS NULL OR public.app_current_actor_type() IS DISTINCT FROM 'system' THEN
    RAISE EXCEPTION 'staff message recipients are read by the message worker (system actor) only'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN QUERY
    SELECT m.message_type,
           u.email,
           u.status,
           (m.message_type = 'staff_invitation' AND u.status = 'invited'
              AND NOT EXISTS (SELECT 1 FROM public.staff_message n
                               WHERE n.tenant_id = m.tenant_id AND n.user_id = m.user_id
                                 AND n.message_type = 'staff_invitation' AND n.created_at > m.created_at))
             OR (m.message_type = 'password_reset' AND u.status = 'active'
                 AND NOT EXISTS (SELECT 1 FROM public.password_reset_token t
                                  WHERE t.tenant_id = m.tenant_id AND t.user_id = m.user_id
                                    AND t.end_reason = 'used' AND t.used_at >= m.created_at))
             -- 0152 (#181): the data export link, to an active owner while the export can be downloaded.
             OR (m.message_type = 'data_export_ready' AND u.status = 'active' AND u.role = 'owner'
                 AND EXISTS (SELECT 1 FROM public.data_export e
                              WHERE e.tenant_id = m.tenant_id AND e.staff_message_id = m.id
                                AND e.status = 'ready' AND e.expires_at > now())),
           t.name
      FROM public.staff_message m
      JOIN public.app_user u ON u.tenant_id = m.tenant_id AND u.id = m.user_id
      JOIN public.tenant t ON t.id = m.tenant_id
     WHERE m.tenant_id = v_tenant
       AND m.id = p_staff_message_id
       AND m.status NOT IN ('sent', 'failed', 'cancelled')
       FOR SHARE OF u;
END
$$;

-- 0087's read policy for every role.
DROP POLICY IF EXISTS restricted_pay_owner_select ON pay_statement;
ALTER POLICY restricted_pay_select ON pay_statement TO public;

DROP INDEX IF EXISTS "staff_message_tenant_user_period_key";
ALTER TABLE "staff_message" DROP CONSTRAINT "staff_message_period_check";
ALTER TABLE "staff_message" DROP CONSTRAINT "staff_message_message_type_check";
ALTER TABLE "staff_message" DROP COLUMN "period_start";
-- 0152's staff message type list, verbatim.
ALTER TABLE "staff_message" ADD CONSTRAINT "staff_message_message_type_check" CHECK ("staff_message"."message_type" in ('staff_invitation', 'password_reset', 'data_export_ready'));
