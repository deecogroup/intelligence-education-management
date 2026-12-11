// Smoke test of the built demo site (ADR 0015). Serves demo-site from a plain static file server
// (no Next, no database, like GitHub Pages) under DEMO_BASE_PATH, opens it in Chromium and clicks
// the main navigation of each role. Exit code 1 on any failure.
//
//   pnpm exec tsx scripts/design/check-demo.mts [--no-js] [--out=demo-site] [--port=4173]
//
// With scripts (default) it also checks that React hydrated without errors, that a menu or dialog
// opens, and that a form shows "not saved" instead of submitting. --no-js opens the site with
// JavaScript disabled and only follows links (the fallback build).
import { createServer } from "node:http";
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { BASE_PATH, launchBrowser } from "./lib.mts";

const ROOT = path.resolve(import.meta.dirname, "../..");
const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const NO_JS = process.argv.includes("--no-js");
const OUT = path.resolve(ROOT, arg("out") ?? "demo-site");
const PORT = Number(arg("port") ?? 4173);
const ORIGIN = `http://localhost:${PORT}`;

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css",
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".ico": "image/x-icon",
  ".woff2": "font/woff2", ".woff": "font/woff", ".txt": "text/plain; charset=utf-8", ".webmanifest": "application/manifest+json",
};

/** Resolves a request path like GitHub Pages: the file, then ".html", then "/index.html". */
function resolveFile(pathname: string): string | null {
  if (BASE_PATH && pathname !== BASE_PATH && !pathname.startsWith(`${BASE_PATH}/`)) return null;
  const rel = decodeURIComponent(pathname.slice(BASE_PATH.length)).replace(/^\/+/, "");
  const target = path.resolve(OUT, rel);
  if (target !== OUT && !target.startsWith(OUT + path.sep)) return null; // no path traversal
  const isFile = (f: string) => existsSync(f) && statSync(f).isFile();
  for (const c of [target, `${target}.html`, path.join(target, "index.html")]) if (isFile(c)) return c;
  return null;
}

const server = createServer((req, res) => {
  const file = resolveFile(new URL(req.url ?? "/", ORIGIN).pathname);
  const send = (status: number, f: string) => {
    res.writeHead(status, { "content-type": TYPES[path.extname(f)] ?? "application/octet-stream" });
    res.end(readFileSync(f));
  };
  if (file) send(200, file);
  else send(404, path.join(OUT, "404.html"));
});
await new Promise<void>((r) => server.listen(PORT, "127.0.0.1", r));

const failures: string[] = [];
const fail = (msg: string) => {
  failures.push(msg);
  console.error(`FAIL ${msg}`);
};
const ok = (msg: string) => console.log(`ok   ${msg}`);
const HYDRATION = /hydrat|did not match|Minified React error #(418|423|425)/i;

const browser = await launchBrowser();
try {
  const open = async (width: number, height: number) => {
    const context = await browser.newContext({ viewport: { width, height }, locale: "vi-VN", javaScriptEnabled: !NO_JS });
    const page = await context.newPage();
    const problems: string[] = [];
    page.on("pageerror", (e) => problems.push(`page error: ${e.message}`));
    page.on("console", (m) => {
      if (m.type() === "error" && HYDRATION.test(m.text())) problems.push(`console: ${m.text().slice(0, 160)}`);
    });
    return { context, page, problems };
  };
  const isDemo404 = (page: Page) => page.getByRole("heading", { name: /chưa có trong bản xem thử/i }).isVisible();

  // Main navigation of one role: every nav link that leads to a captured page opens that page.
  const checkNav = async (label: string, entry: string, width: number, height: number) => {
    const { context, page, problems } = await open(width, height);
    const res = await page.goto(`${ORIGIN}${BASE_PATH}${entry}`);
    if (res?.status() !== 200) return fail(`${label}: ${entry} answered ${res?.status()}`);
    await page.locator("nav a[href]:visible").first().waitFor({ timeout: 10_000 }).catch(() => {});
    const hrefs: string[] = await page.locator("nav a[href]:visible").evaluateAll((as) => [...new Set(as.map((a) => (a as HTMLAnchorElement).getAttribute("href") ?? ""))]);
    const targets = hrefs.filter((h) => h.startsWith(`${BASE_PATH}/`) && resolveFile(h.split(/[?#]/)[0]));
    if (targets.length < 3) return fail(`${label}: found only ${targets.length} navigation links with a captured page`);
    let clicked = 0;
    for (const href of targets) {
      await page.goto(`${ORIGIN}${BASE_PATH}${entry}`);
      await page.locator(`nav a[href="${href}"]:visible`).first().click();
      await page.waitForURL((u) => u.pathname.replace(/\.html$/, "") === href.replace(/\.html$/, ""), { timeout: 10_000 }).catch(() => {});
      const here = new URL(page.url()).pathname.replace(/\.html$/, "");
      if (here !== href.replace(/\.html$/, "")) fail(`${label}: clicking ${href} ended on ${here}`);
      else if (await isDemo404(page)) fail(`${label}: ${href} shows the demo 404 page`);
      else if (!(await page.waitForFunction(() => ((document.querySelector("main, [role=main]") as HTMLElement | null)?.innerText.trim().length ?? 0) >= 20, null, { timeout: 8000 }).then(() => true, () => false))) fail(`${label}: ${href} has an empty main area`);
      else clicked++;
    }
    ok(`${label}: ${clicked}/${targets.length} navigation links open their page`);
    if (!NO_JS) {
      // Hydration and widgets: a menu or dialog opens; a form is blocked with a notice.
      await page.goto(`${ORIGIN}${BASE_PATH}${entry}`);
      await page.waitForLoadState("networkidle").catch(() => {});
      const trigger = page.locator('button[aria-haspopup]:visible, button[aria-expanded="false"]:visible').first();
      if (await trigger.count()) {
        await trigger.click();
        const opened = await page.locator('[role="menu"]:visible, [role="dialog"]:visible, button[aria-expanded="true"]:visible').first().waitFor({ timeout: 4000 }).then(() => true, () => false);
        if (opened) ok(`${label}: a menu or dialog opens (page is interactive)`);
        else fail(`${label}: a menu or dialog did not open (hydration problem?)`);
      } else console.warn(`warn ${label}: no menu button found to test`);
    }
    if (problems.length) fail(`${label}: ${[...new Set(problems)].slice(0, 3).join(" | ")}`);
    await context.close();
  };

  // Landing: three role links.
  {
    const { context, page } = await open(375, 812);
    const res = await page.goto(`${ORIGIN}${BASE_PATH}/`);
    if (res?.status() !== 200) fail(`landing answered ${res?.status()}`);
    else {
      const hrefs = await page.locator(".demo-cards a").evaluateAll((as) => as.map((a) => a.getAttribute("href")));
      const missing = hrefs.filter((h) => !h || !resolveFile(h));
      if (hrefs.length !== 3 || missing.length) fail(`landing: role links ${JSON.stringify(hrefs)} (missing ${JSON.stringify(missing)})`);
      else ok("landing: three role links lead to captured pages");
    }
    await context.close();
  }

  // An unknown address gives the demo 404 page with status 404.
  {
    const { context, page } = await open(375, 812);
    const res = await page.goto(`${ORIGIN}${BASE_PATH}/staff/does-not-exist`);
    if (res?.status() === 404 && (await isDemo404(page))) ok("unknown address: demo 404 page");
    else fail("unknown address did not give the demo 404 page");
    await context.close();
  }

  await checkNav("owner (1280 px)", "/staff", 1280, 800);
  await checkNav("teacher (375 px)", "/teacher", 375, 812);
  await checkNav("parent (375 px)", "/portal", 375, 812);

  // Query screens saved as their own pages (QUERY_VARIANTS): the class page's tab links lead to them and they open without errors.
  {
    const { context, page, problems } = await open(1280, 800);
    const res = await page.goto(`${ORIGIN}${BASE_PATH}/staff/classes`);
    const classHref = res?.status() === 200 ? await page.locator('a[href*="/staff/classes/"]').evaluateAll((as) => as.map((a) => a.getAttribute("href") ?? "").find((h) => /\/staff\/classes\/[0-9a-f-]{36}(\.html)?$/.test(h))) : undefined;
    if (!classHref) fail("query screens: no class link on /staff/classes");
    else {
      await page.goto(`${ORIGIN}${classHref}`);
      for (const slug of ["tab-waiting", "tab-next-level"]) {
        const link = page.locator(`main a[href$="/${slug}"], main a[href$="/${slug}.html"]`).first();
        if (!(await link.waitFor({ timeout: 8000 }).then(() => true, () => false))) {
          fail(`query screens: the class page has no link to ${slug}`);
          continue;
        }
        await link.click();
        await page.waitForURL((u) => u.pathname.replace(/\.html$/, "").endsWith(`/${slug}`), { timeout: 10_000 }).catch(() => {});
        const tabSelected = await page.locator('main [aria-current="page"], main [aria-selected="true"]').filter({ hasText: slug === "tab-waiting" ? /chờ/i : /trình độ/i }).first().waitFor({ timeout: 8000 }).then(() => true, () => false);
        if (!new URL(page.url()).pathname.replace(/\.html$/, "").endsWith(`/${slug}`) || (await isDemo404(page))) fail(`query screens: ${slug} did not open (${page.url()})`);
        else if (!tabSelected) fail(`query screens: ${slug} opened but its tab is not the selected one`);
        else ok(`query screens: ${slug} opens from the class page with its tab selected`);
        await page.goto(`${ORIGIN}${classHref}`);
      }
    }
    if (problems.length) fail(`query screens: ${problems[0]}`);
    await context.close();
  }

  if (!NO_JS) {
    const { context, page, problems } = await open(1280, 800);
    await page.goto(`${ORIGIN}${BASE_PATH}/staff/leads/new`);
    await page.waitForLoadState("networkidle").catch(() => {});
    const url0 = page.url();
    const blocked = await page.evaluate(() => {
      const form = document.querySelector("main form") ?? document.querySelector("form");
      if (!form) return null;
      return !form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    const toast = await page.locator(".demo-toast:visible").waitFor({ timeout: 3000 }).then(() => true, () => false);
    if (blocked === null) fail("forms: no form found on /staff/leads/new");
    else if (!blocked || !toast || page.url() !== url0) fail("forms: a submit was not blocked with the demo notice");
    else ok("forms: a submit is blocked with the demo notice");
    if (problems.length) fail(`forms page: ${problems[0]}`);
    await context.close();
  }
} finally {
  await browser.close();
  server.close();
}

if (failures.length) {
  console.error(`\nSmoke test FAILED (${NO_JS ? "without scripts" : "with scripts"}): ${failures.length} problem(s).`);
  process.exit(1);
}
console.log(`\nSmoke test passed (${NO_JS ? "without scripts" : "with scripts"}).`);
