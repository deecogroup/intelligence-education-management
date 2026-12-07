import "server-only";
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray } from "drizzle-orm";
import { branch, withTenant, type Tx } from "@/db";
import type { StaffSession } from "@/lib/auth";
import { env } from "@/lib/env";
import { allowedBranchIdsFor } from "@/lib/permissions";
import { fileStorage } from "@/lib/storage";
import { DbImportRepository } from "./repository";
import type { ImportDeps } from "./service";

// Wiring for the import routes and page. The wizard is an unfinished feature behind
// FEATURE_IMPORT_WIZARD; who is asking comes from staff sign-in (#5) and role × branch from
// the permission map (#6, src/lib/permissions/map.ts, resource "import").

export function importWizardEnabled(): boolean {
  return env().FEATURE_IMPORT_WIZARD === "on";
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

/** Service dependencies for one request, bound to its transaction. */
export function importDeps(tx: Tx): ImportDeps {
  return { storage: fileStorage(), repo: new DbImportRepository(tx), newId: randomUUID, now: () => new Date() };
}
