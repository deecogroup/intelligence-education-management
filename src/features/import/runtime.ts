import { randomUUID } from "node:crypto";
import { env } from "@/lib/env";
import { MemoryFileStorage } from "@/lib/storage";
import type { StaffContext, StaffRole } from "./access";
import { MemoryImportRepository } from "./repository";
import type { ImportDeps } from "./service";

// Wiring for the import routes. TEMPORARY until schema v1 (#3), sign-in (#5) and roles
// (#6): with FEATURE_IMPORT_WIZARD=demo the routes use a fake tenant and in-memory
// storage; otherwise the wizard is switched off (404).

export function importWizardEnabled(): boolean {
  return env().FEATURE_IMPORT_WIZARD === "demo";
}

// Fake data, obviously not a real center.
export const DEMO_BRANCHES = [
  { id: "demo-branch-1", name: "Chi nhánh Demo 1" },
  { id: "demo-branch-2", name: "Chi nhánh Demo 2" },
] as const;

const DEMO_ROLES: readonly StaffRole[] = ["owner", "branch_manager", "accountant", "hr", "sales", "teacher"];

/**
 * Demo only: the role can be switched with the x-demo-role header so that tests can
 * check refusals. Non-owner demo roles work in branch 1 only.
 */
export function demoStaffContext(request: Request): StaffContext {
  const asked = request.headers.get("x-demo-role") as StaffRole | null;
  const role = asked && DEMO_ROLES.includes(asked) ? asked : "owner";
  return {
    tenantId: "demo-tenant",
    userId: `demo-${role}`,
    role,
    branchIds: role === "owner" ? DEMO_BRANCHES.map((b) => b.id) : [DEMO_BRANCHES[0].id],
  };
}

const globalForImport = globalThis as unknown as { importDeps?: ImportDeps };

export function importDeps(): ImportDeps {
  globalForImport.importDeps ??= {
    storage: new MemoryFileStorage(),
    repo: new MemoryImportRepository(),
    newId: randomUUID,
    now: () => new Date(),
  };
  return globalForImport.importDeps;
}
