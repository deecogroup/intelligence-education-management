import { isSameOriginRequest } from "@/lib/auth/origin";
import { demoStaffContext, importDeps, importWizardEnabled } from "@/features/import/runtime";
import { saveImportMapping } from "@/features/import/service";

// Import wizard step 2: save the column mapping (JSON: { mapping: (field | null)[] }).
export async function PUT(request: Request, { params }: RouteContext<"/api/import/jobs/[jobId]/mapping">) {
  if (!importWizardEnabled()) return new Response(null, { status: 404 });
  // Mutating Route Handler: refuse pages of another origin, including other centers (0004 §7).
  if (!isSameOriginRequest(request.headers)) return Response.json({ error: "forbidden" }, { status: 403 });
  const ctx = demoStaffContext(request);
  const { jobId } = await params;

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "badRequest" }, { status: 400 });
  }
  const mapping = (body as { mapping?: unknown })?.mapping;
  if (!Array.isArray(mapping)) return Response.json({ error: "badRequest" }, { status: 400 });

  const result = await saveImportMapping(importDeps(), ctx, { jobId, mapping });
  if (result.ok) return Response.json({ ok: true });
  if (result.status === 422) return Response.json({ error: "invalidMapping", problem: result.problem }, { status: 422 });
  return Response.json({ error: result.status === 403 ? "forbidden" : "notFound" }, { status: result.status });
}
