// Errors of the support login (ADR 0027 §11: secrets are never logged). Drizzle puts the query and its parameters
// in the error message and postgres.js keeps them on the error, and Next.js prints an uncaught error as it is on
// stderr, past the log scrubber. So a failed call is rethrown as a new error that keeps the function's name and the
// SQLSTATE and nothing else: no message, no parameters, no `cause`.
import { DrizzleError, DrizzleQueryError, TransactionRollbackError } from "drizzle-orm";

export class SupportDbError extends Error {
  constructor(
    readonly fn: string,
    readonly code: string,
  ) {
    super(`support database call ${fn} failed (${code})`);
    this.name = "SupportDbError";
  }
}

/** The error and its causes. */
function chain(error: unknown): Record<string, unknown>[] {
  const links: Record<string, unknown>[] = [];
  for (let e = error; typeof e === "object" && e !== null && links.length < 5; e = (e as { cause?: unknown }).cause) {
    links.push(e as Record<string, unknown>);
  }
  return links;
}

/** A SQLSTATE, or the driver's constant for a call that never reached the server (ECONNREFUSED, CONNECT_TIMEOUT). */
const CODE = /^(?:[0-9A-Z]{5}|E[A-Z]{3,20}|CONNECT[A-Z_]{1,20})$/;
const codeOf = (link: Record<string, unknown>) => (typeof link.code === "string" && CODE.test(link.code) ? link.code : null);

/** Whether this comes from the database layer, as opposed to the application's own errors (notFound() and the like). */
export function isDatabaseError(error: unknown): boolean {
  return chain(error).some(
    (e) =>
      e instanceof DrizzleQueryError ||
      e instanceof DrizzleError ||
      e instanceof TransactionRollbackError ||
      e.name === "PostgresError" ||
      "query" in e ||
      "params" in e ||
      "parameters" in e ||
      codeOf(e) !== null,
  );
}

export function supportDbError(fn: string, error: unknown): SupportDbError {
  const code = chain(error).map(codeOf).find((c) => c !== null);
  return new SupportDbError(fn, code ?? "unknown");
}
