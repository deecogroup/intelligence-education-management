import { readFileSync } from "node:fs";
import path from "node:path";
import PDFDocument from "pdfkit";
import { safeLogoUrl } from "@/lib/tenancy/brand";
import type { ReceiptView } from "@/modules/records";
import { receiptDisplay, type ReceiptDisplayOptions, type ReceiptLabels } from "./display";

// Server-side receipt PDF (issue #85 AC3, AC4; ADR 0012): PDFKit, A5, embedded Be Vietnam Pro
// (no standard PDF fonts: they have no Vietnamese letters). Pure: no database, no next/*. Text
// comes from receiptDisplay(), the same model the screen shows, all in NFC.

const FONT_DIR = path.join(process.cwd(), "assets", "fonts", "be-vietnam-pro");
const REGULAR = path.join(FONT_DIR, "BeVietnamPro-Regular.ttf");
const SEMIBOLD = path.join(FONT_DIR, "BeVietnamPro-SemiBold.ttf");
const MARGIN = 36;
const INK = "#111111";
const MUTED = "#555555";
const DANGER = "#b91c1c";

/** A same-origin PNG or JPEG logo under `public/`, or null (remote logos are never fetched). */
export function readLogo(logoUrl: string | null): Buffer | null {
  const safe = safeLogoUrl(logoUrl);
  if (!safe || !safe.startsWith("/")) return null;
  let pathname: string;
  try {
    pathname = decodeURIComponent(safe.split(/[?#]/)[0]);
  } catch {
    return null; // malformed escape such as %ZZ: no logo, not a 500
  }
  if (!/\.(png|jpe?g)$/i.test(pathname)) return null;
  const publicDir = path.join(process.cwd(), "public");
  const file = path.resolve(publicDir, `.${pathname}`);
  if (!file.startsWith(publicDir + path.sep)) return null;
  try {
    return readFileSync(file);
  } catch {
    return null;
  }
}

export async function renderReceiptPdf(view: ReceiptView, labels: ReceiptLabels, options?: ReceiptDisplayOptions): Promise<Uint8Array> {
  const d = receiptDisplay(view, labels, options);
  const doc = new PDFDocument({
    size: "A5",
    margin: MARGIN,
    font: REGULAR,
    info: { Title: view.receiptNumber, Author: d.centerName },
  });
  doc.registerFont("semibold", SEMIBOLD);
  const chunks: Buffer[] = [];
  const done = new Promise<Uint8Array>((resolve, reject) => {
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(new Uint8Array(Buffer.concat(chunks))));
    doc.on("error", reject);
  });

  const width = doc.page.width - MARGIN * 2;
  const left = MARGIN;

  // Header: logo (when safe) and the center's name, branch and address.
  let textX = left;
  const logo = readLogo(view.center.logoUrl);
  if (logo) {
    try {
      doc.image(logo, left, MARGIN, { fit: [44, 44] });
      textX = left + 54;
    } catch {
      textX = left;
    }
  }
  doc.fillColor(INK).font("semibold").fontSize(13).text(d.centerName, textX, MARGIN, { width: width - (textX - left) });
  doc.font(REGULAR).fontSize(9).fillColor(MUTED).text(d.branchName, textX, doc.y, { width: width - (textX - left) });
  if (d.branchAddress) doc.text(d.branchAddress, textX, doc.y, { width: width - (textX - left) });
  doc.y = Math.max(doc.y, MARGIN + 48) + 12;

  // Title, number and the voided mark.
  doc.fillColor(INK).font("semibold").fontSize(18).text(d.title.toLocaleUpperCase("vi"), left, doc.y, { width, align: "center" });
  doc.font(REGULAR).fontSize(10).fillColor(MUTED).text(d.numberText, left, doc.y + 2, { width, align: "center" });
  if (d.voided) {
    doc.moveDown(0.5);
    doc.fillColor(DANGER).font("semibold").fontSize(14).text(d.voided.mark.toLocaleUpperCase("vi"), left, doc.y, { width, align: "center" });
    doc.font(REGULAR).fontSize(9);
    for (const line of d.voided.lines) doc.text(line, left, doc.y, { width, align: "center" });
  }
  doc.moveDown(0.8);
  doc.moveTo(left, doc.y).lineTo(left + width, doc.y).strokeColor("#cccccc").lineWidth(0.5).stroke();
  doc.y += 10;

  // Label column and value column.
  const labelW = 110;
  const pair = (label: string, value: string, o: { font?: string; size?: number; color?: string } = {}) => {
    const y = doc.y;
    doc.fillColor(MUTED).font(REGULAR).fontSize(9.5).text(label, left, y, { width: labelW });
    const afterLabel = doc.y;
    doc.fillColor(o.color ?? INK).font(o.font ?? REGULAR).fontSize(o.size ?? 10.5).text(value, left + labelW + 8, y, { width: width - labelW - 8 });
    doc.y = Math.max(afterLabel, doc.y) + 5;
  };
  for (const r of d.rows) pair(r.label, r.value);

  // Amount in figures and in words.
  doc.y += 4;
  doc.moveTo(left, doc.y).lineTo(left + width, doc.y).strokeColor("#cccccc").lineWidth(0.5).stroke();
  doc.y += 10;
  pair(d.amount.label, d.amount.figures, { font: "semibold", size: 15, color: d.voided ? MUTED : INK });
  pair(d.amount.wordsLabel, d.amount.words);

  doc.end();
  return done;
}
