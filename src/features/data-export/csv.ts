// CSV formatting of the owner's data export (issue #181, ADR 0018 §4). Pure: no I/O.
//
// Format: UTF-8 with a byte order mark (Excel opens it as Vietnamese text), RFC 4180 quoting,
// comma, CRLF, the header is the column names. NULL is an empty field. The database side
// (columnSelect) already turns every value into text: timestamptz as ISO 8601 UTC, date as
// YYYY-MM-DD, money (integer đồng) and other numbers as plain digits, jsonb and arrays as JSON
// text. A text cell starting with `=`, `+`, `-`, `@`, tab or carriage return gets a leading `'`
// (spreadsheet formula injection: parents and staff type some of these values); numbers, dates
// and JSON are not text cells and are written as they are.

/** The UTF-8 byte order mark, written once at the start of every CSV file. */
export const CSV_BOM = "﻿";

/** Characters that start a formula in a spreadsheet. */
const FORMULA_START = /^[=+\-@\t\r]/;

/**
 * `text` cells are free text and get the formula guard; `raw` cells (numbers, booleans, ids,
 * dates, timestamps, JSON) are written as the database printed them.
 */
export type CsvColumnKind = "text" | "raw";

/** Column types whose values are free text (`information_schema.columns.data_type`). */
const TEXT_TYPES = new Set(["text", "character varying", "character", "citext", "name", "USER-DEFINED"]);

export function csvColumnKind(dataType: string): CsvColumnKind {
  return TEXT_TYPES.has(dataType) ? "text" : "raw";
}

/** One field: guarded when it is text, quoted when it holds a comma, quote, CR or LF (or starts with the guard quote). */
export function csvField(value: string | null, kind: CsvColumnKind): string {
  if (value === null) return "";
  const text = kind === "text" && FORMULA_START.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/** The header row (column names are catalogue identifiers, written as they are). */
export function csvHeader(columns: readonly string[]): string {
  return `${CSV_BOM}${columns.map((c) => csvField(c, "raw")).join(",")}\r\n`;
}

/** One data row; `values` follow `kinds`. */
export function csvRow(values: readonly (string | null)[], kinds: readonly CsvColumnKind[]): string {
  return `${values.map((v, i) => csvField(v, kinds[i] ?? "text")).join(",")}\r\n`;
}

/** The ISO 8601 UTC text of a timestamp, as the export writes `timestamptz` (milliseconds, `Z`). */
export const TIMESTAMP_FORMAT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';
