-- Rollback of 0060_student_former_branch (#167 QA). Applied by `pnpm db:rollback` as the owner role.
-- Drops the trigger, its function and the table. The rows are copies of student code and name at
-- the branches students left; nothing else is lost. Deploy the previous app first: the cash
-- report (#167) reads the table.
DROP TRIGGER student_former_branch_track ON student;
DROP FUNCTION app_student_former_branch_track();
DROP TABLE student_former_branch;
