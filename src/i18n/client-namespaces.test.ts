import fs from "node:fs";
import path from "node:path";
import tsc from "typescript";
import { describe, expect, it } from "vitest";
import vi from "../../messages/vi.json";
import { CLIENT_NAMESPACES as REGISTRY, pickClientMessages } from "./client-namespaces";

const CLIENT_NAMESPACES: Record<string, readonly string[]> = REGISTRY;

const SRC = path.resolve(__dirname, "..");

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(e.name) && !/\.(test|spec)\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

const cache = new Map<string, string>();
const read = (f: string) => {
  let s = cache.get(f);
  if (s === undefined) cache.set(f, (s = fs.readFileSync(f, "utf8")));
  return s;
};

function resolve(from: string, spec: string): string | null {
  const base = spec.startsWith("@/") ? path.join(SRC, spec.slice(2)) : spec.startsWith(".") ? path.resolve(path.dirname(from), spec) : null;
  if (!base) return null;
  for (const c of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")]) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c;
  }
  return null;
}

const isClient = (f: string) => /^\s*(\/\/.*\n|\/\*[\s\S]*?\*\/\s*)*["']use client["']/.test(read(f));

function reach(roots: string[]): Set<string> {
  const queue = [...roots];
  const seen = new Set(queue);
  while (queue.length) {
    const f = queue.pop()!;
    for (const m of read(f).matchAll(/(?:from|import\()\s*["']([^"']+)["']/g)) {
      const r = resolve(f, m[1]);
      if (r && !seen.has(r)) {
        seen.add(r);
        queue.push(r);
      }
    }
  }
  return seen;
}

const APP = path.join(SRC, "app");
const areas = Object.keys(CLIENT_NAMESPACES);

/** The registered area a file under src/app belongs to: the deepest listed directory above it. */
function ownerOf(file: string): string {
  const rel = path.relative(APP, path.dirname(file)).split(path.sep).join("/");
  return areas.filter((a) => a === "" || rel === a || rel.startsWith(`${a}/`)).sort((x, y) => y.length - x.length)[0];
}

const MERGE_PROVIDER = path.join(SRC, "i18n", "merge-client-messages.tsx");

/** Namespaces the client components of one area use: client files reachable from its files, plus what they import. */
function usedBy(area: string) {
  const own = walk(APP).filter((f) => ownerOf(f) === area);
  const client = [...reach(own)].filter(isClient);
  const used = new Set<string>();
  const unsupported: string[] = [];
  for (const f of reach(client)) {
    if (f === MERGE_PROVIDER) continue; // forwards the parent's messages as a whole; reads no namespace
    for (const m of read(f).matchAll(/\buse(?:Translations|Messages)\(\s*([^)]*)\)/g)) {
      const lit = /^["']([^"'`]+)["']/.exec(m[1].trim());
      if (m[0].startsWith("useMessages") || !lit) unsupported.push(`${path.relative(SRC, f)}: ${m[0]}`);
      else used.add(lit[1].split(".")[0]);
    }
  }
  return { used: [...used].sort(), unsupported };
}

describe("client message namespaces", () => {
  // The scan follows only "@/" and relative imports. Any other alias would hide a client file
  // (and its useTranslations calls) from it, so every such import in src must resolve, and
  // "@/*" must stay the only alias in tsconfig.
  it("every local import resolves, so the scan sees every client file", () => {
    const unresolved: string[] = [];
    for (const f of walk(SRC)) {
      for (const m of read(f).matchAll(/(?:from|import\()\s*["']((?:@\/|\.\.?\/)[^"']+)["']/g)) {
        if (/\.(css|json|svg|png|jpe?g|woff2?)$/.test(m[1])) continue;
        if (!resolve(f, m[1])) unresolved.push(`${path.relative(SRC, f)}: ${m[1]}`);
      }
    }
    expect(unresolved).toEqual([]);
  });

  it("tsconfig has no path alias other than @/*", () => {
    const cfg = tsc.parseConfigFileTextToJson("tsconfig.json", fs.readFileSync(path.join(SRC, "..", "tsconfig.json"), "utf8")).config;
    expect(Object.keys(cfg.compilerOptions.paths ?? {})).toEqual(["@/*"]);
  });

  it.each(areas.map((a) => [a || "(root)", a]))("area %s has a layout that provides it", (_name, area) => {
    const layout = path.join(APP, area, "layout.tsx");
    expect(fs.existsSync(layout), `${layout} is missing`).toBe(true);
    expect(read(layout)).toContain(`<ClientMessages area="${area}">`);
  });

  it.each(areas.map((a) => [a || "(root)", a]))("area %s lists exactly the namespaces its client components use", (_name, area) => {
    const { used, unsupported } = usedBy(area);
    expect(unsupported, "pass a literal namespace to useTranslations in client components").toEqual([]);
    // Nested providers add to the ones above (MergeClientMessages): list only what no ancestor area sends.
    const inherited = new Set(areas.filter((a) => a !== area && (a === "" || area.startsWith(`${a}/`))).flatMap((a) => CLIENT_NAMESPACES[a]));
    expect([...CLIENT_NAMESPACES[area]].sort(), "update CLIENT_NAMESPACES in src/i18n/client-namespaces.ts").toEqual(used.filter((n) => !inherited.has(n)));
  });

  it("only names namespaces that exist in the catalogue", () => {
    for (const ns of Object.values(CLIENT_NAMESPACES).flat()) expect(vi, ns).toHaveProperty(ns);
  });

  it("picks only the listed namespaces", () => {
    for (const area of areas) expect(Object.keys(pickClientMessages(vi, area)).sort()).toEqual([...CLIENT_NAMESPACES[area]].sort());
  });

  it("rejects an unknown area", () => {
    expect(() => pickClientMessages(vi, "nope")).toThrow();
  });
});
