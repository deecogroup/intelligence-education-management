// Blast radius of the owner-role lead readers (#313). A SECURITY DEFINER function bypasses the
// row-level security of `lead` and its history, so each one whose source mentions the word "lead"
// is reviewed and listed here; a new one fails CI until its author checks that it filters by
// tenant, branch and actor itself and adds it to the allowlist. Detection is textual and
// conservative (any whole-word "lead", comments and strings included).
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const ALLOWLIST = [
  // 0187: `lead` as a student status only (children who are leads or enrolled); they read no lead row.
  "app_absence_candidates",
  "app_absence_conversation_record",
  "app_analyze_import_tables",
  "app_import_used_records",
  "app_lead_assign",
  "app_lead_assign_round_robin",
  "app_lead_move",
  "app_merge_rows_elsewhere",
  "app_merge_students",
  "app_portal_change_consent",
  "app_portal_consent_settings",
  "app_referral_reward_pending",
  "app_trial_sync_done",
  // Reads `student.status` only, never the lead table; `system` actor, filters by the context tenant (0187).
  "app_zalo_invites_due",
].sort();

let pg: postgres.Sql;
beforeAll(() => {
  pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
});
afterAll(async () => {
  await pg?.end({ timeout: 5 });
});

describe("SECURITY DEFINER functions that mention a lead", () => {
  it("are exactly the reviewed allowlist", async () => {
    const found = (await pg`select p.proname as name from pg_proc p
        where p.pronamespace = 'public'::regnamespace and p.prosecdef and p.prosrc ~* '\\mlead\\M'
        order by 1`) as unknown as { name: string }[];
    expect(found.map((r) => r.name)).toEqual(ALLOWLIST);
  });
});
