import { describe, expect, it } from "vitest";
import { usageCsv, type PlatformUsageRow } from "./platform";

const row = (over: Partial<PlatformUsageRow> = {}): PlatformUsageRow => ({ tenantId: "t1", subdomain: "mau-a", branchCode: "CS1", month: "2026-12", count: 30, centerTotal: 42, ...over });

describe("usageCsv", () => {
  it("writes a header and one line per center, branch and month with the center's total", () => {
    expect(usageCsv([row(), row({ branchCode: "CS2", count: 12 })])).toBe(
      "tenant_id,subdomain,branch_code,month,active_students,center_total\nt1,mau-a,CS1,2026-12,30,42\nt1,mau-a,CS2,2026-12,12,42\n",
    );
  });
  it("quotes commas and neutralises spreadsheet formulas", () => {
    const out = usageCsv([row({ branchCode: 'A,"B"' }), row({ subdomain: "=cmd" })]);
    expect(out).toContain('"A,""B"""');
    expect(out).toContain("'=cmd");
  });
});
