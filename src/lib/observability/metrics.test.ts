import { describe, expect, it } from "vitest";
import { MAX_SERIES, MetricsRegistry, metricsAuth } from "./metrics";

describe("MetricsRegistry", () => {
  it("renders a latency histogram with cumulative buckets", () => {
    const m = new MetricsRegistry();
    m.observeRequest("/api/x", "get", 200, 0.07);
    m.observeRequest("/api/x", "get", 200, 3);
    const text = m.render();
    expect(text).toContain('iem_http_request_duration_seconds_bucket{method="GET",route="/api/x",status_class="2xx",le="0.05"} 0');
    expect(text).toContain('le="0.1"} 1');
    expect(text).toContain('le="5"} 2');
    expect(text).toContain('le="+Inf"} 2');
    expect(text).toContain('iem_http_request_duration_seconds_count{method="GET",route="/api/x",status_class="2xx"} 2');
  });

  it("counts errors and renders queue depth", () => {
    const m = new MetricsRegistry();
    m.countError("/staff/[x]", "render");
    m.countError("/staff/[x]", "render");
    const text = m.render({ queueJobs: [{ queue: "message.deliver", state: "created", count: 4 }], oldestPendingSeconds: 42.4 });
    expect(text).toContain('iem_http_errors_total{route="/staff/[x]",route_type="render"} 2');
    expect(text).toContain('iem_queue_jobs{queue="message.deliver",state="created"} 4');
    expect(text).toContain("iem_queue_oldest_pending_seconds 42");
    expect(text).toContain("iem_queue_stats_up 1");
  });

  it("reports the queue as down without inventing numbers", () => {
    const text = new MetricsRegistry().render({ queueUp: false });
    expect(text).toContain("iem_queue_stats_up 0");
    expect(text).not.toContain("iem_queue_jobs{");
  });

  it("has no tenant label", () => {
    const m = new MetricsRegistry();
    m.observeRequest("/api/x", "GET", 500, 1);
    m.countError("/api/x", "route");
    expect(m.render()).not.toMatch(/tenant/i);
  });

  it("caps the number of series: 1000 distinct routes do not make 1000 series", () => {
    const m = new MetricsRegistry();
    for (let i = 0; i < 1000; i++) {
      m.observeRequest(`/r/${i}`, "GET", 200, 0.1);
      m.countError(`/r/${i}`, "route");
    }
    const lines = m.render().split("\n");
    expect(lines.filter((l) => l.startsWith("iem_http_request_duration_seconds_count{")).length).toBeLessThanOrEqual(MAX_SERIES + 1);
    expect(lines.filter((l) => l.startsWith("iem_http_errors_total{")).length).toBeLessThanOrEqual(MAX_SERIES + 1);
    expect(m.render()).toContain('route="other"');
  });

  it("bounds method and status class", () => {
    const m = new MetricsRegistry();
    m.observeRequest("/a", "Nguyen", 999, 1);
    expect(m.render()).toContain('method="OTHER",route="/a",status_class="5xx"');
  });

  it("escapes label values", () => {
    const m = new MetricsRegistry();
    m.countError('/a"b', "route");
    expect(m.render()).toContain('route="/a\\"b"');
  });
});

describe("metricsAuth", () => {
  const token = "a".repeat(40);
  it("is off without a configured token", () => expect(metricsAuth("Bearer x", undefined)).toBe("off"));
  it("denies a missing, wrong or non-bearer credential", () => {
    expect(metricsAuth(null, token)).toBe("denied");
    expect(metricsAuth("Bearer wrong", token)).toBe("denied");
    expect(metricsAuth(`Basic ${token}`, token)).toBe("denied");
    expect(metricsAuth(token, token)).toBe("denied");
  });
  it("accepts the token", () => expect(metricsAuth(`Bearer ${token}`, token)).toBe("ok"));
});
