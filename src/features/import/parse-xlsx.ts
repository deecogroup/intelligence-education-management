import { unzipSync, type UnzipFileInfo } from "fflate";

// Minimal .xlsx reader for the import preview: the first sheet's cell values as text.
// Uses fflate (no other dependencies) instead of a full spreadsheet library.

export class XlsxError extends Error {}

// Protects against "zip bombs": a small file that expands to a huge one.
const MAX_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;

const decoder = new TextDecoder("utf-8");

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (_, e: string) => {
    if (e[0] === "#") {
      const code = e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : "";
    }
    return ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" } as Record<string, string>)[e];
  });
}

// Every scan below moves forward with indexOf, so reading a crafted file stays linear in
// its size (no regex backtracking over unclosed tags).
const MAX_TAG_LENGTH = 4096;
// Student files have a few dozen columns; anything far wider is refused rather than
// padded (a tiny row can name a far-right cell).
export const MAX_COLUMNS = 256;
// File-wide budget of cells (including padding), so many wide rows stay cheap.
const MAX_CELLS = 2_000_000;
// Excel's own limits: characters in a cell, and in a number format code.
const MAX_CELL_CHARS = 32_767;
const MAX_FORMAT_CODE_CHARS = 255;

function attr(tag: string, name: string): string | undefined {
  const flat = tag.replace(/\s/g, " ");
  const needle = ` ${name}="`;
  const i = flat.indexOf(needle);
  if (i < 0) return undefined;
  const from = i + needle.length;
  const to = flat.indexOf('"', from);
  return to < 0 ? undefined : decodeEntities(flat.slice(from, to));
}

const isNameEnd = (ch: string | undefined) => ch === " " || ch === ">" || ch === "/" || ch === "\t" || ch === "\n" || ch === "\r";

/**
 * Calls fn for each <name> element in xml: the opening tag and its inner text (null for
 * a self-closing element). Nested elements of the same name are not supported (not used
 * by the parts read here). Throws on an unclosed element.
 */
function eachElement(xml: string, name: string, fn: (tag: string, inner: string | null) => boolean | void): void {
  const open = `<${name}`;
  const close = `</${name}>`;
  let pos = 0;
  for (;;) {
    const start = xml.indexOf(open, pos);
    if (start < 0) return;
    if (!isNameEnd(xml[start + open.length])) {
      pos = start + open.length;
      continue;
    }
    const tagEnd = xml.indexOf(">", start);
    if (tagEnd < 0 || tagEnd - start > MAX_TAG_LENGTH) throw new XlsxError("unreadable");
    const tag = xml.slice(start, tagEnd + 1);
    if (xml[tagEnd - 1] === "/") {
      pos = tagEnd + 1;
      if (fn(tag, null) === false) return;
      continue;
    }
    const end = xml.indexOf(close, tagEnd + 1);
    if (end < 0) throw new XlsxError("unreadable");
    pos = end + close.length;
    if (fn(tag, xml.slice(tagEnd + 1, end)) === false) return;
  }
}

function firstElement(xml: string, name: string): { tag: string; inner: string | null } | null {
  let found: { tag: string; inner: string | null } | null = null;
  eachElement(xml, name, (tag, inner) => {
    found = { tag, inner };
    return false;
  });
  return found;
}

/** Text of all <t> elements, skipping phonetic runs (<rPh>). */
function textOf(xml: string): string {
  let out = "";
  let pos = 0;
  for (;;) {
    const phonetic = xml.indexOf("<rPh", pos);
    const chunkEnd = phonetic < 0 ? xml.length : phonetic;
    eachElement(xml.slice(pos, chunkEnd), "t", (_, inner) => {
      out += inner ?? "";
    });
    if (phonetic < 0) break;
    const after = xml.indexOf("</rPh>", phonetic);
    if (after < 0) throw new XlsxError("unreadable");
    pos = after + 6;
  }
  return decodeEntities(out);
}

function limitCell(value: string): string {
  if (value.length > MAX_CELL_CHARS) throw new XlsxError("unreadable");
  return value;
}

function columnIndex(ref: string): number {
  const letters = ref.match(/^[A-Z]+/)?.[0] ?? "";
  let n = 0;
  if (letters.length > 2) throw new XlsxError("unreadable");
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  if (n > MAX_COLUMNS) throw new XlsxError("unreadable");
  return n - 1;
}

const BUILT_IN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);

function dateStyleIndexes(stylesXml: string | undefined): Set<number> {
  const dates = new Set<number>();
  if (!stylesXml) return dates;
  const customDate = new Set<number>();
  eachElement(stylesXml, "numFmt", (tag) => {
    const id = Number(attr(tag, "numFmtId"));
    const rawCode = attr(tag, "formatCode") ?? "";
    if (rawCode.length > MAX_FORMAT_CODE_CHARS) return; // not a real format; treat as not a date
    // Drop quoted literals and [colour]/[locale] parts, then look for day or year codes.
    const code = rawCode.replace(/"[^"]*"|\[[^\]]*\]/g, "").toLowerCase();
    if (/[dy]/.test(code)) customDate.add(id);
  });
  const cellXfs = firstElement(stylesXml, "cellXfs")?.inner ?? "";
  let index = 0;
  eachElement(cellXfs, "xf", (tag) => {
    const id = Number(attr(tag, "numFmtId") ?? 0);
    if (BUILT_IN_DATE_FORMATS.has(id) || customDate.has(id)) dates.add(index);
    index++;
  });
  return dates;
}

/** Excel serial date (1900 system) to dd/mm/yyyy, the usual Vietnamese order. */
export function serialToDate(serial: number): string {
  const ms = Math.round((serial - 25569) * 86400 * 1000);
  const d = new Date(ms);
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  return `${dd}/${mm}/${d.getUTCFullYear()}`;
}

function resolvePath(base: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = base.split("/").slice(0, -1);
  for (const seg of target.split("/")) {
    if (seg === "..") parts.pop();
    else if (seg !== ".") parts.push(seg);
  }
  return parts.join("/");
}

/**
 * Reads rows of the first sheet. Calls onRow for each row with its 1-based row number in the
 * sheet (as Excel shows it); stops when it returns false.
 */
export function readXlsx(
  bytes: Uint8Array,
  onRow: (cells: string[], rowNumber: number) => boolean | void,
): { sheetName: string } {
  let total = 0;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(bytes, {
      filter: (f: UnzipFileInfo) => {
        total += f.originalSize;
        if (total > MAX_UNCOMPRESSED_BYTES) throw new XlsxError("tooLarge");
        return f.name.endsWith(".xml") || f.name.endsWith(".rels");
      },
    });
  } catch (e) {
    throw e instanceof XlsxError ? e : new XlsxError("unreadable");
  }
  const read = (name: string) => (files[name] ? decoder.decode(files[name]) : undefined);

  const workbook = read("xl/workbook.xml");
  if (!workbook) throw new XlsxError("unreadable");
  const firstSheet = firstElement(workbook, "sheet")?.tag;
  if (!firstSheet) throw new XlsxError("noSheet");
  const sheetName = attr(firstSheet, "name") ?? "";
  const relId = attr(firstSheet, "r:id");

  let sheetPath = "xl/worksheets/sheet1.xml";
  const rels = read("xl/_rels/workbook.xml.rels");
  if (rels && relId) {
    eachElement(rels, "Relationship", (tag) => {
      if (attr(tag, "Id") === relId) sheetPath = resolvePath("xl/workbook.xml", attr(tag, "Target") ?? "");
    });
  }
  const sheet = read(sheetPath);
  if (!sheet) throw new XlsxError("noSheet");

  const sharedXml = read("xl/sharedStrings.xml");
  const shared: string[] = [];
  // Trimmed once here, so cells that reuse one string do not repeat the work.
  if (sharedXml) eachElement(sharedXml, "si", (_, inner) => void shared.push(limitCell(textOf(inner ?? "")).trim()));
  const dateStyles = dateStyleIndexes(read("xl/styles.xml"));

  let cellBudget = MAX_CELLS;
  let lastRow = 0;
  eachElement(sheet, "row", (rowTag, rowXml) => {
    const declared = Number(attr(rowTag, "r"));
    lastRow = Number.isInteger(declared) && declared > lastRow ? declared : lastRow + 1;
    const cells: string[] = [];
    let next = 0;
    eachElement(rowXml ?? "", "c", (tag, body) => {
      const ref = attr(tag, "r");
      const col = ref ? columnIndex(ref) : next;
      if (col >= MAX_COLUMNS) throw new XlsxError("unreadable");
      next = col + 1;
      const type = attr(tag, "t");
      const v = body ? firstElement(body, "v") : null;
      const raw = v?.inner ?? undefined;
      let value = "";
      if (type === "s") value = shared[Number(raw)] ?? "";
      else if (type === "inlineStr") value = textOf(body ?? "");
      else if (type === "b") value = raw === "1" ? "TRUE" : raw === "0" ? "FALSE" : "";
      else if (raw !== undefined) {
        const text = decodeEntities(raw);
        const style = Number(attr(tag, "s") ?? -1);
        const num = Number(text);
        value = type !== "str" && type !== "e" && dateStyles.has(style) && Number.isFinite(num) ? serialToDate(num) : text;
      }
      // Every cell costs at least 1, plus any padding it adds (cells may come out of order).
      value = limitCell(value);
      cellBudget -= Math.max(1, col + 1 - cells.length);
      if (cellBudget < 0) throw new XlsxError("tooLarge");
      while (cells.length < col) cells.push("");
      cells[col] = value;
    });
    return onRow(cells, lastRow);
  });
  return { sheetName };
}
