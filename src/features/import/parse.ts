import { decodeCsv, readCsv } from "./parse-csv";
import { MAX_COLUMNS, readXlsx, XlsxError } from "./parse-xlsx";

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const PREVIEW_ROWS = 20;

export type FileKind = "xlsx" | "csv";

export type ParseErrorCode = "tooLarge" | "empty" | "unsupportedType" | "unreadable" | "noHeader";

export class ParseError extends Error {
  constructor(public code: ParseErrorCode) {
    super(code);
  }
}

export type Preview = {
  sheetName: string | null;
  headers: string[];
  rows: string[][];
  /** Data rows after the header row, blank rows not counted. */
  totalRows: number;
};

const XLSX_MAGIC = [0x50, 0x4b, 0x03, 0x04]; // zip

export function detectFileKind(fileName: string, bytes: Uint8Array): FileKind {
  const ext = fileName.toLowerCase().split(".").pop();
  const isZip = XLSX_MAGIC.every((b, i) => bytes[i] === b);
  if (ext === "xlsx" && isZip) return "xlsx";
  if (ext === "csv" && !isZip) return "csv";
  throw new ParseError("unsupportedType");
}

const isBlank = (cells: string[]) => cells.every((c) => c.trim() === "");

/**
 * Reads the first sheet: the first non-blank row is the header row; the next
 * PREVIEW_ROWS non-blank rows are the preview. Blank trailing header cells are dropped.
 */
export function parsePreview(fileName: string, bytes: Uint8Array): Preview {
  if (bytes.byteLength > MAX_FILE_BYTES) throw new ParseError("tooLarge");
  if (bytes.byteLength === 0) throw new ParseError("empty");
  const kind = detectFileKind(fileName, bytes);

  let headers: string[] | null = null;
  const rows: string[][] = [];
  let totalRows = 0;
  const onRow = (cells: string[]) => {
    if (isBlank(cells)) return;
    if (!headers) {
      headers = cells.map((c) => c.trim());
      while (headers.length && headers[headers.length - 1] === "") headers.pop();
      return;
    }
    totalRows++;
    if (rows.length < PREVIEW_ROWS) {
      const width = headers.length;
      rows.push(Array.from({ length: width }, (_, i) => (cells[i] ?? "").trim()));
    }
  };

  let sheetName: string | null = null;
  try {
    if (kind === "xlsx") sheetName = readXlsx(bytes, onRow).sheetName;
    else readCsv(decodeCsv(bytes), onRow);
  } catch (e) {
    if (e instanceof XlsxError) throw new ParseError(e.message === "tooLarge" ? "tooLarge" : "unreadable");
    throw e;
  }

  if (!headers || (headers as string[]).length === 0) throw new ParseError("noHeader");
  if ((headers as string[]).length > MAX_COLUMNS) throw new ParseError("unreadable");
  return { sheetName, headers, rows, totalRows };
}
