import type { StaffRole } from "@/db";

/**
 * Roles that may see tuition figures (course fees, agreed prices, payments), from
 * docs/specs/roles.md. Mirrors the role list of the SQL helper app_can_read_tuition(branch_id)
 * in drizzle/0004_schema_v2_records.sql, which also checks the branch; the database policy is
 * the real control, this list is for shaping screens (hide the column, not show it empty).
 */
export const TUITION_ROLES = [
  "owner",
  "branch_manager",
  "accountant",
  "sales",
] as const satisfies readonly StaffRole[];

export function canSeeTuition(role: StaffRole | null): boolean {
  return (
    role !== null && (TUITION_ROLES as readonly StaffRole[]).includes(role)
  );
}
