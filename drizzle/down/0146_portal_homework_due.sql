-- Rollback of 0146_portal_homework_due (#377 item 1). Applied by `pnpm db:rollback` as the owner
-- role. Nothing to refuse: 0146 adds no table, column, CHECK, policy or audit action. Drops the
-- portal home's homework reader; a portal build that still calls it gets 42883 (undefined
-- function) on the home, so roll the app back first.

DROP FUNCTION app_portal_student_homework(uuid, uuid, date, date);
