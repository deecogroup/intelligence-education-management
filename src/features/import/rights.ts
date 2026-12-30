// Who may work on which kind of import job (issues #11, #87).
//
// - Students, enrolments, syllabus: the `import` resource (owner, branch manager, sales).
// - Teachers, rooms, classes (#177): the `teachers` (owner, branch manager, HR), `rooms` (owner, branch
//   manager) and `classes` (owner, branch manager, sales) resources, write, at the job's branch.
// - Payments (#87, defaults row 109): tuition data. Writing needs `tuition.write` at the job's
//   branch and a role in the tenant setting payments.record_roles (the accountant is in it, and
//   is not in `import`); reading the job, its rows, preview and error file needs `tuition.read`
//   there. HR and teachers have neither: 403 before any lookup (AC6).
// A role that has neither right gets ForbiddenError (403, audited by the entry point), whatever the
// kind, so that a job hidden by row-level security never decides between 403 and 404.
import type { ImportKind } from "@/db/schema";
import {
  authorize,
  can,
  ForbiddenError,
  type ForbiddenEntity,
  type PermissionAction,
  type PermissionContext,
} from "@/lib/permissions/map";
import type { ImportRepository } from "./repository";

/** Roles that may touch imports of some kind at all; before the job (and so its kind) is known. */
export function authorizeImportAnywhere(ctx: PermissionContext, action: PermissionAction, entity: ForbiddenEntity): void {
  if (can(ctx, action, "tuition") && !can(ctx, action, "import")) return;
  // HR (#177, ADR 0022 section 9) imports teacher files only: the kind is checked once it is known.
  if (can(ctx, action, "teachers") && !can(ctx, action, "import")) return;
  authorize(ctx, action, "import", null, { entity });
}

/** The permission resource a kind needs (#177: teachers, rooms and classes use their own screens' rights). */
export function importResource(kind: ImportKind): "tuition" | "import" | "teachers" | "rooms" | "classes" {
  if (kind === "payments") return "tuition";
  if (kind === "teachers" || kind === "rooms" || kind === "classes") return kind;
  return "import";
}

/** Role × branch for a kind, without the tenant setting (the service adds it for writes). */
export function authorizeImportKindSync(
  ctx: PermissionContext,
  action: PermissionAction,
  kind: ImportKind,
  branchId: string | null,
  entity: ForbiddenEntity,
): void {
  authorize(ctx, action, importResource(kind), branchId, { entity });
}

/**
 * The full check for a job of a kind at a branch: role × branch and, for writing a payments job,
 * payments.record_roles.
 */
export async function authorizeImportKind(
  repo: Pick<ImportRepository, "paymentRecordRoles">,
  ctx: PermissionContext,
  action: PermissionAction,
  kind: ImportKind,
  branchId: string | null,
  entity: ForbiddenEntity,
): Promise<void> {
  authorizeImportKindSync(ctx, action, kind, branchId, entity);
  if (kind === "payments" && action === "write" && !(await repo.paymentRecordRoles(ctx.tenantId)).includes(ctx.role)) {
    throw new ForbiddenError({ ctx, action, resource: "tuition", branchId, reason: "role", entity });
  }
}

/** Whether the user may see imports of every kind (history); others see payment imports only. */
export function seesAllImportKinds(ctx: PermissionContext): boolean {
  return can(ctx, "read", "import");
}
