import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/db", () => ({ analyzeTables: vi.fn() }));

import { ANALYZE_ROW_THRESHOLD, IMPORT_ANALYZE_TABLES, analyzeAfterLargeImport } from "./analyze";

describe("analyzeAfterLargeImport", () => {
  it("does nothing below the threshold", async () => {
    const analyze = vi.fn(async () => []);
    expect(await analyzeAfterLargeImport(ANALYZE_ROW_THRESHOLD - 1, analyze)).toBe(false);
    expect(analyze).not.toHaveBeenCalled();
  });

  it("analyzes the import tables at the threshold", async () => {
    const analyze = vi.fn(async () => []);
    expect(await analyzeAfterLargeImport(ANALYZE_ROW_THRESHOLD, analyze)).toBe(true);
    expect(analyze).toHaveBeenCalledWith(IMPORT_ANALYZE_TABLES);
  });

  it("logs and carries on when analyze throws or refuses a table", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await expect(analyzeAfterLargeImport(10_000, async () => { throw new Error("boom"); })).resolves.toBe(true);
    await expect(analyzeAfterLargeImport(10_000, async () => ["student"])).resolves.toBe(true);
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });
});
