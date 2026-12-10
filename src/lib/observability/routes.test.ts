import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { routePattern, STAFF_ROUTE_PATTERNS } from "./routes";

function routeFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? routeFiles(p) : n === "route.ts" ? [p] : [];
  });
}

describe("routePattern", () => {
  it("maps a concrete path to its template", () => {
    expect(routePattern("/api/receipts/abc/pdf")).toBe("/api/receipts/[receiptId]/pdf");
    expect(routePattern("/api/import/jobs/1/rows/7?x=1")).toBe("/api/import/jobs/[jobId]/rows/[rowNumber]");
    expect(routePattern("/api/import/jobs/1/rows")).toBe("/api/import/jobs/[jobId]/rows");
  });

  it("maps anything unknown to other, so 1000 paths give one label", () => {
    const labels = new Set<string>();
    for (let i = 0; i < 1000; i++) labels.add(routePattern(`/api/nope/${i}/Nguyễn`));
    for (let i = 0; i < 1000; i++) labels.add(routePattern(`/api/receipts/a${i}/pdf/extra`));
    expect([...labels]).toEqual(["other"]);
  });

  it("lists every route that uses handleStaffRoute", () => {
    const found = routeFiles(join(process.cwd(), "src/app/api"))
      .filter((f) => readFileSync(f, "utf8").includes("handleStaffRoute(") || readFileSync(f, "utf8").includes("route-support"))
      .map((f) => f.split("src/app")[1]!.replace(/\/route\.ts$/, ""));
    const missing = found.filter((p) => !(STAFF_ROUTE_PATTERNS as readonly string[]).includes(p));
    expect(missing).toEqual([]);
  });
});
