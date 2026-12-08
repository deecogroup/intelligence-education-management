// CI/build guard: every external package the standalone output carries must load from it,
// resolved the way the running server does (through .next/standalone/.next/node_modules/<name>-<hash>).
// Catches pnpm's strict layout hiding a package's own dependencies from the file tracer.
// Checks every alias present in that folder (descending into @scope folders) plus every
// serverExternalPackages entry from next.config that is present. Fails on import errors and on aliases whose target is missing.
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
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
  // existsSync follows symlinks, so a dangling alias (target deleted) lands here too.
  let pkg;
  try {
    pkg = JSON.parse(readFileSync(pkgFile, "utf8"));
  } catch {
    failed = true;
    console.error(`FAIL ${alias}: alias target missing (no readable package.json in the standalone output)`);
    continue;
  }
  // Import from inside the package folder in a child process, so Node resolves it the way the server does
  // (ESM and CJS, "exports" conditions, self-reference by name) and the package's own dependencies are looked up
  // from its real location.
  const spec = pkg.exports ? pkg.name : `./${pkg.main ?? "index.js"}`;
  const r = spawnSync(process.execPath, ["--input-type=module", "-e", `await import(${JSON.stringify(spec)});`], {
    cwd: dir,
    encoding: "utf8",
  });
  if (r.status === 0) {
    checked++;
    console.log(`ok ${pkg.name}@${pkg.version} loads from the standalone output`);
  } else {
    failed = true;
    const msg = (r.stderr || "").split("\n").find((l) => /Error/.test(l)) ?? `exit ${r.status}`;
    console.error(`FAIL ${alias} does not load from the standalone output: ${msg}`);
  }
}
console.log(`checked ${checked} package(s)`);
process.exit(failed ? 1 : 0);
