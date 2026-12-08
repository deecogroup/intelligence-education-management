// Student list (issue #32): URL search params, search terms and the keyset cursor. Pure: no
// I/O, so the parsing rules are unit tested and shared by the page and its tests.
import { z } from "zod";
import { STUDENT_STATUSES, type StudentStatus } from "@/db/schema";

/** Rows per page (AC1). */
export const STUDENT_PAGE_SIZE = 50;

/** Longest search term accepted; longer input is cut, never rejected. */
const MAX_TERM = 100;

export type StudentListParams = {
  /** Trimmed search term of at least 2 characters (ADR 0007), or null. */
  q: string | null;
  status: StudentStatus | null;
  courseId: string | null;
  /** A branch named in the URL; the page checks it against the user's branches. */
  branchId: string | null;
  cursor: StudentCursor | null;
};

export type StudentCursor = { name: string; id: string };

const first = (v: string | string[] | undefined) =>
  Array.isArray(v) ? v[0] : v;

/**
 * Reads the list state from the URL. Deliberately lenient, unlike ADR 0007's strictObject for
 * actions: this is a GET page, so anything malformed is dropped (an edited URL shows the
 * unfiltered list rather than an error page); a well-formed branch id outside the user's
 * branches is refused by the page, not here.
 */
export function parseStudentListParams(
  raw: Record<string, string | string[] | undefined>,
): StudentListParams {
  const q = (first(raw.q) ?? "").trim().replace(/\s+/g, " ").slice(0, MAX_TERM);
  const status = z.enum(STUDENT_STATUSES).safeParse(first(raw.status));
  const courseId = z.uuid().safeParse(first(raw.course));
  const branchId = z.uuid().safeParse(first(raw.branch));
  return {
    q: q.length >= 2 ? q : null,
    status: status.success ? status.data : null,
    courseId: courseId.success ? courseId.data.toLowerCase() : null,
    branchId: branchId.success ? branchId.data.toLowerCase() : null,
    cursor: decodeStudentCursor(first(raw.after)),
  };
}

/** The URL query for a list state (filters kept in the URL, AC3). Omits empty values. */
export function studentListQuery(
  p: Partial<Omit<StudentListParams, "cursor">> & { after?: string | null },
): string {
  const s = new URLSearchParams();
  if (p.q) s.set("q", p.q);
  if (p.status) s.set("status", p.status);
  if (p.courseId) s.set("course", p.courseId);
  if (p.branchId) s.set("branch", p.branchId);
  if (p.after) s.set("after", p.after);
  const out = s.toString();
  return out ? `?${out}` : "";
}

/**
 * What a search term can match (AC2):
 * - `text`: the term for names (accent- and case-insensitive, folded in SQL) and student codes.
 * - `phoneDigits`: the digits of a term written like a phone number ("0912.345 678",
 *   "+84 912 345 678", "345678"), in national form when it carries the country code; null when
 *   the term has letters or fewer than 3 digits.
 */
export type StudentSearch = { text: string; phoneDigits: string | null };

export function parseStudentSearch(term: string): StudentSearch {
  const text = term.trim();
  let phoneDigits: string | null = null;
  if (/^[+\d\s.\-()]+$/.test(text)) {
    let d = text.replace(/\D/g, "");
    if ((text.startsWith("+") && d.startsWith("84")) || d.startsWith("0084"))
      d = "0" + d.replace(/^(00)?84/, "").replace(/^0/, "");
    else if (d.startsWith("84") && (d.length === 11 || d.length === 12))
      d = "0" + d.slice(2).replace(/^0/, "");
    if (d.length >= 3) phoneDigits = d;
  }
  return { text, phoneDigits };
}

/** Escapes LIKE wildcards so a term is matched literally (`\` is the default escape). */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** Opaque cursor: base64url of the last row's sort key (lower-cased name) and id. */
export function encodeStudentCursor(c: StudentCursor): string {
  return Buffer.from(JSON.stringify([c.name, c.id]), "utf8").toString(
    "base64url",
  );
}

export function decodeStudentCursor(
  raw: string | undefined,
): StudentCursor | null {
  if (!raw || raw.length > 600) return null;
  try {
    const v: unknown = JSON.parse(
      Buffer.from(raw, "base64url").toString("utf8"),
    );
    const parsed = z.tuple([z.string().max(400), z.uuid()]).safeParse(v);
    return parsed.success
      ? { name: parsed.data[0], id: parsed.data[1].toLowerCase() }
      : null;
  } catch {
    return null;
  }
}
