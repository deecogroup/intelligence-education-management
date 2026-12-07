// Small RFC 4180 CSV reader: quoted fields, doubled quotes, newlines inside quotes.
// The delimiter (comma, semicolon or tab) is detected from the first line, because
// Excel on Vietnamese Windows often saves CSV with semicolons.

export function decodeCsv(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    // GUESS: older Excel "CSV" exports on Vietnamese Windows use code page 1258.
    return new TextDecoder("windows-1258").decode(bytes);
  }
}

export class CsvTooWideError extends Error {}

function firstNonBlankLine(text: string): string {
  let start = 0;
  while (start < text.length) {
    let end = text.indexOf("\n", start);
    if (end < 0) end = text.length;
    const line = text.slice(start, end).replace(/\r$/, "");
    if (line.trim() !== "") return line;
    start = end + 1;
  }
  return "";
}

export function detectDelimiter(text: string): string {
  const firstLine = firstNonBlankLine(text);
  const counts = [",", ";", "\t"].map((d) => [d, firstLine.split(d).length - 1] as const);
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 0 ? counts[0][0] : ",";
}

/**
 * Calls onRow for each record with its 1-based record number (the row number a spreadsheet
 * shows when it opens the file); stops when onRow returns false. Throws CsvTooWideError past
 * maxFields.
 */
export function readCsv(
  text: string,
  onRow: (cells: string[], rowNumber: number) => boolean | void,
  maxFields = Infinity,
): void {
  const delimiter = detectDelimiter(text);
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let i = 0;
  let records = 0;

  const endRow = () => {
    row.push(field);
    field = "";
    const keepGoing = onRow(row, ++records);
    row = [];
    return keepGoing !== false;
  };

  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
      } else {
        field += ch;
      }
      i++;
      continue;
    }
    if (ch === '"' && field === "") {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
      if (row.length >= maxFields) throw new CsvTooWideError();
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      if (!endRow()) return;
    } else {
      field += ch;
    }
    i++;
  }
  if (field !== "" || row.length > 0) endRow();
}
