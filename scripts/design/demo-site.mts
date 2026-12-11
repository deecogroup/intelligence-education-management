// Assembles the published demo tree (issue #403, ADR 0015 amendment). GitHub Pages deploys one
// artifact, so each deploy rebuilds the WHOLE site from the previous one (kept on the orphan branch
// `demo-site`) plus the part that was just built:
//
//   main      -> the site root; the existing preview/ folder is kept
//   preview   -> preview/<slug>/ only; main and the other previews are untouched
//
//   tsx scripts/design/demo-site.mts slug <branch>
//   tsx scripts/design/demo-site.mts assemble --site=<dir> --built=<dir> --mode=main|preview [--slug=<slug>]
//   tsx scripts/design/demo-site.mts prune --site=<dir> --heads=<file with one branch name per line> [--current=<slug>]
//   tsx scripts/design/demo-site.mts sizes --site=<dir>
//
// Pure helpers are exported for the unit tests; the CLI runs only when this file is the entry point.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const SLUG_MAX = 60;
export const PREVIEW_DIR = "preview";
/** Bump when the built site changes shape in a way that makes older previews too big or wrong (2: message catalogue no longer inlined in every page, #427). */
export const DEMO_FORMAT = 2;
export const FORMAT_FILE = "demo-format.json";

/** Format number written by the build in a site folder; 0 when the marker is missing or unreadable. */
export function formatOf(dir: string): number {
  try {
    const n = JSON.parse(readFileSync(path.join(dir, FORMAT_FILE), "utf8"))?.format;
    return Number.isInteger(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

/** Branch name to a URL-safe folder name: lower case, letters, digits and "-" only, slashes to "-". */
export function slugOf(branch: string): string {
  const slug = branch
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+/, "")
    .slice(0, SLUG_MAX)
    .replace(/-+$/, "");
  return slug || "branch";
}

/** Preview folders that no live branch maps to (merged or deleted branches). */
export function stalePreviews(existing: string[], liveBranches: string[]): string[] {
  const live = new Set(liveBranches.map(slugOf));
  return existing.filter((name) => !live.has(name));
}

export function assemble(site: string, built: string, mode: "main" | "preview", slug?: string) {
  const previews = path.join(site, PREVIEW_DIR);
  if (mode === "preview") {
    if (!slug || slug !== slugOf(slug)) throw new Error(`invalid preview slug: ${slug}`);
    const target = path.join(previews, slug);
    rmSync(target, { recursive: true, force: true });
    mkdirSync(path.dirname(target), { recursive: true });
    cpSync(built, target, { recursive: true });
    return;
  }
  // main: replace everything except preview/ and the git metadata of the checkout. A main build with its
  // own preview/ folder would clash with the kept previews, so refuse it instead of failing halfway.
  if (existsSync(path.join(built, PREVIEW_DIR))) throw new Error(`the main build must not contain a ${PREVIEW_DIR}/ folder`);
  const keep = path.join(path.dirname(path.resolve(site)), `.keep-previews-${process.pid}`);
  rmSync(keep, { recursive: true, force: true });
  if (existsSync(previews)) renameSync(previews, keep);
  for (const name of existsSync(site) ? readdirSync(site) : []) if (name !== ".git") rmSync(path.join(site, name), { recursive: true, force: true });
  cpSync(built, site, { recursive: true });
  if (existsSync(keep)) renameSync(keep, previews);
}

/**
 * Removes previews of branches that are not live, and previews built in an older format than DEMO_FORMAT
 * (marker missing or lower). The root site is never touched; `current` (slug being deployed) is never
 * dropped by the format rule because its folder was just replaced by the new build.
 */
export function prune(site: string, liveBranches: string[], current?: string): string[] {
  const dir = path.join(site, PREVIEW_DIR);
  if (!existsSync(dir)) return [];
  const names = readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
  const stale = new Set(stalePreviews(names, liveBranches));
  for (const n of names) if (n !== current && formatOf(path.join(dir, n)) < DEMO_FORMAT) stale.add(n);
  const removed = names.filter((n) => stale.has(n));
  for (const s of removed) rmSync(path.join(dir, s), { recursive: true, force: true });
  return removed;
}

/** Human-readable sizes (MB) of the site and each preview, for the step summary. */
export function sizeReport(site: string): string {
  const size = (d: string): number => readdirSync(d, { withFileTypes: true }).reduce((t, e) => t + (e.name === ".git" ? 0 : e.isDirectory() ? size(path.join(d, e.name)) : statSync(path.join(d, e.name)).size), 0);
  const mb = (n: number) => `${(n / 1048576).toFixed(1)} MB`;
  const dir = path.join(site, PREVIEW_DIR);
  const names = existsSync(dir) ? readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name) : [];
  const lines = [`Site total: ${mb(size(site))}`, ...names.map((n) => `- preview/${n}: ${mb(size(path.join(dir, n)))} (format ${formatOf(path.join(dir, n)) || "none"})`)];
  return lines.join("\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [cmd, ...rest] = process.argv.slice(2);
  const arg = (name: string) => rest.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
  const need = (name: string) => arg(name) ?? (() => { throw new Error(`missing --${name}=`); })();
  if (cmd === "slug") console.log(slugOf(rest[0] ?? ""));
  else if (cmd === "assemble") assemble(path.resolve(need("site")), path.resolve(need("built")), need("mode") as "main" | "preview", arg("slug"));
  else if (cmd === "prune") {
    const heads = readFileSync(need("heads"), "utf8").split("\n").map((l) => l.trim()).filter(Boolean);
    const removed = prune(path.resolve(need("site")), heads, arg("current"));
    console.log(removed.length ? `Removed previews (merged or deleted branch, or built before format ${DEMO_FORMAT}): ${removed.join(", ")}` : "No stale previews.");
  } else if (cmd === "sizes") console.log(sizeReport(path.resolve(need("site"))));
  else throw new Error("usage: slug <branch> | assemble ... | prune ... | sizes ...");
}
