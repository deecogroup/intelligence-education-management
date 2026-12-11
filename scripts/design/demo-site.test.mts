import { mkdtempSync, mkdirSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SLUG_MAX, assemble, prune, slugOf, stalePreviews } from "./demo-site.mts";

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
    put(site, "preview/a-1-x/index.html");
    put(site, "preview/gone/index.html");
    expect(prune(site, ["main", "a/1-x"])).toEqual(["gone"]);
    expect(readdirSync(path.join(site, "preview"))).toEqual(["a-1-x"]);
  });
});
