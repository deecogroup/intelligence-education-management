import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { suggestMapping } from "./mapping";
import { parsePreview } from "./parse";

// The generated messy files in tests/fixtures/import (all fake data, see its README).
const read = (name: string) => parsePreview(`${name}.xlsx`, readFileSync(`tests/fixtures/import/${name}.xlsx`));
const expected = (name: string) =>
  JSON.parse(readFileSync(`tests/fixtures/import/${name}.expected.json`, "utf8")) as {
    rows: { sheetRow: number; student: { fullName: string } }[];
  };

describe("generated import fixtures", () => {
  it("finds two-row merged headings under title rows", () => {
    const p = read("hoc-vien-tieu-de-gop");
    expect(p.headers).toEqual([
      "STT", "Họ và tên", "Ngày sinh", "Giới tính", "Trường", "Họ tên phụ huynh",
      "Quan hệ", "Số điện thoại", "Lớp", "Cơ sở", "Ngày nhập học",
    ]);
    expect(p.rows[0][1]).toBe(expected("hoc-vien-tieu-de-gop").rows[0].student.fullName);
    expect(p.rows[0][2]).toBe("19/04/2015");
    expect(suggestMapping(p.headers)).toEqual([
      null, "studentFullName", "dateOfBirth", "gender", "school", "parentFullName",
      null, "parentPhone", null, null, null,
    ]);
  });

  it.each(["hoc-vien-dinh-dang-lon-xon", "hoc-vien-trung-lap"])("reads %s and maps both required fields", (name) => {
    const p = read(name);
    expect(p.headers.length).toBeGreaterThan(5);
    expect(p.rows.length).toBe(20);
    const mapping = suggestMapping(p.headers);
    expect(mapping).toContain("studentFullName");
    expect(mapping).toContain("parentPhone");
  });
});
