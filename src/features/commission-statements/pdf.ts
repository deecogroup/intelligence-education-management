import path from "node:path";
import PDFDocument from "pdfkit";
import { readLogo } from "@/features/receipts/pdf";
import { formatDate, formatDateTime } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { monthText, type StatementExportCenter, type StatementExportLabels } from "./export";
import type { CommissionStatementDetail } from "./service";

// One commission statement as an A4 PDF (issue #153, contract §6; ADR 0012): PDFKit with the embedded
// Be Vietnam Pro, like the receipt (no standard PDF fonts: they have no Vietnamese letters). A draft
// carries a visible "Bản nháp" mark in the header and as a watermark on every page. Amounts are shown in
// full (`1.234.000 ₫`), never compact. Pure: no database, no next/*.

const FONT_DIR = path.join(process.cwd(), "assets", "fonts", "be-vietnam-pro");
const REGULAR = path.join(FONT_DIR, "BeVietnamPro-Regular.ttf");
const SEMIBOLD = path.join(FONT_DIR, "BeVietnamPro-SemiBold.ttf");
const MARGIN = 36;
const INK = "#111111";
const MUTED = "#555555";
const DANGER = "#b91c1c";
const RULE = "#cccccc";

// Column widths of the lines table, summing to the A4 text width (595.28 - 72 = 523).
const COLS = [54, 64, 112, 108, 92, 93] as const;

export async function renderStatementPdf(s: CommissionStatementDetail, center: StatementExportCenter, labels: StatementExportLabels): Promise<Uint8Array> {
  const title = labels.title(monthText(s.month));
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
  const isDraft = s.status === "draft";

  const watermark = () => {
    if (!isDraft) return;
    const y = doc.y;
    doc.save();
    doc.rotate(-35, { origin: [doc.page.width / 2, doc.page.height / 2] });
    doc.fillColor("#ececec").font("semibold").fontSize(96).text(labels.draftMark.toLocaleUpperCase("vi"), 60, doc.page.height / 2 - 40, { lineBreak: false });
    doc.restore();
    doc.y = y;
  };
  doc.on("pageAdded", watermark);
  watermark();

  // Header: logo (when safe), center and branch.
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
  doc.font(REGULAR).fontSize(9).fillColor(MUTED).text(s.branchName, textX, doc.y, { width: width - (textX - left) });
  doc.y = Math.max(doc.y, MARGIN + 48) + 10;

  doc.fillColor(INK).font("semibold").fontSize(17).text(title, left, doc.y, { width, align: "center" });
  if (isDraft) {
    doc.fillColor(DANGER).font("semibold").fontSize(13).text(labels.draftMark, left, doc.y + 2, { width, align: "center" });
  }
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
  const f = labels.fields;
  pair(f.branch, s.branchName);
  pair(f.salesperson, s.salesName);
  pair(f.month, monthText(s.month));
  pair(f.status, labels.status[s.status]);
  if (s.approvedAt) pair(f.approvedAt, `${formatDateTime(new Date(s.approvedAt), center.timeZone)}${s.approvedByName ? ` (${s.approvedByName})` : ""}`);
  doc.y += 4;
  rule();

  // Lines table.
  const xs = COLS.reduce<number[]>((acc, w, i) => [...acc, i === 0 ? left : acc[i - 1] + COLS[i - 1]], []);
  const c = labels.columns;
  const head = [c.date, c.kind, c.student, c.course, c.base, c.amount];
  const drawHead = () => {
    const y = doc.y;
    doc.fillColor(MUTED).font("semibold").fontSize(8.5);
    head.forEach((h, i) => doc.text(h, xs[i] + 2, y, { width: COLS[i] - 6, align: i >= 4 ? "right" : "left" }));
    doc.y = y + 14;
    doc.moveTo(left, doc.y).lineTo(left + width, doc.y).strokeColor(RULE).lineWidth(0.5).stroke();
    doc.y += 4;
  };
  drawHead();
  doc.font(REGULAR).fontSize(8.5);
  for (const l of s.lines) {
    const cells = [
      formatDate(l.earnedOn) + (l.carriedOver ? `\n${labels.carriedOverMark}` : ""),
      labels.kinds[l.kind],
      l.studentMovedAway ? labels.studentMovedAway : l.studentName,
      l.courseName,
      formatVnd(l.baseVnd),
      formatVnd(l.amountVnd),
    ];
    doc.font(REGULAR).fontSize(8.5);
    const h = Math.max(...cells.map((t, i) => doc.heightOfString(t, { width: COLS[i] - 6 }))) + 5;
    if (doc.y + h > bottom() - 20) {
      doc.addPage();
      doc.y = MARGIN;
      drawHead();
    }
    const y = doc.y;
    doc.fillColor(INK);
    cells.forEach((t, i) => doc.text(t, xs[i] + 2, y, { width: COLS[i] - 6, align: i >= 4 ? "right" : "left" }));
    doc.y = y + h;
  }
  if (s.lines.length === 0) doc.fillColor(MUTED).text("–", left, doc.y);
  doc.y += 4;

  // Totals block (kept together on one page).
  if (doc.y + 110 > bottom()) {
    doc.addPage();
    doc.y = MARGIN;
  }
  rule();
  pair(f.lineCount, String(s.lineCount));
  pair(f.revenue, formatVnd(s.revenueVnd));
  pair(f.linesTotal, formatVnd(s.linesTotalVnd));
  pair(f.tierBonus, `${formatVnd(s.tierBonusVnd)}${s.tier ? ` (${labels.tierText(s.tier)})` : ""}`);
  pair(f.total, formatVnd(s.totalVnd), { font: "semibold", size: 14 });

  doc.end();
  return done;
}
