-- Rollback of 0182_promotion_conditions_jit_off (#653). The function follows the server's jit setting again; its
-- body, search_path and grants never changed. No data to clear; never refuses.
ALTER FUNCTION app_promotion_conditions_core(uuid, uuid, uuid, date) RESET jit;
