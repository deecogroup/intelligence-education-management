import { withTenant } from "@/db";
import { lookupParentPhone } from "@/features/students/service";
import { requireStaffRoute } from "@/lib/auth";
import { errorResponse } from "@/lib/errors";
import { authorize, handleStaffRoute } from "@/lib/permissions";
import { normalizeVnPhone } from "@/lib/phone";

// Issue #33 AC2: as staff type a parent phone in the student form, whether it belongs to a
// parent of the center and which children they have (names only for the user's branches).
// Read-only GET (0007 "client-side lookups"); owner, branch manager and sales.
export function GET(request: Request) {
  return handleStaffRoute(request, async () => {
    const session = await requireStaffRoute();
    authorize(session, "write", "students", null, { entity: { type: "student" } });
    const phone = normalizeVnPhone(new URL(request.url).searchParams.get("phone") ?? "");
    if (!phone) return errorResponse("validation.invalid");
    const result = await withTenant(session.ctx, (tx) => lookupParentPhone({ tx }, session, phone));
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  });
}
