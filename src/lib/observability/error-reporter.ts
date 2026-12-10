// Error-reporter adapter (issue #183 AC1, ADR 0016). Application code reports an error through
// this interface and never knows the vendor. Drivers: `log` (default, one JSON line on stdout,
// which any platform collects) and `webhook` (POST JSON to ERROR_REPORTER_URL). A Sentry or
// OpenTelemetry driver can be added behind the same interface once hosting is decided.
//
// An ErrorEvent is built from an allow-list: error class, database error code (SQLSTATE),
// constraint and table name, stack frames, the route PATTERN, method, tenant id and request
// id. The error MESSAGE is never part of an event: a database error message holds the SQL and
// its parameters (names, phone numbers, message bodies) and scrubbing free text cannot be
// trusted to catch them. Bodies, cookies, headers, query strings and params are never read.
// Reporting never throws.
import { randomUUID } from "node:crypto";
import { postJson, type Fetch } from "./http-sink";
import { runbookLink } from "./runbook";
import { scrubPath, scrubStack } from "./scrub";

export type ErrorEvent = {
  kind: "error";
  at: string;
  source: "web" | "worker";
  errorClass: string;
  /** SQLSTATE (`23505`) or a system code (`ECONNREFUSED`), found by walking the `cause` chain. */
  code?: string;
  /** Database constraint and table names (schema identifiers, never data). */
  constraint?: string;
  table?: string;
  stack: string[];
  /** Next.js digest: matches the error page the user saw with the server log. */
  digest?: string;
  route?: string;
  routeType?: string;
  method?: string;
  tenantId?: string;
  requestId: string;
  runbook: string;
};

export type ErrorContext = {
  source: ErrorEvent["source"];
  /** Route pattern (`/staff/students/[id]`), preferred over the raw path. */
  route?: string;
  routeType?: string;
  /** Raw request path; query string and identifiers are removed. Used only when `route` is absent. */
  path?: string;
  method?: string;
  tenantId?: string;
  requestId?: string;
  /** A short job or queue name for worker errors (`message.deliver`). */
  job?: string;
};

export interface ErrorReporter {
  report(event: ErrorEvent): Promise<void>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CLASS_NAME = /^[A-Za-z][A-Za-z0-9_$.]{0,79}$/;
const SQLSTATE = /^[0-9A-Z]{5}$/;
const SYSTEM_CODE = /^E[A-Z0-9_]{2,30}$/;
const IDENTIFIER = /^[A-Za-z_][A-Za-z0-9_]{0,62}$/;

/** Walks `cause` (bounded) and returns the first allow-listed code, constraint and table. */
function databaseFacts(error: unknown): { code?: string; constraint?: string; table?: string } {
  const out: { code?: string; constraint?: string; table?: string } = {};
  let cur: unknown = error;
  for (let depth = 0; depth < 6 && typeof cur === "object" && cur !== null; depth++) {
    const o = cur as Record<string, unknown>;
    if (!out.code && typeof o.code === "string" && (SQLSTATE.test(o.code) || SYSTEM_CODE.test(o.code))) out.code = o.code;
    const constraint = o.constraint ?? o.constraint_name;
    if (!out.constraint && typeof constraint === "string" && IDENTIFIER.test(constraint)) out.constraint = constraint;
    const table = o.table ?? o.table_name;
    if (!out.table && typeof table === "string" && IDENTIFIER.test(table)) out.table = table;
    cur = o.cause;
  }
  return out;
}

/** The class name (`DrizzleQueryError` keeps `name` = "Error", so the constructor name is preferred). */
function className(e: Error): string {
  const ctor = e.constructor?.name;
  if (e.name === "Error" && typeof ctor === "string" && CLASS_NAME.test(ctor)) return ctor;
  return CLASS_NAME.test(e.name) ? e.name : "Error";
}

export function buildErrorEvent(error: unknown, ctx: ErrorContext, runbookBase?: string, now: Date = new Date()): ErrorEvent {
  const e = error instanceof Error ? error : undefined;
  const digest = typeof error === "object" && error !== null && "digest" in error ? String((error as { digest: unknown }).digest) : undefined;
  return {
    kind: "error",
    at: now.toISOString(),
    source: ctx.source,
    errorClass: e ? className(e) : typeof error,
    ...databaseFacts(error),
    stack: scrubStack(e?.stack),
    ...(digest ? { digest: digest.slice(0, 40) } : {}),
    ...(ctx.route || ctx.path || ctx.job ? { route: ctx.route ? scrubPath(ctx.route) : ctx.job ?? scrubPath(ctx.path ?? "") } : {}),
    ...(ctx.routeType ? { routeType: ctx.routeType } : {}),
    ...(ctx.method ? { method: ctx.method.toUpperCase().slice(0, 10) } : {}),
    // Only a well-formed id is passed on: nothing else can ride along in this field.
    ...(ctx.tenantId && UUID.test(ctx.tenantId) ? { tenantId: ctx.tenantId } : {}),
    requestId: (ctx.requestId && /^[A-Za-z0-9._-]{1,64}$/.test(ctx.requestId) ? ctx.requestId : undefined) ?? randomUUID(),
    runbook: runbookLink("error-spike", runbookBase),
  };
}

export function logErrorReporter(write: (line: string) => void = (l) => console.error(l)): ErrorReporter {
  return {
    async report(event) {
      write(JSON.stringify({ level: "error", ...event }));
    },
  };
}

export function webhookErrorReporter(url: string, fetchImpl: Fetch = fetch, fallback: (line: string) => void = (l) => console.error(l)): ErrorReporter {
  return {
    async report(event) {
      const ok = await postJson(url, { text: `[iem] ${event.source} error ${event.errorClass} on ${event.route ?? "?"}`, event }, fetchImpl);
      // The webhook being down must not hide the error: it still reaches stdout.
      if (!ok) fallback(JSON.stringify({ level: "error", reporter: "webhook_failed", ...event }));
    },
  };
}

export type ReporterConfig = { ERROR_REPORTER: "log" | "webhook"; ERROR_REPORTER_URL?: string; RUNBOOK_BASE_URL?: string };

export function createErrorReporter(config: Pick<ReporterConfig, "ERROR_REPORTER" | "ERROR_REPORTER_URL">, fetchImpl?: Fetch): ErrorReporter {
  if (config.ERROR_REPORTER === "webhook" && config.ERROR_REPORTER_URL) return webhookErrorReporter(config.ERROR_REPORTER_URL, fetchImpl);
  return logErrorReporter();
}

/** Builds and sends one event; never throws, whatever the configuration or the driver does. */
export async function reportError(error: unknown, ctx: ErrorContext, config: Partial<ReporterConfig> = {}, reporter?: ErrorReporter): Promise<void> {
  try {
    const driver = reporter ?? createErrorReporter({ ERROR_REPORTER: config.ERROR_REPORTER ?? "log", ERROR_REPORTER_URL: config.ERROR_REPORTER_URL });
    await driver.report(buildErrorEvent(error, ctx, config.RUNBOOK_BASE_URL));
  } catch {
    // Nothing left to do: error reporting must never break a request or the worker.
  }
}
