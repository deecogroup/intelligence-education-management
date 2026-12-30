-- Rollback of 0191_zalo_linked_students (#514). Applied by `pnpm db:rollback` as the owner role. No data; never
-- refuses. Deploy the previous app first (or switch FEATURE_ZALO_LINKING off): the overview calls the function.
DROP FUNCTION app_zalo_linked_students();
