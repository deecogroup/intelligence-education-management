import { strToU8, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { MAX_FILE_BYTES, parsePreview, ParseError, PREVIEW_ROWS } from "./parse";
import { serialToDate } from "./parse-xlsx";
import { makeXlsx } from "./test-support/make-xlsx";

// All data below is invented.
const fakeRows = (n: number) =>
  Array.from({ length: n }, (_, i) => [`Học viên Thử ${i + 1}`, `0900000${String(i).padStart(3, "0")}`]);

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e instanceof ParseError ? e.code : String(e);
  }
  return "no error";
};

describe("parsePreview – csv", () => {
  it("reads the header row and the first 20 rows, counting all rows", () => {
    const csv = ["Họ tên,SĐT phụ huynh", ...fakeRows(25).map((r) => r.join(","))].join("\r\n");
    const p = parsePreview("hoc-vien.csv", strToU8(csv));
    expect(p.headers).toEqual(["Họ tên", "SĐT phụ huynh"]);
    expect(p.rows).toHaveLength(PREVIEW_ROWS);
    expect(p.rows[0]).toEqual(["Học viên Thử 1", "0900000000"]);
    expect(p.totalRows).toBe(25);
    expect(p.sheetName).toBeNull();
  });

  it("handles a BOM, semicolons, quotes and blank lines", () => {
    const csv = '﻿\n;;\nHọ tên;Ghi chú\n"Nguyễn Văn ""Thử""";"dòng 1\ndòng 2; có dấu chấm phẩy"\n\n';
    const p = parsePreview("a.CSV", strToU8(csv));
    expect(p.headers).toEqual(["Họ tên", "Ghi chú"]);
    expect(p.rows).toEqual([['Nguyễn Văn "Thử"', "dòng 1\ndòng 2; có dấu chấm phẩy"]]);
    expect(p.totalRows).toBe(1);
  });

  it("reads a Windows-1258 file", () => {
    // "Tên" in code page 1258 (ê = 0xEA).
    const bytes = new Uint8Array([0x54, 0xea, 0x6e, 0x0a, 0x41]);
    expect(parsePreview("old.csv", bytes).headers).toEqual(["Tên"]);
  });

  it("refuses a CSV wider than 256 columns without building wide rows", () => {
    const wide = `${"A,".repeat(4_000_000)}\n${"x\n".repeat(25)}`;
    const started = performance.now();
    expect(code(() => parsePreview("wide.csv", strToU8(wide)))).toBe("unreadable");
    expect(performance.now() - started).toBeLessThan(5_000);
    expect(parsePreview("ok.csv", strToU8(`${"A,".repeat(255)}A\n`)).headers).toHaveLength(256);
  });

  it("pads short rows and drops blank trailing header cells", () => {
    const p = parsePreview("a.csv", strToU8("A,B,,\n1\n"));
    expect(p.headers).toEqual(["A", "B"]);
    expect(p.rows).toEqual([["1", ""]]);
  });
});

describe("parsePreview – xlsx", () => {
  it("reads the first sheet in workbook order, with dates as dd/mm/yyyy", () => {
    const bytes = makeXlsx(
      [
        ["Họ và tên", "Ngày sinh", "Số buổi", "SĐT phụ huynh"],
        ["Trần Thị Thử", { date: 43831 }, 24, "0900000001"],
        [null, null, null, null],
        ["Lê Văn Mẫu", null, 12, "0900000002"],
      ],
      "Danh sách & lớp",
      true,
    );
    const p = parsePreview("ds.xlsx", bytes);
    expect(p.sheetName).toBe("Danh sách & lớp");
    expect(p.headers).toEqual(["Họ và tên", "Ngày sinh", "Số buổi", "SĐT phụ huynh"]);
    expect(p.rows).toEqual([
      ["Trần Thị Thử", "01/01/2020", "24", "0900000001"],
      ["Lê Văn Mẫu", "", "12", "0900000002"],
    ]);
    expect(p.totalRows).toBe(2);
  });

  it("skips blank rows above the header and keeps only 20 preview rows", () => {
    const bytes = makeXlsx([[null], ["Tiêu đề"], ...fakeRows(30).map((r) => [r[0]])]);
    const p = parsePreview("x.xlsx", bytes);
    expect(p.headers).toEqual(["Tiêu đề"]);
    expect(p.rows).toHaveLength(20);
    expect(p.totalRows).toBe(30);
  });

  it("converts Excel serial dates", () => {
    expect(serialToDate(43831)).toBe("01/01/2020");
    expect(serialToDate(36950)).toBe("28/02/2001");
    expect(serialToDate(45658)).toBe("01/01/2025");
  });
});

describe("parsePreview – refusals", () => {
  it("refuses files over 10 MB and empty files", () => {
    expect(code(() => parsePreview("a.csv", new Uint8Array(MAX_FILE_BYTES + 1)))).toBe("tooLarge");
    expect(code(() => parsePreview("a.csv", new Uint8Array()))).toBe("empty");
  });

  it("refuses other types and mismatched contents", () => {
    expect(code(() => parsePreview("a.xls", strToU8("x")))).toBe("unsupportedType");
    expect(code(() => parsePreview("a.xlsx", strToU8("Họ tên\n")))).toBe("unsupportedType");
    expect(code(() => parsePreview("a.csv", makeXlsx([["A"]])))).toBe("unsupportedType");
  });

  it("refuses a zip that is not a workbook, and a file with no header", () => {
    expect(code(() => parsePreview("a.xlsx", zipSync({ "a.txt": strToU8("x") })))).toBe("unreadable");
    expect(code(() => parsePreview("a.xlsx", makeXlsx([[null, null]])))).toBe("noHeader");
    expect(code(() => parsePreview("a.csv", strToU8("\n , \n")))).toBe("noHeader");
  });

  it("refuses a zip bomb before inflating it", () => {
    const big = new Uint8Array(101 * 1024 * 1024); // compresses to a few hundred KB
    const bomb = zipSync({ "xl/workbook.xml": big }, { level: 9 });
    expect(bomb.byteLength).toBeLessThan(MAX_FILE_BYTES);
    expect(code(() => parsePreview("bomb.xlsx", bomb))).toBe("tooLarge");
  });
});

describe("parsePreview – crafted workbooks", () => {
  const workbookWith = (sheetXml: string) =>
    zipSync({
      "xl/workbook.xml": strToU8('<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>'),
      "xl/_rels/workbook.xml.rels": strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'),
      "xl/worksheets/sheet1.xml": strToU8(sheetXml),
    });

  it("reads many unclosed tags in linear time", () => {
    const bytes = workbookWith(`<worksheet><sheetData>${"<row r=\"1\">".repeat(1_000_000)}</sheetData></worksheet>`);
    const started = performance.now();
    expect(code(() => parsePreview("x.xlsx", bytes))).toBe("unreadable");
    // Quadratic scanning of a million tags would take hours; linear takes milliseconds.
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it("refuses a sheet wider than 256 columns", () => {
    const bytes = workbookWith('<worksheet><sheetData><row r="1"><c r="IW1"><v>1</v></c></row></sheetData></worksheet>');
    expect(code(() => parsePreview("x.xlsx", bytes))).toBe("unreadable");
  });

  it("stops many wide rows once the cell budget runs out", () => {
    const row = '<row><c r="IV1"><v>1</v></c></row>';
    const bytes = workbookWith(`<worksheet><sheetData>${row.repeat(20_000)}</sheetData></worksheet>`);
    const started = performance.now();
    expect(code(() => parsePreview("x.xlsx", bytes))).toBe("tooLarge");
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  it("charges the cell budget for out-of-order cells too", () => {
    const row = '<row><c r="IV1"/><c r="A1"/></row>';
    const bytes = workbookWith(`<worksheet><sheetData>${row.repeat(20_000)}</sheetData></worksheet>`);
    expect(code(() => parsePreview("x.xlsx", bytes))).toBe("tooLarge");
  });

  it("refuses a cell longer than Excel allows", () => {
    const bytes = zipSync({
      "xl/workbook.xml": strToU8('<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>'),
      "xl/_rels/workbook.xml.rels": strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'),
      "xl/sharedStrings.xml": strToU8(`<sst><si><t>${" ".repeat(40_000)}</t></si></sst>`),
      "xl/worksheets/sheet1.xml": strToU8('<worksheet><sheetData><row><c r="A1" t="s"><v>0</v></c></row></sheetData></worksheet>'),
    });
    expect(code(() => parsePreview("x.xlsx", bytes))).toBe("unreadable");
  });

  it("ignores over-long number formats instead of scanning them", () => {
    const numFmts = `<numFmt numFmtId="200" formatCode="${"[".repeat(4000)}"/>`.repeat(2000);
    const bytes = zipSync({
      "xl/workbook.xml": strToU8('<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>'),
      "xl/_rels/workbook.xml.rels": strToU8('<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>'),
      "xl/styles.xml": strToU8(`<styleSheet><numFmts>${numFmts}</numFmts><cellXfs><xf numFmtId="200"/></cellXfs></styleSheet>`),
      "xl/worksheets/sheet1.xml": strToU8('<worksheet><sheetData><row><c r="A1" s="0"><v>5</v></c></row></sheetData></worksheet>'),
    });
    const started = performance.now();
    expect(parsePreview("x.xlsx", bytes).headers).toEqual(["5"]);
    expect(performance.now() - started).toBeLessThan(5_000);
  });

  it("refuses a cell past the last Excel column", () => {
    const bytes = workbookWith('<worksheet><sheetData><row r="1"><c r="ZZZZZZZ1" t="inlineStr"><is><t>A</t></is></c></row></sheetData></worksheet>');
    expect(code(() => parsePreview("x.xlsx", bytes))).toBe("unreadable");
  });

  it("reads inline strings, skips phonetic runs and decodes entities", () => {
    const bytes = workbookWith(
      '<worksheet><sheetData><row r="1"><c r="B1" t="inlineStr"><is><r><t>Họ &amp; </t></r><rPh><t>x</t></rPh><r><t xml:space="preserve">tên</t></r></is></c></row></sheetData></worksheet>',
    );
    expect(parsePreview("x.xlsx", bytes).headers).toEqual(["", "Họ & tên"]);
  });
});
