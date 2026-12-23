/**
 * Audit metadata sanitiser (issue #12, acceptance criterion 3).
 *
 * `audit_log.data` says *what happened* in ids and codes; it never holds secrets or
 * personal data. Who did it, to which record, from which IP, are columns.
 *
 * This is the **second layer**. The writer first keeps only the keys each action allows
 * (./metadata.ts); this function then runs over what is left. Offending entries are
 * **dropped** (never stored, never echoed back).
 *
 * Rules, applied at every level of nesting:
 *
 * 1. **Shape.** Plain objects, arrays, strings, finite numbers, booleans and null only.
 *    `Date` becomes an ISO string, `bigint` a string. Anything else (functions, class
 *    instances, Map, NaN) is dropped. Objects and arrays nest at most 4 levels below the
 *    root, 32 keys per object, 20 items per array; strings are cut to 200 characters
 *    *before* any pattern is checked, so checks run in bounded time.
 * 2. **Keys** must look like identifiers (`/^[A-Za-z][A-Za-z0-9_]{0,63}$/`), so a value cannot
 *    be smuggled in as a key.
 * 3. **Secret keys** are dropped. Keys are compared lowercased without `_`/`-`; any key
 *    *containing* `code`, `pin`, `pass`, `pwd`, `secret`, `token`, `otp`, `key`, `cookie`,
 *    `auth`, `credential`, `signature`, `session`, `hash` or `salt` is dropped (so `smsCode`,
 *    `passcode`, `pincode`, `resetCode`, `apiKey` are). Exceptions, exact: `reasonCode`,
 *    `errorCode`, `statusCode`.
 * 4. **Personal-data keys** are dropped: containing `name`, `phone`, `mobile`, `email`,
 *    `mail`, `zalo`, `address`, `birth`, `passport`, `nationalid`, `idcard`, `cccd`, `cmnd`,
 *    `hoten`, `url`, `link`; or equal to `ten`, `dob`, `ip`, `uri`. Keys naming a person
 *    (`student`, `guardian`, `parent`, `teacher`, `child`, `contact`, `customer`, `person`,
 *    `lead`, `user`, `staff`) are dropped unless they end in `id`/`ids` (`studentId` is kept,
 *    `student` is not). Free-text keys are dropped too: containing `note`, `comment`,
 *    `message`, `description`, `body`, `content`, `remark`, `reply`; or equal to `text`.
 * 5. **String values** (and bigints) must be codes: printable ASCII without whitespace. A
 *    string with a space or a non-ASCII letter (e.g. a Vietnamese name) is dropped. Strings
 *    that contain an email address or a Vietnamese phone number, however written (fullwidth
 *    digits, zero-width characters, spaces, dots, dashes, slashes, underscores, `+84`,
 *    `0084`), or a URL with a query string or fragment, are dropped. A string that is exactly
 *    a uuid is always kept. Numbers are not checked: amounts are numbers and phone numbers
 *    are always strings in this code base (`normalizeVnPhone`).
 *
 * The rule errs towards dropping. If a legitimate key is dropped, rename it (e.g. an id or a
 * code) rather than widening the rule.
 */

export type AuditJson = string | number | boolean | null | AuditJson[] | { [key: string]: AuditJson };
export type AuditMetadata = { [key: string]: AuditJson };

export type SanitizeResult = {
  /** Safe to store. Empty object when nothing survived. */
  data: AuditMetadata;
  /** Paths that were dropped, e.g. `user.phone` or `items[2]`. For tests and debugging; never stored. */
  dropped: string[];
};

const MAX_DEPTH = 4;
const MAX_KEYS = 32;
const MAX_ITEMS = 20;
export const MAX_STRING = 200;
/** Personal data is looked for slightly past the cut, so a phone or email cut in half is still found. */
const SCAN_WINDOW = MAX_STRING + 64;

const KEY_SHAPE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const ALLOWED_KEYS = new Set(["reasoncode", "errorcode", "statuscode"]);
const FORBIDDEN_KEY_PARTS = [
  // secrets
  "code", "pin", "pass", "pwd", "secret", "token", "otp", "key", "cookie", "auth", "credential",
  "signature", "session", "hash", "salt",
  // personal data
  "name", "phone", "mobile", "email", "mail", "zalo", "address", "birth", "passport", "nationalid",
  "idcard", "cccd", "cmnd", "hoten", "url", "link",
  // free text
  "note", "comment", "message", "description", "body", "content", "remark", "reply",
];
const FORBIDDEN_KEYS_EXACT = new Set(["ten", "dob", "ip", "text", "uri"]);
/** Keys naming a person are allowed only as ids (`studentId`, `parentIds`). */
const PERSON_KEY_PARTS = [
  "student", "guardian", "parent", "teacher", "child", "contact", "customer", "person", "lead", "user", "staff",
];
const ID_SUFFIX = /ids?$/;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_ANYWHERE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
// Bounded quantifiers: linear time on any input (RFC 5321 limits: 64 local, 255 domain).
const EMAIL = /[^\s@<>"',;]{1,64}@[^\s@<>"',;]{1,255}\.[a-z]{2,24}/i;
// Digits with at most three separator characters between them (whitespace already collapsed).
const DIGIT_RUN = /\d(?:[ .\-()/_]{0,3}\d)*/g;
/** Printable ASCII, no whitespace. */
const CODE_LIKE = /^[\x21-\x7e]*$/;
// A URL (scheme, `www.` or an absolute path) followed somewhere by a query string or fragment.
const URL_WITH_QUERY = /(?:[a-z][a-z0-9+.-]{0,31}:\/\/|www\.|^\/)[^\s?#]{0,2048}[?#]/i;

/** Lowercase, without `_`/`-`. */
const normalizeKey = (key: string) => key.toLowerCase().replace(/[_-]/g, "");

/** True for a key that must never be stored in audit metadata. Also used by the database tests. */
export function isForbiddenMetadataKey(key: string): boolean {
  if (!KEY_SHAPE.test(key)) return true;
  const k = normalizeKey(key);
  if (ALLOWED_KEYS.has(k)) return false;
  if (FORBIDDEN_KEYS_EXACT.has(k)) return true;
  if (FORBIDDEN_KEY_PARTS.some((part) => k.includes(part))) return true;
  return PERSON_KEY_PARTS.some((part) => k.includes(part)) && !ID_SUFFIX.test(k);
}

/**
 * Folds the ways people disguise numbers and addresses: NFKC (fullwidth digits and `＠`),
 * format characters removed (zero-width spaces, joiners, bidi marks), whitespace collapsed.
 */
function normalizeForScan(value: string): string {
  return value.normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/\s+/g, " ");
}

/**
 * True if a run of digits contains a Vietnamese phone number at any position: ten digits
 * starting with 0 (national form, also `0084…`), or `84` followed by nine digits (`+84…`),
 * or exactly nine digits (a number that lost its leading 0).
 */
function digitsContainPhone(digits: string): boolean {
  if (digits.length === 9) return true;
  for (let i = 0; i + 10 <= digits.length; i++) {
    if (digits[i] === "0") return true;
    if (digits[i] === "8" && digits[i + 1] === "4" && i + 11 <= digits.length) return true;
  }
  return false;
}

/** True for a string that contains an email address or a Vietnamese phone number. */
export function containsPersonalData(value: string): boolean {
  if (UUID.test(value)) return false;
  // Uuids inside a longer string are ids, not phone numbers: take them out before scanning.
  const v = normalizeForScan(value).replace(UUID_ANYWHERE, " ");
  if (EMAIL.test(v)) return true;
  for (const m of v.matchAll(DIGIT_RUN)) {
    if (m[0].length >= 9 && digitsContainPhone(m[0].replace(/\D/g, ""))) return true;
  }
  return false;
}

/**
 * Values shaped like a secret, whatever their key (issue #187): credentials in a URL
 * (`scheme://user:password@host`), PEM private keys, JWTs, bearer tokens and well-known vendor
 * tokens (GitHub, AWS, Slack, Stripe).
 */
const SECRET_SHAPED =
  /:\/\/[^\s/:@]+:[^\s/@]+@|-----BEGIN [A-Z ]*PRIVATE KEY|\beyJ[\w-]{10,}\.eyJ[\w-]{10,}\.|\bBearer[\s_-]*[\w.~+/-]{20,}|\b(?:gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|xox[abprs]-[\w-]{10,}|[sr]k_live_[A-Za-z0-9]{10,})/;

/** True for a string value that may not be stored in audit metadata (rule 5). */
export function isForbiddenMetadataString(value: string): boolean {
  if (UUID.test(value)) return false;
  const stored = value.slice(0, MAX_STRING);
  if (!CODE_LIKE.test(stored)) return true;
  if (URL_WITH_QUERY.test(stored)) return true;
  if (SECRET_SHAPED.test(stored)) return true;
  return containsPersonalData(value.slice(0, SCAN_WINDOW));
}

const DROP = Symbol("drop");

function clean(value: unknown, path: string, depth: number, dropped: string[]): AuditJson | typeof DROP {
  if (value === null) return null;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : DROP;
  if (typeof value === "bigint") value = value.toString();
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? DROP : value.toISOString();
  if (typeof value === "string") {
    if (isForbiddenMetadataString(value)) return DROP;
    return value.length > MAX_STRING ? value.slice(0, MAX_STRING) : value;
  }
  if (depth >= MAX_DEPTH) return DROP;
  if (Array.isArray(value)) {
    const out: AuditJson[] = [];
    value.forEach((item, i) => {
      const itemPath = `${path}[${i}]`;
      if (i >= MAX_ITEMS) return void dropped.push(itemPath);
      const c = clean(item, itemPath, depth + 1, dropped);
      if (c === DROP) dropped.push(itemPath);
      else out.push(c);
    });
    return out;
  }
  if (isPlainObject(value)) return cleanObject(value, path, depth + 1, dropped);
  return DROP;
}

function cleanObject(obj: Record<string, unknown>, prefix: string, depth: number, dropped: string[]): AuditMetadata {
  const out: AuditMetadata = {};
  let kept = 0;
  for (const [key, v] of Object.entries(obj)) {
    if (v === undefined) continue;
    // Never echo a malformed key (it may itself be personal data) into `dropped`.
    const path = KEY_SHAPE.test(key) ? (prefix ? `${prefix}.${key}` : key) : `${prefix}${prefix ? "." : ""}<invalid key>`;
    if (kept >= MAX_KEYS || isForbiddenMetadataKey(key)) {
      dropped.push(path);
      continue;
    }
    const c = clean(v, path, depth, dropped);
    if (c === DROP) {
      dropped.push(path);
      continue;
    }
    out[key] = c;
    kept++;
  }
  return out;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  if (typeof v !== "object" || v === null) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/** Applies the rules above. Never throws; anything that is not a plain object yields `{}`. */
export function sanitizeAuditMetadata(input: unknown): SanitizeResult {
  const dropped: string[] = [];
  if (input === undefined || input === null) return { data: {}, dropped };
  if (!isPlainObject(input)) return { data: {}, dropped: ["<root>"] };
  return { data: cleanObject(input, "", 0, dropped), dropped };
}
