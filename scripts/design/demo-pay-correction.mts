// Design-only pages for #317, in the clickable demo (ADR 0015): (1) the control in the "Thêm thưởng / khấu trừ" dialog that names
// the earlier approved line a correction fixes (service: correctsLineId; error pay_statement.correction_invalid), (2) the empty
// state of My pay (/teacher/pay) for accountants and HR, which links to Bảng lương (/staff/payroll), and of a teacher's pay rates
// (/teacher/pay-rates), which links to Đơn giá dạy (/staff/payroll/rates). The real app does not have either yet: this changes the
// demo only. Static pages written under /design/317/ by build-demo.mts: no app code, no database, only generated,
// obviously fake sample data. The Vietnamese text is in COPY and moves to messages/vi.json (`payroll.adjust.correction.*`,
// `myPay.notTeacher.*`) when the owner approves. The demo has no page for /teacher/pay that accountants can open, so these are
// the pages that show it. Look at every page at 375 px and at 1280 px.
//
//   node scripts/design/demo-pay-correction.mts --out=<dir> [--base=/repo-name]
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const PAY_CORRECTION_DEMO_DIR = "design/317";

const COPY = {
  strip: "Bản thiết kế đề xuất (#317), chưa có trong ứng dụng. Dữ liệu mẫu, không lưu.",
  stripMenu: "Xem các màn hình khác",
  stripBack: "Về trang chọn vai trò",
  center: "Trung tâm Mẫu A",
  menu: "Mở menu",
  navLabel: "Điều hướng chính",
  nav: ["Bảng lương", "Giáo viên", "Báo cáo"],
  before: "Hiện tại (trước khi thay đổi)",
  who: { accountant: "Kế toán (Mẫu)", owner: "Chủ trung tâm (Mẫu)" },
  // staff page behind the dialog
  pageTitle: "Giáo viên A (Mẫu)",
  pageSub: "Kỳ lương 12/2026 · Chi nhánh 1 · Phiếu lương nháp",
  add: "Thêm thưởng / khấu trừ",
  lines: [
    ["Buổi dạy 03/12/2026, lớp TN1-A", "450.000 ₫"],
    ["Buổi dạy 05/12/2026, lớp TN1-A", "450.000 ₫"],
  ],
  // dialog (existing texts, messages/vi.json payroll.adjust)
  dTitle: "Thêm thưởng hoặc khấu trừ",
  dIntro: "Khoản này được ghi thành một dòng điều chỉnh trên phiếu lương nháp của giáo viên tại chi nhánh đã chọn. Giáo viên sẽ thấy ghi chú khi phiếu lương được duyệt.",
  kind: "Loại",
  kinds: ["Thưởng", "Khấu trừ"],
  branch: "Chi nhánh",
  amount: "Số tiền",
  amountHelp: "Nhập số tiền dương, ví dụ 500.000. Khấu trừ sẽ được trừ vào tổng tiền.",
  note: "Ghi chú",
  noteHelp: "Bắt buộc. Ghi rõ lý do để giáo viên và người duyệt hiểu.",
  cancel: "Hủy",
  save: "Thêm",
  // NEW: the correction control
  corrCheck: "Khoản này sửa một dòng ở một kỳ lương trước đó",
  corrLabel: "Dòng cần sửa",
  corrChoose: "Chọn dòng cần sửa",
  corrHelp: "Chỉ có các dòng trong phiếu lương đã duyệt của giáo viên này, cùng chi nhánh, ở các kỳ lương trước. Dòng cũ giữ nguyên; khoản này nằm trên phiếu lương nháp của kỳ này.",
  corrEmpty: "Giáo viên này chưa có dòng nào ở kỳ lương trước tại chi nhánh đã chọn.",
  corrGroups: [
    ["Kỳ lương 11/2026", ["12/11/2026 · Buổi dạy · TN1-A · 450.000 ₫", "14/11/2026 · Buổi dạy · TN1-A · 450.000 ₫", "Thưởng · 500.000 ₫ · Thưởng chuyên cần"]],
    ["Kỳ lương 10/2026", ["29/10/2026 · Buổi dạy · TN1-A · 450.000 ₫", "Khấu trừ · 100.000 ₫ · Trừ nhầm buổi nghỉ"]],
  ] as [string, string[]][],
  corrError: "Chỉ điều chỉnh được một dòng trong phiếu lương đã duyệt của giáo viên này, cùng chi nhánh và ở kỳ lương trước.", // existing text: errors.pay_statement.correction_invalid
  // My pay
  myPay: "Lương của tôi",
  teacherNav: ["Hôm nay", "Thời khóa biểu", "Báo cáo", "Cá nhân"],
  beforeTitle: "Màn hình dành cho giáo viên",
  beforeBody: "Để xem lịch dạy của một giáo viên, mở danh sách giáo viên và chọn Lịch dạy.",
  beforeLink: "Mở danh sách giáo viên",
  afterTitle: "Trang này dành cho giáo viên",
  afterBody: "Phiếu lương của giáo viên ở chi nhánh bạn xem ở màn hình Bảng lương.",
  afterLink: "Mở bảng lương",
  // Teacher pay rates (/teacher/pay-rates, src/app/teacher/pay-rates/page.tsx): the page heading is payRates.myTitle; the empty state is
  // the shared NotTeacherState (timetable.notTeacher, link to /staff/teachers, which accountants cannot open: 403; HR can).
  ratesTitle: "Đơn giá dạy của tôi",
  // The fix links to the payroll rates list (/staff/payroll/rates, menu "Đơn giá dạy"), which the pay roles can open; Bảng lương has no rates.
  ratesAfterBody: "Để xem đơn giá dạy của giáo viên tại chi nhánh của bạn, mở màn hình Đơn giá dạy.",
  ratesAfterLink: "Mở đơn giá dạy",
};

// The line the "on" page has chosen: the first option of the first group. The note under the select is built from it.
const PICKED_GROUP = COPY.corrGroups[0];
const pickedParts = PICKED_GROUP[1][0].split(" · "); // date, kind, class, amount
const PICKED_AMOUNT = pickedParts[3].replace(/[^\d.]/g, "");
const PICKED_TEXT = `Sẽ sửa: ${pickedParts[1]} ${pickedParts[0]}, lớp ${pickedParts[2]}, ${pickedParts[3]} (${PICKED_GROUP[0].replace("Kỳ", "kỳ")}).`;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const svg = (d: string) => `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const MENU = svg('<path d="M4 6h16M4 12h16M4 18h16"/>');
const INBOX = svg('<polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/>');

type PageDef = { id: string; label: string; html: (ctx: Ctx) => string };
type Ctx = { base: string; href: (id: string) => string; current: string };

const head = (ctx: Ctx, title: string) => `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)}</title>
<link rel="stylesheet" href="${ctx.base}/consent-demo.css">
<link rel="stylesheet" href="${ctx.base}/alerts-shell-demo.css">
<link rel="stylesheet" href="${ctx.base}/owner-alerts-demo.css">
<link rel="stylesheet" href="${ctx.base}/pay-correction-demo.css">
</head>
<body class="cd">`;

function strip(ctx: Ctx): string {
  const li = (p: PageDef) => `<li${p.id === ctx.current ? ' aria-current="page"' : ""}><a href="${ctx.href(p.id)}">${esc(p.label)}</a></li>`;
  return `<div class="cd-strip"><details><summary>${esc(COPY.strip)} ${esc(COPY.stripMenu)}</summary><ul>
${PAGES.map(li).join("")}<li class="grp"><a href="${ctx.base}/">${esc(COPY.stripBack)}</a></li></ul></details></div>`;
}

// ---------------------------------------------------------------- (1) dialog

type DialogOpts = { corr: "none" | "off" | "on" | "empty" | "error"; before?: boolean };

function staffPage(ctx: Ctx, dialog: string): string {
  const nav = COPY.nav.map((n) => `<a href="${ctx.href(ctx.current)}"${n === "Bảng lương" ? ' aria-current="page"' : ""}>${esc(n)}</a>`).join("");
  const rows = COPY.lines.map(([a, b]) => `<tr><td>${esc(a)}</td><td style="text-align:right">${esc(b)}</td></tr>`).join("");
  return `${head(ctx, COPY.add)}${strip(ctx)}
<div class="oa-wrap"><aside class="s-side"><div class="s-brand"><span class="p-logo" aria-hidden="true">A</span>${esc(COPY.center)}</div>
<nav class="s-nav" aria-label="${esc(COPY.navLabel)}">${nav}</nav></aside>
<div><header class="oa-bar"><a class="ap-menu" style="display:inline-grid" href="${ctx.href(ctx.current)}" aria-label="${esc(COPY.menu)}">${MENU}</a>
<div class="grow"><strong>${esc(COPY.center)}</strong><span class="small muted" style="display:block">${esc(COPY.who.owner)}</span></div></header>
<main class="oa-main" id="main"><div class="stack-sm"><h1>${esc(COPY.pageTitle)}</h1><p class="small muted">${esc(COPY.pageSub)}</p></div>
<div><a class="btn" href="${ctx.href(ctx.current)}">+ ${esc(COPY.add)}</a></div>
<div class="tbl-wrap"><table class="tbl"><tbody>${rows}</tbody></table></div></main></div></div>
${dialog}
</body>
</html>
`;
}

function dialog(o: DialogOpts, ctx: Ctx): string {
  const err = o.corr === "error";
  const checked = o.corr === "on" || o.corr === "empty" || err;
  const opt = (s: string, sel = false) => `<option${sel ? " selected" : ""}>${esc(s)}</option>`;
  let corr = "";
  if (o.corr !== "none") {
    let body = "";
    if (o.corr === "empty") {
      body = `<p class="notice notice-info" role="status">${esc(COPY.corrEmpty)}</p>`;
    } else {
      const groups = COPY.corrGroups
        .map(([g, os]) => `<optgroup label="${esc(g)}">${os.map((s, i) => opt(s, o.corr === "on" && g === PICKED_GROUP[0] && i === 0)).join("")}</optgroup>`)
        .join("");
      const placeholder = opt(COPY.corrChoose, o.corr !== "on");
      body = `<div class="field"><label class="label" for="corr-line">${esc(COPY.corrLabel)} <span class="req" aria-hidden="true">*</span></label>
<select class="input" id="corr-line"${err ? ' aria-invalid="true" aria-describedby="corr-help corr-err"' : ' aria-describedby="corr-help"'}>${placeholder}${groups}</select>
<p class="hint" id="corr-help">${esc(COPY.corrHelp)}</p>
${o.corr === "on" ? `<p class="pc-picked" role="status">${esc(PICKED_TEXT)}</p>` : ""}
${err ? `<p class="err" id="corr-err" role="alert">${esc(COPY.corrError)}</p>` : ""}</div>`;
    }
    corr = `<div class="pc-corr"><label class="opt"><input type="checkbox"${checked ? " checked" : ""}><span>${esc(COPY.corrCheck)}</span></label>
<div class="pc-corr-body">${body}</div></div>`;
  }
  return `<div class="scrim"><div class="dialog" role="dialog" aria-modal="true" aria-labelledby="d-t">
<div class="stack-sm">${o.before ? `<span class="pc-before-tag">${esc(COPY.before)}</span>` : ""}<h2 id="d-t">${esc(COPY.dTitle)}</h2><p class="small muted">${esc(COPY.dIntro)}</p></div>
<form class="stack" onsubmit="return false">
<div class="field"><label class="label" for="k">${esc(COPY.kind)}</label><select class="input" id="k">${COPY.kinds.map((k) => `<option>${esc(k)}</option>`).join("")}</select></div>
<div class="field"><label class="label" for="b">${esc(COPY.branch)}</label><select class="input" id="b"><option>Chi nhánh 1</option></select></div>
${corr}
<div class="field"><label class="label" for="a">${esc(COPY.amount)}</label><input class="input" id="a" inputmode="numeric" value="${o.corr === "on" ? PICKED_AMOUNT : ""}" aria-describedby="a-h"><p class="hint" id="a-h">${esc(COPY.amountHelp)}</p></div>
<div class="field"><label class="label" for="n">${esc(COPY.note)}</label><textarea class="textarea" id="n" aria-describedby="n-h">${o.corr === "on" ? "Bù buổi dạy tháng 11 chưa tính." : ""}</textarea><p class="hint" id="n-h">${esc(COPY.noteHelp)}</p></div>
<div class="dialog-actions"><button class="btn btn-primary" type="submit">${esc(COPY.save)}</button><a class="btn" href="${ctx.href(ctx.current)}">${esc(COPY.cancel)}</a></div>
</form></div></div>`;
}

// ---------------------------------------------------------------- (2) My pay

function myPay(ctx: Ctx, after: boolean, page: "pay" | "rates" = "pay"): string {
  const heading = page === "rates" ? COPY.ratesTitle : COPY.myPay;
  const title = after ? COPY.afterTitle : COPY.beforeTitle;
  const body = after ? (page === "rates" ? COPY.ratesAfterBody : COPY.afterBody) : COPY.beforeBody;
  const link = after ? (page === "rates" ? COPY.ratesAfterLink : COPY.afterLink) : COPY.beforeLink;
  const nav = COPY.teacherNav.map((n) => `<a href="${ctx.href(ctx.current)}"${n === "Cá nhân" ? ' aria-current="page"' : ""}>${esc(n)}</a>`).join("");
  return `${head(ctx, heading)}${strip(ctx)}
<div class="pc-teacher"><header class="pc-thead"><div class="in"><span class="logo" aria-hidden="true">${svg('<path d="M22 10 12 5 2 10l10 5 10-5z"/><path d="M6 12v5c3 3 9 3 12 0v-5"/>')}</span><span class="name">${esc(COPY.center)}</span><span class="avatar" aria-hidden="true">K</span></div></header>
<main class="pc-main" id="main">${after ? "" : `<span class="pc-before-tag">${esc(COPY.before)}</span>`}<h1>${esc(heading)}</h1>
<section class="pc-empty"><span class="ico">${INBOX}</span><h2>${esc(title)}</h2><p class="small muted">${esc(body)}</p><a class="btn" href="${ctx.href(ctx.current)}">${esc(link)}</a></section>
<p class="small muted">${esc(COPY.who.accountant)}</p></main>
<nav class="pc-nav" aria-label="${esc(COPY.navLabel)}"><div class="in">${nav}</div></nav></div>
</body>
</html>
`;
}

export const PAGES: PageDef[] = [
  { id: "adjust-before", label: "Trước: hộp thoại Thêm thưởng / khấu trừ", html: (c) => staffPage(c, dialog({ corr: "none", before: true }, c)) },
  { id: "adjust-off", label: "Sau: hộp thoại, chưa chọn sửa dòng cũ", html: (c) => staffPage(c, dialog({ corr: "off" }, c)) },
  { id: "adjust-on", label: "Sau: đã chọn dòng của kỳ lương trước", html: (c) => staffPage(c, dialog({ corr: "on" }, c)) },
  { id: "adjust-empty", label: "Sau: không có dòng nào để sửa", html: (c) => staffPage(c, dialog({ corr: "empty" }, c)) },
  { id: "adjust-error", label: "Sau: lỗi khi dòng không hợp lệ", html: (c) => staffPage(c, dialog({ corr: "error" }, c)) },
  { id: "pay-before", label: "Trước: Lương của tôi, kế toán hoặc nhân sự", html: (c) => myPay(c, false) },
  { id: "pay-after", label: "Sau: Lương của tôi, kế toán hoặc nhân sự", html: (c) => myPay(c, true) },
  { id: "pay-rates-before", label: "Trước: Đơn giá dạy của tôi, kế toán hoặc nhân sự", html: (c) => myPay(c, false, "rates") },
  { id: "pay-rates-after", label: "Sau: Đơn giá dạy của tôi, kế toán hoặc nhân sự", html: (c) => myPay(c, true, "rates") },
];

/** Pages as { relative file path: html }. `base` is the demo's base path ("" or "/repo"). */
export function payCorrectionDemoPages(base: string): Record<string, string> {
  const root = `${base}/${PAY_CORRECTION_DEMO_DIR}`;
  const out: Record<string, string> = {};
  for (const p of PAGES) out[`${PAY_CORRECTION_DEMO_DIR}/${p.id}.html`] = p.html({ base, href: (id) => `${root}/${id}`, current: p.id });
  return out;
}

export function writePayCorrectionDemo(outDir: string, base: string) {
  for (const [rel, html] of Object.entries(payCorrectionDemoPages(base))) {
    const file = path.join(outDir, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, html);
  }
  const demo = path.join(import.meta.dirname, "demo");
  cpSync(path.join(demo, "consent.css"), path.join(outDir, "consent-demo.css"));
  cpSync(path.join(demo, "alerts-shell.css"), path.join(outDir, "alerts-shell-demo.css"));
  cpSync(path.join(demo, "owner-alerts.css"), path.join(outDir, "owner-alerts-demo.css"));
  cpSync(path.join(demo, "pay-correction.css"), path.join(outDir, "pay-correction-demo.css"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const out = path.resolve(arg("out") ?? "pay-correction-demo-preview");
  writePayCorrectionDemo(out, (arg("base") ?? "").replace(/\/+$/, ""));
  console.log(`Wrote ${PAGES.length} pages to ${out}/${PAY_CORRECTION_DEMO_DIR}/`);
}
