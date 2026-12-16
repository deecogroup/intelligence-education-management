import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import vi from "../../messages/vi.json";

// Static scan (CI guard, issue #442): every literal translation key used under src/ must exist in
// messages/vi.json. A missing key only shows up as MISSING_MESSAGE in the server log at run time.
// Handles `const t = useTranslations("ns")` / `await getTranslations("ns")` (also `{ namespace: "ns" }`)
// and `t("key")`, `t.rich("key")`, `t.raw("key")`, `t.has("key")`. Keys built at run time (template
// strings, variables) cannot be checked statically; they are skipped, and a file with a call whose
// key is not a literal is fine (template literals without `${}` count as literal keys). Translators
// passed as function params or component props are not checked (only local bindings are tracked).
// A name may be bound several times in one file (e.g. `t` for different namespaces); each call is
// resolved against the nearest preceding binding of that name, by position in the file.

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
  const bindings = new Map<string, { ns: string; pos: number }[]>();
  const bind = (name: string, ns: string, pos: number) => {
    if (!bindings.has(name)) bindings.set(name, []);
    bindings.get(name)!.push({ ns, pos });
  };
  for (const m of source.matchAll(/\b(?:const|let)\s+(\w+)\s*=\s*(?:await\s+)?(?:useTranslations|getTranslations)\(\s*(?:\{\s*(?:locale:[^,}]+,\s*)?namespace:\s*)?["']([^"'`]+)["']/g)) bind(m[1], m[2], m.index!);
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
      if (ns && names[i] && /^\w+$/.test(names[i])) bind(names[i], ns[1], m.index!);
    });
  }
  const missing: string[] = [];
  for (const [name, list] of bindings) {
    list.sort((x, y) => x.pos - y.pos);
    const re = new RegExp(`(?<![\\w.])${name}(?:\\.(?:rich|raw|has|markup))?\\(\\s*(["'\`])([A-Za-z][\\w.-]*)\\1`, "g");
    for (const m of source.matchAll(re)) {
      const key = m[2];
      let b = list[0];
      for (const x of list) if (x.pos < m.index!) b = x;
      const full = `${b.ns}.${key}`;
      if (!has(full) && !ALLOW_LIST.includes(full)) missing.push(`${rel}: ${full}`);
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

  it("resolves a call against the nearest preceding binding (self-check)", () => {
    const src = [
      `function A() { const t = useTranslations("commission"); t("filters.month"); }`,
      `function B() { const t = useTranslations("common"); t("filters.month"); }`,
    ].join("\n");
    expect(findMissing(path.join(SRC, "x.tsx"), src)).toEqual(["x.tsx: common.filters.month"]);
  });

  it("treats template literals without interpolation as literal keys (self-check)", () => {
    const src = "const t = useTranslations(\"commission\");\nt(`filters.nope`); t(`filters.${x}`);";
    expect(findMissing(path.join(SRC, "x.tsx"), src)).toEqual(["x.tsx: commission.filters.nope"]);
  });
});
