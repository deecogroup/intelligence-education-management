// Placement results (issue #165, slice B; migration 0147; architecture.md §4 "Migrated: placement
// tests (#165)"). The only code that writes an assessment of kind `placement` linked to a booked
// placement test. Slice D's placement-tests service books and cancels the test and writes the audit
// entries; this file validates and stores the result. Rules:
// - Who (permission resource `placement_results`): the owner and branch managers enter and change any
//   result at their branches; sales enter and change their own; the teacher of the test's booking
//   enters the result of that test and changes only their own. Row security decides the "own"
//   (assessment policies of 0063, 0116 and 0147); a write it hides is answered as stale (the row
//   changed meanwhile) or as a refusal (403), as for class results.
// - A result needs at least one of score, level or comment. A score needs the scale's maximum and
//   0 <= score <= max (2 decimals, defaults row 73: free scale label, free-text level). Numbers
//   are read with ./score; no floating point.
// - One result per test: a second one is `placement_tests.result_exists`; a cancelled test takes none
//   (`placement_tests.cancelled`).
// - Audit entries are slice D's; this file returns what they need (ids and changed field names).
import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import { assessment, placementTest, roomBooking, type Tx } from "@/db";
import { optionalDate } from "@/features/students/schemas";
import { fail, ok, type ErrorCode, type Result } from "@/lib/errors";
import { authorize, ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { MAX_COMMENT_LENGTH, MAX_LEVEL_LENGTH, MAX_SCALE_LENGTH, cleanText } from "./schema";
import { canonicalDecimal, checkMaxScore, checkScore } from "./score";

export type PlacementDeps = { tx: Tx };

export type PlacementResultField = "assessedOn" | "score" | "maxScore" | "scale" | "level" | "comment";

const text = (max: number) => z.string().max(max * 4);

export const placementResultSchema = z.strictObject({
  placementTestId: z.uuid(),
  assessedOn: optionalDate.pipe(z.string("validation.required")),
  score: text(20).optional().default(""),
  maxScore: text(20).optional().default(""),
  scale: text(MAX_SCALE_LENGTH).optional().default(""),
  level: text(MAX_LEVEL_LENGTH).optional().default(""),
  comment: text(MAX_COMMENT_LENGTH).optional().default(""),
  /** The stored result's version when changing it; absent when entering the first result. */
  version: z.number().int().min(1).optional(),
});

export const removePlacementResultSchema = z.strictObject({ assessmentId: z.uuid(), version: z.number().int().min(1) });

export type CheckedPlacementResult = {
  assessedOn: string;
  /** Canonical decimal text, or null. */
  score: string | null;
  maxScore: string | null;
  scale: string | null;
  level: string | null;
  comment: string | null;
};

type RawResult = z.output<typeof placementResultSchema>;

/**
 * The typed fields of a result, checked (defaults row 73). Field errors are keyed by field name:
 * `score`, `maxScore`, `scale`, `level`, `comment`, and `result` when nothing at all is entered.
 */
export function checkPlacementResult(raw: Pick<RawResult, "assessedOn" | "score" | "maxScore" | "scale" | "level" | "comment">): { ok: true; value: CheckedPlacementResult } | { ok: false; fields: Record<string, ErrorCode> } {
  const fields: Record<string, ErrorCode> = {};
  let maxScore: string | null = null;
  if (raw.maxScore.trim() !== "") {
    const m = checkMaxScore(raw.maxScore);
    if (m.ok) maxScore = m.value;
    else fields.maxScore = "assessments.max_invalid";
  }
  let score: string | null = null;
  if (raw.score.trim() !== "") {
    if (raw.maxScore.trim() === "") fields.maxScore = "validation.required";
    else if (maxScore !== null) {
      const s = checkScore(raw.score, maxScore);
      if (s.ok) score = s.value;
      else fields.score = s.reason === "above" ? "assessments.score_above_max" : "assessments.score_invalid";
    } else fields.score = "assessments.score_invalid";
  }
  const scaleText = cleanText(raw.scale);
  if ([...scaleText].length > MAX_SCALE_LENGTH) fields.scale = "validation.too_long";
  const level = cleanText(raw.level);
  if ([...level].length > MAX_LEVEL_LENGTH) fields.level = "validation.too_long";
  const comment = raw.comment.normalize("NFC").trim();
  if ([...comment].length > MAX_COMMENT_LENGTH) fields.comment = "validation.too_long";
  if (Object.keys(fields).length === 0 && score === null && level === "" && comment === "") fields.result = "validation.required";
  if (Object.keys(fields).length > 0) return { ok: false, fields };
  return {
    ok: true,
    value: {
      assessedOn: raw.assessedOn,
      score,
      maxScore,
      scale: scaleText === "" ? null : scaleText,
      level: level === "" ? null : level,
      comment: comment === "" ? null : comment,
    },
  };
}

type Stored = { score: string | null; maxScore: string | null; scale: string | null; level: string | null; comment: string | null; assessedOn: string };

/** Names of the fields that differ between the stored result and the checked one (audit metadata: names only). */
export function changedFields(stored: Stored, next: CheckedPlacementResult): PlacementResultField[] {
  const out: PlacementResultField[] = [];
  if (stored.assessedOn !== next.assessedOn) out.push("assessedOn");
  if (canonicalDecimal(stored.score) !== next.score) out.push("score");
  if (canonicalDecimal(stored.maxScore) !== next.maxScore) out.push("maxScore");
  if (stored.scale !== next.scale) out.push("scale");
  if (stored.level !== next.level) out.push("level");
  if (stored.comment !== next.comment) out.push("comment");
  return out;
}

/** The fields a new result holds (every one that is entered; the date always). */
export function enteredFields(v: CheckedPlacementResult): PlacementResultField[] {
  const out: PlacementResultField[] = ["assessedOn"];
  if (v.score !== null) out.push("score");
  if (v.maxScore !== null) out.push("maxScore");
  if (v.scale !== null) out.push("scale");
  if (v.level !== null) out.push("level");
  if (v.comment !== null) out.push("comment");
  return out;
}

type PgError = { code?: string; constraint_name?: string };
const pgError = (e: unknown): PgError => {
  const err = e as PgError & { cause?: PgError };
  return err.cause ?? err;
};

const entity = (studentId?: string) => ({ entity: { type: "student" as const, id: studentId }, ownRows: true });
const forbidden = (ctx: PermissionContext, branchId: string | null, studentId: string) =>
  new ForbiddenError({ ctx, action: "write", resource: "placement_results", branchId, reason: "own", entity: { type: "student", id: studentId } });

export type PlacementSaved = {
  assessmentId: string;
  placementTestId: string;
  /** True when this save created the result. */
  created: boolean;
  /** Fields that changed (every entered one when created); empty when a repeated save changed nothing. */
  fields: PlacementResultField[];
  studentId: string;
  branchId: string;
};

function zodFields(error: z.ZodError): Record<string, ErrorCode> {
  const out: Record<string, ErrorCode> = {};
  for (const issue of error.issues) {
    const key = String(issue.path[0] ?? "form");
    if (out[key]) continue;
    out[key] = /^[a-z_]+\.[a-z_]+$/.test(issue.message) ? (issue.message as ErrorCode) : "validation.invalid";
  }
  return out;
}

/**
 * Enters or changes the result of a placement test. Returns the ids and changed field names that
 * slice D's `recordPlacementResult` writes to the audit log. Errors: 400 `validation.invalid` (with
 * field errors), 403, 404 (a test the caller cannot see: another branch's, another teacher's),
 * 409 `placement_tests.cancelled`, `placement_tests.result_exists`, `conflict.stale`.
 */
export async function savePlacementResult(deps: PlacementDeps, ctx: PermissionContext, raw: unknown): Promise<Result<PlacementSaved>> {
  authorize(ctx, "write", "placement_results", null, entity());
  const parsed = placementResultSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: zodFields(parsed.error) });
  const input = parsed.data;
  const checked = checkPlacementResult(input);
  if (!checked.ok) return fail("validation.invalid", { fields: checked.fields });
  const value = checked.value;
  const { tx } = deps;
  const testId = input.placementTestId.toLowerCase();

  // The test as the caller sees it (row security: office roles of the branch, the booking's teacher).
  const [test] = await tx
    .select({ id: placementTest.id, studentId: placementTest.studentId, branchId: placementTest.branchId, status: roomBooking.status })
    .from(placementTest)
    .innerJoin(roomBooking, and(eq(roomBooking.tenantId, placementTest.tenantId), eq(roomBooking.id, placementTest.roomBookingId)))
    .where(and(eq(placementTest.tenantId, ctx.tenantId), eq(placementTest.id, testId)));
  if (!test) return fail("not_found");
  authorize(ctx, "write", "placement_results", test.branchId, entity(test.studentId));
  if (test.status === "cancelled") return fail("placement_tests.cancelled");

  const [stored] = await tx
    .select({
      id: assessment.id,
      version: assessment.version,
      assessedOn: assessment.assessedOn,
      score: assessment.score,
      maxScore: assessment.maxScore,
      scale: assessment.scale,
      level: assessment.level,
      comment: assessment.teacherComment,
    })
    .from(assessment)
    .where(and(eq(assessment.tenantId, ctx.tenantId), eq(assessment.placementTestId, testId)));

  if (!stored) {
    // The screen showed a result that is gone now.
    if (input.version !== undefined) return fail("conflict.stale");
    try {
      const [row] = await tx.transaction((sp) =>
        sp
          .insert(assessment)
          .values({
            tenantId: ctx.tenantId,
            branchId: test.branchId,
            studentId: test.studentId,
            enteredBy: ctx.userId, // stamped by the database (assessment_stamp)
            kind: "placement",
            placementTestId: testId,
            assessedOn: value.assessedOn,
            score: value.score,
            maxScore: value.maxScore,
            scale: value.scale,
            level: value.level,
            teacherComment: value.comment,
          })
          .returning({ id: assessment.id }),
      );
      return ok({ assessmentId: row.id, placementTestId: testId, created: true, fields: enteredFields(value), studentId: test.studentId, branchId: test.branchId });
    } catch (e) {
      const c = pgError(e);
      if (c.code === "23505" && c.constraint_name === "assessment_tenant_placement_test_key") return fail("placement_tests.result_exists");
      if (c.code === "23514" && c.constraint_name === "assessment_placement_test_cancelled") return fail("placement_tests.cancelled");
      if (c.code === "23514" && c.constraint_name === "assessment_score_check") return fail("validation.invalid", { fields: { score: "assessments.score_above_max" } });
      if (c.code === "42501") throw forbidden(ctx, test.branchId, test.studentId);
      throw e;
    }
  }

  // A result exists: a first entry (no version) must not overwrite it silently.
  if (input.version === undefined) return fail("placement_tests.result_exists");
  if (input.version !== stored.version) return fail("conflict.stale");
  const fields = changedFields(stored, value);
  if (fields.length === 0) {
    return ok({ assessmentId: stored.id, placementTestId: testId, created: false, fields, studentId: test.studentId, branchId: test.branchId });
  }
  try {
    const updated = await tx.transaction((sp) =>
      sp
        .update(assessment)
        .set({
          assessedOn: value.assessedOn,
          score: value.score,
          maxScore: value.maxScore,
          scale: value.scale,
          level: value.level,
          teacherComment: value.comment,
          version: sql`${assessment.version} + 1`,
        })
        .where(and(eq(assessment.tenantId, ctx.tenantId), eq(assessment.id, stored.id), eq(assessment.version, stored.version)))
        .returning({ id: assessment.id }),
    );
    if (updated.length !== 1) return await afterRefusedWrite(tx, ctx, stored.id, stored.version, test.branchId, test.studentId);
    return ok({ assessmentId: stored.id, placementTestId: testId, created: false, fields, studentId: test.studentId, branchId: test.branchId });
  } catch (e) {
    const c = pgError(e);
    if (c.code === "23514" && c.constraint_name === "assessment_score_check") return fail("validation.invalid", { fields: { score: "assessments.score_above_max" } });
    if (c.code === "42501") throw forbidden(ctx, test.branchId, test.studentId);
    throw e;
  }
}

/**
 * A write changed no row. The row is still readable here, so either someone saved it first
 * (stale) or this user may not change it (a result another person entered: 403).
 */
async function afterRefusedWrite(tx: Tx, ctx: PermissionContext, id: string, version: number, branchId: string, studentId: string): Promise<Result<never>> {
  const [now] = await tx
    .select({ version: assessment.version })
    .from(assessment)
    .where(and(eq(assessment.tenantId, ctx.tenantId), eq(assessment.id, id)));
  if (!now) return fail("not_found");
  if (now.version !== version) return fail("conflict.stale");
  throw forbidden(ctx, branchId, studentId);
}

export type PlacementRemoved = { assessmentId: string; placementTestId: string; studentId: string; branchId: string };

/** Removes a placement result (who may change it: see above). Errors: 404, 403, `conflict.stale`. */
export async function removePlacementResult(deps: PlacementDeps, ctx: PermissionContext, raw: unknown): Promise<Result<PlacementRemoved>> {
  authorize(ctx, "write", "placement_results", null, entity());
  const parsed = removePlacementResultSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: zodFields(parsed.error) });
  const { tx } = deps;
  const id = parsed.data.assessmentId.toLowerCase();
  const [row] = await tx
    .select({ id: assessment.id, version: assessment.version, studentId: assessment.studentId, branchId: assessment.branchId, placementTestId: assessment.placementTestId })
    .from(assessment)
    .where(and(eq(assessment.tenantId, ctx.tenantId), eq(assessment.id, id), eq(assessment.kind, "placement")));
  if (!row || row.placementTestId === null) return fail("not_found");
  authorize(ctx, "write", "placement_results", row.branchId, entity(row.studentId));
  if (row.version !== parsed.data.version) return fail("conflict.stale");
  const removed = await tx.transaction((sp) =>
    sp
      .delete(assessment)
      .where(and(eq(assessment.tenantId, ctx.tenantId), eq(assessment.id, id), eq(assessment.version, row.version)))
      .returning({ id: assessment.id }),
  );
  if (removed.length !== 1) return await afterRefusedWrite(tx, ctx, id, row.version, row.branchId, row.studentId);
  return ok({ assessmentId: id, placementTestId: row.placementTestId, studentId: row.studentId, branchId: row.branchId });
}

export type LatestPlacement = {
  assessmentId: string;
  /** `YYYY-MM-DD`. */
  assessedOn: string;
  level: string | null;
  score: string | null;
  maxScore: string | null;
  scale: string | null;
};

/**
 * The student's latest placement result (the documented cross-slice read for the enrol screen,
 * #165 AC2): newest day first, then newest entry, among the results that have a level (a newer
 * result without a level does not hide an older one that has it, since the level is what the enrol screen suggests). Row security returns it to the student-records
 * roles of the branch only. null when there is none.
 */
export async function getLatestPlacement(tx: Tx, ctx: PermissionContext, studentId: string): Promise<LatestPlacement | null> {
  const [r] = await tx
    .select({
      assessmentId: assessment.id,
      assessedOn: assessment.assessedOn,
      level: assessment.level,
      score: assessment.score,
      maxScore: assessment.maxScore,
      scale: assessment.scale,
    })
    .from(assessment)
    .where(and(eq(assessment.tenantId, ctx.tenantId), eq(assessment.studentId, studentId), eq(assessment.kind, "placement"), isNotNull(assessment.level)))
    .orderBy(desc(assessment.assessedOn), desc(assessment.createdAt), desc(assessment.id))
    .limit(1);
  return r ? { ...r, score: canonicalDecimal(r.score), maxScore: canonicalDecimal(r.maxScore) } : null;
}
