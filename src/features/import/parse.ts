import { CsvTooWideError, decodeCsv, readCsv } from "./parse-csv";
import { MAX_COLUMNS, readXlsx, XlsxError } from "./parse-xlsx";

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const PREVIEW_ROWS = 20;

export type FileKind = "xlsx" | "csv";

export type ParseErrorCode = "tooLarge" | "tooManyRows" | "empty" | "unsupportedType" | "unreadable" | "noHeader";

/**
 * Data rows per import job. Bounds the check's work and the number of phones one request can
 * look up across branches (the check is not a search tool). GUESS: 2x the 5,000-row target.
 */
export const MAX_IMPORT_ROWS = 10_000;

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
const filled = (cells: string[]) => cells.reduce((n, c) => (c.trim() ? n + 1 : n), 0);

// How many non-blank rows at the top are searched for the header row.
const HEADER_SEARCH_ROWS = 30;

/**
 * Finds the header row among the first non-blank rows. Title lines above the table
 * ("DANH SÁCH HỌC VIÊN", "Cập nhật: …") fill one or two cells, so the header is the first
 * row filling at least 60% as many cells as the fullest row. When the row above it is a
 * group heading with merged cells (e.g. "Phụ huynh" over three columns), its text fills
 * header cells that are blank, such as "STT" merged down two rows.
 * GUESS: based on generated messy files; check against real files when they arrive.
 */
function findHeader(candidates: string[][]): { headers: string[]; dataStart: number } | null {
  if (!candidates.length) return null;
  const most = Math.max(...candidates.map(filled));
  const index = candidates.findIndex((r) => filled(r) >= Math.max(Math.min(2, most), Math.ceil(most * 0.6)));
  const row = candidates[index].map((c) => c.trim());
  const above = index > 0 ? candidates[index - 1].map((c) => c.trim()) : null;
  if (above && filled(above) >= 2) {
    for (let i = 0; i < above.length; i++) if (!row[i] && above[i]) row[i] = above[i];
  }
  while (row.length && row[row.length - 1] === "") row.pop();
  return { headers: row, dataStart: index + 1 };
}

/** A data row with its row number in the original file (1-based, as the spreadsheet shows it). */
export type SheetRow = { rowNumber: number; cells: string[] };

/**
 * Reads the first sheet: finds the header row (see findHeader), then calls onDataRow for each
 * non-blank row after it, cells trimmed and padded or cut to the header's width.
 */
function readTable(
  fileName: string,
  bytes: Uint8Array,
  onDataRow: (row: SheetRow) => void,
): { sheetName: string | null; headers: string[] } {
  if (bytes.byteLength > MAX_FILE_BYTES) throw new ParseError("tooLarge");
  if (bytes.byteLength === 0) throw new ParseError("empty");
  const kind = detectFileKind(fileName, bytes);

  let headers: string[] | null = null;
  const pending: SheetRow[] = [];

  let dataRows = 0;
  const addDataRow = ({ rowNumber, cells }: SheetRow) => {
    if (++dataRows > MAX_IMPORT_ROWS) throw new ParseError("tooManyRows");
    const width = headers!.length;
    onDataRow({ rowNumber, cells: Array.from({ length: width }, (_, i) => (cells[i] ?? "").trim()) });
  };
  const settle = () => {
    const found = findHeader(pending.map((r) => r.cells));
    if (!found) return;
    if (found.headers.length > MAX_COLUMNS) throw new ParseError("unreadable");
    headers = found.headers;
    pending.slice(found.dataStart).forEach(addDataRow);
  };
  const onRow = (cells: string[], rowNumber: number) => {
    if (isBlank(cells)) return;
    if (headers) return addDataRow({ rowNumber, cells });
    pending.push({ rowNumber, cells });
    if (pending.length === HEADER_SEARCH_ROWS) settle();
  };

  let sheetName: string | null = null;
  try {
    if (kind === "xlsx") sheetName = readXlsx(bytes, onRow).sheetName;
    else readCsv(decodeCsv(bytes), onRow, MAX_COLUMNS);
  } catch (e) {
    if (e instanceof XlsxError) throw new ParseError(e.message === "tooLarge" ? "tooLarge" : "unreadable");
    if (e instanceof CsvTooWideError) throw new ParseError("unreadable");
    throw e;
  }

  if (!headers) settle();
  if (!headers || (headers as string[]).length === 0) throw new ParseError("noHeader");
  if ((headers as string[]).length > MAX_COLUMNS) throw new ParseError("unreadable");
  return { sheetName, headers };
}

/** The header row, the first PREVIEW_ROWS data rows, and the number of data rows. */
export function parsePreview(fileName: string, bytes: Uint8Array): Preview {
  const rows: string[][] = [];
  let totalRows = 0;
  const { sheetName, headers } = readTable(fileName, bytes, ({ cells }) => {
    totalRows++;
    if (rows.length < PREVIEW_ROWS) rows.push(cells);
  });
  return { sheetName, headers, rows, totalRows };
}

/** Every data row, for the check (#27) and the error file. */
export function parseAllRows(fileName: string, bytes: Uint8Array): { headers: string[]; rows: SheetRow[] } {
  const rows: SheetRow[] = [];
  const { headers } = readTable(fileName, bytes, (row) => void rows.push(row));
  return { headers, rows };
}
