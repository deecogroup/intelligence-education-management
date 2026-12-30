// Where staff find the import wizard (#646): one menu entry and a button on the lists. Pure checks, no I/O, so
// the layout, the list pages and the wizard page share them. Only a convenience: every import route and the
// wizard page check the rights again.
import { IMPORT_KINDS, type ImportKind } from "@/db/schema";
import { can, type PermissionContext } from "@/lib/permissions/map";

/** Where the menu entry sits: under Students (owner, branch manager, sales), under Teachers (HR) or next to Tuition (accountant). */
export type ImportNavPlacement = "students" | "teachers" | "tuition";

/**
 * Kinds the role may import in at least one branch. `paymentRoleOk` is whether the role is in the tenant
 * setting payments.record_roles (an accountant left out of it cannot import payment history).
 * It does not look at the students section permission: HR has none of it and still imports teacher files.
 */
export function importLinkKinds(ctx: PermissionContext, paymentRoleOk: boolean): ImportKind[] {
  const kinds: ImportKind[] = [];
  if (can(ctx, "write", "import")) {
    kinds.push("students", "enrolments");
    if (can(ctx, "write", "courses")) kinds.push("syllabus");
  }
  if (can(ctx, "write", "tuition") && paymentRoleOk) kinds.push("payments");
  if (can(ctx, "write", "rooms")) kinds.push("rooms");
  if (can(ctx, "write", "teachers")) kinds.push("teachers");
  if (can(ctx, "write", "classes")) kinds.push("classes");
  return kinds;
}

/** The menu position for a role, or null when it may import nothing (no entry). */
export function importNavPlacement(kinds: readonly ImportKind[]): ImportNavPlacement | null {
  if (kinds.length === 0) return null;
  if (kinds.includes("students")) return "students";
  if (kinds.includes("teachers")) return "teachers";
  return "tuition";
}

/** The nav segments of the single entry, by position; the layout hides all but the one that applies. */
export const IMPORT_NAV_SEGMENTS: Record<ImportNavPlacement, string> = {
  students: "students/import",
  teachers: "teachers/import",
  tuition: "tuition/import",
};

/** `?kind=` of the wizard: a known kind, else undefined (the wizard still limits it to the kinds the role may import). */
export function parseImportKind(value: string | string[] | undefined): ImportKind | undefined {
  const v = Array.isArray(value) ? value[0] : value;
  return IMPORT_KINDS.find((k) => k === v);
}

export const importHref = (kind?: ImportKind): string => (kind ? `/staff/students/import?kind=${kind}` : "/staff/students/import");
