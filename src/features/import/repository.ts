import { and, asc, eq, gt, inArray, sql } from "drizzle-orm";
import { importJob, importMapping, importRow, tenant, type Tx } from "@/db";
import type { CheckSummary, ExistingMatch, Problem, RowAction, RowData } from "./check";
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
  /** Counts of the last check (#27), while the job is "validated". */
  summary: CheckSummary | null;
  createdAt: Date;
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
      summary: (row.summary as CheckSummary | null) ?? null,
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
