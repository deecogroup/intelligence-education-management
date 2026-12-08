import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { buildImportFixtures, fixtureFiles } from "./import-fixtures";
import { fakeName, stripAccents } from "./names";
import { fakeStudents } from "./people";
import { fakePhone, formatPhone, isFakePhone, PHONE_STYLES } from "./phone";
import { createRng, DEFAULT_SEED, deriveSeed, parseSeed } from "./random";
import { excelSerial, writeXlsx } from "./xlsx";

describe("random", () => {
  it("repeats the same sequence for the same seed", () => {
    const a = createRng(42);
    const b = createRng(42);
    const seqA = Array.from({ length: 50 }, () => a.next());
    expect(Array.from({ length: 50 }, () => b.next())).toEqual(seqA);
    expect(seqA.every((x) => x >= 0 && x < 1)).toBe(true);
    const c = createRng(43);
    expect(Array.from({ length: 50 }, () => c.next())).not.toEqual(seqA);
  });

  it("keeps int within bounds", () => {
    const r = createRng(1);
    for (let i = 0; i < 1000; i++) {
      const n = r.int(3, 5);
      expect(n >= 3 && n <= 5 && Number.isInteger(n)).toBe(true);
    }
  });

  it("derives different streams per label and parses seeds", () => {
    expect(deriveSeed(1, "a")).not.toBe(deriveSeed(1, "b"));
    expect(deriveSeed(1, "a")).toBe(deriveSeed(1, "a"));
    expect(parseSeed(undefined, 7)).toBe(7);
    expect(parseSeed(" ", 7)).toBe(7);
    expect(parseSeed("123", 7)).toBe(123);
    expect(parseSeed("demo", 7)).toBe(parseSeed("demo", 8));
    // Numbers past 32 bits are hashed, so they do not wrap onto small seeds.
    expect(parseSeed(String(2 ** 32 + 5), 7)).not.toBe(5);
  });
});

describe("fake phones", () => {
  it("are 10 digits in the 0100 range", () => {
    expect(fakePhone(0)).toBe("0100000000");
    expect(fakePhone(999_999)).toBe("0100999999");
    expect(() => fakePhone(1_000_000)).toThrow();
    expect(() => fakePhone(-1)).toThrow();
  });

  it("are recognised however they are written", () => {
    const p = fakePhone(12_345);
    for (const style of PHONE_STYLES) expect(isFakePhone(formatPhone(p, style)), style).toBe(true);
    expect(isFakePhone("84100012345")).toBe(true);
  });

  it("never match real Vietnamese mobile or landline prefixes", () => {
    for (const real of ["0912345678", "0381234567", "0281234567", "+84 912 345 678", "912345678", "0101234567"]) {
      expect(isFakePhone(real), real).toBe(false);
    }
  });
});

describe("fake names", () => {
  it("look Vietnamese and are deterministic", () => {
    const n = fakeName(createRng(5), "female");
    expect(n.fullName.split(" ")).toHaveLength(3);
    expect(fakeName(createRng(5), "female")).toEqual(n);
  });

  it("strips accents", () => {
    expect(stripAccents("Đặng Thị Hằng")).toBe("Dang Thi Hang");
  });

  it("gives siblings the same parent phone and family name", () => {
    const students = fakeStudents(createRng(9), 200);
    const byPhone = new Map<string, typeof students>();
    for (const s of students) byPhone.set(s.parentPhone, [...(byPhone.get(s.parentPhone) ?? []), s]);
    const families = [...byPhone.values()].filter((g) => g.length > 1);
    expect(families.length).toBeGreaterThan(0);
    for (const g of families) {
      expect(new Set(g.map((s) => s.fullName.split(" ")[0])).size).toBe(1);
      expect(new Set(g.map((s) => s.parentName)).size).toBe(1);
    }
    expect(students.every((s) => isFakePhone(s.parentPhone))).toBe(true);
  });
});

describe("xlsx writer", () => {
  it("writes sheets, shared strings, dates and merged cells", () => {
    const bytes = writeXlsx([
      { name: "Học viên", rows: [["Họ & tên", "Ngày sinh"], ["An", { date: excelSerial(2015, 3, 1) }], [1, null]], merges: ["A1:B1"] },
      { name: "Khác", rows: [["x"]] },
    ]);
    const files = unzipSync(bytes);
    const text = (n: string) => strFromU8(files[n]);
    expect(text("xl/workbook.xml")).toContain('name="Học viên"');
    expect(text("xl/sharedStrings.xml")).toContain("Họ &amp; tên");
    expect(text("xl/worksheets/sheet1.xml")).toContain('<mergeCell ref="A1:B1"/>');
    expect(text("xl/worksheets/sheet1.xml")).toContain(`<c r="B2" s="1"><v>${excelSerial(2015, 3, 1)}</v></c>`);
    expect(files["xl/worksheets/sheet2.xml"]).toBeDefined();
    expect(writeXlsx([{ name: "a", rows: [["x"]] }])).toEqual(writeXlsx([{ name: "a", rows: [["x"]] }]));
  });

  it("writes VND amounts as numbers with the thousands-separator style, only when used", () => {
    const files = unzipSync(writeXlsx([{ name: "a", rows: [[{ vnd: 1_500_000 }, 7]] }]));
    expect(strFromU8(files["xl/worksheets/sheet1.xml"])).toContain('<c r="A1" s="2"><v>1500000</v></c>');
    expect(strFromU8(files["xl/worksheets/sheet1.xml"])).toContain('<c r="B1"><v>7</v></c>');
    const styles = strFromU8(files["xl/styles.xml"]);
    expect(styles).toContain('<cellXfs count="3">');
    expect(styles).toContain('numFmtId="3"');
    const plain = unzipSync(writeXlsx([{ name: "a", rows: [[1]] }]));
    expect(strFromU8(plain["xl/styles.xml"])).toContain('<cellXfs count="2">');
  });

  it("computes Excel serial dates", () => {
    expect(excelSerial(1900, 3, 1)).toBe(61);
    expect(excelSerial(2026, 1, 1)).toBe(46023);
  });
});

describe("import fixtures", () => {
  const fixtures = buildImportFixtures();

  it("are identical for the same seed and differ for another", () => {
    const a = fixtureFiles(DEFAULT_SEED);
    expect(fixtureFiles(DEFAULT_SEED)).toEqual(a);
    expect(fixtureFiles(1)[0].bytes).not.toEqual(a[0].bytes);
  });

  const dir = path.resolve(__dirname, "../../../tests/fixtures/import");

  it("match the committed files (run pnpm seed:fixtures after a change)", () => {
    for (const f of fixtureFiles()) {
      expect(new Uint8Array(readFileSync(path.join(dir, f.name))), f.name).toEqual(f.bytes);
    }
  });

  it("are the only files in the fixtures folder (no real customer files)", () => {
    const generated = fixtureFiles().map((f) => f.name);
    expect(readdirSync(dir).filter((n) => !n.startsWith(".")).sort()).toEqual([...generated, "README.md"].sort());
  });

  it("are byte-identical in every time zone", () => {
    const original = process.env.TZ;
    try {
      process.env.TZ = "UTC";
      const utc = fixtureFiles();
      for (const tz of ["Asia/Ho_Chi_Minh", "America/Los_Angeles", "Pacific/Kiritimati"]) {
        process.env.TZ = tz;
        expect(fixtureFiles(), tz).toEqual(utc);
      }
    } finally {
      if (original === undefined) delete process.env.TZ;
      else process.env.TZ = original;
    }
  });

  it("describe every data row of the first sheet", () => {
    for (const f of fixtures) {
      const rows = f.sheets[0].rows;
      for (const e of f.expected) {
        const cells = rows[e.sheetRow - 1];
        expect(cells?.some((c) => c !== null && c !== ""), `${f.fileName} row ${e.sheetRow}`).toBe(true);
        expect(f.headerRows).not.toContain(e.sheetRow);
      }
    }
  });

  it("use only fake phone numbers", () => {
    for (const f of fixtures) {
      for (const sheet of f.sheets) {
        for (const row of sheet.rows) {
          for (const cell of row) {
            if (typeof cell !== "string" && typeof cell !== "number") continue;
            const text = String(cell);
            // Anything shaped like a phone number (9 to 11 digits once separators go).
            if (/^\d{9,11}$/.test(text.replace(/[\s.\-()+]/g, ""))) {
              expect(isFakePhone(text), `${f.fileName}: ${text}`).toBe(true);
            }
          }
        }
      }
      for (const e of f.expected) expect(isFakePhone(e.student.parentPhone)).toBe(true);
    }
  });

  it("has the messy cases import tests rely on", () => {
    const [merged, mixed, dups] = fixtures;
    expect(merged.sheets[0].merges).toContain("B4:E4");
    expect(merged.headerRows).toEqual([4, 5]);
    const quirks = new Set(mixed.expected.flatMap((e) => e.quirks));
    for (const q of ["dob-excel-date", "dob-dd/mm/yyyy", "dob-yyyy-mm-dd", "phone-noZero", "phone-intl", "money-trieu-shorthand"]) {
      expect(quirks, q).toContain(q);
    }
    const repeated = dups.expected.filter((e) => e.duplicateOf !== null);
    expect(repeated).toHaveLength(6);
    for (const r of repeated) {
      const original = dups.expected.find((e) => e.sheetRow === r.duplicateOf)!;
      expect(original.student).toEqual(r.student);
      expect(original.sheetRow).toBeLessThan(r.sheetRow);
    }
    expect(dups.expected.some((e) => e.quirks.includes("sibling-shares-parent-phone"))).toBe(true);
  });
});
