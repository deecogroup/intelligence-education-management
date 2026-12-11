// Runs once when a server process starts, before it answers any request (Next.js
// instrumentation). Checks the configuration so a bad setting stops the server with a clear
// error instead of failing on the first request (ADR 0009 §2: e.g. OTP_CHANNEL=fake on
// production). `next build` does not run it.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { env } = await import("@/lib/env");
  try {
    env();
  } catch (error) {
    // Next.js logs an error thrown here and keeps serving; a misconfigured server must not.
    console.error(`Invalid configuration, server not started: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

// Reports every unhandled server error (issue #183 AC1, ADR 0016) through the error-reporter
// adapter: scrubbed message and stack frames, route pattern, method, request id and the tenant
// id. Never the body, cookies, headers or query string. Awaited by Next.js; never throws.
export async function onRequestError(
  error: unknown,
  request: { path: string; method: string; headers: { [key: string]: string | string[] | undefined } },
  context: { routePath: string; routeType: string },
): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  try {
    const { reportWebError } = await import("@/lib/observability/web-errors");
    await reportWebError(error, request, context);
  } catch {
    // Reporting must never break the request.
  }
}
