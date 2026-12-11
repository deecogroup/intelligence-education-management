"use server";

// In-app notifications (issue #104): mark read. 0007 order: requireStaff, then the service.
import { revalidatePath } from "next/cache";
import { withTenant } from "@/db";
import { requireStaff } from "@/lib/auth";
import { fail, type Result } from "@/lib/errors";
import { handleStaffAction } from "@/lib/permissions";
import { notificationsEnabled } from "./flag";
import { markNotificationsRead } from "./service";

export async function markNotificationsReadAction(input: unknown): Promise<Result<{ updated: number }>> {
  return handleStaffAction(async () => {
    const session = await requireStaff();
    if (!notificationsEnabled()) return fail("not_found");
    const result = await withTenant(session.ctx, (tx) => markNotificationsRead(tx, session, input as { ids: string[] } | { all: true }));
    if (result.ok) {
      revalidatePath("/staff/notifications");
      revalidatePath("/teacher/notifications");
    }
    return result;
  });
}
