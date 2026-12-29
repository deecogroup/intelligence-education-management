// Role × branch permissions (issue #6). Server only: entry points (pages, Server Actions,
// Route Handlers) call requireStaff() → zod → can()/authorize() → withTenant → audit (0007).
import "server-only";

export {
  PERMISSION_ACTIONS,
  PERMISSION_RESOURCES,
  PERMISSIONS,
  ForbiddenError,
  allowedBranchIdsFor,
  authorize,
  can,
  denyReason,
  isForbiddenError,
  listFilter,
  permissionKey,
  permissionScope,
  type DenyReason,
  type ListFilter,
  type ForbiddenEntity,
  type PermissionAction,
  type PermissionContext,
  type PermissionResource,
  type PermissionScope,
  type PermissionTarget,
} from "./map";
export { auditForbidden, forbiddenResponse, forbiddenResult } from "./deny";
export { handleStaffAction, handleStaffRoute } from "./entry";
export {
  ALL_BRANCHES,
  branchScopeFromSelection,
  parseBranchSelection,
  requireBranchAccess,
  type BranchScope,
  type BranchSelection,
} from "./branch-scope";
export { getBranchScope, listAllowedBranches, type AllowedBranch } from "./branches";
export { auditPageRefusal, checkPageAccess } from "./page";
export { STAFF_SECTION_PERMISSIONS, staffSectionPermission, type SectionPermission } from "./sections";
