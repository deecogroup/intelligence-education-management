// Prometheus metrics (issue #183 AC4, ADR 0016). Off (404) unless METRICS_TOKEN is set; then a
// request needs `Authorization: Bearer <token>` (401 otherwise). Request latency and errors are
// this web instance's own counters; queue depth is read from the database (counts only). No
// tenant labels, no personal data. Restrict it at the network edge too once hosting is chosen.
import { queueSnapshot } from "@/db";
import { env } from "@/lib/env";
import { metrics, metricsAuth } from "@/lib/observability/metrics";

export async function GET(request: Request) {
  switch (metricsAuth(request.headers.get("authorization"), env().METRICS_TOKEN)) {
    case "off":
      return new Response("Not found", { status: 404 });
    case "denied":
      return new Response("Unauthorized", { status: 401, headers: { "WWW-Authenticate": "Bearer" } });
  }
  let extra: Parameters<ReturnType<typeof metrics>["render"]>[0];
  try {
    const snap = await queueSnapshot();
    extra = { queueJobs: snap.jobs, oldestPendingSeconds: snap.oldestPendingSeconds };
  } catch {
    extra = { queueUp: false };
  }
  return new Response(metrics().render(extra), {
    headers: { "Content-Type": "text/plain; version=0.0.4; charset=utf-8", "Cache-Control": "no-store" },
  });
}
