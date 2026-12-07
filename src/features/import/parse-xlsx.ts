import { unzipSync, type UnzipFileInfo } from "fflate";

// Minimal .xlsx reader for the import preview: the first sheet's cell values as text.
// Uses fflate (no other dependencies) instead of a full spreadsheet library.

export class XlsxError extends Error {}

// Protects against "zip bombs": a small file that expands to a huge one.
const MAX_UNCOMPRESSED_BYTES = 100 * 1024 * 1024;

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

function attr(tag: string, name: string): string | undefined {
  const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`));
  return m ? decodeEntities(m[1]) : undefined;
}

/** Text of all <t> elements, skipping phonetic runs (<rPh>). */
function textOf(xml: string): string {
  const withoutPhonetic = xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "");
  let out = "";
  for (const m of withoutPhonetic.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)) out += m[1];
  return decodeEntities(out);
}

function columnIndex(ref: string): number {
  const letters = ref.match(/^[A-Z]+/)?.[0] ?? "";
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

const BUILT_IN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);

function dateStyleIndexes(stylesXml: string | undefined): Set<number> {
  const dates = new Set<number>();
  if (!stylesXml) return dates;
  const customDate = new Set<number>();
  for (const m of stylesXml.matchAll(/<numFmt\b[^>]*>/g)) {
    const id = Number(attr(m[0], "numFmtId"));
    const code = (attr(m[0], "formatCode") ?? "").replace(/"[^"]*"|\[[^\]]*\]/g, "").toLowerCase();
    if (/[dy]/.test(code) || /m{1,4}.*[dy]|[dy].*m/.test(code)) customDate.add(id);
  }
  const cellXfs = stylesXml.match(/<cellXfs\b[\s\S]*?<\/cellXfs>/)?.[0] ?? "";
  let index = 0;
  for (const m of cellXfs.matchAll(/<xf\b[^>]*>/g)) {
    const id = Number(attr(m[0], "numFmtId") ?? 0);
    if (BUILT_IN_DATE_FORMATS.has(id) || customDate.has(id)) dates.add(index);
    index++;
  }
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

/** Reads rows of the first sheet. Calls onRow for each row; stops when it returns false. */
export function readXlsx(bytes: Uint8Array, onRow: (cells: string[]) => boolean | void): { sheetName: string } {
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
  const firstSheet = workbook.match(/<sheet\b[^>]*>/)?.[0];
  if (!firstSheet) throw new XlsxError("noSheet");
  const sheetName = attr(firstSheet, "name") ?? "";
  const relId = attr(firstSheet, "r:id");

  let sheetPath = "xl/worksheets/sheet1.xml";
  const rels = read("xl/_rels/workbook.xml.rels");
  if (rels && relId) {
    for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
      if (attr(m[0], "Id") === relId) sheetPath = resolvePath("xl/workbook.xml", attr(m[0], "Target") ?? "");
    }
  }
  const sheet = read(sheetPath);
  if (!sheet) throw new XlsxError("noSheet");

  const sharedXml = read("xl/sharedStrings.xml");
  const shared = sharedXml ? [...sharedXml.matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)].map((m) => textOf(m[1] ?? "")) : [];
  const dateStyles = dateStyleIndexes(read("xl/styles.xml"));

  for (const rowMatch of sheet.matchAll(/<row\b[^>]*?(?:\/>|>([\s\S]*?)<\/row>)/g)) {
    const cells: string[] = [];
    let next = 0;
    for (const c of (rowMatch[1] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const tag = `<c${c[1]}>`;
      const ref = attr(tag, "r");
      const col = ref ? columnIndex(ref) : next;
      next = col + 1;
      const body = c[2] ?? "";
      const type = attr(tag, "t");
      const raw = body.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      let value = "";
      if (type === "s") value = shared[Number(raw)] ?? "";
      else if (type === "inlineStr") value = textOf(body);
      else if (type === "b") value = raw === "1" ? "TRUE" : raw === "0" ? "FALSE" : "";
      else if (raw !== undefined) {
        const text = decodeEntities(raw);
        const style = Number(attr(tag, "s") ?? -1);
        const num = Number(text);
        value = type !== "str" && type !== "e" && dateStyles.has(style) && Number.isFinite(num) ? serialToDate(num) : text;
      }
      while (cells.length < col) cells.push("");
      cells[col] = value;
    }
    if (onRow(cells) === false) break;
  }
  return { sheetName };
}
