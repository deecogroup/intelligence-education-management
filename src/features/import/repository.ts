import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";
import { guardian, importJob, importMapping, importRow, student, studentGuardian, tenant, type Tx } from "@/db";
import type { ImportFillableField } from "@/lib/audit/actions";
import type { CheckSummary, ExistingMatch, Problem, RowAction, RowData, StudentStatusValue } from "./check";
import type { ColumnMapping } from "./mapping";

// Persistence for import jobs and saved column mappings (tables import_job and
// import_mapping, schema v2 #25). The database repository is built per request from a
// transaction opened by withTenant(), so row-level security limits it to the caller's tenant,
// branches and role; the tenantId arguments are an extra filter. The memory repository backs
// unit tests only.

export type ImportJob = {
  id: string;
  tenantId: string;
  branchId: string;
  createdBy: string;
  /** "mapping" until the check (#27) runs; later statuses come with the check and commit stories. */
  status: "mapping" | "validated" | "committed" | "undone" | "failed" | "cancelled";
  fileKey: string;
  fileName: string;
  headers: string[];
  totalRows: number;
  /** Mapping chosen for this job, once saved. */
  mapping: ColumnMapping | null;
  /** Counts of the last check (#27); after the commit (#28) also what it did. */
  summary: JobSummary | null;
  createdAt: Date;
};

/** What a commit did (#28), kept on the job with the check's counts. */
export type CommitCounts = {
  created: number;
  filled: number;
  skipped: number;
  familiesCreated: number;
  familiesReused: number;
};

export type JobSummary = CheckSummary & { committed?: CommitCounts };

/** A student to create from an import row (#28). */
export type NewImportedStudent = {
  rowNumber: number;
  studentCode: string;
  fullName: string;
  status: StudentStatusValue;
  /** "other" for a student who left (no leaving reason column yet). */
  leavingReason: "other" | null;
  dateOfBirth: string | null;
  school: string | null;
  grade: string | null;
  level: string | null;
  learningGoal: string | null;
  phone: string | null;
};

export type FillValues = Partial<Record<ImportFillableField, string>>;

/** One row's outcome, written to import_row after the commit (the undo trail, #31). */
export type RowOutcome = {
  rowNumber: number;
  status: "imported" | "skipped";
  studentId: string | null;
  guardianId: string | null;
  undoData: Record<string, unknown> | null;
};

/** A committed row for the result screen. */
export type CommittedRow = {
  rowNumber: number;
  outcome: "created" | "filled" | "skipped";
  studentId: string | null;
  studentFullName: string | null;
  studentCode: string | null;
};

export type NewImportJob = Omit<ImportJob, "status" | "mapping" | "summary">;

export type SavedMapping = {
  tenantId: string;
  branchId: string;
  headerSignature: string;
  headers: string[];
  mapping: ColumnMapping;
  updatedBy: string;
  updatedAt: Date;
};

/** One checked row as stored in import_row. */
export type StoredRow = {
  rowNumber: number;
  data: RowData;
  /** "valid" covers ready and warning rows; the problems tell them apart. */
  status: "valid" | "error";
  problems: Problem[];
  action: RowAction | null;
  /** Existing student a "fill" would update (a likely duplicate in the user's branches). */
  fillStudentId: string | null;
};

export interface ImportRepository {
  createJob(job: NewImportJob): Promise<void>;
  getJob(tenantId: string, id: string): Promise<ImportJob | null>;
  /** Stores the mapping on the job; false when the job is not in the "mapping" or "validated" step. */
  setJobMapping(tenantId: string, id: string, mapping: ColumnMapping): Promise<boolean>;
  findMapping(tenantId: string, branchId: string, headerSignature: string): Promise<SavedMapping | null>;
  saveMapping(mapping: SavedMapping): Promise<void>;

  // Check (#27)
  /** The tenant's time zone (for "today"). */
  tenantTimeZone(tenantId: string): Promise<string>;
  /** Existing students linked to guardians with these phones, any branch (at most 1000 phones). */
  matchStudents(phones: string[]): Promise<ExistingMatch[]>;
  /** Which of these student codes are used in the tenant (at most 1000 codes). */
  codesTaken(codes: string[]): Promise<string[]>;
  /** Replaces the job's rows with a new check result. */
  replaceRows(job: Pick<ImportJob, "id" | "tenantId" | "branchId">, rows: StoredRow[]): Promise<void>;
  listRows(tenantId: string, jobId: string, opts: { afterRow: number; limit: number; problemsOnly: boolean }): Promise<StoredRow[]>;
  getRow(tenantId: string, jobId: string, rowNumber: number): Promise<StoredRow | null>;
  setRowAction(tenantId: string, jobId: string, rowNumber: number, action: RowAction): Promise<void>;
  /** Marks the job checked with its summary; false when it is no longer in the mapping/check step. */
  setJobChecked(tenantId: string, jobId: string, summary: CheckSummary): Promise<boolean>;

  // Commit (#28): all in the request's one transaction, in this order.
  /** Locks the job for the commit (a second commit waits) and reads it again. */
  lockJob(tenantId: string, jobId: string): Promise<ImportJob | null>;
  /** Serialises import commits of one tenant (held until the transaction ends). */
  lockTenantImports(tenantId: string): Promise<void>;
  /** validated -> committed; the database stamps who and when. False when not validated. */
  setJobCommitted(tenantId: string, jobId: string): Promise<boolean>;
  /** Fresh student codes, unique in the tenant (at most 10,000). */
  nextStudentCodes(count: number): Promise<string[]>;
  insertGuardians(tenantId: string, guardians: { fullName: string; phone: string; email: string | null }[]): Promise<{ id: string; phone: string }[]>;
  insertStudents(job: Pick<ImportJob, "id" | "tenantId" | "branchId">, students: NewImportedStudent[]): Promise<{ id: string; studentCode: string }[]>;
  linkGuardians(tenantId: string, links: { studentId: string; guardianId: string }[]): Promise<void>;
  /**
   * Fills the existing student's empty fields with these values (never overwrites). Returns the
   * fields filled, or null when the student is not visible to the caller.
   */
  fillStudent(tenantId: string, studentId: string, values: FillValues): Promise<ImportFillableField[] | null>;
  writeRowOutcomes(tenantId: string, jobId: string, outcomes: RowOutcome[]): Promise<void>;
  /** Stores the summary with the commit counts (the job stays committed). */
  setCommitSummary(tenantId: string, jobId: string, summary: JobSummary): Promise<void>;
  /** In its own transaction after a failed commit: validated -> failed. */
  setJobFailed(tenantId: string, jobId: string): Promise<void>;
  listCommittedRows(tenantId: string, jobId: string, opts: { afterRow: number; limit: number }): Promise<CommittedRow[]>;
}

const EDITABLE: readonly ImportJob["status"][] = ["mapping", "validated"];

export class MemoryImportRepository implements ImportRepository {
  private jobs = new Map<string, ImportJob>();
  private mappings = new Map<string, SavedMapping>();

  async createJob(job: NewImportJob) {
    this.jobs.set(job.id, { ...job, status: "mapping", mapping: null, summary: null });
  }

  async getJob(tenantId: string, id: string) {
    const job = this.jobs.get(id);
    return job && job.tenantId === tenantId ? { ...job } : null;
  }

  async setJobMapping(tenantId: string, id: string, mapping: ColumnMapping) {
    const job = this.jobs.get(id);
    if (!job || job.tenantId !== tenantId || !EDITABLE.includes(job.status)) return false;
    // A new mapping invalidates an earlier check.
    this.jobs.set(id, { ...job, mapping: [...mapping], status: "mapping", summary: null });
    this.rows.delete(id);
    return true;
  }

  async findMapping(tenantId: string, branchId: string, headerSignature: string) {
    return this.mappings.get(`${tenantId}\n${branchId}\n${headerSignature}`) ?? null;
  }

  async saveMapping(m: SavedMapping) {
    this.mappings.set(`${m.tenantId}\n${m.branchId}\n${m.headerSignature}`, m);
  }

  // Test double for the check: existing students and codes are set by the test.
  existing: ExistingMatch[] = [];
  taken = new Set<string>();
  private rows = new Map<string, StoredRow[]>();
  summaries = new Map<string, CheckSummary>();

  async tenantTimeZone() {
    return "Asia/Ho_Chi_Minh";
  }
  async matchStudents(phones: string[]) {
    if (phones.length > 1000) throw new Error("too many phones");
    return this.existing.filter((m) => phones.includes(m.guardianPhone));
  }
  async codesTaken(codes: string[]) {
    if (codes.length > 1000) throw new Error("too many codes");
    return codes.filter((c) => this.taken.has(c));
  }
  async replaceRows(job: Pick<ImportJob, "id">, rows: StoredRow[]) {
    this.rows.set(job.id, rows.map((r) => ({ ...r })));
  }
  async listRows(tenantId: string, jobId: string, opts: { afterRow: number; limit: number; problemsOnly: boolean }) {
    if (!(await this.getJob(tenantId, jobId))) return [];
    return (this.rows.get(jobId) ?? [])
      .filter((r) => r.rowNumber > opts.afterRow && (!opts.problemsOnly || r.problems.some((p) => p.level !== "info")))
      .slice(0, opts.limit);
  }
  async getRow(tenantId: string, jobId: string, rowNumber: number) {
    if (!(await this.getJob(tenantId, jobId))) return null;
    return this.rows.get(jobId)?.find((r) => r.rowNumber === rowNumber) ?? null;
  }
  async setRowAction(_t: string, jobId: string, rowNumber: number, action: RowAction) {
    const r = this.rows.get(jobId)?.find((x) => x.rowNumber === rowNumber);
    if (r) r.action = action;
  }
  async setJobChecked(tenantId: string, jobId: string, summary: CheckSummary) {
    const job = this.jobs.get(jobId);
    if (!job || job.tenantId !== tenantId || !EDITABLE.includes(job.status)) return false;
    this.jobs.set(jobId, { ...job, status: "validated", summary });
    this.summaries.set(jobId, summary);
    return true;
  }

  // Commit test double: created records are kept here for the test to read.
  students = new Map<string, NewImportedStudent & { id: string; branchId: string; importJobId: string | null }>();
  guardians = new Map<string, { id: string; fullName: string; phone: string; email: string | null }>();
  links: { studentId: string; guardianId: string }[] = [];
  outcomes = new Map<string, RowOutcome[]>();
  /** Students the caller may fill (stand-in for row-level security). */
  visibleStudents = new Set<string>();
  private codeCounter = 0;
  /** Makes the next insert fail, to test all-or-nothing handling. */
  failInsert = false;

  async lockJob(tenantId: string, jobId: string) {
    return this.getJob(tenantId, jobId);
  }
  async lockTenantImports() {}
  async setJobCommitted(tenantId: string, jobId: string) {
    const job = this.jobs.get(jobId);
    if (!job || job.tenantId !== tenantId || job.status !== "validated") return false;
    this.jobs.set(jobId, { ...job, status: "committed" });
    return true;
  }
  async nextStudentCodes(count: number) {
    const out: string[] = [];
    while (out.length < count) {
      const code = `HV${String(++this.codeCounter).padStart(6, "0")}`;
      if (!this.taken.has(code)) out.push(code);
    }
    return out;
  }
  async insertGuardians(_t: string, gs: { fullName: string; phone: string; email: string | null }[]) {
    return gs.map((g) => {
      const id = crypto.randomUUID();
      this.guardians.set(id, { id, ...g });
      return { id, phone: g.phone };
    });
  }
  async insertStudents(job: Pick<ImportJob, "id" | "tenantId" | "branchId">, ss: NewImportedStudent[]) {
    if (this.failInsert) throw new Error("insert failed");
    return ss.map((st) => {
      const id = crypto.randomUUID();
      this.students.set(id, { ...st, id, branchId: job.branchId, importJobId: job.id });
      this.taken.add(st.studentCode);
      return { id, studentCode: st.studentCode };
    });
  }
  async linkGuardians(_t: string, links: { studentId: string; guardianId: string }[]) {
    this.links.push(...links);
  }
  async fillStudent(_t: string, studentId: string, values: FillValues) {
    const st = this.students.get(studentId);
    if (!st || !this.visibleStudents.has(studentId)) return null;
    const filled = (Object.keys(values) as ImportFillableField[]).filter((f) => st[f] == null && values[f]);
    for (const f of filled) st[f] = values[f]!;
    return filled;
  }
  async writeRowOutcomes(_t: string, jobId: string, outcomes: RowOutcome[]) {
    this.outcomes.set(jobId, [...(this.outcomes.get(jobId) ?? []), ...outcomes]);
  }
  async setCommitSummary(_t: string, jobId: string, summary: JobSummary) {
    const job = this.jobs.get(jobId);
    if (job) this.jobs.set(jobId, { ...job, summary });
  }
  async setJobFailed(_t: string, jobId: string) {
    const job = this.jobs.get(jobId);
    if (job && job.status === "validated") this.jobs.set(jobId, { ...job, status: "failed" });
  }
  async listCommittedRows(_t: string, jobId: string, opts: { afterRow: number; limit: number }) {
    return (this.outcomes.get(jobId) ?? [])
      .filter((o) => o.rowNumber > opts.afterRow)
      .sort((a, b) => a.rowNumber - b.rowNumber)
      .slice(0, opts.limit)
      .map((o): CommittedRow => {
        const st = o.studentId ? this.students.get(o.studentId) : undefined;
        return {
          rowNumber: o.rowNumber,
          outcome: o.status === "skipped" ? "skipped" : o.undoData && "filled" in o.undoData ? "filled" : "created",
          studentId: o.studentId,
          studentFullName: st?.fullName ?? null,
          studentCode: st?.studentCode ?? null,
        };
      });
  }
}

export class DbImportRepository implements ImportRepository {
  constructor(private readonly tx: Tx) {}

  async createJob(job: NewImportJob) {
    await this.tx.insert(importJob).values({
      id: job.id,
      tenantId: job.tenantId,
      branchId: job.branchId,
      createdBy: job.createdBy,
      status: "mapping",
      fileKey: job.fileKey,
      fileName: job.fileName,
      headers: job.headers,
      totalRows: job.totalRows,
      createdAt: job.createdAt,
    });
  }

  async getJob(tenantId: string, id: string): Promise<ImportJob | null> {
    const [row] = await this.tx
      .select()
      .from(importJob)
      .where(and(eq(importJob.tenantId, tenantId), eq(importJob.id, id)));
    if (!row) return null;
    return {
      id: row.id,
      tenantId: row.tenantId,
      branchId: row.branchId,
      createdBy: row.createdBy,
      status: row.status,
      fileKey: row.fileKey,
      fileName: row.fileName,
      headers: row.headers,
      totalRows: row.totalRows,
      mapping: (row.mapping as ColumnMapping | null) ?? null,
      summary: (row.summary as JobSummary | null) ?? null,
      createdAt: row.createdAt,
    };
  }

  async setJobMapping(tenantId: string, id: string, mapping: ColumnMapping) {
    // Row-level security and the status guard decide; only jobs still being prepared change.
    const updated = await this.tx
      .update(importJob)
      .set({ mapping, status: "mapping", summary: null })
      .where(and(eq(importJob.tenantId, tenantId), eq(importJob.id, id), inEditable()))
      .returning({ id: importJob.id });
    if (updated.length !== 1) return false;
    // An earlier check's rows no longer apply.
    await this.tx.delete(importRow).where(and(eq(importRow.tenantId, tenantId), eq(importRow.importJobId, id)));
    return true;
  }

  async findMapping(tenantId: string, branchId: string, headerSignature: string): Promise<SavedMapping | null> {
    const [row] = await this.tx
      .select()
      .from(importMapping)
      .where(
        and(
          eq(importMapping.tenantId, tenantId),
          eq(importMapping.branchId, branchId),
          eq(importMapping.headerSignature, headerSignature),
        ),
      );
    if (!row) return null;
    return {
      tenantId: row.tenantId,
      branchId: row.branchId,
      headerSignature: row.headerSignature,
      headers: row.headers,
      mapping: row.mapping as ColumnMapping,
      updatedBy: row.updatedBy,
      updatedAt: row.updatedAt,
    };
  }

  async saveMapping(m: SavedMapping) {
    await this.tx
      .insert(importMapping)
      .values({
        tenantId: m.tenantId,
        branchId: m.branchId,
        headerSignature: m.headerSignature,
        headers: m.headers,
        mapping: m.mapping,
        updatedBy: m.updatedBy,
      })
      .onConflictDoUpdate({
        target: [importMapping.tenantId, importMapping.branchId, importMapping.headerSignature],
        set: { headers: m.headers, mapping: m.mapping, updatedBy: m.updatedBy },
      });
  }

  async tenantTimeZone(tenantId: string) {
    const [row] = await this.tx.select({ tz: tenant.timeZone }).from(tenant).where(eq(tenant.id, tenantId));
    return row?.tz ?? "Asia/Ho_Chi_Minh";
  }

  async matchStudents(phones: string[]): Promise<ExistingMatch[]> {
    if (phones.length === 0) return [];
    // Its own statement: the function widens the branch list for its one query (0007 migration).
    const rows = (await this.tx.execute(
      sql`select * from app_import_match_students(${textArray(phones)})`,
    )) as unknown as {
      guardian_id: string;
      guardian_phone: string;
      student_id: string | null;
      student_branch_id: string | null;
      student_full_name: string | null;
      student_code: string | null;
    }[];
    return rows.map((r) => ({
      guardianId: r.guardian_id,
      guardianPhone: r.guardian_phone,
      studentId: r.student_id,
      studentBranchId: r.student_branch_id,
      studentFullName: r.student_full_name,
      studentCode: r.student_code,
    }));
  }

  async codesTaken(codes: string[]): Promise<string[]> {
    if (codes.length === 0) return [];
    const rows = (await this.tx.execute(
      sql`select t as code from app_student_codes_taken(${textArray(codes)}) t`,
    )) as unknown as { code: string }[];
    return rows.map((r) => r.code);
  }

  async replaceRows(job: Pick<ImportJob, "id" | "tenantId" | "branchId">, rows: StoredRow[]) {
    // Two checks of one job at once would clash on the row key: the second waits here.
    await this.tx.execute(sql`select 1 from import_job where tenant_id = ${job.tenantId} and id = ${job.id} for update`);
    await this.tx.delete(importRow).where(and(eq(importRow.tenantId, job.tenantId), eq(importRow.importJobId, job.id)));
    for (let i = 0; i < rows.length; i += 500) {
      await this.tx.insert(importRow).values(
        rows.slice(i, i + 500).map((r) => ({
          tenantId: job.tenantId,
          branchId: job.branchId,
          importJobId: job.id,
          rowNumber: r.rowNumber,
          data: r.data,
          status: r.status,
          action: r.action,
          errors: r.problems,
          studentId: r.fillStudentId,
        })),
      );
    }
  }

  async listRows(tenantId: string, jobId: string, opts: { afterRow: number; limit: number; problemsOnly: boolean }) {
    const rows = await this.tx
      .select()
      .from(importRow)
      .where(
        and(
          eq(importRow.tenantId, tenantId),
          eq(importRow.importJobId, jobId),
          gt(importRow.rowNumber, opts.afterRow),
          opts.problemsOnly
            ? sql`exists (select 1 from jsonb_array_elements(${importRow.errors}) p where p->>'level' <> 'info')`
            : undefined,
        ),
      )
      .orderBy(asc(importRow.rowNumber))
      .limit(opts.limit);
    return rows.map(toStored);
  }

  async getRow(tenantId: string, jobId: string, rowNumber: number) {
    const [row] = await this.tx
      .select()
      .from(importRow)
      .where(and(eq(importRow.tenantId, tenantId), eq(importRow.importJobId, jobId), eq(importRow.rowNumber, rowNumber)));
    return row ? toStored(row) : null;
  }

  async setRowAction(tenantId: string, jobId: string, rowNumber: number, action: RowAction) {
    await this.tx
      .update(importRow)
      .set({ action })
      .where(and(eq(importRow.tenantId, tenantId), eq(importRow.importJobId, jobId), eq(importRow.rowNumber, rowNumber)));
  }

  async setJobChecked(tenantId: string, jobId: string, summary: CheckSummary) {
    const updated = await this.tx
      .update(importJob)
      .set({ status: "validated", summary })
      .where(and(eq(importJob.tenantId, tenantId), eq(importJob.id, jobId), inEditable()))
      .returning({ id: importJob.id });
    return updated.length === 1;
  }
  async lockJob(tenantId: string, jobId: string) {
    await this.tx.execute(sql`select 1 from import_job where tenant_id = ${tenantId} and id = ${jobId} for update`);
    return this.getJob(tenantId, jobId);
  }

  async lockTenantImports(tenantId: string) {
    // Transaction-scoped advisory lock, keyed by tenant (no rows of other tenants involved).
    await this.tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`import_commit:${tenantId}`}, 0))`);
  }

  async setJobCommitted(tenantId: string, jobId: string) {
    // The status guard stamps committed_at / committed_by and freezes the job afterwards.
    const updated = await this.tx
      .update(importJob)
      .set({ status: "committed" })
      .where(and(eq(importJob.tenantId, tenantId), eq(importJob.id, jobId), eq(importJob.status, "validated")))
      .returning({ id: importJob.id });
    return updated.length === 1;
  }

  async nextStudentCodes(count: number) {
    if (count === 0) return [];
    const [row] = (await this.tx.execute(sql`select app_next_student_codes(${count}::int) as codes`)) as unknown as {
      codes: string[];
    }[];
    return row?.codes ?? [];
  }

  async insertGuardians(tenantId: string, gs: { fullName: string; phone: string; email: string | null }[]) {
    const out: { id: string; phone: string }[] = [];
    for (let i = 0; i < gs.length; i += 500) {
      out.push(
        ...(await this.tx
          .insert(guardian)
          .values(gs.slice(i, i + 500).map((g) => ({ tenantId, fullName: g.fullName, phone: g.phone, email: g.email })))
          .returning({ id: guardian.id, phone: guardian.phone })),
      );
    }
    return out;
  }

  async insertStudents(job: Pick<ImportJob, "id" | "tenantId" | "branchId">, ss: NewImportedStudent[]) {
    const out: { id: string; studentCode: string }[] = [];
    for (let i = 0; i < ss.length; i += 500) {
      out.push(
        ...(await this.tx
          .insert(student)
          .values(
            ss.slice(i, i + 500).map((st) => ({
              tenantId: job.tenantId,
              branchId: job.branchId,
              studentCode: st.studentCode,
              status: st.status,
              leavingReason: st.leavingReason,
              fullName: st.fullName,
              dateOfBirth: st.dateOfBirth,
              school: st.school,
              grade: st.grade,
              level: st.level,
              learningGoal: st.learningGoal,
              phone: st.phone,
              importJobId: job.id,
            })),
          )
          .returning({ id: student.id, studentCode: student.studentCode })),
      );
    }
    return out;
  }

  async linkGuardians(tenantId: string, links: { studentId: string; guardianId: string }[]) {
    for (let i = 0; i < links.length; i += 500) {
      // The file does not say who the parent is: "other", the student's only (primary) contact.
      await this.tx.insert(studentGuardian).values(
        links.slice(i, i + 500).map((l) => ({ tenantId, studentId: l.studentId, guardianId: l.guardianId, relationship: "other" as const, isPrimary: true })),
      );
    }
  }

  async fillStudent(tenantId: string, studentId: string, values: FillValues) {
    const [current] = await this.tx
      .select({
        dateOfBirth: student.dateOfBirth,
        school: student.school,
        grade: student.grade,
        level: student.level,
        learningGoal: student.learningGoal,
        phone: student.phone,
      })
      .from(student)
      .where(and(eq(student.tenantId, tenantId), eq(student.id, studentId)))
      .for("update");
    if (!current) return null;
    const filled = (Object.keys(values) as ImportFillableField[]).filter((f) => current[f] === null && values[f]);
    if (filled.length === 0) return [];
    await this.tx
      .update(student)
      .set({ ...Object.fromEntries(filled.map((f) => [f, values[f]])), version: sql`${student.version} + 1` })
      .where(and(eq(student.tenantId, tenantId), eq(student.id, studentId)));
    return filled;
  }

  async writeRowOutcomes(tenantId: string, jobId: string, outcomes: RowOutcome[]) {
    for (let i = 0; i < outcomes.length; i += 1000) {
      const batch = outcomes.slice(i, i + 1000).map((o) => ({
        row_number: o.rowNumber,
        status: o.status,
        student_id: o.studentId,
        guardian_id: o.guardianId,
        undo_data: o.undoData,
      }));
      await this.tx.execute(sql`
        update import_row r
           set status = x.status, student_id = x.student_id, guardian_id = x.guardian_id, undo_data = x.undo_data
          from jsonb_to_recordset(${JSON.stringify(batch)}::jsonb)
               as x(row_number int, status text, student_id uuid, guardian_id uuid, undo_data jsonb)
         where r.tenant_id = ${tenantId} and r.import_job_id = ${jobId} and r.row_number = x.row_number`);
    }
  }

  async setCommitSummary(tenantId: string, jobId: string, summary: JobSummary) {
    await this.tx
      .update(importJob)
      .set({ summary })
      .where(and(eq(importJob.tenantId, tenantId), eq(importJob.id, jobId), eq(importJob.status, "committed")));
  }

  async setJobFailed(tenantId: string, jobId: string) {
    await this.tx
      .update(importJob)
      .set({ status: "failed" })
      .where(and(eq(importJob.tenantId, tenantId), eq(importJob.id, jobId), eq(importJob.status, "validated")));
  }

  async listCommittedRows(tenantId: string, jobId: string, opts: { afterRow: number; limit: number }) {
    const rows = await this.tx
      .select({
        rowNumber: importRow.rowNumber,
        status: importRow.status,
        undoData: importRow.undoData,
        studentId: importRow.studentId,
        studentFullName: student.fullName,
        studentCode: student.studentCode,
      })
      .from(importRow)
      .leftJoin(student, and(eq(student.tenantId, importRow.tenantId), eq(student.id, importRow.studentId)))
      .where(and(eq(importRow.tenantId, tenantId), eq(importRow.importJobId, jobId), gt(importRow.rowNumber, opts.afterRow)))
      .orderBy(asc(importRow.rowNumber))
      .limit(opts.limit);
    return rows.map((r): CommittedRow => {
      const skipped = r.status !== "imported";
      const filled = !skipped && typeof r.undoData === "object" && r.undoData !== null && "filled" in r.undoData;
      return {
        rowNumber: r.rowNumber,
        outcome: skipped ? "skipped" : filled ? "filled" : "created",
        // A skipped row may still hold its check's "fill" target: not a result.
        studentId: skipped ? null : r.studentId,
        studentFullName: skipped ? null : r.studentFullName,
        studentCode: skipped ? null : r.studentCode,
      };
    });
  }
}

/** text[] as one bound value (drizzle expands a JS array into a parameter list). */
const textArray = (xs: string[]) =>
  sql`(select coalesce(array_agg(v), '{}'::text[]) from jsonb_array_elements_text(${JSON.stringify(xs)}::jsonb) v)`;

const toStored = (r: typeof importRow.$inferSelect): StoredRow => ({
  rowNumber: r.rowNumber,
  data: r.data as RowData,
  status: r.status === "error" ? "error" : "valid",
  problems: r.errors as Problem[],
  action: (r.action as RowAction | null) ?? null,
  fillStudentId: r.studentId,
});

function inEditable() {
  return inArray(importJob.status, [...EDITABLE]);
}
