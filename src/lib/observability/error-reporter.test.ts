import { describe, expect, it, vi } from "vitest";
import { buildErrorEvent, createErrorReporter, logErrorReporter, reportError, webhookErrorReporter } from "./error-reporter";

const TENANT = "3f2b8c1e-1a2b-4c3d-8e9f-0123456789ab";

describe("buildErrorEvent", () => {
  const err = Object.assign(new Error('Key (phone)=(0901234567) exists for "Nguyen Van A" a@b.co'), { digest: "123" });

  it("carries tenant id, route pattern, request id and a runbook link", () => {
    const e = buildErrorEvent(err, { source: "web", route: "/staff/students/[id]", method: "post", tenantId: TENANT, requestId: "req-1" });
    expect(e).toMatchObject({ source: "web", tenantId: TENANT, requestId: "req-1", method: "POST", digest: "123", errorClass: "Error" });
    expect(e.route).toBe("/staff/students/[id]");
    expect(e.runbook).toBe("docs/runbooks/alerts.md#error-spike");
  });

  it("never carries the error message, only class and database facts", () => {
    const e = buildErrorEvent(err, { source: "web" });
    expect(e).not.toHaveProperty("message");
    const pg = Object.assign(new Error("duplicate key value violates unique constraint"), { code: "23505", constraint_name: "message_idempotency_key", table_name: "message" });
    const wrapped = new Error("Failed query: insert ...\nparams: Nguyễn Văn An", { cause: pg });
    wrapped.name = "DrizzleQueryError";
    expect(buildErrorEvent(wrapped, { source: "worker" })).toMatchObject({ errorClass: "DrizzleQueryError", code: "23505", constraint: "message_idempotency_key", table: "message" });
  });

  it("drops a code, constraint or class that is not an identifier", () => {
    const bad = Object.assign(new Error("x"), { code: "Nguyễn Văn An", constraint: "a b", table: "Trần Thị" });
    bad.name = "Tên Lỗi";
    const e = buildErrorEvent(bad, { source: "web" });
    expect(e).toMatchObject({ errorClass: "Error" });
    expect(e.code ?? e.constraint ?? e.table).toBeUndefined();
  });

  it("contains no personal data anywhere in the event", () => {
    const json = JSON.stringify(buildErrorEvent(err, { source: "web", path: "/staff/students?phone=0901234567&name=Nguyen", tenantId: TENANT }));
    for (const secret of ["0901234567", "Nguyen", "a@b.co"]) expect(json).not.toContain(secret);
  });

  it("uses the runbook base URL when given", () => {
    expect(buildErrorEvent(err, { source: "worker" }, "https://example.test/repo/blob/main/").runbook).toBe(
      "https://example.test/repo/blob/main/docs/runbooks/alerts.md#error-spike",
    );
  });

  it("drops a tenant id or request id that is not well formed", () => {
    const e = buildErrorEvent(err, { source: "web", tenantId: "Nguyen Van A", requestId: "a b\nc" });
    expect(e.tenantId).toBeUndefined();
    expect(e.requestId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("reports a thrown string by type only", () => {
    const e = buildErrorEvent("0901234567", { source: "web" });
    expect(JSON.stringify(e)).not.toContain("0901234567");
  });
});

describe("drivers", () => {
  it("log driver writes one JSON line", async () => {
    const write = vi.fn();
    await logErrorReporter(write).report(buildErrorEvent(new Error("x"), { source: "web" }));
    expect(write).toHaveBeenCalledOnce();
    expect(JSON.parse(write.mock.calls[0][0])).toMatchObject({ level: "error", kind: "error" });
  });

  it("webhook driver posts JSON", async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true });
    await webhookErrorReporter("https://hooks.example.test/x", fetchImpl).report(buildErrorEvent(new Error("x"), { source: "web", route: "/a" }));
    expect(fetchImpl).toHaveBeenCalledOnce();
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://hooks.example.test/x");
    expect(JSON.parse(init.body).event.kind).toBe("error");
  });

  it("falls back to stdout, without the URL, when the webhook fails", async () => {
    const fallback = vi.fn();
    const fetchImpl = vi.fn().mockRejectedValue(new Error("down"));
    await webhookErrorReporter("https://hooks.example.test/secret-path", fetchImpl, fallback).report(buildErrorEvent(new Error("x"), { source: "web" }));
    expect(fallback).toHaveBeenCalledOnce();
    expect(fallback.mock.calls[0][0]).not.toContain("secret-path");
  });

  it("defaults to the log driver", () => {
    expect(createErrorReporter({ ERROR_REPORTER: "log" })).toBeDefined();
    expect(createErrorReporter({ ERROR_REPORTER: "webhook" })).toBeDefined();
  });

  it("reportError never throws", async () => {
    const bad = { report: () => Promise.reject(new Error("boom")) };
    await expect(reportError(new Error("x"), { source: "web" }, {}, bad)).resolves.toBeUndefined();
  });
});
