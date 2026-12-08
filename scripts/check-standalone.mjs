// CI/build guard: every package in serverExternalPackages must load from the standalone output,
// resolved the way the running server does (through .next/standalone/.next/node_modules/<name>-<hash>).
// Catches pnpm's strict layout hiding a package's own dependencies from the file tracer.
import { cpSync, existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const packages = process.argv.slice(2);
if (packages.length === 0) packages.push("pg-boss");
const source = resolve(".next/standalone");
if (!existsSync(join(source, "server.js"))) {
  console.error("No standalone build found. Run `pnpm build` first.");
  process.exit(1);
}
// Copy the output outside the repository: inside it, Node would fall back to the repo's own
// node_modules and hide anything the standalone output is missing (the Docker image has no such fallback).
const isolated = mkdtempSync(join(tmpdir(), "iem-standalone-"));
cpSync(source, isolated, { recursive: true, verbatimSymlinks: true });
process.on("exit", () => rmSync(isolated, { recursive: true, force: true }));
const aliasDir = join(isolated, ".next/node_modules");
let failed = false;
for (const name of packages) {
  const alias = readdirSync(aliasDir).find((d) => d.startsWith(`${name}-`));
  if (!alias) {
    // Only built into the output when some route imports it; nothing to load then.
    console.log(`skip ${name}: not referenced by the build`);
    continue;
  }
  try {
    const pkg = createRequire(join(aliasDir, alias, "package.json"))("./package.json");
    await import(pathToFileURL(join(aliasDir, alias, "dist", "index.js")).href).catch(async () => {
      await import(createRequire(join(aliasDir, alias, "package.json")).resolve(name));
    });
    console.log(`ok ${name}@${pkg.version} loads from the standalone output`);
  } catch (e) {
    failed = true;
    console.error(`FAIL ${name} does not load from the standalone output: ${e.message}`);
  }
}
process.exit(failed ? 1 : 0);
