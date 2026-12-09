import { describe, expect, it } from "vitest";
import { conversionPercent, countedEnrolments, mergeConversion, openLeads, stageCounts } from "./compute";
import type { SourceConversion } from "./types";

const src = (id: string | null, leads: number, enrolled: number, lost = 0, name: string | null = null): SourceConversion => ({ leadSourceId: id, systemKey: null, name, leads, enrolled, lost });

describe("sales dashboard helpers", () => {
  it("counts enrolments per the setting", () => {
    const k = { new: { enrolments: 3 }, renewal: { enrolments: 2 } };
    expect(countedEnrolments(k, "new_and_renewal")).toBe(5);
    expect(countedEnrolments(k, "new_only")).toBe(3);
  });
  it("conversion percent rounds and is null without leads", () => {
    expect(conversionPercent(3, 10)).toBe(30);
    expect(conversionPercent(1, 3)).toBe(33);
    expect(conversionPercent(2, 3)).toBe(67);
    expect(conversionPercent(0, 0)).toBeNull();
  });
  it("shows used stages, and an unused stage only when it holds leads", () => {
    const on = ["enquiry", "enrolled", "lost"] as const;
    const out = stageCounts([{ stage: "trial", n: 2 }, { stage: "enquiry", n: 1 }, { stage: "enquiry", n: 4 }], on);
    expect(out.map((s) => [s.stage, s.enabled, s.count])).toEqual([["enquiry", true, 5], ["trial", false, 2], ["enrolled", true, 0], ["lost", true, 0]]);
    expect(openLeads(out)).toBe(7);
  });
  it("merges sources, biggest first", () => {
    const out = mergeConversion([src("a", 2, 1, 0, "A"), src("b", 5, 2, 1, "B"), src("a", 1, 0, 1, "A"), src(null, 1, 0)]);
    expect(out.map((s) => [s.leadSourceId, s.leads, s.enrolled, s.lost])).toEqual([["b", 5, 2, 1], ["a", 3, 1, 1], [null, 1, 0, 0]]);
  });
});
