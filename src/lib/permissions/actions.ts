"use server";

// Branch switcher (issue #6). The client sends only the chosen value; the server checks it
// against the session's branches before storing it.
import { requireStaff } from "@/lib/auth";
import { fail, ok, type Result } from "@/lib/errors";
import { setBranchCookie } from "./branch-cookie";
import { ALL_BRANCHES, branchSelectionSchema, type BranchSelection } from "./branch-scope";
import { handleStaffAction } from "./entry";
import { authorize } from "./map";

/**
 * Stores the switcher's choice: `"all"` (users with several branches) or one of the user's
 * branches. A branch outside the user's list is refused with `auth.forbidden` and audited,
 * even when the request does not come from the switcher.
 */
export async function selectBranch(value: unknown): Promise<Result<{ selected: BranchSelection }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    const parsed = branchSelectionSchema.safeParse(value);
    if (!parsed.success) return fail("validation.invalid");
    const selected = parsed.data.toLowerCase();
    if (selected !== ALL_BRANCHES) authorize(session, "read", "branches", selected);
    await setBranchCookie(selected);
    return ok({ selected });
  });
}
