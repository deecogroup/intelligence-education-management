-- Rollback of 0165_enrolment_status_writes (#429). Applied by `pnpm db:rollback` as the owner role.
-- The app role may update enrolment.status itself again (0004's grant) and the function goes. Never
-- refuses: no data. Deploy the previous app first if a service calls app_enrolment_end_manual.
GRANT UPDATE (status) ON enrolment TO iem_app;
DROP FUNCTION app_enrolment_end_manual(uuid, text, date, integer);
