import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { checkRows, compareNames, normalizeName, parseDate, summarize, type CheckContext } from "./check";
import { suggestMapping } from "./mapping";
import { parseAllRows, type SheetRow } from "./parse";

// Fixtures in tests/fixtures/import are generated fake files (see its README).
const load = (name: string) => {
  const file = parseAllRows(`${name}.xlsx`, readFileSync(`tests/fixtures/import/${name}.xlsx`));
  const expected = JSON.parse(readFileSync(`tests/fixtures/import/${name}.expected.json`, "utf8")) as {
    rows: { sheetRow: number; duplicateOf: number | null; quirks: string[]; student: { fullName: string; dateOfBirth: string; parentPhone: string } }[];
  };
  return { ...file, mapping: suggestMapping(file.headers), expected: expected.rows };
};
const TODAY = "2026-12-07";
const ctx = (over: Partial<CheckContext> = {}): CheckContext => ({
  today: TODAY,
  userBranchIds: ["b1"],
  existing: [],
  takenCodes: new Set(),
  ...over,
});
const row = (rowNumber: number, ...cells: string[]): SheetRow => ({ rowNumber, cells });
const MAP = ["studentCode", "studentFullName", "parentPhone", "dateOfBirth", "studentStatus"] as const;

describe("parseDate", () => {
  it.each([
    ["27/01/2014", "2014-01-27"],
    ["7/1/2014", "2014-01-07"],
    ["7/1/14", "2014-01-07"],
    ["07-01-2014", "2014-01-07"],
    ["07.01.14", "2014-01-07"],
    ["2014-01-07", "2014-01-07"],
    ["41646", "2014-01-07"],
  ])("reads %s", (input, date) => {
    expect(parseDate(input, TODAY)).toEqual({ date, monthFirst: false });
  });

  it("reads a month-first date only when the day is over 12, and flags it", () => {
    expect(parseDate("1/27/2014", TODAY)).toEqual({ date: "2014-01-27", monthFirst: true });
  });

  it.each(["31/02/2014", "hôm qua", "2014", "13/13/2014", "", "99999999"])("refuses %j", (input) => {
    expect(parseDate(input, TODAY)).toBeNull();
  });

  it("puts two-digit years in the past", () => {
    expect(parseDate("1/1/98", TODAY)?.date).toBe("1998-01-01");
    expect(parseDate("1/1/26", TODAY)?.date).toBe("2026-01-01");
  });
});

describe("names", () => {
  it("compares names without case, accents or spacing", () => {
    expect(normalizeName("  VŨ  Anh Thiện ")).toBe(normalizeName("vu anh thien"));
    expect(compareNames(normalizeName("Nguyễn Văn An"), normalizeName("Nguyễn Văn Ân"))).toBe("same");
    expect(compareNames("nguyen van khanh", "nguyen van khang")).toBe("similar");
    expect(compareNames("nguyen van anh", "nguyen van an")).toBe("different");
    expect(compareNames("pham gia han", "pham gia bao")).toBe("different");
    expect(compareNames("tran thi mai", "tran mai")).toBe("similar");
    expect(compareNames("le minh khoa", "le thu ha")).toBe("different");
  });
});

describe("checkRows: values", () => {
  it("marks missing required fields and a bad parent phone as errors, with no default action", () => {
    const [a, b] = checkRows([row(5, "", "", "0100000001"), row(6, "", "Học Viên A", "12345")], [...MAP], ctx());
    expect(a.result).toBe("error");
    expect(a.problems).toContainEqual({ field: "studentFullName", code: "required", level: "error" });
    expect(a.action).toBeNull();
    expect(a.actions).toEqual(["skip"]);
    expect(b.problems).toContainEqual({ field: "parentPhone", code: "invalidPhone", level: "error" });
  });

  it("warns about odd optional values and leaves them out", () => {
    const [r] = checkRows([row(2, "", "học viên a", "+84 100 000 001", "1/1/2030", "bảo lưu?")], [...MAP], ctx());
    expect(r.result).toBe("warning");
    expect(r.data).toEqual({ studentFullName: "Học Viên A", parentPhone: "0100000001" });
    expect(r.problems.map((p) => p.code).sort()).toEqual(["futureDate", "unknownStatus"]);
    expect(r.action).toBe("create");
  });

  it("reads status words", () => {
    const [r] = checkRows([row(2, "", "A", "0100000001", "", "Đang học")], [...MAP], ctx());
    expect(r.data.studentStatus).toBe("enrolled");
    expect(r.result).toBe("ready");
  });

  it("refuses a student code already used in the center or repeated in the file", () => {
    const rows = checkRows(
      [row(2, "HV1", "A", "0100000001"), row(3, "HV2", "B", "0100000002"), row(4, "HV2", "C", "0100000003")],
      [...MAP],
      ctx({ takenCodes: new Set(["HV1"]) }),
    );
    expect(rows[0].problems).toContainEqual({ field: "studentCode", code: "codeTaken", level: "error" });
    expect(rows[1].result).toBe("ready");
    expect(rows[2].problems).toContainEqual({ field: "studentCode", code: "codeRepeated", level: "error", otherRow: 3 });
  });
});

describe("checkRows: duplicates and siblings", () => {
  const existing = [
    { guardianId: "g1", guardianPhone: "0100000009", studentId: "s1", studentBranchId: "b1", studentFullName: "Phạm Gia Bảo", studentCode: "HV9" },
    { guardianId: "g2", guardianPhone: "0100000008", studentId: "s2", studentBranchId: "b2", studentFullName: "Đỗ Minh Châu", studentCode: "HV8" },
  ];

  it("offers skip or fill for a likely duplicate in the user's branch, skip only in another branch", () => {
    const [own, other, sibling] = checkRows(
      [row(2, "", "PHAM GIA BAO", "0100000009"), row(3, "", "Đỗ Minh Châu", "0100 000 008"), row(4, "", "Phạm Gia Hân", "0100000009")],
      [...MAP],
      ctx({ existing }),
    );
    expect(own.problems).toContainEqual({ code: "likelyDuplicateStudent", level: "warning", studentId: "s1", studentCode: "HV9", branchId: "b1" });
    expect(own.actions).toEqual(["skip", "fill"]);
    expect(own.action).toBe("skip");
    expect(own.fillStudentId).toBe("s1");
    expect(other.problems).toContainEqual({ code: "likelyDuplicateStudent", level: "warning", studentId: undefined, studentCode: "HV8", branchId: "b2" });
    expect(other.actions).toEqual(["skip"]);
    expect(sibling.problems).toContainEqual({ code: "existingGuardian", level: "info" });
    expect(sibling.result).toBe("ready");
    expect(sibling.action).toBe("create");
  });

  it("finds the fixture's repeats and keeps siblings apart", () => {
    const f = load("hoc-vien-trung-lap");
    const rows = checkRows(f.rows, f.mapping, ctx());
    const byRow = new Map(rows.map((r) => [r.rowNumber, r]));
    for (const e of f.expected) {
      const r = byRow.get(e.sheetRow)!;
      const dup = r.problems.find((p) => p.code === "likelyDuplicateRow" || p.code === "possibleDuplicateRow");
      if (e.duplicateOf) {
        expect(dup, `row ${e.sheetRow}`).toBeDefined();
        expect(dup!.otherRow).toBe(e.duplicateOf);
        expect(r.action).toBe("skip");
      } else {
        expect(dup, `row ${e.sheetRow}`).toBeUndefined();
      }
    }
    const siblings = f.expected.filter((e) => e.quirks.includes("sibling-shares-parent-phone")).map((e) => e.sheetRow);
    const flagged = rows.filter((r) => r.problems.some((p) => p.code === "siblingRow")).map((r) => r.rowNumber);
    expect(flagged.length).toBeGreaterThan(0);
    for (const n of flagged) expect(siblings).toContain(n);

    const s = summarize(rows, { userBranchIds: ["b1"], existingGuardianPhones: new Set() });
    expect(s.total).toBe(f.expected.length);
    expect(s.duplicate).toBe(f.expected.filter((e) => e.duplicateOf).length);
    expect(s.siblingsLinked).toBe(flagged.length);
    expect(s.blocking).toBe(0);
  });

  it("reads every date and phone format of the messy fixture", () => {
    const f = load("hoc-vien-dinh-dang-lon-xon");
    const rows = checkRows(f.rows, f.mapping, ctx());
    for (const e of f.expected) {
      const r = rows.find((x) => x.rowNumber === e.sheetRow)!;
      expect(r.data.parentPhone, `row ${e.sheetRow}`).toBe(e.student.parentPhone);
      expect(r.data.dateOfBirth, `row ${e.sheetRow}`).toBe(e.student.dateOfBirth);
      expect(r.result, `row ${e.sheetRow}`).not.toBe("error");
    }
  });

  it("checks 5,000 rows quickly", () => {
    const rows = Array.from({ length: 5000 }, (_, i) =>
      row(i + 2, "", `Học Viên Số ${i}`, `0100${String(i % 2500).padStart(6, "0")}`, "01/02/2015", "Đang học"),
    );
    const started = performance.now();
    const out = checkRows(rows, [...MAP], ctx());
    expect(out).toHaveLength(5000);
    expect(performance.now() - started).toBeLessThan(5000);
  });
});
