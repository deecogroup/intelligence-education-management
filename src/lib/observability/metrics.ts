// Prometheus-format metrics (issue #183 AC4, ADR 0016). An in-process registry (one per web
// instance, kept on globalThis so every Next.js bundle shares it) plus a renderer for the text
// exposition format 0.0.4. Labels are bounded and carry no personal data and NO tenant: a
// tenant label would put center ids in every time series and in whatever stores them, and
// would grow with the number of centers. Per-center detail lives in alerts and error events.
import { createHash, timingSafeEqual } from "node:crypto";

export const LATENCY_BUCKETS_SECONDS = [0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10] as const;

/** Hard cap on series per metric: past it new label sets fold into route="other". */
export const MAX_SERIES = 200;
const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);

type Labels = Record<string, string>;
type Histogram = { buckets: number[]; sum: number; count: number };

export class MetricsRegistry {
  private histograms = new Map<string, Histogram>();
  private counters = new Map<string, number>();
  readonly startedAt = Date.now();

  private static key(labels: Labels): string {
    return Object.keys(labels)
      .sort()
      .map((k) => `${k}="${escapeLabel(labels[k]!)}"`)
      .join(",");
  }

  observeRequest(route: string, method: string, status: number, seconds: number): void {
    const m = method.toUpperCase();
    const labels = { method: METHODS.has(m) ? m : "OTHER", route: route.slice(0, 120), status_class: `${Math.min(Math.max(Math.floor(status / 100), 1), 5)}xx` };
    let key = MetricsRegistry.key(labels);
    if (!this.histograms.has(key) && this.histograms.size >= MAX_SERIES) key = MetricsRegistry.key({ ...labels, route: "other" });
    let h = this.histograms.get(key);
    if (!h) {
      h = { buckets: LATENCY_BUCKETS_SECONDS.map(() => 0), sum: 0, count: 0 };
      this.histograms.set(key, h);
    }
    LATENCY_BUCKETS_SECONDS.forEach((le, i) => {
      if (seconds <= le) h.buckets[i]! += 1;
    });
    h.sum += seconds;
    h.count += 1;
  }

  countError(route: string, routeType: string): void {
    let key = MetricsRegistry.key({ route: route.slice(0, 120), route_type: routeType.slice(0, 20) });
    if (!this.counters.has(key) && this.counters.size >= MAX_SERIES) key = MetricsRegistry.key({ route: "other", route_type: routeType.slice(0, 20) });
    this.counters.set(key, (this.counters.get(key) ?? 0) + 1);
  }

  render(extra: { queueJobs?: { queue: string; state: string; count: number }[]; oldestPendingSeconds?: number | null; queueUp?: boolean } = {}): string {
    const out: string[] = [];
    out.push("# HELP iem_http_request_duration_seconds Request latency of instrumented route handlers.");
    out.push("# TYPE iem_http_request_duration_seconds histogram");
    for (const [key, h] of this.histograms) {
      LATENCY_BUCKETS_SECONDS.forEach((le, i) => out.push(`iem_http_request_duration_seconds_bucket{${key},le="${le}"} ${h.buckets[i]}`));
      out.push(`iem_http_request_duration_seconds_bucket{${key},le="+Inf"} ${h.count}`);
      out.push(`iem_http_request_duration_seconds_sum{${key}} ${h.sum}`);
      out.push(`iem_http_request_duration_seconds_count{${key}} ${h.count}`);
    }
    out.push("# HELP iem_http_errors_total Unhandled server errors by route pattern and type.");
    out.push("# TYPE iem_http_errors_total counter");
    for (const [key, n] of this.counters) out.push(`iem_http_errors_total{${key}} ${n}`);
    out.push("# HELP iem_process_uptime_seconds Seconds since this web instance started.");
    out.push("# TYPE iem_process_uptime_seconds gauge");
    out.push(`iem_process_uptime_seconds ${Math.round((Date.now() - this.startedAt) / 1000)}`);
    out.push("# HELP iem_queue_stats_up 1 when the queue could be read from the database.");
    out.push("# TYPE iem_queue_stats_up gauge");
    out.push(`iem_queue_stats_up ${extra.queueUp === false ? 0 : 1}`);
    if (extra.queueUp !== false) {
      out.push("# HELP iem_queue_jobs Jobs in the message queue by queue and state (all centers together).");
      out.push("# TYPE iem_queue_jobs gauge");
      for (const j of extra.queueJobs ?? []) out.push(`iem_queue_jobs{queue="${escapeLabel(j.queue)}",state="${escapeLabel(j.state)}"} ${j.count}`);
      out.push("# HELP iem_queue_oldest_pending_seconds Age of the oldest due delivery job, 0 when none.");
      out.push("# TYPE iem_queue_oldest_pending_seconds gauge");
      out.push(`iem_queue_oldest_pending_seconds ${Math.round(extra.oldestPendingSeconds ?? 0)}`);
    }
    return out.join("\n") + "\n";
  }
}

function escapeLabel(v: string): string {
  return v.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

const KEY = Symbol.for("iem.metricsRegistry");
export function metrics(): MetricsRegistry {
  const g = globalThis as unknown as Record<symbol, MetricsRegistry | undefined>;
  return (g[KEY] ??= new MetricsRegistry());
}

/** Constant-time bearer check. A missing configured token means the endpoint is off. */
export function metricsAuth(authorization: string | null, token: string | undefined): "off" | "denied" | "ok" {
  if (!token) return "off";
  const m = /^Bearer (.+)$/.exec(authorization ?? "");
  if (!m) return "denied";
  const a = createHash("sha256").update(m[1]!).digest();
  const b = createHash("sha256").update(token).digest();
  return timingSafeEqual(a, b) ? "ok" : "denied";
}
