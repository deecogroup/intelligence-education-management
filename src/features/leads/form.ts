// Lead pipeline (issue #108): input schemas and URL parameters. Pure (zod only), shared by the
// service, the screens and the unit tests. Field errors are codes; the client shows Vietnamese
// text from messages/vi.json.
import { z } from "zod";
import {
  GUARDIAN_RELATIONSHIPS,
  LEAD_LOST_REASONS,
  LEAD_NOTE_MAX,
  LEAD_STAGES,
} from "@/db/schema";
import {
  optionalDate,
  personName,
  requiredPhone,
} from "@/features/students/schemas";
import { FOLLOW_UP_FILTERS, type FollowUpFilter } from "./types";

export { fieldErrors } from "@/features/students/schemas";

const clean = (s: string) => s.normalize("NFC").trim().replace(/\s+/g, " ");

/** Optional one-line text: empty becomes null. */
const optionalText = (max: number) =>
  z
    .string()
    .transform(clean)
    .pipe(z.string().max(max, "validation.too_long"))
    .transform((s) => (s === "" ? null : s));

/** A free-text note: trimmed (line breaks kept), empty becomes null, at most 1000 characters. */
const optionalNote = z
  .string()
  .transform((s) => s.normalize("NFC").trim())
  .pipe(z.string().max(LEAD_NOTE_MAX, "validation.too_long"))
  .transform((s) => (s === "" ? null : s));

/** The relationship may be left blank: it is saved as "other" (defaults row 149). */
const leadRelationship = z
  .union([z.literal(""), z.enum(GUARDIAN_RELATIONSHIPS)])
  .transform((v) => (v === "" ? ("other" as const) : v));

export const createLeadSchema = z.strictObject({
  studentFullName: personName,
  guardian: z.strictObject({
    fullName: personName,
    phone: requiredPhone,
    relationship: leadRelationship.default("other"),
  }),
  branchId: z.uuid(),
  /** Required (defaults row 150). */
  leadSourceId: z.uuid("validation.required"),
  learningGoal: optionalText(500).default(null),
  note: optionalNote.default(null),
  /** Range from today to a year ahead is checked by the service (tenant time zone). */
  nextFollowUpDate: optionalDate.default(null),
  /** Staff saw the duplicate warning and chose to save anyway (defaults row 16). */
  overrideDuplicate: z.boolean().default(false),
  /** Omitted = the role's default (#109): sales themselves, managers "auto" in round-robin mode. */
  assignee: z.union([z.literal("auto"), z.uuid()]).optional(),
});
export type CreateLeadInput = z.input<typeof createLeadSchema>;
export type CreateLeadParsed = z.output<typeof createLeadSchema>;

const nullableLostReason = z
  .union([z.literal(""), z.enum(LEAD_LOST_REASONS)])
  .nullish()
  .transform((v) => (v === "" || v === undefined ? null : v));

export const moveLeadSchema = z.strictObject({
  studentId: z.uuid(),
  version: z.coerce.number().int().min(1),
  toStage: z.enum(LEAD_STAGES),
  lostReason: nullableLostReason,
  note: optionalNote.default(null),
  /** undefined = unchanged, null (or empty) = clear, a date = set. */
  nextFollowUpDate: optionalDate.nullable().optional(),
});
export type MoveLeadInput = z.input<typeof moveLeadSchema>;
export type MoveLeadParsed = z.output<typeof moveLeadSchema>;

export const assignLeadSchema = z.strictObject({
  studentId: z.uuid(),
  version: z.coerce.number().int().min(1),
  /** A user, null = unassign, "auto" = the next salesperson in turn. */
  userId: z.union([z.literal("auto"), z.uuid(), z.null()]),
  note: optionalNote.default(null),
});
export type AssignLeadInput = z.input<typeof assignLeadSchema>;
export type AssignLeadParsed = z.output<typeof assignLeadSchema>;

/** `YYYY-MM-DD` plus `days` calendar days. */
export function addDaysIso(date: string, days: number): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

// ----- URL state of the pipeline page ------------------------------------------------------------

export const LEAD_VIEWS = ["board", "list"] as const;
export type LeadView = (typeof LEAD_VIEWS)[number];

export type LeadListParams = {
  view: LeadView;
  /** A branch named in the URL; the page checks it against the user's branches. */
  branchId: string | null;
  /** A user id, "unassigned" or "me". */
  assigned: string | null;
  sourceId: string | null;
  /** `YYYY-MM` in the tenant's time zone: leads created that month (the owner overview's lead figures, #157). */
  created: string | null;
  followUp: FollowUpFilter | null;
  /** List view only. */
  stage: (typeof LEAD_STAGES)[number] | null;
  page: number;
};

const first = (v: string | string[] | undefined) =>
  Array.isArray(v) ? v[0] : v;

/**
 * Reads the pipeline's state from the URL. Lenient like the student list: a GET page drops
 * whatever is malformed instead of failing.
 */
export function parseLeadListParams(
  raw: Record<string, string | string[] | undefined>,
): LeadListParams {
  const uuid = (v: string | undefined) => {
    const r = z.uuid().safeParse(v);
    return r.success ? r.data.toLowerCase() : null;
  };
  const a = first(raw.assigned);
  const assigned = a === "unassigned" || a === "me" ? a : uuid(a);
  const followUp = z.enum(FOLLOW_UP_FILTERS).safeParse(first(raw.followUp));
  const stage = z.enum(LEAD_STAGES).safeParse(first(raw.stage));
  const page = Number.parseInt(first(raw.page) ?? "1", 10);
  return {
    view: first(raw.view) === "list" ? "list" : "board",
    branchId: uuid(first(raw.branch)),
    assigned,
    sourceId: uuid(first(raw.source)),
    created: /^\d{4}-(0[1-9]|1[0-2])$/.test(first(raw.created) ?? "") ? (first(raw.created) as string) : null,
    followUp: followUp.success ? followUp.data : null,
    stage: stage.success ? stage.data : null,
    page: Number.isInteger(page) && page >= 1 && page <= 10_000 ? page : 1,
  };
}

/** The URL query for a pipeline state; omits defaults. */
export function leadListQuery(p: Partial<LeadListParams>): string {
  const s = new URLSearchParams();
  if (p.view === "list") s.set("view", "list");
  if (p.branchId) s.set("branch", p.branchId);
  if (p.assigned) s.set("assigned", p.assigned);
  if (p.sourceId) s.set("source", p.sourceId);
  if (p.created) s.set("created", p.created);
  if (p.followUp) s.set("followUp", p.followUp);
  if (p.stage) s.set("stage", p.stage);
  if (p.page && p.page > 1) s.set("page", String(p.page));
  const out = s.toString();
  return out ? `?${out}` : "";
}

/** Whether any filter (not the view or page) is applied. */
export function hasLeadFilters(p: LeadListParams): boolean {
  return (
    p.branchId !== null ||
    p.assigned !== null ||
    p.sourceId !== null ||
    p.created !== null ||
    p.followUp !== null ||
    p.stage !== null
  );
}
