// Builds the clickable design demo (ADR 0015): a static snapshot of the seeded app.
//
// Needs the app running as for capture-screens.mts (docs/design/README.md), but BUILT with
// DEMO_BASE_PATH=/<repo-name> so every link and asset URL works under the Pages project path, and
// the same DEMO_BASE_PATH set here. Generated seed data only.
//
//   pnpm exec tsx --env-file-if-exists=.env.local scripts/design/build-demo.mts [--no-js] [--out=demo-site] [--work=.demo-work]
//
// Default: crawl (signed in as the seed owner, teacher and a parent), keep the raw server HTML and
// the rendered page of every captured screen in the work directory, assemble the site, scan it.
// --reuse: no crawl, assemble (with scripts) again from the work directory.
// --no-js: no crawl; assemble from the work directory again as plain HTML without scripts (the
//          fallback when the smoke test, check-demo.mts, fails with scripts on).
// Exit code 1 when the safety scan finds anything or the link check fails: nothing is published.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { writeOwnerAlertsDemo } from "./demo-owner-alerts.mts";
import { writeWeeklySummaryDemo } from "./demo-weekly-summary.mts";
import { writeCostsMarginDemo } from "./demo-costs-margin.mts";
import { writeLessonsLeftHelpDemo } from "./demo-lessons-left-help.mts";
import { writeTrendTabsDemo } from "./demo-trend-tabs.mts";
import { writeLessonsLeftDemo } from "./demo-lessons-left.mts";
import { writePayPeopleDemo } from "./demo-pay-people.mts";
import { writePayCorrectionDemo } from "./demo-pay-correction.mts";
import { writeImportScheduleDemo } from "./demo-import-schedule.mts";
import { writeImportLinkDemo } from "./demo-import-link.mts";
import { writeMergeHintDemo } from "./demo-merge-hint.mts";
import { writeSupportAccessDemo } from "./demo-support-access.mts";
import { writeStudentFieldsDemo } from "./demo-student-fields.mts";
import { writeCopyReviewDemo } from "./demo-copy-review.mts";
import { writeZaloLinkingDemo } from "./demo-zalo-linking.mts";
import { writeLessonSummaryDemo } from "./demo-lesson-summary.mts";
import { writeConsentDemo } from "./demo-consent.mts";
import { DEMO_FORMAT, FORMAT_FILE } from "./demo-site.mts";
import type { BrowserContext, Page } from "@playwright/test";
import {
  BASE,
  BASE_PATH,
  CENTER,
  PASSWORD,
  eligibleGuardianPhones,
  launchBrowser,
  moveSessionToToday,
  newContext,
  noteCookies,
  portalSignInAny,
  secretsSeen,
  staffSignIn,
  stripBase,
  url,
} from "./lib.mts";
import { PAGE_CAP, PER_PATTERN_CAP, PUBLIC_PAGES, QUERY_VARIANTS, ROLES, inRole, isExcluded, normalise, patternOf, type Role } from "./demo-routes.mts";

const ROOT = path.resolve(import.meta.dirname, "../..");
const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const NO_JS = process.argv.includes("--no-js");
const REUSE = NO_JS || process.argv.includes("--reuse");
const OUT = path.resolve(ROOT, arg("out") ?? "demo-site");
const WORK = path.resolve(ROOT, arg("work") ?? ".demo-work");
const TEMPLATES = path.join(import.meta.dirname, "demo");

type PageRecord = { path: string; role: Role | "public" };
/** A query screen saved as its own page: `from` is the app path with query, `to` the static page. */
type Variant = { from: string; to: string };
type Manifest = { pages: PageRecord[]; variants?: Variant[]; assets: string[]; builtOn: string; secrets: string[]; problems: string[] };

/** File for an app path under `root`: "/" is index.html, "/staff/x" is staff/x.html. */
const fileOf = (root: string, p: string) => path.join(root, p === "/" ? "index.html" : `${p.slice(1)}.html`);
const write = (file: string, data: string | Buffer) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, data);
};

// ---------------------------------------------------------------- crawl

async function settle(page: Page) {
  await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
  await page.evaluate(() => document.fonts.ready).catch(() => {});
}

async function capture(page: Page, p: string, center: boolean): Promise<{ status: number; finalPath: string; raw: string; dom: string; hrefs: string[] }> {
  const res = await page.goto(url(p, center ? CENTER : null), { waitUntil: "load" });
  await settle(page);
  const finalPath = normalise(stripBase(new URL(page.url()).pathname)) ?? "/";
  const hrefs = await page.locator("a[href]").evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? ""));
  return { status: res?.status() ?? 0, finalPath, raw: (await res?.text()) ?? "", dom: await page.content(), hrefs };
}

async function crawl(manifest: Manifest) {
  rmSync(WORK, { recursive: true, force: true });
  const browser = await launchBrowser();
  const saved = new Set<string>();
  const save = (p: string, role: PageRecord["role"], raw: string, dom: string) => {
    write(fileOf(path.join(WORK, "raw"), p), raw);
    write(fileOf(path.join(WORK, "dom"), p), dom);
    manifest.pages.push({ path: p, role });
    saved.add(p);
    console.log(`  ${role.padEnd(7)} ${p}`);
  };
  /** An href that drops the base path would leave the demo: a bug in the app, fail the build. */
  const checkBase = (from: string, href: string) => {
    if (!BASE_PATH || !href.startsWith("/") || href.startsWith("//")) return;
    if (href === BASE_PATH || href.startsWith(`${BASE_PATH}/`) || href.startsWith(`${BASE_PATH}?`)) return;
    const app = normalise(href);
    if (app && /^\/(staff|teacher|portal|login)(\/|$)/.test(app) && !isExcluded(app)) {
      manifest.problems.push(`link without base path on ${from}: ${href}`);
    }
  };

  try {
    // Public pages (no session).
    {
      const context = await newContext(browser, "desktop");
      const page = await context.newPage();
      for (const pub of PUBLIC_PAGES) {
        const c = await capture(page, pub.path, pub.center);
        if (c.status !== 200 || c.finalPath !== pub.path) manifest.problems.push(`public page ${pub.path}: status ${c.status}, ended on ${c.finalPath}`);
        else save(pub.path, "public", c.raw, c.dom);
      }
      await context.close();
    }

    const crawlRole = async (role: Role, signIn: (page: Page) => Promise<void>) => {
      const context: BrowserContext = await newContext(browser, "desktop");
      const page = await context.newPage();
      await signIn(page);
      const queue = [...ROLES[role].seeds];
      const queued = new Set(queue);
      const perPattern = new Map<string, number>();
      const enqueue = (p: string | null) => {
        if (!p || queued.has(p) || saved.has(p) || !inRole(role, p) || isExcluded(p)) return;
        const pat = patternOf(p);
        const n = perPattern.get(pat) ?? 0;
        if (n >= PER_PATTERN_CAP) return;
        perPattern.set(pat, n + 1);
        queued.add(p);
        queue.push(p);
      };
      for (const s of queue) perPattern.set(patternOf(s), 1);
      while (queue.length && manifest.pages.length < PAGE_CAP) {
        const p = queue.shift()!;
        let c;
        try {
          c = await capture(page, p, true);
        } catch (e) {
          console.warn(`  skipped ${p}: ${(e as Error).message.split("\n")[0]}`);
          continue;
        }
        if (c.status !== 200) {
          console.warn(`  skipped ${p}: status ${c.status}`);
          continue;
        }
        if (c.finalPath !== p) {
          // Redirected (no permission, or the screen sends you elsewhere): capture the target instead.
          console.warn(`  ${p} redirects to ${c.finalPath}`);
          if (inRole(role, c.finalPath)) {
            queued.delete(c.finalPath);
            enqueue(c.finalPath);
          }
          continue;
        }
        save(p, role, c.raw, c.dom);
        // Query screens (tabs, filters) of this page, each saved as its own static page.
        for (const v of QUERY_VARIANTS.filter((x) => x.role === role && x.path === patternOf(p))) {
          const to = `${p}/${v.slug}`;
          try {
            const vc = await capture(page, `${p}?${v.query}`, true);
            if (vc.status !== 200 || vc.finalPath !== p) {
              console.warn(`  skipped ${p}?${v.query}: status ${vc.status}, ended on ${vc.finalPath}`);
              continue;
            }
            save(to, role, vc.raw, vc.dom);
            (manifest.variants ??= []).push({ from: `${p}?${v.query}`, to });
          } catch (e) {
            console.warn(`  skipped ${p}?${v.query}: ${(e as Error).message.split("\n")[0]}`);
          }
        }
        for (const h of c.hrefs) {
          checkBase(p, h);
          enqueue(normalise(stripBase(h)));
        }
      }
      // Stopped by the cap with pages left: the later roles would lose screens without any error here.
      if (queue.length) manifest.problems.push(`PAGE_CAP (${PAGE_CAP}) reached in the ${role} crawl with ${queue.length} page(s) not captured: raise it in demo-routes.mts`);
      await noteCookies(context);
      await context.close();
    };

    await moveSessionToToday();
    console.log("Owner");
    await crawlRole("owner", (page) => staffSignIn(page, "owner"));
    console.log("Teacher");
    await crawlRole("teacher", (page) => staffSignIn(page, "teacher"));
    console.log("Parent");
    await crawlRole("parent", async (page) => void (await portalSignInAny(page, eligibleGuardianPhones())));

    // Files the pages reference outside _next/static (icons, sample images): fetched from the app.
    const context = await newContext(browser, "desktop");
    const have = new Set<string>();
    const wanted = new Set<string>();
    const assetRe = /(?:href|src)="((?:\/[^"/][^"]*)?)"/g;
    for (const rec of manifest.pages) {
      const html = readFileSync(fileOf(path.join(WORK, "raw"), rec.path), "utf8");
      for (const m of html.matchAll(assetRe)) {
        const href = m[1];
        if (!BASE_PATH || !href.startsWith(`${BASE_PATH}/`)) continue;
        const app = stripBase(href).split("?")[0].split("#")[0];
        if (app.startsWith("/_next/static/") || saved.has(app) || isExcluded(app) || !/\.[a-z0-9]{2,5}$/i.test(app)) continue;
        wanted.add(app);
      }
    }
    for (const app of wanted) {
      // Node cannot resolve <center>.localhost: ask the root address with the center's Host header.
      const res = await context.request.get(new URL(BASE_PATH + app, BASE).toString(), { headers: { host: new URL(url(app)).host } });
      if (res.status() === 200 && !/text\/html/.test(res.headers()["content-type"] ?? "")) {
        write(path.join(WORK, "assets", app), await res.body());
        have.add(app);
      } else console.warn(`  asset ${app}: status ${res.status()} (not copied)`);
    }
    manifest.assets = [...have];
    await context.close();
  } finally {
    await browser.close();
  }
}

// ---------------------------------------------------------------- assemble

const fill = (s: string, date: string) => s.replaceAll("{{BASE}}", BASE_PATH).replaceAll("{{DATE}}", date);
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const dateVi = (iso: string) => iso.split("-").reverse().join("/");

function assemble(manifest: Manifest) {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });
  writeFileSync(path.join(OUT, FORMAT_FILE), JSON.stringify({ format: DEMO_FORMAT }));
  const date = dateVi(manifest.builtOn);
  const pages = new Set(manifest.pages.map((p) => p.path));

  // Build assets: the app's own static files (plain build output), public/, and the extra assets.
  cpSync(path.join(ROOT, ".next/static"), path.join(OUT, "_next/static"), { recursive: true });
  if (existsSync(path.join(ROOT, "public"))) cpSync(path.join(ROOT, "public"), OUT, { recursive: true });
  if (existsSync(path.join(WORK, "assets"))) cpSync(path.join(WORK, "assets"), OUT, { recursive: true });
  if (NO_JS) removeScripts(path.join(OUT, "_next/static"));

  const banner = fill(readFileSync(path.join(TEMPLATES, "banner.html"), "utf8"), date);
  const headTags = `<meta name="robots" content="noindex"><link rel="stylesheet" href="${BASE_PATH}/demo.css">`;
  const shimTag = `<script src="${BASE_PATH}/demo-shim.js"></script>`;
  const isAsset = (p: string) => /^\/(_next|sample)\//.test(p) || /\.[a-z0-9]{2,5}$/i.test(p);

  for (const rec of manifest.pages) {
    let html = readFileSync(fileOf(path.join(WORK, NO_JS ? "dom" : "raw"), rec.path), "utf8");
    // Links to a query screen that has its own page (a static host ignores the query).
    for (const v of manifest.variants ?? []) {
      const re = new RegExp(`${escapeRe(BASE_PATH + v.from)}(?![\\w&-])`, "g");
      html = html.replace(re, BASE_PATH + v.to);
    }
    if (NO_JS) {
      html = html
        .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, "")
        .replace(/<link\b[^>]*\brel="(?:preload|modulepreload)"[^>]*>/gi, (tag) => (/as="(?:script|fetch)"|modulepreload/.test(tag) ? "" : tag))
        .replace(/(<a\b[^>]*?\bhref=")([^"]*)(")/gi, (_m, a: string, href: string, z: string) => {
          if (!href.startsWith("/") || href.startsWith("//")) return a + href + z;
          const app = normalise(stripBase(href));
          if (app && pages.has(app)) return `${a}${BASE_PATH}${app}.html${z}`;
          if (app && isAsset(app)) return a + href + z;
          return `${a}${BASE_PATH}/404.html${z}`;
        })
        .replace(/\saction="javascript:[^"]*"/gi, "");
    }
    html = html.replace(/<head([^>]*)>/i, (m) => `${m}${headTags}${NO_JS ? "" : shimTag}`);
    html = html.replace(/<\/body>/i, `${banner}</body>`);
    write(fileOf(OUT, rec.path), html);
  }
  // A page that also has child pages gets a folder index too, whichever way the host resolves "/x".
  for (const p of pages) {
    if ([...pages].some((q) => q.startsWith(`${p}/`))) cpSync(fileOf(OUT, p), path.join(OUT, p.slice(1), "index.html"));
  }

  // Design-only screens that are not in the app yet (#175, see DESIGN_ONLY_PAGES in demo-routes.mts).
  writeConsentDemo(OUT, BASE_PATH);
  writeZaloLinkingDemo(OUT, BASE_PATH); // #137
  writeLessonSummaryDemo(OUT, BASE_PATH); // #138
  writeOwnerAlertsDemo(OUT, BASE_PATH); // #161
  writeWeeklySummaryDemo(OUT, BASE_PATH); // #162
  writeCostsMarginDemo(OUT, BASE_PATH); // #159
  writeLessonsLeftHelpDemo(OUT, BASE_PATH); // #638 and #653 (help text)
  writeTrendTabsDemo(OUT, BASE_PATH); // #642, #643
  writeLessonsLeftDemo(OUT, BASE_PATH); // #638
  writePayPeopleDemo(OUT, BASE_PATH); // #414
  writePayCorrectionDemo(OUT, BASE_PATH); // #317
  writeImportScheduleDemo(OUT, BASE_PATH); // #177
  writeImportLinkDemo(OUT, BASE_PATH); // #646
  writeStudentFieldsDemo(OUT, BASE_PATH); // #172
  writeMergeHintDemo(OUT, BASE_PATH); // #651
  writeSupportAccessDemo(OUT, BASE_PATH); // #185
  writeCopyReviewDemo(OUT, BASE_PATH); // #188 (static before/after table, the real app text is unchanged)
  // #163 "Cần duyệt": the real screens (/staff/approvals/m) now show every kind, so the design-only pages are gone;
  // one redirect keeps old links working.
  write(
    path.join(OUT, "design/163/inbox.html"),
    `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta http-equiv="refresh" content="0; url=${BASE_PATH}/staff/approvals/m"><title>Cần duyệt</title></head><body><p><a href="${BASE_PATH}/staff/approvals/m">Mở màn hình Cần duyệt</a></p></body></html>\n`,
  );

  for (const name of ["index.html", "404.html", "demo.css"]) {
    const text = fill(readFileSync(path.join(TEMPLATES, name), "utf8"), date);
    write(path.join(OUT, name), text);
  }
  if (!NO_JS) {
    const variants = Object.fromEntries((manifest.variants ?? []).map((v) => [v.from, v.to]));
    write(path.join(OUT, "demo-shim.js"), fill(readFileSync(path.join(TEMPLATES, "demo-shim.js"), "utf8"), date).replace("/*{{VARIANTS}}*/ {}", () => JSON.stringify(variants)));
  }
  write(path.join(OUT, ".nojekyll"), "");
}

function removeScripts(dir: string) {
  for (const f of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (f.isFile() && /\.(m?js)(\.map)?$/.test(f.name)) rmSync(path.join(f.parentPath, f.name));
  }
}

// ---------------------------------------------------------------- safety scan

const TEXT = /\.(html|js|mjs|css|json|txt|svg|xml|map|webmanifest)$/i;
/** Library and spec strings that look like e-mail addresses but are not. */
const EMAIL_IGNORE_TLD = /\.(png|jpe?g|gif|webp|svg|css|js|mjs|map|ico|woff2?|ttf|json|html|txt|avif|example)$/i;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/g;
// Vietnamese phone shapes: 0xxxxxxxxx, 0xxx xxx xxx (also with . or -) and +84 ...; drawing data (svg) is removed first.
const PHONE_RE = /(?<![\w.,+\-/])(?:\+84[\s.-]?\d{2,3}|0\d{2,3})(?:[\s.-]?\d{3}[\s.-]?\d{3,4})(?![\w.,])/g;

/** Values of the build's environment that are secrets: passwords in URLs, keys, tokens. */
function envSecrets(): string[] {
  const found = new Set<string>();
  for (const [name, value] of Object.entries(process.env)) {
    if (!value) continue;
    const m = value.match(/^[a-z][a-z0-9+.-]*:\/\/[^:/@\s]+:([^@\s]+)@/i);
    if (m && m[1].length >= 4) found.add(decodeURIComponent(m[1]));
    if (/(KEY|SECRET|PASSWORD|TOKEN|PASS)$/i.test(name) && value.length >= 8) found.add(value);
  }
  return [...found];
}

function scan(manifest: Manifest): string[] {
  const secrets = [...new Set([PASSWORD, ...manifest.secrets, ...envSecrets()])].filter((s) => s.length >= 4);
  // A six-digit one-time code would also match inside ids, hashes and amounts by chance (the site is
  // ~100 MB), failing the build at random: match all-digit values only as a whole number.
  const digitsOnly = secrets.filter((s) => /^\d+$/.test(s)).map((s) => new RegExp(`(?<![0-9A-Za-z])${s}(?![0-9A-Za-z])`));
  const variants = [...new Set(secrets.filter((s) => !/^\d+$/.test(s)).flatMap((s) => [s, encodeURIComponent(s), JSON.stringify(s).slice(1, -1)]))];
  const findings: string[] = [];
  const files = readdirSync(OUT, { recursive: true, withFileTypes: true }).filter((f) => f.isFile());
  for (const f of files) {
    const file = path.join(f.parentPath, f.name);
    const rel = path.relative(OUT, file);
    if (!TEXT.test(f.name)) continue;
    const text = readFileSync(file, "utf8");
    const add = (what: string, sample = "") => findings.push(`${rel}: ${what}${sample ? ` (${sample.slice(0, 40)})` : ""}`);
    for (const v of variants) if (text.includes(v)) add("contains a secret value (cookie, password or environment value)");
    for (const re of digitsOnly) if (re.test(text)) add("contains a one-time code used by the crawl");
    if (/outbox-(entry|code)|data-testid="outbox|\/dev\/outbox/.test(text)) add("contains fake-outbox markup");
    for (const m of text.matchAll(EMAIL_RE)) if (!EMAIL_IGNORE_TLD.test(m[0])) add("e-mail address outside *.example", m[0]);
    if (/\.html$/.test(f.name)) {
      const visible = text.replace(/<svg\b[\s\S]*?<\/svg>/gi, "").replace(/\s(?:d|points|viewBox|transform)="[^"]*"/gi, "");
      for (const m of visible.matchAll(PHONE_RE)) {
        const digits = m[0].replace(/\D/g, "").replace(/^84/, "0");
        if (!digits.startsWith("0100")) add("phone number outside the fake 0100 range", m[0]);
      }
      for (const m of text.matchAll(/<form\b[^>]*\baction="([^"]*)"/gi)) {
        if (/^(https?:)?\/\//i.test(m[1])) add("form action points off-site", m[1]);
      }
    }
  }
  return findings;
}

// ---------------------------------------------------------------- main

function dirSize(dir: string): number {
  let n = 0;
  for (const f of readdirSync(dir, { recursive: true, withFileTypes: true })) if (f.isFile()) n += statSync(path.join(f.parentPath, f.name)).size;
  return n;
}

let manifest: Manifest;
if (REUSE) {
  if (!existsSync(path.join(WORK, "manifest.json"))) throw new Error(`--no-js and --reuse need a crawl first (run without --no-js/--reuse): ${WORK}/manifest.json is missing`);
  manifest = JSON.parse(readFileSync(path.join(WORK, "manifest.json"), "utf8"));
} else {
  manifest = { pages: [], assets: [], builtOn: new Date(Date.now() + 7 * 3600_000).toISOString().slice(0, 10), secrets: [], problems: [] };
  console.log(`Crawling ${BASE.origin} (center ${CENTER}, base path "${BASE_PATH || "/"}")`);
  await crawl(manifest);
  manifest.secrets = [...secretsSeen];
  writeFileSync(path.join(WORK, "manifest.json"), JSON.stringify(manifest)); // secrets stay in the work dir, never in the site
}

if (manifest.problems.length) {
  console.error(`Problems:\n  ${manifest.problems.join("\n  ")}`);
  process.exit(1);
}
if (!manifest.pages.some((p) => p.role === "owner") || !manifest.pages.some((p) => p.role === "teacher") || !manifest.pages.some((p) => p.role === "parent")) {
  console.error("A role has no captured pages.");
  process.exit(1);
}

assemble(manifest);
const findings = scan(manifest);
if (findings.length) {
  console.error(`SAFETY SCAN FAILED (${findings.length}); the site is removed:\n  ${findings.slice(0, 40).join("\n  ")}`);
  rmSync(OUT, { recursive: true, force: true });
  process.exit(1);
}
const count = (r: string) => manifest.pages.filter((p) => p.role === r).length;
console.log(`Demo site (${NO_JS ? "without scripts" : "with scripts"}): ${manifest.pages.length} pages (owner ${count("owner")}, teacher ${count("teacher")}, parent ${count("parent")}, public ${count("public")}), ${(dirSize(OUT) / 1048576).toFixed(1)} MB in ${path.relative(ROOT, OUT)}. Safety scan passed.`);
