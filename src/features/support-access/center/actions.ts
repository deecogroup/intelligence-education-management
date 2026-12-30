"use server";

// Settings → support access (#185, ADR 0027 §11). 0007 order: handleStaffAction → requireStaff → flag →
// authorize (owner only; anyone else gets the audited `auth.forbidden`) → withTenant → service.
import { revalidatePath } from "next/cache";
import { withTenant, type Tx } from "@/db";
import { requireStaff, type StaffSession } from "@/lib/auth";
import { fail, type Result } from "@/lib/errors";
import { authorize, handleStaffAction } from "@/lib/permissions";
import { supportAccessEnabled } from "./flag";
import { cancelSupportApproval, decideSupportAccess, endSupportAccess } from "./service";

async function step(session: StaffSession, input: unknown, run: (tx: Tx, ctx: StaffSession, raw: unknown) => Promise<Result<null>>): Promise<Result<null>> {
  if (!supportAccessEnabled()) return fail("not_found");
  authorize(session, "write", "settings");
  const result = await withTenant(session.ctx, (tx) => run(tx, session, input));
  // Also after a refused step: the screen then shows the state that refused it.
  revalidatePath("/staff/settings/support-access");
  return result;
}

export async function decideSupportAccessAction(input: unknown): Promise<Result<null>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    return step(session, input, decideSupportAccess);
  });
}

export async function cancelSupportApprovalAction(input: unknown): Promise<Result<null>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    return step(session, input, cancelSupportApproval);
  });
}

export async function endSupportAccessAction(input: unknown): Promise<Result<null>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    return step(session, input, endSupportAccess);
  });
}
