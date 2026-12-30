// Check of room and teacher files (issue #177, ADR 0022): reading and checking the rows of a job of kind
// "rooms" or "teachers". Pure functions: the service (place-import.ts) adds what the database knows (the
// branch's rooms, the teachers that may be meant).
//
// GUESS (no sample files yet): the words for full time and part time below.
// - Rooms: one row per room. A room that already exists at the branch (same name, case ignored) is never
//   changed: the row is skipped (info). The name is up to 60 characters, capacity a whole number 1 to 500.
// - Teachers: one row per teacher. A teacher without phone and email is allowed with a warning (matched by
//   name only). Matching (ADR 0022 section 3): the same phone or email and the same name, one candidate:
//   linked by default; any other candidate: a possible match that blocks the save until staff choose.
import { normalizeVnPhone } from "@/lib/phone";
import { cleanName, normalizeName, type CheckedRow, type CheckSummary, type Problem, type ProblemCode, type ProblemLevel, type RowAction, type RowData, type TeacherCandidate } from "./check";
import type { ImportFieldKey } from "./fields";
import { isCustomTarget, type ColumnMapping } from "./mapping";
import type { SheetRow } from "./parse";

export const MAX_ROOM_CAPACITY = 500;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const oneLine = (s: string) => s.normalize("NFC").replace(/\s+/g, " ").trim();

function rawValues(row: SheetRow, mapping: ColumnMapping): Partial<Record<ImportFieldKey, string>> {
  const raw: Partial<Record<ImportFieldKey, string>> = {};
  mapping.forEach((field, i) => {
    const v = row.cells[i]?.trim();
    if (field && !isCustomTarget(field) && v) raw[field] = v;
  });
  return raw;
}

const resultOf = (problems: readonly Problem[]) =>
  problems.some((p) => p.level === "error") ? ("error" as const) : problems.some((p) => p.level === "warning") ? ("warning" as const) : ("ready" as const);

// ---------------------------------------------------------------------------------------------
// Rooms

/** Values and value problems of one room row. */
export function roomValues(row: SheetRow, mapping: ColumnMapping): { data: RowData; problems: Problem[] } {
  const raw = rawValues(row, mapping);
  const data: RowData = {};
  const problems: Problem[] = [];
  const problem = (field: ImportFieldKey, code: ProblemCode, level: ProblemLevel) => problems.push({ field, code, level });
  if (raw.roomName) data.roomName = oneLine(raw.roomName);
  if (!data.roomName) problem("roomName", "required", "error");
  else if (data.roomName.length > 60) problem("roomName", "tooLong", "error");
  if (raw.roomCapacity === undefined) problem("roomCapacity", "required", "error");
  else if (/^\d+$/.test(raw.roomCapacity.replace(/\.0+$/, "")) && Number(raw.roomCapacity.replace(/\.0+$/, "")) >= 1 && Number(raw.roomCapacity.replace(/\.0+$/, "")) <= MAX_ROOM_CAPACITY) {
    data.roomCapacity = String(Number(raw.roomCapacity.replace(/\.0+$/, "")));
  } else problem("roomCapacity", "invalidCapacity", "error");
  if (raw.equipmentNote) {
    data.equipmentNote = oneLine(raw.equipmentNote);
    if (data.equipmentNote.length > 200) problem("equipmentNote", "tooLong", "error");
  }
  return { data, problems };
}

/** Checks every room row; `existingNames`: the rooms of the job's branch, lower case. */
export function checkRoomRows(rows: readonly SheetRow[], mapping: ColumnMapping, ctx: { existingNames: ReadonlySet<string> }): CheckedRow[] {
  const firstByName = new Map<string, number>();
  return rows.map((r) => {
    const { data, problems } = roomValues(r, mapping);
    let action: RowAction | null = "create";
    const key = data.roomName?.toLowerCase();
    if (key && !problems.some((p) => p.level === "error")) {
      if (ctx.existingNames.has(key)) {
        // Never changed: the row is skipped.
        problems.push({ field: "roomName", code: "roomExists", level: "info", value: data.roomName });
        action = "skip";
      } else if (firstByName.has(key)) {
        problems.push({ field: "roomName", code: "likelyDuplicateRow", level: "warning", otherRow: firstByName.get(key) });
        action = "skip";
      } else firstByName.set(key, r.rowNumber);
    }
    const result = resultOf(problems);
    const exists = problems.some((p) => p.code === "roomExists");
    return {
      rowNumber: r.rowNumber,
      data,
      result,
      problems,
      actions: result === "error" || exists ? ["skip"] : ["create", "skip"],
      action: result === "error" ? null : action,
      fillStudentId: null,
    } satisfies CheckedRow;
  });
}

// ---------------------------------------------------------------------------------------------
// Teachers

// GUESS: words for the employment type.
const EMPLOYMENT_WORDS: Record<string, "full_time" | "part_time"> = {
  "toan thoi gian": "full_time",
  "full time": "full_time",
  fulltime: "full_time",
  ft: "full_time",
  "co huu": "full_time",
  "ban thoi gian": "part_time",
  "part time": "part_time",
  parttime: "part_time",
  pt: "part_time",
  "thinh giang": "part_time",
};

export function parseEmploymentType(value: string): "full_time" | "part_time" | null {
  return EMPLOYMENT_WORDS[normalizeName(value)] ?? null;
}

export const MAX_TEACHER_LEVELS = 20;

/** Values and value problems of one teacher row. */
export function teacherValues(row: SheetRow, mapping: ColumnMapping): { data: RowData; problems: Problem[] } {
  const raw = rawValues(row, mapping);
  const data: RowData = {};
  const problems: Problem[] = [];
  const problem = (field: ImportFieldKey | undefined, code: ProblemCode, level: ProblemLevel) => problems.push({ ...(field ? { field } : {}), code, level });
  if (raw.teacherFullName) data.teacherFullName = cleanName(raw.teacherFullName);
  if (!data.teacherFullName) problem("teacherFullName", "required", "error");
  else if (data.teacherFullName.length > 120) problem("teacherFullName", "tooLong", "error");
  if (raw.teacherDisplayName) {
    data.teacherDisplayName = oneLine(raw.teacherDisplayName);
    if (data.teacherDisplayName.length > 60) problem("teacherDisplayName", "tooLong", "error");
  }
  if (raw.teacherPhone) {
    const phone = normalizeVnPhone(raw.teacherPhone);
    if (phone) data.teacherPhone = phone;
    else problem("teacherPhone", "invalidPhone", "warning");
  }
  if (raw.teacherEmail) {
    const email = raw.teacherEmail.trim().toLowerCase();
    if (EMAIL.test(email) && email.length >= 3 && email.length <= 254) data.teacherEmail = email;
    else problem("teacherEmail", "invalidEmail", "warning");
  }
  if (raw.teacherLevels) {
    const seen = new Set<string>();
    const levels = raw.teacherLevels
      .split(/[,;\n/]+/)
      .map(oneLine)
      .filter((l) => l !== "" && !seen.has(l.toLowerCase()) && seen.add(l.toLowerCase()));
    if (levels.some((l) => l.length > 60) || levels.length > MAX_TEACHER_LEVELS) problem("teacherLevels", "tooLong", "error");
    else if (levels.length > 0) data.teacherLevels = levels.join("\n");
  }
  if (raw.employmentType) {
    const t = parseEmploymentType(raw.employmentType);
    if (t) data.employmentType = t;
    else problem("employmentType", "unknownEmploymentType", "warning");
  }
  if (data.teacherFullName && !data.teacherPhone && !data.teacherEmail) problem(undefined, "teacherNoContact", "warning");
  return { data, problems };
}

export const levelsOf = (data: RowData): string[] => (data.teacherLevels ? data.teacherLevels.split("\n") : []);

/** A teacher as the check knows it from the teacher and teacher_branch tables (names and branches: staff read them all). */
export type TeacherDirectoryEntry = { teacherId: string; fullName: string; branchNames: string[]; isActive: boolean };
/** A hit of app_import_match_teachers. */
export type TeacherContactMatch = { teacherId: string; matchedPhone: string | null; matchedEmail: string | null };

/** The teachers a row may mean: by phone, by email and by the name without accents and case. */
export function teacherCandidates(
  data: RowData,
  matches: readonly TeacherContactMatch[],
  directory: ReadonlyMap<string, TeacherDirectoryEntry>,
  byName: ReadonlyMap<string, readonly string[]>,
): TeacherCandidate[] {
  const on = new Map<string, Set<"phone" | "email" | "name">>();
  const add = (id: string, how: "phone" | "email" | "name") => on.set(id, (on.get(id) ?? new Set()).add(how));
  for (const m of matches) {
    if (m.matchedPhone && m.matchedPhone === data.teacherPhone) add(m.teacherId, "phone");
    if (m.matchedEmail && m.matchedEmail === data.teacherEmail) add(m.teacherId, "email");
  }
  if (data.teacherFullName) for (const id of byName.get(normalizeName(data.teacherFullName)) ?? []) add(id, "name");
  return [...on.entries()]
    .flatMap(([teacherId, how]) => {
      const t = directory.get(teacherId);
      return t ? [{ teacherId, fullName: t.fullName, branchNames: t.branchNames, isActive: t.isActive, matchedOn: [...how].sort() as TeacherCandidate["matchedOn"] }] : [];
    })
    .sort((a, b) => (a.teacherId < b.teacherId ? -1 : 1));
}

/** Checks every teacher row. */
export function checkTeacherRows(
  rows: readonly SheetRow[],
  mapping: ColumnMapping,
  ctx: { matches: readonly TeacherContactMatch[]; directory: ReadonlyMap<string, TeacherDirectoryEntry> },
): CheckedRow[] {
  const byName = new Map<string, string[]>();
  for (const t of ctx.directory.values()) byName.set(normalizeName(t.fullName), [...(byName.get(normalizeName(t.fullName)) ?? []), t.teacherId]);
  const seen: { rowNumber: number; name: string; phone?: string; email?: string }[] = [];
  return rows.map((r) => {
    const { data, problems } = teacherValues(r, mapping);
    const failed = problems.some((p) => p.level === "error");
    let action: RowAction | null = "create";
    let teacherId: string | null = null;
    let actions: RowAction[] = ["create", "skip"];
    if (!failed) {
      const candidates = teacherCandidates(data, ctx.matches, ctx.directory, byName);
      if (candidates.length > 0) {
        data.teacherCandidates = candidates;
        const only = candidates[0];
        const exact = candidates.length === 1 && only.isActive && only.matchedOn.includes("name") && (only.matchedOn.includes("phone") || only.matchedOn.includes("email"));
        actions = candidates.some((c) => c.isActive) ? ["link", "create", "skip"] : ["create", "skip"];
        if (exact) {
          action = "link";
          teacherId = only.teacherId;
        } else {
          // Another name for the same phone or email, the same name without a contact match, or several candidates.
          action = null;
          problems.push({ code: "possibleTeacher", level: "warning" });
        }
      }
      const name = normalizeName(data.teacherFullName!);
      const twin = seen.find(
        (s) => s.name === name && ((s.phone && s.phone === data.teacherPhone) || (s.email && s.email === data.teacherEmail) || (!s.phone && !s.email && !data.teacherPhone && !data.teacherEmail)),
      );
      if (twin) {
        problems.push({ code: "likelyDuplicateRow", level: "warning", otherRow: twin.rowNumber });
        action = "skip";
        teacherId = null;
        actions = ["skip", "create"];
      } else seen.push({ rowNumber: r.rowNumber, name, phone: data.teacherPhone, email: data.teacherEmail });
    }
    const result = resultOf(problems);
    return {
      rowNumber: r.rowNumber,
      data,
      result,
      problems,
      actions: result === "error" ? ["skip"] : actions,
      action: result === "error" ? null : action,
      fillStudentId: null,
      teacherId,
    } satisfies CheckedRow;
  });
}

// ---------------------------------------------------------------------------------------------
// Summary

type Counted = Pick<CheckedRow, "result" | "problems" | "action">;

/** The counts of the check step for rooms and teachers: `studentsToCreate` is not used; `places` holds what the save does. */
export function summarizePlaces(rows: readonly Counted[]): CheckSummary {
  const s: CheckSummary = {
    total: rows.length,
    ready: 0,
    warning: 0,
    error: 0,
    duplicate: 0,
    studentsToCreate: 0,
    studentsToFill: 0,
    guardiansToCreate: 0,
    siblingsLinked: 0,
    skipped: 0,
    blocking: 0,
    crossBranchMatches: 0,
  };
  let toCreate = 0;
  let toLink = 0;
  for (const r of rows) {
    s[r.result]++;
    if (r.problems.some((p) => p.code === "likelyDuplicateRow" || p.code === "roomExists")) s.duplicate++;
    if (r.action === "skip") s.skipped++;
    else if (r.action === null) s.blocking++;
    else if (r.action === "link") toLink++;
    else toCreate++;
  }
  return { ...s, places: { toCreate, toLink } };
}
