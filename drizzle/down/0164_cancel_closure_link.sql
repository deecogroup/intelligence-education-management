-- Rollback of 0164_cancel_closure_link (#369). Applied by `pnpm db:rollback` as the owner role.
-- Drops the guard and schedule_change.holiday_id (its CHECK goes with it). Never refuses: the links
-- stay in the audit log (`class_session.cancelled`, `holidayId`), from which 0164 fills the column
-- again. Deploy the previous app first: the #369 code writes holiday_id.
DROP TRIGGER schedule_change_holiday_guard ON schedule_change;
DROP FUNCTION schedule_change_holiday_guard();
ALTER TABLE "schedule_change" DROP CONSTRAINT "schedule_change_holiday_check";
ALTER TABLE "schedule_change" DROP COLUMN "holiday_id";
