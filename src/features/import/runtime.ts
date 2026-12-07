import { randomUUID } from "node:crypto";
import { env } from "@/lib/env";
import { MemoryFileStorage } from "@/lib/storage";
import { MemoryImportRepository } from "./repository";
import type { ImportDeps } from "./service";

// Wiring for the import routes. The routes use the signed-in user's context (requireStaff,
// issue #5) and the role × branch checks (issue #6).
// TEMPORARY: jobs, mappings and files are kept in memory until the wizard moves to the
// import_job / import_mapping tables and the storage adapter's cloud implementation; that is
// why FEATURE_IMPORT_WIZARD=on is refused outside localhost (src/lib/env.ts).

export function importWizardEnabled(): boolean {
  return env().FEATURE_IMPORT_WIZARD === "on";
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
