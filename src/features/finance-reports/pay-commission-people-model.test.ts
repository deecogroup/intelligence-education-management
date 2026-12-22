import { describe, expect, it } from "vitest";
import {
  buildCommissionPeoplePanel,
  buildPayPeoplePanel,
  PEOPLE_PANEL_LIMIT,
  type CommissionPersonDbRow,
  type PayPersonDbRow,
} from "./pay-commission-people-model";

// Issue #414: per-person panels of the pay and commission report. Generated ids and obviously fake names.
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const pay = (n: number, month: string, approvedVnd: number, draftVnd = 0, extra: Partial<PayPersonDbRow> = {}): PayPersonDbRow => ({
  personId: id(n),
  name: `Giáo viên Mẫu ${n}`,
  month,
  approvedVnd,
  approvedStatementCount: approvedVnd !== 0 ? 1 : 0,
  draftVnd,
  draftStatementCount: draftVnd !== 0 ? 1 : 0,
  unpricedLineCount: 0,
  ...extra,
});

const com = (n: number, month: string, approvedVnd: number, draftVnd = 0, unfiledVnd = 0): CommissionPersonDbRow => ({
  personId: id(n),
  name: `Tư vấn viên Mẫu ${n}`,
  month,
  approvedVnd,
  approvedStatementCount: approvedVnd !== 0 ? 1 : 0,
  draftVnd,
  draftStatementCount: draftVnd !== 0 ? 1 : 0,
  unfiledVnd,
  unfiledLineCount: unfiledVnd !== 0 ? 1 : 0,
});

describe("buildPayPeoplePanel (#414)", () => {
  it("adds up each teacher's months, ranks by approved pay only, and keeps drafts apart", () => {
    const panel = buildPayPeoplePanel([pay(1, "2020-01", 3_000_000), pay(1, "2020-02", 0, 2_000_000), pay(2, "2020-01", 4_000_000), pay(3, "2020-02", 0, 9_000_000)]);
    expect(panel.kind).toBe("teacher");
    expect(panel.all.map((p) => [p.rank, p.name, p.approvedVnd, p.provisionalVnd, p.provisional])).toEqual([
      [1, "Giáo viên Mẫu 2", 4_000_000, 0, false],
      [2, "Giáo viên Mẫu 1", 3_000_000, 2_000_000, true],
      // A large draft never lifts a teacher above an approved amount.
      [3, "Giáo viên Mẫu 3", 0, 9_000_000, true],
    ]);
    expect(panel.totalApprovedVnd).toBe(7_000_000);
    expect(panel.totalProvisionalVnd).toBe(11_000_000);
    expect(panel.all.map((p) => p.sharePercent)).toEqual([57, 43, 0]);
    expect(panel.rest).toBeNull();
    expect(panel.personCount).toBe(3);
  });

  it("cuts to the top N (default 6) and sums the rest, shares from the same integers", () => {
    const rows = Array.from({ length: 9 }, (_, i) => pay(i + 1, "2020-01", (i + 1) * 1_000_000, i === 0 ? 500_000 : 0));
    const panel = buildPayPeoplePanel(rows);
    expect(PEOPLE_PANEL_LIMIT).toBe(6);
    expect(panel.top).toHaveLength(6);
    expect(panel.top.map((p) => p.approvedVnd)).toEqual([9, 8, 7, 6, 5, 4].map((m) => m * 1_000_000));
    expect(panel.rest).toEqual({ count: 3, approvedVnd: 6_000_000, provisionalVnd: 500_000, provisional: true, sharePercent: 13 });
    expect(panel.top.reduce((n, p) => n + p.approvedVnd, 0) + panel.rest!.approvedVnd).toBe(panel.totalApprovedVnd);
    expect(buildPayPeoplePanel(rows, 2).rest!.count).toBe(7);
  });

  it("counts unpriced draft lines as provisional without an amount", () => {
    const panel = buildPayPeoplePanel([pay(1, "2020-02", 0, 0, { unpricedLineCount: 2, draftStatementCount: 1 })]);
    expect(panel.all[0]).toMatchObject({ provisional: true, provisionalVnd: 0, unpricedLineCount: 2, sharePercent: null });
  });

  it("allows a negative total (a deduction) and shows no share then", () => {
    const panel = buildPayPeoplePanel([pay(1, "2020-01", -200_000), pay(2, "2020-01", 100_000)]);
    expect(panel.totalApprovedVnd).toBe(-100_000);
    expect(panel.all.map((p) => p.sharePercent)).toEqual([null, null]);
  });

  it("orders ties by provisional amount, then name, and is stable; an unreadable name stays null", () => {
    const panel = buildPayPeoplePanel([
      { ...pay(3, "2020-01", 1_000_000), name: null },
      pay(2, "2020-01", 1_000_000),
      pay(1, "2020-01", 1_000_000, 10),
    ]);
    expect(panel.all.map((p) => p.name)).toEqual(["Giáo viên Mẫu 1", null, "Giáo viên Mẫu 2"]);
  });

  it("an empty read is an empty panel", () => {
    expect(buildPayPeoplePanel([])).toEqual({ kind: "teacher", top: [], rest: null, all: [], totalApprovedVnd: 0, totalProvisionalVnd: 0, personCount: 0 });
  });

  it("carries no person id anywhere in the panel", () => {
    const panel = buildPayPeoplePanel(Array.from({ length: 8 }, (_, i) => pay(i + 1, "2020-01", 1_000 * (i + 1))));
    const text = JSON.stringify(panel);
    for (let i = 1; i <= 8; i++) expect(text).not.toContain(id(i));
    expect(text).not.toMatch(/personId|userId|teacherId/);
  });
});

describe("buildCommissionPeoplePanel (#414)", () => {
  it("provisional = draft + not yet on a statement; approved alone is ranked and shared", () => {
    const panel = buildCommissionPeoplePanel([com(1, "2020-01", 600_000), com(1, "2020-02", 0, 100_000, 50_000), com(2, "2020-01", 400_000, 0, 0), com(2, "2020-02", 0, 0, 70_000)]);
    expect(panel.kind).toBe("salesperson");
    expect(panel.all.map((p) => [p.name, p.approvedVnd, p.provisionalVnd, p.provisional, p.sharePercent, p.unpricedLineCount])).toEqual([
      ["Tư vấn viên Mẫu 1", 600_000, 150_000, true, 60, 0],
      ["Tư vấn viên Mẫu 2", 400_000, 70_000, true, 40, 0],
    ]);
    expect(panel.totalProvisionalVnd).toBe(220_000);
  });

  it("carries no salesperson id", () => {
    const text = JSON.stringify(buildCommissionPeoplePanel([com(1, "2020-01", 1), com(2, "2020-01", 2)], 1));
    expect(text).not.toContain(id(1));
    expect(text).not.toContain(id(2));
  });
});
