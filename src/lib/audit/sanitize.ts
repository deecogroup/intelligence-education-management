import { normalizeVnPhone } from "@/lib/phone";

/**
 * Audit metadata sanitiser (issue #12, acceptance criterion 3).
 *
 * `audit_log.data` says *what happened* in ids and codes; it never holds secrets or
 * personal data. Who did it, to which record, from which IP, are columns. Every metadata
 * object goes through this function before it is written; offending entries are **dropped**
 * (never stored, never echoed back), so a mistake in a caller loses detail instead of leaking
 * data or losing the audit entry.
 *
 * Rules, applied at every level of nesting:
 *
 * 1. **Shape.** Plain objects, arrays, strings, finite numbers, booleans and null only.
 *    `Date` becomes an ISO string, `bigint` a string. Anything else (functions, class
 *    instances, Map, NaN) is dropped. Objects and arrays nest at most 4 levels below the root, 32 keys per object, 20 items per
 *    array; strings are cut to 200 characters.
 * 2. **Keys** must look like identifiers (`/^[A-Za-z][A-Za-z0-9_]{0,63}$/`), so a value cannot
 *    be smuggled in as a key.
 * 3. **Secret keys** are dropped. Keys are compared lowercased without `_`/`-`:
 *    containing `password`, `passwd`, `passphrase`, `secret`, `token`, `otp`, `apikey`,
 *    `privatekey`, `cookie`, `authorization`, `credential`, `signature`, `onetimecode`,
 *    `verificationcode`; or equal to `pass`, `pwd`, `pin`, `code`. Reason and error codes are
 *    kept when named `reason`, `reasonCode`, `errorCode`.
 * 4. **Personal-data keys** are dropped: containing `name` (any name: full, first, last,
 *    user, file names that may contain a student's name), `phone`, `mobile`, `email`, `mail`,
 *    `zalo`, `address`, `birth`, `passport`, `nationalid`, `idcard`, `cccd`, `cmnd`; or equal
 *    to `dob`, `ip` (the IP is a column). Free-text keys are dropped too: containing `note`,
 *    `comment`, `message`, `description`; or equal to `text`, `body`, `content`.
 * 5. **Values** that are strings (or bigints) are dropped when they contain an email address
 *    or a Vietnamese phone number, however written (spaces, dots, `+84`; see `@/lib/phone`).
 *    A string that is exactly a uuid is always kept. Numbers are not checked: amounts are
 *    numbers and phone numbers are always strings in this code base (`normalizeVnPhone`).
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
const MAX_STRING = 200;

const KEY_SHAPE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const ALLOWED_CODE_KEYS = new Set(["reason", "reasoncode", "errorcode"]);
const FORBIDDEN_KEY_PARTS = [
  // secrets
  "password", "passwd", "passphrase", "secret", "token", "otp", "apikey", "privatekey", "cookie",
  "authorization", "credential", "signature", "onetimecode", "verificationcode",
  // personal data
  "name", "phone", "mobile", "email", "mail", "zalo", "address", "birth", "passport", "nationalid",
  "idcard", "cccd", "cmnd",
  // free text
  "note", "comment", "message", "description",
];
const FORBIDDEN_KEYS_EXACT = new Set(["pass", "pwd", "pin", "code", "dob", "ip", "text", "body", "content"]);

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /[^\s@<>"',;]+@[^\s@<>"',;]+\.[a-z]{2,}/i;
// A run of 9-12 digits, optionally with `+` and single separators between digits, not glued
// to other digits. Each candidate is confirmed with normalizeVnPhone.
const PHONE_CANDIDATE = /(?<!\d)\+?\d(?:[\s.\-()]?\d){8,11}(?!\d)/g;

/** True for a key that must never be stored in audit metadata. */
export function isForbiddenMetadataKey(key: string): boolean {
  if (!KEY_SHAPE.test(key)) return true;
  const k = key.toLowerCase().replace(/[_-]/g, "");
  if (ALLOWED_CODE_KEYS.has(k)) return false;
  if (FORBIDDEN_KEYS_EXACT.has(k)) return true;
  return FORBIDDEN_KEY_PARTS.some((part) => k.includes(part));
}

/** True for a string that contains an email address or a Vietnamese phone number. */
export function containsPersonalData(value: string): boolean {
  if (UUID.test(value)) return false;
  if (EMAIL.test(value)) return true;
  for (const m of value.matchAll(PHONE_CANDIDATE)) {
    if (normalizeVnPhone(m[0]) !== null) return true;
  }
  return false;
}

const DROP = Symbol("drop");

function clean(value: unknown, path: string, depth: number, dropped: string[]): AuditJson | typeof DROP {
  if (value === null) return null;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : DROP;
  if (typeof value === "bigint") value = value.toString();
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? DROP : value.toISOString();
  if (typeof value === "string") {
    if (containsPersonalData(value)) return DROP;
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
