import { describe, expect, it, vi } from "vitest";
import type { StaffContext } from "@/lib/auth";

vi.mock("server-only", () => ({}));
vi.mock("@/db", () => ({ withTenant: vi.fn() }));

import { ANALYZE_ROW_THRESHOLD, analyzeAfterLargeImport } from "./analyze";

const ctx = { actorType: "user" } as StaffContext;

describe("analyzeAfterLargeImport", () => {
  it("does nothing below the threshold", async () => {
    const analyze = vi.fn(async () => {});
    expect(await analyzeAfterLargeImport(ctx, ANALYZE_ROW_THRESHOLD - 1, analyze)).toBe(false);
    expect(analyze).not.toHaveBeenCalled();
  });

  it("runs at the threshold, as the staff user who imported", async () => {
    const analyze = vi.fn(async () => {});
    expect(await analyzeAfterLargeImport(ctx, ANALYZE_ROW_THRESHOLD, analyze)).toBe(true);
    expect(analyze).toHaveBeenCalledExactlyOnceWith(ctx);
  });

  it("logs and carries on when it fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const boom = async () => { throw new Error("boom"); };
    await expect(analyzeAfterLargeImport(ctx, 10_000, boom)).resolves.toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
