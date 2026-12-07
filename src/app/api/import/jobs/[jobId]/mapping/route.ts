import { z } from "zod";
import { withTenant } from "@/db";
import { importDeps, importWizardEnabled } from "@/features/import/runtime";
import { saveImportMapping } from "@/features/import/service";
import { getSession, isSameOriginRequest } from "@/lib/auth";

const ERRORS = { 403: "forbidden", 404: "notFound", 409: "conflict" } as const;

// Import wizard step 2: save the column mapping (JSON: { mapping: (field | null)[] }).
export async function PUT(request: Request, { params }: RouteContext<"/api/import/jobs/[jobId]/mapping">) {
  if (!importWizardEnabled()) return new Response(null, { status: 404 });
  // Mutating Route Handler: refuse pages of another origin, including other centers (0004 §7).
  if (!isSameOriginRequest(request.headers)) return Response.json({ error: "forbidden" }, { status: 403 });
  const session = await getSession();
  if (!session) return Response.json({ error: "unauthenticated" }, { status: 401 });
  const ctx = session.ctx;
  const { jobId } = await params;
  if (!z.uuid().safeParse(jobId).success) return Response.json({ error: "notFound" }, { status: 404 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "badRequest" }, { status: 400 });
  }
  const mapping = (body as { mapping?: unknown })?.mapping;
  if (!Array.isArray(mapping)) return Response.json({ error: "badRequest" }, { status: 400 });

  const result = await withTenant(ctx, (tx) => saveImportMapping(importDeps(tx, request.headers), ctx, { jobId, mapping }));
  if (result.ok) return Response.json({ ok: true });
  if (result.status === 422) return Response.json({ error: "invalidMapping", problem: result.problem }, { status: 422 });
  return Response.json({ error: ERRORS[result.status] }, { status: result.status });
}
