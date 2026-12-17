import { describe, expect, it } from "vitest";
import { CSV_BOM, csvColumnKind, csvField, csvHeader, csvRow } from "./csv";

describe("csvField", () => {
  it("writes NULL as an empty field and plain text as it is", () => {
    expect(csvField(null, "text")).toBe("");
    expect(csvField("Nguyễn Văn Mẫu", "text")).toBe("Nguyễn Văn Mẫu");
  });

  it("quotes commas, quotes and line breaks (RFC 4180)", () => {
    expect(csvField("a,b", "text")).toBe('"a,b"');
    expect(csvField('nói "xin chào"', "text")).toBe('"nói ""xin chào"""');
    expect(csvField("dòng 1\r\ndòng 2", "text")).toBe('"dòng 1\r\ndòng 2"');
    expect(csvField("dòng 1\ndòng 2", "text")).toBe('"dòng 1\ndòng 2"');
  });

  it("puts a quote in front of text that a spreadsheet would read as a formula", () => {
    for (const v of ["=1+1", "+84901234567", "-5", "@SUM(A1)", "\tcmd", "\rcmd"]) {
      expect(csvField(v, "text"), JSON.stringify(v)).toBe(csvField(`'${v}`, "raw"));
      expect(csvField(v, "text").replace(/^"/, "").startsWith("'")).toBe(true);
    }
    expect(csvField("=HYPERLINK(\"x\",\"y\")", "text")).toBe('"\'=HYPERLINK(""x"",""y"")"');
  });

  it("leaves numbers, dates, ids and JSON alone, so a negative amount stays a number", () => {
    expect(csvField("-150000", "raw")).toBe("-150000");
    expect(csvField("2026-01-31T09:30:00.000Z", "raw")).toBe("2026-01-31T09:30:00.000Z");
    expect(csvField('{"a":1,"b":[1,2]}', "raw")).toBe('"{""a"":1,""b"":[1,2]}"');
  });

  it("does not guard text that only contains a formula character later", () => {
    expect(csvField("a=b", "text")).toBe("a=b");
    expect(csvField("0901-234", "text")).toBe("0901-234");
  });
});

describe("csvColumnKind", () => {
  it("treats text-like columns as text and everything else as raw", () => {
    for (const t of ["text", "character varying", "character", "citext", "USER-DEFINED"]) expect(csvColumnKind(t)).toBe("text");
    for (const t of ["integer", "bigint", "numeric", "boolean", "uuid", "date", "timestamp with time zone", "jsonb", "ARRAY"]) expect(csvColumnKind(t)).toBe("raw");
  });
});

describe("rows", () => {
  it("starts the file with a byte order mark, CRLF after every row", () => {
    const header = csvHeader(["id", "full_name"]);
    expect(header).toBe(`${CSV_BOM}id,full_name\r\n`);
    expect(new TextEncoder().encode(header).slice(0, 3)).toEqual(new Uint8Array([0xef, 0xbb, 0xbf]));
    expect(csvRow(["1", "=x"], ["raw", "text"])).toBe("1,'=x\r\n");
    expect(csvRow([null, null], ["raw", "text"])).toBe(",\r\n");
  });
});
