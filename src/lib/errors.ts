// Error codes and the Result shape (0007 "Result and error shape"). Servers send codes only;
// the client shows `t(`errors.${code}`)` from messages/vi.json. Slices add their domain codes
// (`<area>.<reason>`) here, with their Vietnamese text, in the PR that needs them.

export const ERROR_CODES = [
  "auth.unauthenticated",
  "auth.forbidden",
  "not_found",
  "validation.invalid",
  "conflict.stale",
  "idempotency.mismatch",
  "rate_limited",
  "internal",
  // Course catalogue (#29)
  "courses.name_taken",
  "courses.offer_has_fee",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

/** HTTP status for each code when a Route Handler returns it. */
export const ERROR_STATUS: Record<ErrorCode, number> = {
  "auth.unauthenticated": 401,
  "auth.forbidden": 403,
  not_found: 404,
  "validation.invalid": 422,
  "conflict.stale": 409,
  "idempotency.mismatch": 409,
  rate_limited: 429,
  internal: 500,
  "courses.name_taken": 409,
  "courses.offer_has_fee": 422,
};

export type AppError = {
  code: ErrorCode;
  fields?: Record<string, ErrorCode>;
  meta?: Record<string, string | number>;
};

export type Result<T> = { ok: true; data: T } | { ok: false; error: AppError };

export function ok<T>(data: T): Result<T> {
  return { ok: true, data };
}

export function fail(code: ErrorCode, extra: Omit<AppError, "code"> = {}): { ok: false; error: AppError } {
  return { ok: false, error: { code, ...extra } };
}

/** The JSON error answer of a Route Handler: `{ error: { code } }` with the code's status. */
export function errorResponse(code: ErrorCode, extra: Omit<AppError, "code"> = {}): Response {
  return Response.json({ error: { code, ...extra } }, { status: ERROR_STATUS[code] });
}
