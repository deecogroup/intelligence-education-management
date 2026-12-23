-- Rollback of 0169_pay_statement_line_version (#317). Applied by `pnpm db:rollback` as the owner role.
-- Line changes no longer raise the statement's version by themselves: roll back the app with it
-- (addPayAdjustment and removePayAdjustment rely on the triggers). Never refuses: no data, versions stay.
DROP TRIGGER pay_statement_line_delete_version ON pay_statement_line;
DROP TRIGGER pay_statement_line_insert_version ON pay_statement_line;
DROP FUNCTION pay_statement_line_bump_version();
