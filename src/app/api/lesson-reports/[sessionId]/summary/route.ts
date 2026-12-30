import { z } from "zod";
import { withTenant } from "@/db";
import { draftLessonSummary, lessonSummaryEnv } from "@/features/lesson-reports/summary";
import { isSameOriginRequest, requireStaffRoute } from "@/lib/auth";
import { errorResponse } from "@/lib/errors";
import { handleStaffRoute } from "@/lib/permissions";

// The AI draft of a lesson report's parent summary (#138, ADR 0031 §4): { summary, namesRemoved }. Saves nothing.
// A Route Handler, not a Server Action, so the draft runs beside the save and the browser can cancel it.
// Steps: sign-in, origin, flag, input; one short transaction (permission, setting, names); the AI call outside it.
// No text is logged here or below. The class teacher of a covered session, the owner and managers get 403 (audited);
// a session the caller cannot see answers 404.
export function POST(request: Request, { params }: RouteContext<"/api/lesson-reports/[sessionId]/summary">) {
  return handleStaffRoute(request, async () => {
    const session = await requireStaffRoute();
    // Mutating Route Handler: refuse pages of another origin, including other centers (0004 §7).
    if (!isSameOriginRequest(request.headers)) return errorResponse("auth.forbidden");
    const { featureOn, provider } = lessonSummaryEnv();
    if (!featureOn) return errorResponse("not_found");

    const sessionId = z.uuid().safeParse((await params).sessionId);
    if (!sessionId.success) return errorResponse("not_found");
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return errorResponse("validation.invalid");
    }

    const ctx = session.ctx;
    const result = await draftLessonSummary(
      { run: (fn) => withTenant(ctx, fn), featureOn, provider },
      ctx,
      sessionId.data,
      body,
      request.signal,
    );
    if (!result.ok) return errorResponse(result.error.code, result.error.fields ? { fields: result.error.fields } : {});
    return Response.json(result.data, { headers: { "Cache-Control": "no-store" } });
  });
}
