import { mkdtempSync, mkdirSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEMO_FORMAT, FORMAT_FILE, SLUG_MAX, formatOf, sizeReport, assemble, prune, slugOf, stalePreviews } from "./demo-site.mts";

const put = (root: string, rel: string, text = rel) => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};
const tmp = () => mkdtempSync(path.join(tmpdir(), "demo-site-"));

describe("slugOf", () => {
  it("turns slashes and odd characters into dashes", () => {
    expect(slugOf("a/403-Demo_preview paths")).toBe("a-403-demo-preview-paths");
    expect(slugOf("ux/../x")).toBe("ux-x");
  });
  it("is URL safe, capped, and never empty", () => {
    const s = slugOf(`feature/${"x".repeat(200)}`);
    expect(s.length).toBeLessThanOrEqual(SLUG_MAX);
    expect(s).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
    expect(slugOf("///")).toBe("branch");
    expect(slugOf("../..")).toBe("branch");
  });
  it("is idempotent", () => {
    expect(slugOf(slugOf("a/42-Excel Import"))).toBe(slugOf("a/42-Excel Import"));
  });
});

describe("stalePreviews", () => {
  it("lists previews whose branch is gone", () => {
    expect(stalePreviews(["a-1-x", "b-2-y"], ["main", "a/1-x"])).toEqual(["b-2-y"]);
  });
});

describe("assemble and prune", () => {
  it("a main build keeps previews and drops old root files", () => {
    const site = tmp();
    put(site, "index.html", "old");
    put(site, "old-only.html");
    put(site, "preview/a-1/index.html", "preview");
    const built = tmp();
    put(built, "index.html", "new");
    assemble(site, built, "main");
    expect(readFileSync(path.join(site, "index.html"), "utf8")).toBe("new");
    expect(existsSync(path.join(site, "old-only.html"))).toBe(false);
    expect(readFileSync(path.join(site, "preview/a-1/index.html"), "utf8")).toBe("preview");
  });
  it("a preview build touches only its own folder", () => {
    const site = tmp();
    put(site, "index.html", "main");
    put(site, "preview/a-1/index.html", "old");
    put(site, "preview/b-2/index.html", "other");
    const built = tmp();
    put(built, "index.html", "fresh");
    put(built, "x.html");
    assemble(site, built, "preview", "a-1");
    expect(readFileSync(path.join(site, "index.html"), "utf8")).toBe("main");
    expect(readFileSync(path.join(site, "preview/a-1/index.html"), "utf8")).toBe("fresh");
    expect(readFileSync(path.join(site, "preview/b-2/index.html"), "utf8")).toBe("other");
  });
  it("refuses a main build that has its own preview/ folder, leaving the site untouched", () => {
    const site = tmp();
    put(site, "preview/a-1/index.html", "preview");
    const built = tmp();
    put(built, "preview/x.html");
    expect(() => assemble(site, built, "main")).toThrow(/preview/);
    expect(readFileSync(path.join(site, "preview/a-1/index.html"), "utf8")).toBe("preview");
  });
  it("a main build on an empty site (first run) creates the root", () => {
    const site = path.join(tmp(), "site");
    const built = tmp();
    put(built, "index.html", "new");
    assemble(site, built, "main");
    expect(readFileSync(path.join(site, "index.html"), "utf8")).toBe("new");
  });
  it("rejects a slug that could leave the preview folder", () => {
    expect(() => assemble(tmp(), tmp(), "preview", "../x")).toThrow();
  });
  it("prune removes only previews of branches that no longer exist", () => {
    const site = tmp();
    const fmt = JSON.stringify({ format: DEMO_FORMAT });
    put(site, `preview/a-1-x/${FORMAT_FILE}`, fmt);
    put(site, `preview/gone/${FORMAT_FILE}`, fmt);
    expect(prune(site, ["main", "a/1-x"])).toEqual(["gone"]);
    expect(readdirSync(path.join(site, "preview"))).toEqual(["a-1-x"]);
  });
});

describe("prune of old-format previews", () => {
  const marker = (root: string, rel: string, format: number) => put(root, rel, JSON.stringify({ format }));
  it("drops previews with a missing or older marker, even for open PRs, and keeps current ones and the root", () => {
    const site = tmp();
    put(site, "index.html");
    put(site, `${FORMAT_FILE}`, JSON.stringify({ format: 1 }));
    put(site, "preview/old-none/index.html");
    marker(site, `preview/old-one/${FORMAT_FILE}`, DEMO_FORMAT - 1);
    put(site, `preview/bad/${FORMAT_FILE}`, "not json");
    marker(site, `preview/fresh/${FORMAT_FILE}`, DEMO_FORMAT);
    marker(site, `preview/newer/${FORMAT_FILE}`, DEMO_FORMAT + 1);
    const removed = prune(site, ["old-none", "old-one", "bad", "fresh", "newer"]);
    expect(removed.sort()).toEqual(["bad", "old-none", "old-one"]);
    expect(readdirSync(path.join(site, "preview")).sort()).toEqual(["fresh", "newer"]);
    expect(existsSync(path.join(site, "index.html"))).toBe(true);
  });
  it("never drops the branch being deployed by the format rule", () => {
    const site = tmp();
    put(site, "preview/now/index.html");
    expect(prune(site, ["now"], "now")).toEqual([]);
    expect(existsSync(path.join(site, "preview/now/index.html"))).toBe(true);
  });
  it("still drops merged previews and tolerates a missing preview folder", () => {
    const site = tmp();
    expect(prune(site, [])).toEqual([]);
    marker(site, `preview/gone/${FORMAT_FILE}`, DEMO_FORMAT);
    expect(prune(site, [])).toEqual(["gone"]);
  });
  it("formatOf and sizeReport", () => {
    const site = tmp();
    marker(site, `preview/a/${FORMAT_FILE}`, DEMO_FORMAT);
    expect(formatOf(path.join(site, "preview/a"))).toBe(DEMO_FORMAT);
    expect(formatOf(path.join(site, "preview/none"))).toBe(0);
    expect(sizeReport(site)).toMatch(/Site total: .*MB\n- preview\/a: .*MB \(format 2\)/);
  });
});
