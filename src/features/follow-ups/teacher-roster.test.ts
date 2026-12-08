import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Spec 02 rule 5 / issue #118 AC6: nothing about overdue is ever shown on a teacher's roster. The
// teacher area and the roster, session and attendance code must not reach the overdue readers,
// follow-up tasks or tuition figures at all (the database gives a teacher no row either:
// tests/db/overdue-follow-ups.test.ts).
const ROOT = path.join(__dirname, "..", "..");
const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
const code = (f: string) => readFileSync(f, "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

const AREAS = ["app/teacher", "features/attendance", "features/classes", "features/teachers"];
const files = AREAS.flatMap((a) => walk(path.join(ROOT, a))).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
const FORBIDDEN = /overdue|follow[-_]?up|getTuitionOverdue|app_tuition_|listOverdue|@\/modules\/records\/(overdue|ledger)/i;

describe("teacher-facing code never touches overdue (#118 AC6)", () => {
  it("finds the files", () => {
    expect(files.length).toBeGreaterThan(10);
  });
  it.each(files.map((f) => path.relative(ROOT, f)))("%s", (rel) => {
    expect(code(path.join(ROOT, rel))).not.toMatch(FORBIDDEN);
  });
});
