import type { StaffRole } from "@/db";

/**
 * Roles that may see tuition figures (course fees, agreed prices, payments), from
 * docs/specs/roles.md. Mirrors the SQL helper app_can_see_tuition() in
 * drizzle/0002_schema_v2_records.sql; the database policy is the real control, this list is
 * for shaping screens (hide the column instead of showing an empty one).
 */
export const TUITION_ROLES = ["owner", "branch_manager", "accountant", "sales"] as const satisfies readonly StaffRole[];

export function canSeeTuition(role: StaffRole | null): boolean {
  return role !== null && (TUITION_ROLES as readonly StaffRole[]).includes(role);
}
