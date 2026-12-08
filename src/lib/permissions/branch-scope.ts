// Which branches a request works on (issue #6). Pure: no I/O.
//
// The branch switcher stores the user's choice in a cookie (branch-cookie.ts). The cookie is a
// preference, never a grant: every read goes through branchScopeFromSelection(), which only
// ever returns branches from the session's own list (re-read from user_branch on every
// request). A branch the user is not assigned to, asked for explicitly (the switcher's action,
// a route parameter, a form field), is refused with 403 and audited: requireBranchAccess().
import { z } from "zod";
import { allowedBranchIdsFor, authorize, type PermissionAction, type PermissionContext, type PermissionResource, type PermissionTarget } from "./map";

/** The switcher's "Tất cả chi nhánh" value. */
export const ALL_BRANCHES = "all";

/** `"all"` or one branch id. */
export type BranchSelection = typeof ALL_BRANCHES | string;

export const branchSelectionSchema = z.union([z.literal(ALL_BRANCHES), z.uuid()]);

/** A well-formed selection (`"all"` or a uuid), or null. Does not check access. */
export function parseBranchSelection(raw: unknown): BranchSelection | null {
  const parsed = branchSelectionSchema.safeParse(raw);
  return parsed.success ? parsed.data.toLowerCase() : null;
}

export type BranchScope = {
  /** `"all"`, one branch id, or null for a user without any branch. */
  selected: BranchSelection | null;
  /** The branches to work on: always a subset of the session's branchIds. */
  branchIds: string[];
  /** Whether the switcher is shown: only for users with two or more branches. */
  switchable: boolean;
};

/**
 * The scope for a stored selection (cookie value, possibly stale or tampered with).
 * - One branch: always that branch; no switcher.
 * - Several: `"all"` (the default) or one of them. A value outside the list is ignored and the
 *   default applies, so a revoked branch or an edited cookie never shows another branch's data.
 */
export function branchScopeFromSelection(
  ctx: Pick<PermissionContext, "branchIds">,
  stored: string | null | undefined,
): BranchScope {
  const ids = [...ctx.branchIds];
  if (ids.length === 0) return { selected: null, branchIds: [], switchable: false };
  if (ids.length === 1) return { selected: ids[0], branchIds: ids, switchable: false };
  const selection = parseBranchSelection(stored);
  if (selection !== null && selection !== ALL_BRANCHES && ids.includes(selection)) {
    return { selected: selection, branchIds: [selection], switchable: true };
  }
  return { selected: ALL_BRANCHES, branchIds: ids, switchable: true };
}

/**
 * For a branch named explicitly by the client: the branch ids to work on, or ForbiddenError
 * (403, audited by the entry point) when the user may not do `action` on `resource` there.
 * `"all"` means every branch of the user's where the action is allowed (may be empty).
 */
export function requireBranchAccess(
  ctx: PermissionContext,
  selection: BranchSelection,
  action: PermissionAction,
  resource: PermissionResource,
  options: PermissionTarget = {},
): string[] {
  if (selection === ALL_BRANCHES) {
    authorize(ctx, action, resource, undefined, options);
    return allowedBranchIdsFor(ctx, action, resource);
  }
  authorize(ctx, action, resource, selection, options);
  return [selection];
}
