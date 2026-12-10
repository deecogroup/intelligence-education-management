// Glue between Next.js's onRequestError and the error reporter (issue #183). Server code only.
import { env } from "@/lib/env";
import { resolveSite } from "@/lib/tenancy/site";
import { reportError } from "./error-reporter";
import { metrics } from "./metrics";

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

/** The tenant id for a request host; undefined for the apex, unknown hosts or a failed lookup. */
async function tenantIdOf(host: string | undefined): Promise<string | undefined> {
  try {
    const site = await resolveSite(host ?? null);
    return site.kind === "tenant" || site.kind === "suspended" ? site.tenant.tenantId : undefined;
  } catch {
    return undefined;
  }
}

export async function reportWebError(
  error: unknown,
  request: { path: string; method: string; headers: { [key: string]: string | string[] | undefined } },
  context: { routePath: string; routeType: string },
): Promise<void> {
  let config: ReturnType<typeof env> | undefined;
  try {
    config = env();
  } catch {
    // An invalid configuration still reports, through the stdout driver.
  }
  metrics().countError(context.routePath, context.routeType);
  await reportError(
    error,
    {
      source: "web",
      route: context.routePath,
      routeType: context.routeType,
      path: request.path,
      method: request.method,
      tenantId: await tenantIdOf(first(request.headers.host)),
      requestId: first(request.headers["x-request-id"]),
    },
    config,
  );
}
