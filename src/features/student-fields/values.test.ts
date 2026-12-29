import { describe, expect, it } from "vitest";
import { foldLabel, isFieldDate, parseFieldValue, parseStudentFieldValues } from "./values";
import type { StudentFormField } from "./types";

const f = (over: Partial<StudentFormField> & Pick<StudentFormField, "id" | "type">): StudentFormField => ({ key: `f_${over.id.padEnd(16, "0")}`, label: over.id, options: [], required: false, ...over });
const TEXT = f({ id: "text", type: "text" });
const NUM = f({ id: "num", type: "number" });
const DATE = f({ id: "date", type: "date" });
const LIST = f({
  id: "list",
  type: "list",
  options: [
    { id: "o1", label: "Sáng", archived: false },
    { id: "o2", label: "Cũ", archived: true },
  ],
});
const NEED = f({ id: "need", type: "text", required: true });

describe("parseFieldValue", () => {
  it("tidies text, empty is null, over 500 characters is too long", () => {
    expect(parseFieldValue(TEXT, "  Lớp   4 ")).toEqual({ ok: true, value: "Lớp 4" });
    expect(parseFieldValue(TEXT, "   ")).toEqual({ ok: true, value: null });
    expect(parseFieldValue(TEXT, "x".repeat(501))).toEqual({ ok: false, error: "validation.too_long" });
    expect(parseFieldValue(TEXT, "x".repeat(500))).toMatchObject({ ok: true });
  });

  it("reads numbers with a point or comma, refuses thousands separators, letters and too many digits", () => {
    expect(parseFieldValue(NUM, "12,5")).toEqual({ ok: true, value: 12.5 });
    expect(parseFieldValue(NUM, "-3")).toEqual({ ok: true, value: -3 });
    expect(parseFieldValue(NUM, "0.0001")).toEqual({ ok: true, value: 0.0001 });
    for (const bad of ["1.000.000", "1,2,3", "abc", "1e5", "0.00001", "1234567890123", "--1"]) {
      expect(parseFieldValue(NUM, bad), bad).toEqual({ ok: false, error: "student_fields.invalid_number" });
    }
  });

  it("accepts a real day between 1900 and 2100 only", () => {
    expect(parseFieldValue(DATE, "2024-02-29")).toEqual({ ok: true, value: "2024-02-29" });
    for (const bad of ["2023-02-29", "1899-12-31", "2101-01-01", "15/09/2026", "2026-13-01"]) {
      expect(parseFieldValue(DATE, bad), bad).toEqual({ ok: false, error: "students.invalid_date" });
    }
    expect(isFieldDate("2100-12-31")).toBe(true);
  });

  it("takes the id of an option in use, never an archived one or an unknown id", () => {
    expect(parseFieldValue(LIST, "o1")).toEqual({ ok: true, value: "o1" });
    expect(parseFieldValue(LIST, "o2")).toEqual({ ok: false, error: "student_fields.invalid_option" });
    expect(parseFieldValue(LIST, "zzz")).toEqual({ ok: false, error: "student_fields.invalid_option" });
    expect(parseFieldValue(LIST, "")).toEqual({ ok: true, value: null });
  });
});

describe("parseStudentFieldValues", () => {
  const fields = [TEXT, NUM, NEED, LIST];

  it("returns a patch: filled fields are set, emptied optional ones removed, fields not sent are left alone", () => {
    const r = parseStudentFieldValues(fields, { text: "a", num: "", need: "b" }, { requireAll: false });
    expect(r).toEqual({ ok: true, set: { [TEXT.key]: "a", [NEED.key]: "b" }, remove: [NUM.key] });
  });

  it("requireAll needs every required field; a required field sent empty is always an error", () => {
    expect(parseStudentFieldValues(fields, { text: "a" }, { requireAll: true })).toEqual({ ok: false, errors: { "customFields.need": "validation.required" } });
    expect(parseStudentFieldValues(fields, { text: "a" }, { requireAll: false })).toMatchObject({ ok: true });
    expect(parseStudentFieldValues(fields, { need: "  " }, { requireAll: false })).toEqual({ ok: false, errors: { "customFields.need": "validation.required" } });
  });

  it("keys errors by field id, and an unknown id is conflict.stale", () => {
    expect(parseStudentFieldValues(fields, { num: "x", list: "nope", gone: "1", need: "ok" }, { requireAll: false })).toEqual({
      ok: false,
      errors: { "customFields.num": "student_fields.invalid_number", "customFields.list": "student_fields.invalid_option", "customFields.gone": "conflict.stale" },
    });
  });
});

describe("foldLabel", () => {
  it("ignores accents, case and spacing", () => {
    expect(foldLabel("  Ca   HỌC ")).toBe("ca hoc");
    expect(foldLabel("Đã Đóng")).toBe("da dong");
  });
});
