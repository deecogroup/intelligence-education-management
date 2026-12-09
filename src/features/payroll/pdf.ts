import path from "node:path";
import PDFDocument from "pdfkit";
import { readLogo } from "@/features/receipts/pdf";
import { formatDate } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { lineKindLabel, rangeText, type PayrollExportCenter, type PayrollExportLabels } from "./export";
import type { PayStatementDetail } from "./service";

// One teacher's pay statement for a period as an A4 PDF (issue #143 AC4; ADR 0012): PDFKit with the embedded Be Vietnam
// Pro, like the receipt (the standard PDF fonts have no Vietnamese letters). Lines per branch, each branch's total and
// the total of the parts in the file; a draft part carries a visible "Nháp" mark and the page a watermark. A viewer who
// holds only some branches gets only those parts and is told so. Amounts in full (`1.234.000 ₫`). Pure: no database.

const FONT_DIR = path.join(process.cwd(), "assets", "fonts", "be-vietnam-pro");
const REGULAR = path.join(FONT_DIR, "BeVietnamPro-Regular.ttf");
const SEMIBOLD = path.join(FONT_DIR, "BeVietnamPro-SemiBold.ttf");
const MARGIN = 36;
const INK = "#111111";
const MUTED = "#555555";
const DANGER = "#b91c1c";
const RULE = "#cccccc";

// Column widths of the lines table, summing to the A4 text width (595.28 - 72 = 523).
const COLS = [58, 62, 150, 70, 80, 103] as const;

export async function renderPayStatementPdf(s: PayStatementDetail, center: PayrollExportCenter, labels: PayrollExportLabels): Promise<Uint8Array> {
  const range = rangeText(s.period.startsOn, s.period.endsOn);
  const title = labels.statementTitle(range);
  const doc = new PDFDocument({ size: "A4", margin: MARGIN, font: REGULAR, bufferPages: false, info: { Title: title, Author: center.name } });
  doc.registerFont("semibold", SEMIBOLD);
  const chunks: Buffer[] = [];
  const done = new Promise<Uint8Array>((resolve, reject) => {
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(new Uint8Array(Buffer.concat(chunks))));
    doc.on("error", reject);
  });
  const width = doc.page.width - MARGIN * 2;
  const left = MARGIN;
  const bottom = () => doc.page.height - MARGIN;
  const hasDraft = s.parts.some((p) => p.status === "draft");

  const watermark = () => {
    if (!hasDraft) return;
    const y = doc.y;
    doc.save();
    doc.rotate(-35, { origin: [doc.page.width / 2, doc.page.height / 2] });
    doc.fillColor("#ececec").font("semibold").fontSize(96).text(labels.draftMark.toLocaleUpperCase("vi"), 60, doc.page.height / 2 - 40, { lineBreak: false });
    doc.restore();
    doc.y = y;
  };
  doc.on("pageAdded", watermark);
  watermark();

  let textX = left;
  const logo = readLogo(center.logoUrl);
  if (logo) {
    try {
      doc.image(logo, left, MARGIN, { fit: [44, 44] });
      textX = left + 54;
    } catch {
      textX = left;
    }
  }
  doc.fillColor(INK).font("semibold").fontSize(13).text(center.name, textX, MARGIN, { width: width - (textX - left) });
  doc.y = Math.max(doc.y, MARGIN + 48) + 10;
  doc.fillColor(INK).font("semibold").fontSize(17).text(title, left, doc.y, { width, align: "center" });
  doc.y += 8;

  const pair = (label: string, value: string, o: { font?: string; size?: number } = {}) => {
    const y = doc.y;
    doc.fillColor(MUTED).font(REGULAR).fontSize(9.5).text(label, left, y, { width: 130 });
    const afterLabel = doc.y;
    doc.fillColor(INK).font(o.font ?? REGULAR).fontSize(o.size ?? 10.5).text(value, left + 138, y, { width: width - 138 });
    doc.y = Math.max(afterLabel, doc.y) + 4;
  };
  const rule = () => {
    doc.moveTo(left, doc.y).lineTo(left + width, doc.y).strokeColor(RULE).lineWidth(0.5).stroke();
    doc.y += 8;
  };
  rule();
  pair(labels.fields.teacher, s.teacher.fullName);
  pair(labels.fields.period, range);
  if (s.limitedToOwnBranches) pair("", labels.limitedNote);
  doc.y += 4;

  const c = labels.columns;
  const xs = COLS.reduce<number[]>((acc, _w, i) => [...acc, i === 0 ? left : acc[i - 1] + COLS[i - 1]], []);
  const head = [c.date, c.time, c.class, c.quantity, c.rate, c.amount];
  const drawHead = () => {
    const y = doc.y;
    doc.fillColor(MUTED).font("semibold").fontSize(8.5);
    head.forEach((h, i) => doc.text(h, xs[i] + 2, y, { width: COLS[i] - 6, align: i >= 3 ? "right" : "left" }));
    doc.y = y + 14;
    doc.moveTo(left, doc.y).lineTo(left + width, doc.y).strokeColor(RULE).lineWidth(0.5).stroke();
    doc.y += 4;
  };

  for (const part of s.parts) {
    if (doc.y + 80 > bottom()) {
      doc.addPage();
      doc.y = MARGIN;
    }
    rule();
    doc.fillColor(INK).font("semibold").fontSize(12).text(part.branchName, left, doc.y, { width, continued: part.status === "draft" });
    if (part.status === "draft") doc.fillColor(DANGER).text(`  ${labels.draftMark}`, { continued: false });
    doc.y += 4;
    drawHead();
    for (const l of part.lines) {
      const ex = { kind: l.kind, amountVnd: l.amountVnd };
      const quantity = l.kind === "session" && l.quantity !== null && l.unit ? labels.quantity[l.unit](l.quantity) : "";
      const rate = l.rateVnd !== null && l.unit ? labels.rate[l.unit](formatVnd(l.rateVnd)) : "";
      const cells =
        l.kind === "session"
          ? [
              l.sessionDay ? formatDate(l.sessionDay) : "",
              l.startTime && l.endTime ? `${l.startTime}–${l.endTime}` : "",
              `${l.className ?? ""}${l.substitute ? ` (${labels.substitute})` : ""}`,
              quantity,
              rate,
              l.unpriced ? labels.unpriced : formatVnd(l.amountVnd),
            ]
          : [lineKindLabel(ex, labels), "", l.note ?? "", "", "", formatVnd(l.amountVnd)];
      doc.font(REGULAR).fontSize(8.5);
      const h = Math.max(...cells.map((t, i) => doc.heightOfString(t, { width: COLS[i] - 6 }))) + 5;
      if (doc.y + h > bottom() - 20) {
        doc.addPage();
        doc.y = MARGIN;
        drawHead();
      }
      const y = doc.y;
      doc.fillColor(INK);
      cells.forEach((t, i) => doc.text(t, xs[i] + 2, y, { width: COLS[i] - 6, align: i >= 3 ? "right" : "left" }));
      doc.y = y + h;
    }
    if (part.lines.length === 0) doc.fillColor(MUTED).text("–", left, doc.y);
    doc.y += 4;
    if (doc.y + 24 > bottom()) {
      doc.addPage();
      doc.y = MARGIN;
    }
    pair(labels.fields.branchTotal, formatVnd(part.totalVnd), { font: "semibold" });
  }

  if (doc.y + 60 > bottom()) {
    doc.addPage();
    doc.y = MARGIN;
  }
  rule();
  pair(labels.fields.total, formatVnd(s.totalVnd), { font: "semibold", size: 14 });
  doc.end();
  return done;
}
