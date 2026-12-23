-- Rollback of 0167_enrolment_end_date_writes (#570). Applied by `pnpm db:rollback` as the owner role.
-- The app role may update enrolment.end_date itself again (0016's grant). Never refuses: no data.
GRANT UPDATE (end_date) ON enrolment TO iem_app;
