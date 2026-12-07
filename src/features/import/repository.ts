import type { ColumnMapping } from "./mapping";

// Persistence for import jobs and saved column mappings.
// TEMPORARY: in-memory until the architect adds the import_job and import_mapping
// tables (requested in #11, after schema v1 #3). Callers only see these interfaces.
// Under row-level security the real implementation is built per request from a database
// handle that already carries the tenant; the tenantId arguments then become an extra filter.

export type ImportJob = {
  id: string;
  tenantId: string;
  branchId: string;
  createdBy: string;
  /** "mapping" until validation and the import itself exist (week 2). */
  status: "mapping";
  fileKey: string;
  fileName: string;
  headers: string[];
  totalRows: number;
  createdAt: Date;
};

export type SavedMapping = {
  tenantId: string;
  branchId: string;
  headerSignature: string;
  headers: string[];
  mapping: ColumnMapping;
  updatedBy: string;
  updatedAt: Date;
};

export interface ImportRepository {
  createJob(job: ImportJob): Promise<void>;
  getJob(tenantId: string, id: string): Promise<ImportJob | null>;
  findMapping(tenantId: string, branchId: string, headerSignature: string): Promise<SavedMapping | null>;
  saveMapping(mapping: SavedMapping): Promise<void>;
}

export class MemoryImportRepository implements ImportRepository {
  private jobs = new Map<string, ImportJob>();
  private mappings = new Map<string, SavedMapping>();

  async createJob(job: ImportJob) {
    this.jobs.set(job.id, job);
  }

  async getJob(tenantId: string, id: string) {
    const job = this.jobs.get(id);
    return job && job.tenantId === tenantId ? job : null;
  }

  async findMapping(tenantId: string, branchId: string, headerSignature: string) {
    return this.mappings.get(`${tenantId}\n${branchId}\n${headerSignature}`) ?? null;
  }

  async saveMapping(m: SavedMapping) {
    this.mappings.set(`${m.tenantId}\n${m.branchId}\n${m.headerSignature}`, m);
  }
}
