// AI draft of the parent summary of a lesson report (issue #138, ADR 0031). Saves nothing: the teacher reads the draft,
// edits it, and only "Lưu báo cáo" stores the text, through the unchanged save.
// - Who (§5, resource `lesson_summary`): the teacher who may write the report (the substitute if there is one, else
//   the class teacher), inside the edit window. The class teacher of a covered session, the owner and branch managers
//   get 403; another teacher's, branch's or center's session is `not_found`.
// - What is sent (§3): topic, the parts that were covered, coverage and the teacher's note, built field by field; no
//   name, id, date, score, link, part not covered or exercise. The session's students and the teacher are read here and
//   taken out of the texts, then phone numbers, web and email addresses.
// - Steps (§4): one short transaction (permission, setting, names), then the AI call OUTSIDE any transaction. Nothing is
//   written, and no text, name or provider message is logged.
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { lessonReport, teacher, type Tx } from "@/db";
import { LESSON_COVERAGES } from "@/db/schema";
import { env } from "@/lib/env";
import { createLessonSummaryAi } from "@/lib/ai/lesson-summary/provider";
import { removeNames } from "@/lib/ai/lesson-summary/names";
import { LESSON_SUMMARY_INPUT_KEYS, type LessonSummaryInput, type LessonSummaryProvider } from "@/lib/ai/lesson-summary/types";
import { writeLessonSummary } from "@/lib/ai/lesson-summary/write";
import { redactForAi } from "@/lib/ai/redact";
import { fail, ok, type Result } from "@/lib/errors";
import { authorize, ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { getTenantSettings } from "@/lib/settings";
import { oneLine, notes } from "@/features/syllabus/schema";
import { CONTENT_PARTS, MAX_TOPIC } from "./form";
import { kindFor, loadSession, type LessonSummaryAvailability } from "./service";

/** What the screen has now, saved or not; limits as in saveLessonReportSchema. An unknown key is an error. */
export const lessonSummaryRequestSchema = z.strictObject({
  topic: oneLine(MAX_TOPIC).pipe(z.string().min(1, "validation.required")),
  content: z.strictObject({ vocabulary: notes, grammar: notes, skills: notes }),
  coverage: z.enum(LESSON_COVERAGES),
  notCovered: z.array(z.enum(CONTENT_PARTS)).max(CONTENT_PARTS.length),
  teacherNote: notes,
});

export type LessonSummaryDeps = {
  /** One short transaction as the caller (`withTenant`); the AI call is made outside it. */
  run: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
  /** FEATURE_LESSON_SUMMARY. */
  featureOn: boolean;
  /** null: no provider (production today). */
  provider: LessonSummaryProvider | null;
};

/** The deps from the environment, for the route and for the report view. */
export function lessonSummaryEnv(config = env()): { featureOn: boolean; provider: LessonSummaryProvider | null } {
  return { featureOn: config.FEATURE_LESSON_SUMMARY === "on", provider: createLessonSummaryAi(config) };
}

export function lessonSummaryAvailability(config = env()): LessonSummaryAvailability {
  const { featureOn, provider } = lessonSummaryEnv(config);
  return { featureOn, providerAvailable: provider !== null };
}

type Checked = { input: LessonSummaryInput; namesRemoved: boolean };

const entity = (id: string) => ({ type: "class_session" as const, id });

export async function draftLessonSummary(
  deps: LessonSummaryDeps,
  ctx: PermissionContext,
  sessionId: string,
  raw: unknown,
  signal?: AbortSignal,
): Promise<Result<{ summary: string; namesRemoved: boolean }>> {
  if (!deps.featureOn) return fail("not_found");
  const parsed = lessonSummaryRequestSchema.safeParse(raw);
  if (!parsed.success) {
    const fields: Record<string, "validation.required" | "validation.too_long" | "validation.invalid"> = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path.length ? issue.path.map(String).join(".") : "form";
      fields[key] ??=
        issue.message === "validation.required" || issue.message === "validation.too_long" ? issue.message : "validation.invalid";
    }
    return fail("validation.invalid", { fields });
  }
  const form = parsed.data;
  const id = sessionId.toLowerCase();

  const checked = await deps.run<Result<Checked>>(async (tx) => {
    authorize(ctx, "write", "lesson_summary", null, { entity: entity(id), ownRows: true });
    const s = await loadSession(tx, ctx, id);
    if (!s) return fail("not_found");
    const kind = kindFor(ctx, s);
    if (!kind) return fail("not_found");
    authorize(ctx, "write", "lesson_summary", s.branch_id, { entity: entity(s.id), ownRows: true });
    // The class teacher of a covered session does not write the report, so gets no draft either.
    if (kind === "replaced") {
      throw new ForbiddenError({ ctx, action: "write", resource: "lesson_summary", branchId: s.branch_id, reason: "own", entity: entity(s.id) });
    }
    if (s.status === "cancelled") return fail("lesson_report.session_cancelled");
    if (!s.may_write) return fail("lesson_report.closed");
    if (s.status !== "taught") {
      const [stored] = await tx
        .select({ id: lessonReport.id })
        .from(lessonReport)
        .where(and(eq(lessonReport.tenantId, ctx.tenantId), eq(lessonReport.classSessionId, s.id)));
      if (!stored) return fail("lesson_report.attendance_first");
    }
    const settings = await getTenantSettings(tx, ["lesson_summary.ai_enabled"]);
    if (!settings["lesson_summary.ai_enabled"]) return fail("lesson_summary.off");
    if (!deps.provider) return fail("lesson_summary.unavailable");

    // The names are read here, never sent by the browser. If they cannot be read, nothing is sent.
    const names = await readNames(tx, ctx.tenantId, s.id, s.me);
    if (!names) return fail("lesson_summary.unavailable");
    return ok(buildInput(form, names));
  });
  if (!checked.ok) return checked;
  if (checked.data.input.topic === "") return fail("validation.invalid", { fields: { topic: "validation.required" } });

  // Outside any transaction: up to 9 seconds, no second try.
  const written = await writeLessonSummary(deps.provider!, checked.data.input, signal);
  if (!written.ok) return fail("lesson_summary.unavailable");
  return ok({ summary: written.summary, namesRemoved: checked.data.namesRemoved });
}

function buildInput(form: z.output<typeof lessonSummaryRequestSchema>, names: readonly string[]): Checked {
  let namesRemoved = false;
  const clean = (text: string | null): string | null => {
    if (text === null) return null;
    const r = removeNames(text, names);
    if (r.removed) namesRemoved = true;
    return redactForAi(r.text) || null;
  };
  // Parts not covered never leave the server; a full lesson has none.
  const covered = (part: (typeof CONTENT_PARTS)[number]) =>
    form.coverage === "partial" && form.notCovered.includes(part) ? null : clean(form.content[part]);
  const input: LessonSummaryInput = {
    topic: clean(form.topic) ?? "",
    vocabulary: covered("vocabulary"),
    grammar: covered("grammar"),
    skills: covered("skills"),
    coverage: form.coverage,
    note: clean(form.teacherNote),
  };
  // The object has exactly the keys of the contract, in this order.
  const ordered = Object.fromEntries(LESSON_SUMMARY_INPUT_KEYS.map((k) => [k, input[k]])) as LessonSummaryInput;
  return { input: ordered, namesRemoved };
}

/** The session's students (trial places included) and the signed-in teacher, or null when they cannot be read. */
async function readNames(tx: Tx, tenantId: string, sessionId: string, teacherId: string | null): Promise<string[] | null> {
  if (!teacherId) return null;
  const [t] = await tx
    .select({ fullName: teacher.fullName, displayName: teacher.displayName })
    .from(teacher)
    .where(and(eq(teacher.tenantId, tenantId), eq(teacher.id, teacherId)));
  if (!t) return null;
  const roster = (await tx.execute(sql`select full_name from app_session_roster(${sessionId}::uuid)`)) as unknown as { full_name: string }[];
  return [t.fullName, t.displayName, ...roster.map((r) => r.full_name)].filter((n): n is string => !!n && n.trim() !== "");
}
