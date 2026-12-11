import { describe, expect, it } from "vitest";
import { parseUsageArgs, UsageUsageError } from "./usage-args.mts";

const T = "00000000-0000-4000-8000-0000000000a1";

describe("pnpm usage arguments", () => {
  it("report defaults to 12 months and takes --months", () => {
    expect(parseUsageArgs(["report"])).toEqual({ command: "report", months: 12 });
    expect(parseUsageArgs(["report", "--months", "6"])).toEqual({ command: "report", months: 6 });
    expect(parseUsageArgs(["report", "--months=24"])).toEqual({ command: "report", months: 24 });
  });
  it("report refuses a bad month count", () => {
    for (const bad of ["0", "-1", "abc", "61", "1.5", ""]) expect(() => parseUsageArgs(["report", "--months", bad]), bad).toThrow(UsageUsageError);
    expect(() => parseUsageArgs(["report", "--months"])).toThrow(UsageUsageError);
  });
  it("recalculate needs --month and takes an optional --tenant", () => {
    expect(parseUsageArgs(["recalculate", "--month", "2026-11"])).toEqual({ command: "recalculate", month: "2026-11", tenantId: null });
    expect(parseUsageArgs(["recalculate", "--month=2026-11", "--tenant", T])).toEqual({ command: "recalculate", month: "2026-11", tenantId: T });
  });
  it("recalculate refuses a missing or malformed month, a non-uuid tenant and repeated flags", () => {
    expect(() => parseUsageArgs(["recalculate"])).toThrow(UsageUsageError);
    expect(() => parseUsageArgs(["recalculate", "--month", "2026-13"])).toThrow(UsageUsageError);
    expect(() => parseUsageArgs(["recalculate", "--month", "2026-11-01"])).toThrow(UsageUsageError);
    expect(() => parseUsageArgs(["recalculate", "--month", "2026-11", "--tenant", "mau-a"])).toThrow(UsageUsageError);
    expect(() => parseUsageArgs(["recalculate", "--month", "2026-11", "--month", "2026-10"])).toThrow(UsageUsageError);
  });
  it("refuses an unknown command or flag", () => {
    expect(() => parseUsageArgs([])).toThrow(UsageUsageError);
    expect(() => parseUsageArgs(["wipe"])).toThrow(UsageUsageError);
    expect(() => parseUsageArgs(["report", "--tenant", T])).toThrow(UsageUsageError);
    expect(() => parseUsageArgs(["recalculate", "--month", "2026-11", "extra"])).toThrow(UsageUsageError);
  });
});
