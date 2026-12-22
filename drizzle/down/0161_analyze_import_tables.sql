-- Rollback of 0161_analyze_import_tables (#534). Applied by `pnpm db:rollback` as the owner role.
-- No data is touched; the app only logs that the function is missing.
DROP FUNCTION app_analyze_import_tables();
