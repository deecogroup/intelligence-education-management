import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import { branch, withTenant, type Tx } from "@/db";
import { auditRequestFromHeaders, writeAudit } from "@/lib/audit";
import type { StaffContext, StaffSession } from "@/lib/auth";
import { env } from "@/lib/env";
import { allowedBranchIdsFor, can } from "@/lib/permissions";
import { listCourses } from "@/features/courses/service";
import { fileStorage } from "@/lib/storage";
import type { ImportKind } from "@/db/schema";
import { formatDateTime } from "@/lib/format/date";
import { studentFieldsEnabled } from "@/features/student-fields/flag";
import { DbImportRepository } from "./repository";
import { importLinkKinds } from "./link";
import { importHistory } from "./undo";
import type { ImportDeps } from "./service";

// Wiring for the import routes and page. The wizard is an unfinished feature behind
// FEATURE_IMPORT_WIZARD; who is asking comes from staff sign-in (#5) and role × branch from
// the permission map (#6, src/lib/permissions/map.ts, resource "import").

export function importWizardEnabled(): boolean {
  return env().FEATURE_IMPORT_WIZARD === "on";
}

/**
 * Kinds the user may import in at least one branch, for the menu entry and the buttons on the lists (#646);
 * empty while FEATURE_IMPORT_WIZARD is off. Reads payments.record_roles only for a role with tuition write.
 */
export async function importLinkKindsFor(session: StaffSession): Promise<ImportKind[]> {
  if (!importWizardEnabled()) return [];
  const paymentRoleOk = can(session, "write", "tuition")
    ? await withTenant(session.ctx, async (tx) => (await new DbImportRepository(tx).paymentRecordRoles()).includes(session.ctx.role))
    : false;
  return importLinkKinds(session, paymentRoleOk);
}

/** Active branches the user may import into, for the branch picker (names only). */
export async function importBranches(session: StaffSession): Promise<{ id: string; name: string }[]> {
  const allowed = allowedBranchIdsFor(session, "write", "import");
  if (allowed.length === 0) return [];
  return withTenant(session.ctx, (tx) =>
    tx
      .select({ id: branch.id, name: branch.name })
      .from(branch)
      .where(and(inArray(branch.id, allowed), eq(branch.status, "active")))
      .orderBy(asc(branch.name)),
  );
}

/**
 * Active branches where the user may import teachers, rooms or classes (#177, ADR 0022 section 9): the `teachers`
 * (owner, branch manager, HR), `rooms` (owner, branch manager) and `classes` (owner, branch manager, sales) rights.
 * Names only; empty for a role without the right.
 */
export async function scheduleImportBranches(
  session: StaffSession,
  resource: "teachers" | "rooms" | "classes",
): Promise<{ id: string; name: string }[]> {
  const allowed = allowedBranchIdsFor(session, "write", resource);
  if (allowed.length === 0) return [];
  return withTenant(session.ctx, (tx) =>
    tx
      .select({ id: branch.id, name: branch.name })
      .from(branch)
      .where(and(inArray(branch.id, allowed), eq(branch.status, "active")))
      .orderBy(asc(branch.name)),
  );
}

/**
 * Active branches where the user may import payment history (#87): tuition write there and a role in
 * payments.record_roles (the accountant is in both; HR and teachers in neither). Names only.
 */
export async function paymentImportBranches(session: StaffSession): Promise<{ id: string; name: string }[]> {
  const allowed = allowedBranchIdsFor(session, "write", "tuition");
  if (allowed.length === 0) return [];
  return withTenant(session.ctx, async (tx) => {
    if (!(await new DbImportRepository(tx).paymentRecordRoles()).includes(session.ctx.role)) return [];
    return tx
      .select({ id: branch.id, name: branch.name })
      .from(branch)
      .where(and(inArray(branch.id, allowed), eq(branch.status, "active")))
      .orderBy(asc(branch.name));
  });
}

/**
 * Courses whose syllabus the user may replace by import (#91): the ones they may edit (owner,
 * or a branch manager for a course of their branches only, 0024). Empty for other roles.
 */
export async function syllabusImportCourses(session: StaffSession): Promise<{ id: string; name: string }[]> {
  if (!can(session, "write", "courses")) return [];
  const courses = await withTenant(session.ctx, (tx) => listCourses(tx, session.ctx));
  return courses.filter((c) => c.canEdit && c.status === "active").map((c) => ({ id: c.id, name: c.name }));
}

/** Names of every branch of the center (problems name the branch of an existing student). */
export async function branchNames(ctx: StaffContext): Promise<Record<string, string>> {
  const rows = await withTenant(ctx, (tx) =>
    tx.select({ id: branch.id, name: branch.name }).from(branch).where(eq(branch.tenantId, ctx.tenantId)),
  );
  return Object.fromEntries(rows.map((b) => [b.id, b.name]));
}

/** One line of the import history, ready for the page (times in the center's time zone). */
export type HistoryRow = {
  id: string;
  branchId: string;
  kind: ImportKind;
  fileName: string;
  status: "committed" | "undone";
  committedAt: string | null;
  undoneAt: string | null;
  created: number;
};

/** Recent imports of the user's branches (#31), newest first. */
export async function importHistoryRows(session: StaffSession, headers: Pick<Headers, "get">): Promise<HistoryRow[]> {
  return withTenant(session.ctx, async (tx) => {
    const deps = importDeps(tx, headers);
    const [items, timeZone] = await Promise.all([importHistory(deps, session.ctx), deps.repo.tenantTimeZone(session.ctx.tenantId)]);
    return items.map((j) => ({
      id: j.id,
      branchId: j.branchId,
      kind: j.kind,
      fileName: j.fileName,
      status: j.status === "undone" ? "undone" : "committed",
      committedAt: j.committedAt ? formatDateTime(j.committedAt, timeZone) : null,
      undoneAt: j.undoneAt ? formatDateTime(j.undoneAt, timeZone) : null,
      created: j.committed?.created ?? 0,
    }));
  });
}

/** Service dependencies for one request, bound to its transaction (audit entries included). */
export function importDeps(tx: Tx, headers: Pick<Headers, "get">): ImportDeps {
  const request = auditRequestFromHeaders(headers);
  return {
    studentFields: studentFieldsEnabled(),
    storage: fileStorage(),
    repo: new DbImportRepository(tx, request),
    newId: randomUUID,
    now: () => new Date(),
    audit: (e) =>
      writeAudit(tx, {
        action: e.action,
        entityType: e.action === "import.student_filled" || e.action === "import.student_enrolled" ? "student" : e.action === "import.teacher_linked" ? "teacher" : "import_job",
        // import.undone: entity is the job (jobId), like the other job-level entries.
        entityId: e.action === "import.student_filled" || e.action === "import.student_enrolled" ? e.studentId : e.action === "import.teacher_linked" ? e.teacherId : e.jobId,
        branchId: e.branchId,
        metadata: e.metadata,
        request,
      }),
  };
}
