// CI/build guard: every external package the standalone output carries must load from it,
// resolved the way the running server does (through .next/standalone/.next/node_modules/<name>-<hash>).
// Catches pnpm's strict layout hiding a package's own dependencies from the file tracer.
// Checks every alias present in that folder (descending into @scope folders) plus every
// serverExternalPackages entry from next.config that is present. Fails only on import errors.
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const source = resolve(".next/standalone");
if (!existsSync(join(source, "server.js"))) {
  console.error("No standalone build found. Run `pnpm build` first.");
  process.exit(1);
}
// Copy the output outside the repository: inside it, Node would fall back to the repo's own
// node_modules and hide anything the standalone output is missing (the Docker image has no such fallback).
const isolated = mkdtempSync(join(tmpdir(), "iem-standalone-"));
process.on("exit", () => rmSync(isolated, { recursive: true, force: true }));
cpSync(source, isolated, { recursive: true, verbatimSymlinks: true });

const aliasDir = join(isolated, ".next/node_modules");
if (!existsSync(aliasDir)) {
  console.log("skip: no .next/node_modules in the standalone output (no external packages traced)");
  process.exit(0);
}

// Alias folders: "<name>-<hash>" or "@scope/<name>-<hash>".
const aliases = [];
for (const entry of readdirSync(aliasDir)) {
  if (entry.startsWith("@")) {
    for (const child of readdirSync(join(aliasDir, entry))) aliases.push(join(entry, child));
  } else {
    aliases.push(entry);
  }
}

// Report configured externals that are not in the output (informational only).
let configured = [];
for (const file of ["next.config.ts", "next.config.mjs", "next.config.js"]) {
  if (!existsSync(file)) continue;
  try {
    const mod = await import(pathToFileURL(resolve(file)).href);
    configured = (mod.default ?? mod).serverExternalPackages ?? [];
  } catch {
    const m = readFileSync(file, "utf8").match(/serverExternalPackages:\s*\[([^\]]*)\]/);
    configured = m ? [...m[1].matchAll(/["']([^"']+)["']/g)].map((x) => x[1]) : [];
  }
  break;
}
for (const name of configured) {
  if (!aliases.some((a) => a.startsWith(`${name}-`))) console.log(`note ${name}: not in the standalone output (not imported by any route)`);
}

let failed = false;
let checked = 0;
for (const alias of aliases) {
  const dir = join(aliasDir, alias);
  const pkgFile = join(dir, "package.json");
  if (!existsSync(pkgFile)) continue;
  const req = createRequire(pkgFile);
  try {
    const pkg = req("./package.json");
    // Resolve through the package's own exports (self-reference by name), or main when it has none.
    const entry = pkg.exports ? req.resolve(pkg.name) : req.resolve(`./${pkg.main ?? "index.js"}`);
    await import(pathToFileURL(entry).href);
    checked++;
    console.log(`ok ${pkg.name}@${pkg.version} loads from the standalone output`);
  } catch (e) {
    failed = true;
    console.error(`FAIL ${alias} does not load from the standalone output: ${e.message}`);
  }
}
console.log(`checked ${checked} package(s)`);
process.exit(failed ? 1 : 0);
