import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import { branch, withTenant, type Tx } from "@/db";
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

/** Service dependencies for one request, bound to its transaction. */
export function importDeps(tx: Tx): ImportDeps {
  return { storage: fileStorage(), repo: new DbImportRepository(tx), newId: randomUUID, now: () => new Date() };
}
