import { describe, expect, it } from "vitest";
import { resultKind, toResult, type ResultRow } from "./format";

const row = (o: Partial<ResultRow> = {}): ResultRow => ({
  assessment_id: "a1",
  kind: "mid_course",
  assessed_on: "2026-11-20",
  class_id: "c1",
  class_code: "L1",
  class_name: "Lớp mẫu",
  score: "7.50",
  max_score: "10.00",
  scale: "Thang điểm 10 (mẫu)",
  level: " Sơ cấp 2 ",
  teacher_comment: "Tiến bộ đều (mẫu).",
  ...o,
});

describe("toResult", () => {
  it("formats numeric strings with the decimal comma and no float math", () => {
    expect(toResult(row())).toMatchObject({ score: "7,5", maxScore: "10", scale: "Thang điểm 10 (mẫu)", level: "Sơ cấp 2", date: "2026-11-20" });
    expect(toResult(row({ score: "8.25", max_score: "9999.99" }))).toMatchObject({ score: "8,25", maxScore: "9999,99" });
    expect(toResult(row({ score: "0.00" })).score).toBe("0");
  });
  it("keeps a missing score, level and comment as null", () => {
    expect(toResult(row({ score: null, level: "  ", teacher_comment: null }))).toMatchObject({ score: null, level: null, comment: null });
  });
  it("keeps a missing class name (LEFT JOIN) as null", () => {
    expect(toResult(row({ class_name: null })).className).toBeNull();
    expect(toResult(row({ class_name: "  " })).className).toBeNull();
    expect(toResult(row({ class_name: " Lớp A " })).className).toBe("Lớp A");
  });
  it("reads a Date column as a plain day", () => {
    expect(toResult(row({ assessed_on: new Date("2026-11-20T00:00:00Z") })).date).toBe("2026-11-20");
  });
  it("never trusts an unknown kind or a malformed score", () => {
    expect(resultKind("placement")).toBeNull();
    expect(toResult(row({ kind: "placement", score: "abc" }))).toMatchObject({ kind: null, score: null });
  });
});
