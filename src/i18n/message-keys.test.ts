import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import vi from "../../messages/vi.json";

// Static scan (CI guard, issue #442): every literal translation key used under src/ must exist in
// messages/vi.json. A missing key only shows up as MISSING_MESSAGE in the server log at run time.
// Handles `const t = useTranslations("ns")` / `await getTranslations("ns")` (also `{ namespace: "ns" }`)
// and `t("key")`, `t.rich("key")`, `t.raw("key")`, `t.has("key")`. Keys built at run time (template
// strings, variables) cannot be checked statically; they are skipped, and a file with a call whose
// key is not a literal is fine. Names bound to a translator in a file are tracked per file; a name
// bound to several different namespaces in one file is checked against each binding's scope only
// when the binding is unique, otherwise the key must resolve in at least one of them.

const SRC = path.resolve(__dirname, "..");

/** Keys that are only referenced dynamically or by a non-literal path, listed on purpose. Keep empty if possible. */
const ALLOW_LIST: readonly string[] = [];

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.tsx?$/.test(e.name) && !/\.(test|spec)\.tsx?$/.test(e.name)) out.push(p);
  }
  return out;
}

function has(full: string): boolean {
  let node: unknown = vi;
  for (const part of full.split(".")) {
    if (!node || typeof node !== "object" || !(part in node)) return false;
    node = (node as Record<string, unknown>)[part];
  }
  return typeof node === "string" || (node !== null && typeof node === "object");
}

export function findMissing(file: string, source: string): string[] {
  const rel = path.relative(SRC, file);
  const bindings = new Map<string, Set<string>>();
  const bind = (name: string, ns: string) => {
    if (!bindings.has(name)) bindings.set(name, new Set());
    bindings.get(name)!.add(ns);
  };
  for (const m of source.matchAll(/\b(?:const|let)\s+(\w+)\s*=\s*(?:await\s+)?(?:useTranslations|getTranslations)\(\s*(?:\{\s*(?:locale:[^,}]+,\s*)?namespace:\s*)?["']([^"'`]+)["']/g)) bind(m[1], m[2]);
  // `const [a, t] = await Promise.all([x(), getTranslations("ns")])`: pair names with elements by position.
  for (const m of source.matchAll(/\bconst\s+\[([^\]]*)\]\s*=\s*await\s+Promise\.all\(\[([\s\S]*?)\]\)/g)) {
    const names = m[1].split(",").map((n) => n.trim());
    const items: string[] = [];
    let depth = 0;
    let cur = "";
    for (const ch of m[2]) {
      if ("([{".includes(ch)) depth++;
      if (")]}".includes(ch)) depth--;
      if (ch === "," && depth === 0) {
        items.push(cur);
        cur = "";
      } else cur += ch;
    }
    items.push(cur);
    items.forEach((item, i) => {
      const ns = /(?:useTranslations|getTranslations)\(\s*["']([^"'`]+)["']/.exec(item);
      if (ns && names[i] && /^\w+$/.test(names[i])) bind(names[i], ns[1]);
    });
  }
  const missing: string[] = [];
  for (const [name, nss] of bindings) {
    const re = new RegExp(`(?<![\\w.])${name}(?:\\.(?:rich|raw|has|markup))?\\(\\s*(["'])([A-Za-z][\\w.-]*)\\1`, "g");
    for (const m of source.matchAll(re)) {
      const key = m[2];
      const ok = [...nss].some((ns) => has(`${ns}.${key}`));
      if (!ok && !ALLOW_LIST.some((a) => nss.size && [...nss].some((ns) => `${ns}.${key}` === a))) {
        missing.push(`${rel}: ${[...nss].map((ns) => `${ns}.${key}`).join(" | ")}`);
      }
    }
  }
  return missing;
}

describe("message keys used in code", () => {
  it("every literal translation key under src/ exists in messages/vi.json", () => {
    const missing = walk(SRC).flatMap((f) => findMissing(f, fs.readFileSync(f, "utf8")));
    expect(missing).toEqual([]);
  });

  it("detects a missing key (self-check)", () => {
    const src = `const t = useTranslations("commission");\nt("filters.month"); t("filters.nope");`;
    expect(findMissing(path.join(SRC, "x.tsx"), src)).toEqual(["x.tsx: commission.filters.nope"]);
  });
});
