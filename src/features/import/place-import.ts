// Room and teacher imports (issue #177, ADR 0022): the check and commit steps for jobs of kind "rooms" and
// "teachers". Same wizard, job tracking and all-or-nothing commit as the other kinds; rules for the rows are in
// place-check.ts. Undo is in undo.ts.
//
// Commit order (one transaction): lock the job and the tenant's imports, check again against the stored file
// and the records as they are now (the teachers a row may mean included), set the job committed (the database
// stamps who and when, and lets only this transaction label records with the job), then the records, row
// outcomes, summary, audit. Existing rooms are never changed; a linked teacher only gains the branch and
// empty contact values (app_import_link_teacher).
import type { PermissionContext } from "@/lib/permissions/map";
import type { CheckedRow, CheckSummary, Problem } from "./check";
import { checkRoomRows, checkTeacherRows, levelsOf, summarizePlaces } from "./place-check";
import type { SheetRow } from "./parse";
import type { CommitCounts, ImportJob, JobSummary, NewImportedRoom, NewImportedTeacher, RowOutcome } from "./repository";
import { allRows, chunks, readJobFile, rowView, toStoredRow, type CheckFailure, type ImportDeps } from "./service";

type PlaceRow = CheckedRow & { lookups?: never };

async function checkAgainstRecords(deps: ImportDeps, ctx: PermissionContext, job: ImportJob, rows: readonly SheetRow[]): Promise<{ rows: PlaceRow[]; lookups: number; withCandidates: number }> {
  if (job.kind === "rooms") {
    const existingNames = new Set(await deps.repo.branchRoomNames(ctx.tenantId, job.branchId));
    return { rows: checkRoomRows(rows, job.mapping!, { existingNames }), lookups: 0, withCandidates: 0 };
  }
  // Teachers: values first, to know which phones and emails to look up across the center.
  const first = checkTeacherRows(rows, job.mapping!, { matches: [], directory: new Map() });
  const phones = [...new Set(first.flatMap((r) => (r.data.teacherPhone ? [r.data.teacherPhone] : [])))];
  const emails = [...new Set(first.flatMap((r) => (r.data.teacherEmail ? [r.data.teacherEmail] : [])))];
  const matches = [];
  for (let i = 0; i < Math.max(Math.ceil(phones.length / 1000), Math.ceil(emails.length / 1000)); i++) {
    matches.push(...(await deps.repo.matchTeachers(job.branchId, phones.slice(i * 1000, (i + 1) * 1000), emails.slice(i * 1000, (i + 1) * 1000))));
  }
  const directory = new Map((await deps.repo.teacherDirectory(ctx.tenantId, job.branchId)).map((t) => [t.teacherId, t]));
  const checked = checkTeacherRows(rows, job.mapping!, { matches, directory });
  return { rows: checked, lookups: phones.length + emails.length, withCandidates: checked.filter((r) => (r.data.teacherCandidates?.length ?? 0) > 0).length };
}

/** Step 3 for a rooms or teachers job: stores one import_row per data row and the summary. */
export async function runPlaceCheck(
  deps: ImportDeps,
  ctx: PermissionContext,
  job: ImportJob,
  rows: readonly SheetRow[],
): Promise<{ ok: true; summary: CheckSummary; notSaved: [] } | CheckFailure> {
  const checked = await checkAgainstRecords(deps, ctx, job, rows);
  await deps.repo.replaceRows(job, checked.rows.map(toStoredRow));
  const summary = summarizePlaces(checked.rows);
  if (!(await deps.repo.setJobChecked(ctx.tenantId, job.id, summary))) return { ok: false, status: 409, reason: "notEditable" };
  await deps.audit({
    action: "import.checked",
    jobId: job.id,
    branchId: job.branchId,
    metadata: {
      ready: summary.ready,
      warning: summary.warning,
      error: summary.error,
      duplicate: summary.duplicate,
      // Rows whose teacher exists at some branch already (teachers read center-wide; contacts only matched, never returned).
      crossBranchMatches: checked.withCandidates,
      lookups: checked.lookups,
    },
  });
  return { ok: true, summary, notSaved: [] };
}

/** What a row's problems and matches mean for the commit, without ids that depend on who is looking. */
function signature(r: { problems: readonly Problem[]; data: CheckedRow["data"]; teacherId?: string | null; action?: string | null }): string {
  const problems = r.problems
    .map((p) => [p.code, p.level, p.field ?? "", p.otherRow ?? "", p.value ?? ""].join(":"))
    .sort()
    .join("|");
  const candidates = (r.data.teacherCandidates ?? []).map((c) => `${c.teacherId}:${c.isActive}:${c.matchedOn.join("+")}`).join(",");
  return `${problems}#${candidates}`;
}

export type PlaceCommitResult =
  | { ok: true; counts: CommitCounts }
  | CheckFailure
  | { ok: false; status: 409; reason: "checkChanged" }
  | { ok: false; status: 422; reason: "blocking" | "nothingToImport" };

/**
 * Step 4 for a rooms or teachers job, called by commitImport() once the job is locked. Throws what `conflict()`
 * builds when a record changed under the commit.
 */
export async function commitPlaceImport(
  deps: ImportDeps,
  ctx: PermissionContext,
  job: ImportJob & { summary: JobSummary },
  conflict: () => Error,
): Promise<PlaceCommitResult> {
  const stored = await allRows(deps, ctx, job.id);
  if (stored.some((r) => r.action === null)) return { ok: false, status: 422, reason: "blocking" };
  const toImport = stored.filter((r) => r.action === "create" || r.action === "link");
  if (toImport.length === 0) return { ok: false, status: 422, reason: "nothingToImport" };
  for (const r of toImport) {
    if (!rowView(r, ctx.branchIds, job.kind).actions.includes(r.action!)) return { ok: false, status: 409, reason: "checkChanged" };
  }

  await deps.repo.lockTenantImports(ctx.tenantId);
  const file = await readJobFile(deps, job);
  if (!file.ok) return { ok: false, status: 409, reason: file.reason };
  const fresh = await checkAgainstRecords(deps, ctx, job, file.rows);
  const freshByRow = new Map(fresh.rows.map((r) => [r.rowNumber, r]));
  if (freshByRow.size !== stored.length) return { ok: false, status: 409, reason: "checkChanged" };
  for (const r of stored) {
    const now = freshByRow.get(r.rowNumber);
    if (!now || signature(now) !== signature(r)) return { ok: false, status: 409, reason: "checkChanged" };
    // A linked teacher must still be one of the candidates, and active.
    if (r.action === "link") {
      const c = now.data.teacherCandidates?.find((x) => x.teacherId === r.teacherId);
      if (!c || !c.isActive) return { ok: false, status: 409, reason: "checkChanged" };
    }
  }

  // From here on everything is written; any failure rolls the whole transaction back.
  if (!(await deps.repo.setJobCommitted(ctx.tenantId, job.id))) return { ok: false, status: 409, reason: "notEditable" };

  const outcomes: RowOutcome[] = [];
  const counts: CommitCounts = { created: 0, filled: 0, skipped: stored.length - toImport.length, familiesCreated: 0, familiesReused: 0 };

  if (job.kind === "rooms") {
    const rooms: NewImportedRoom[] = toImport.map((r) => ({
      rowNumber: r.rowNumber,
      name: r.data.roomName!,
      capacity: Number(r.data.roomCapacity),
      equipmentNote: r.data.equipmentNote ?? null,
    }));
    const created = await deps.repo.insertRooms(ctx, job, rooms);
    toImport.forEach((r, i) => outcomes.push({ rowNumber: r.rowNumber, status: "imported", studentId: null, guardianId: null, roomId: created[i].id, undoData: { createdRoom: true } }));
    counts.created = created.length;
    counts.roomsCreated = created.length;
  } else {
    const creates = toImport.filter((r) => r.action === "create");
    const teachers: NewImportedTeacher[] = creates.map((r) => ({
      rowNumber: r.rowNumber,
      fullName: r.data.teacherFullName!,
      displayName: r.data.teacherDisplayName ?? null,
      levels: levelsOf(r.data),
      employmentType: r.data.employmentType === "full_time" || r.data.employmentType === "part_time" ? r.data.employmentType : null,
      phone: r.data.teacherPhone ?? null,
      email: r.data.teacherEmail ?? null,
    }));
    const created = await deps.repo.insertTeachers(ctx, job, teachers);
    creates.forEach((r, i) => outcomes.push({ rowNumber: r.rowNumber, status: "imported", studentId: null, guardianId: null, teacherId: created[i].id, undoData: { createdTeacher: true } }));
    // Linked teachers: locks in teacher id order (the database function writes the row's result and undo data itself).
    const links = toImport.filter((r) => r.action === "link").sort((a, b) => (a.teacherId! < b.teacherId! ? -1 : a.teacherId! > b.teacherId! ? 1 : 0));
    for (const r of links) {
      const res = await deps.repo.linkTeacher(job.id, r.rowNumber, { phone: r.data.teacherPhone ?? null, email: r.data.teacherEmail ?? null });
      if (res.teacherId !== r.teacherId) throw conflict();
      await deps.audit({
        action: "import.teacher_linked",
        jobId: job.id,
        teacherId: res.teacherId,
        branchId: job.branchId,
        metadata: { importJobId: job.id, branchAdded: res.branchAdded, loginBranchAdded: res.loginBranchAdded, fields: res.filled },
      });
    }
    counts.created = created.length;
    counts.profilesCreated = created.length;
    counts.matchedCount = links.length;
  }
  for (const r of stored) {
    if (r.action === "skip") outcomes.push({ rowNumber: r.rowNumber, status: "skipped", studentId: null, guardianId: null, undoData: null });
  }
  await deps.repo.writeRowOutcomes(ctx.tenantId, job.id, outcomes);
  await deps.repo.setCommitSummary(ctx.tenantId, job.id, { ...job.summary, committed: counts });
  await deps.audit({
    action: "import.committed",
    jobId: job.id,
    branchId: job.branchId,
    metadata: {
      created: counts.created,
      filled: 0,
      skipped: counts.skipped,
      familiesCreated: 0,
      familiesReused: 0,
      lookups: fresh.lookups,
      kind: job.kind,
      ...(counts.profilesCreated !== undefined ? { profilesCreated: counts.profilesCreated, matchedCount: counts.matchedCount } : {}),
      ...(counts.roomsCreated !== undefined ? { roomsCreated: counts.roomsCreated } : {}),
    },
  });
  return { ok: true, counts };
}

export { chunks };
