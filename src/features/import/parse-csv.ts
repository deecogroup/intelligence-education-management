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

export function detectDelimiter(text: string): string {
  const firstLine = text.split(/\r?\n/).find((line) => line.trim() !== "") ?? "";
  const counts = [",", ";", "\t"].map((d) => [d, firstLine.split(d).length - 1] as const);
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 0 ? counts[0][0] : ",";
}

/** Calls onRow for each record; stops when onRow returns false. */
export function readCsv(text: string, onRow: (cells: string[]) => boolean | void): void {
  const delimiter = detectDelimiter(text);
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let i = 0;

  const endRow = () => {
    row.push(field);
    field = "";
    const keepGoing = onRow(row);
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
