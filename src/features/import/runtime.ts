import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import { branch, withTenant, type Tx } from "@/db";
import { auditRequestFromHeaders, writeAudit } from "@/lib/audit";
import { env } from "@/lib/env";
import { fileStorage } from "@/lib/storage";
import { canUseImport, type StaffContext } from "./access";
import { DbImportRepository } from "./repository";
import type { ImportDeps } from "./service";

// Wiring for the import routes and page. The wizard is an unfinished feature behind
// FEATURE_IMPORT_WIZARD; who is asking comes from staff sign-in (#5). Role and branch rules
// are canImport()/canUseImport() until the platform's can() (#6) exists.

export function importWizardEnabled(): boolean {
  return env().FEATURE_IMPORT_WIZARD === "demo";
}

/** Branches the user may import into, for the branch picker (names only). */
export async function importBranches(ctx: StaffContext): Promise<{ id: string; name: string }[]> {
  if (!canUseImport(ctx) || ctx.branchIds.length === 0) return [];
  return withTenant(ctx, (tx) =>
    tx
      .select({ id: branch.id, name: branch.name })
      .from(branch)
      .where(and(inArray(branch.id, [...ctx.branchIds]), eq(branch.status, "active")))
      .orderBy(asc(branch.name)),
  );
}

/** Names of every branch of the center (problems name the branch of an existing student). */
export async function branchNames(ctx: StaffContext): Promise<Record<string, string>> {
  const rows = await withTenant(ctx, (tx) =>
    tx.select({ id: branch.id, name: branch.name }).from(branch).where(eq(branch.tenantId, ctx.tenantId)),
  );
  return Object.fromEntries(rows.map((b) => [b.id, b.name]));
}

/** Service dependencies for one request, bound to its transaction (audit entries included). */
export function importDeps(tx: Tx, headers: Pick<Headers, "get">): ImportDeps {
  const request = auditRequestFromHeaders(headers);
  return {
    storage: fileStorage(),
    repo: new DbImportRepository(tx),
    newId: randomUUID,
    now: () => new Date(),
    audit: (e) =>
      writeAudit(tx, {
        action: e.action,
        entityType: "import_job",
        entityId: e.jobId,
        branchId: e.branchId,
        metadata: e.metadata,
        request,
      }),
  };
}
