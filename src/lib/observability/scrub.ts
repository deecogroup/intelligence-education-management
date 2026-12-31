// Personal-data scrubber for error reports and alerts (issue #183 AC1, ADR 0016). The reporter
// sends an ALLOW-LIST of fields (route pattern, method, tenant id, request id, error class, a
// scrubbed message and stack frames). Request bodies, cookies, headers, query strings and
// params are never read. This module scrubs the free text that remains: an error message can
// carry a value copied from a database error or a validation failure.
// No server-only import: the worker and the tests use it outside Next.

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
// Vietnamese and international phone numbers: optional +, then 8 or more digits with common separators.
const PHONE = /(?<![\w-])\+?\d(?:[\s.-]?\d){7,}(?![\w])/g;
// Quoted values (SQL errors such as: Key (phone)=(0901234567); invalid input "Nguyen Van A").
const QUOTED = /(["'`])(?:(?!\1)[^\n]){1,200}\1/g;
const KEY_VALUE_PAREN = /\(([^()\n]{1,100})\)=\(([^()\n]{0,200})\)/g;
const BEARER = /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi;
// Long opaque tokens: signed links, session ids, keys (32+ url-safe characters).
const TOKEN = /\b[A-Za-z0-9_-]{32,}\b/g;
const UUID_EXACT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const REDACTED = "[redacted]";

/** Free text with emails, phone numbers, quoted values, tokens and `(col)=(value)` pairs removed. */
export function scrubText(text: string, maxLength = 300): string {
  let out = text
    .replace(KEY_VALUE_PAREN, (_m, key: string) => `(${key})=(${REDACTED})`)
    .replace(BEARER, "$1 " + REDACTED)
    .replace(EMAIL, REDACTED)
    .replace(QUOTED, REDACTED)
    .replace(PHONE, REDACTED);
  out = out.replace(TOKEN, (m) => (UUID_EXACT.test(m) ? m : REDACTED));
  return out.length > maxLength ? `${out.slice(0, maxLength)}...` : out;
}

/**
 * A request path with the query string and fragment dropped and identifiers replaced, so a
 * path never carries a token, a phone number or a name: `/l/<token>` -> `/l/:id`,
 * `/api/receipts/<uuid>/pdf` -> `/api/receipts/:id/pdf`.
 */
export function scrubPath(path: string): string {
  const withoutQuery = path.split(/[?#]/, 1)[0] ?? "";
  return withoutQuery
    .split("/")
    .map((seg) => (seg === "" ? seg : /^(?:\d+|[0-9a-f]{8}-[0-9a-f-]{27}|[A-Za-z0-9_-]{20,})$/i.test(seg) ? ":id" : seg))
    .join("/")
    .slice(0, 200);
}

// A quoted value that runs over several lines (a database error detail, a pasted row). Only used by scrubStack,
// before the stack is split, so no continuation line of such a value can be read as a frame.
const QUOTED_MULTILINE = /(["'`])(?:(?!\1)[\s\S]){1,1000}\1/g;
// A real frame ends in a location: `(file:line:col)`, `file:line:col`, `(<anonymous>)`, `(native)` or `(index 0)`.
const FRAME = /^\s+at\s+\S.*(?::\d+:\d+\)?|\(<anonymous>\)|\(native\)|\(index \d+\))$/;

/**
 * Stack frames only (`    at fn (file:line:col)`): the first lines repeat the message and are dropped. The stack
 * is scrubbed as a whole first (multi-line QUOTED values only), and a line is kept only when it has the shape of a
 * frame, so a continuation line of a multi-line message ("   at ..." inside a database error) mostly does not get
 * through as a frame. Not covered: an unquoted multi-line value, such as `Key (note)=(x\n  at a b 10:12:30)`, whose
 * continuation line happens to end in `:line:col`. Callers should cut the message off the stack before filtering.
 */
export function scrubStack(stack: string | undefined, maxFrames = 12): string[] {
  if (!stack) return [];
  const whole = stack.replace(QUOTED_MULTILINE, REDACTED);
  return whole
    .split("\n")
    .filter((l) => FRAME.test(l))
    .slice(0, maxFrames)
    .map((l) => scrubText(l.trim(), 240));
}
