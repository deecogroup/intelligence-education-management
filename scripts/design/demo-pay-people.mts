// Design-only pages for #414: per-person breakdown panels (by teacher for pay, by salesperson for commission) on the
// pay and commission report (/staff/reports/pay-commission), in the clickable demo (ADR 0015). Static pages written under
// /design/414/ by build-demo.mts: no app code, no database, only generated, obviously fake sample data. All Vietnamese text
// is in COPY below and moves to messages/vi.json (`payCommissionReport.people.*`) when the panel is built.
// Responsive: look at every page at 375 px and at 1280 px. Styles: demo/consent.css + alerts-shell.css + owner-alerts.css + pay-people.css.
//
//   tsx scripts/design/demo-pay-people.mts --out=<dir> [--base=/repo-name]   (writes the pages, for a quick look)
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const PAY_PEOPLE_DEMO_DIR = "design/414";
const DRAFT_COMMISSION = 1_900_000; // the part of the provisional commission that sits on draft statements (tile "Bản nháp")
const TOP_N = 6; // rows before "Còn lại"; with TOP_N + 1 people or fewer, everyone is listed

// ---------------------------------------------------------------- copy (Vietnamese; glossary terms)

const COPY = {
  strip: "Bản thiết kế đề xuất (#414), chưa hoàn thiện trong ứng dụng. Dữ liệu mẫu, không lưu.",
  stripMenu: "Xem các màn hình khác",
  stripBack: "Về trang chọn vai trò",
  center: "Trung tâm Mẫu A",
  menu: "Mở menu",
  navLabel: "Điều hướng chính",
  nav: ["Hiệu quả kinh doanh", "Báo cáo", "Bảng lương", "Hoa hồng"],
  title: "Lương và hoa hồng",
  subtitle: "Từ tháng 07/2026 đến tháng 12/2026",
  allBranches: "Tất cả chi nhánh",
  presetsLabel: "Khoảng thời gian",
  presets: ["3 tháng", "6 tháng", "12 tháng"],
  branch: "Chi nhánh",
  apply: "Áp dụng",
  export: "Xuất Excel",
  tiles: { pay: "Lương đã duyệt", commission: "Hoa hồng đã duyệt", provisional: "Tạm tính", draft: "Bản nháp" },
  provisionalWord: "Tạm tính",
  trendTitle: "Theo tháng",
  trendNote: "Biểu đồ theo tháng: không đổi trong thiết kế này (#387).",
  currentMonthOpen: "Tháng hiện tại chưa kết thúc",
  byBranch: "Theo chi nhánh",
  payPeople: "Lương theo giáo viên",
  commissionPeople: "Hoa hồng theo tư vấn viên",
  peopleSub: "Chỉ tính số đã duyệt, xếp từ cao xuống thấp. Số tạm tính ghi riêng bên dưới tên.",
  rest: "Còn lại ({n} {who})",
  who: { teacher: "giáo viên", sales: "tư vấn viên" },
  viewAll: "Xem tất cả",
  provisionalRow: "Tạm tính: {amount} (chưa duyệt)",
  rowName: "{name}: đã duyệt {amount}, {pct}% tổng đã duyệt.",
  rowNameProv: " Tạm tính {amount}, chưa duyệt, không nằm trong thanh.",
  restName: "Còn lại, {n} {who}: đã duyệt {amount}, {pct}% tổng đã duyệt.",
  pay: "Lương",
  commission: "Hoa hồng",
  showTable: "Xem bảng số liệu",
  cols: { name: "Tên", branch: "Chi nhánh", approved: "Đã duyệt", provisional: "Tạm tính", total: "Tổng cộng" },
  tableTeacher: "Lương theo giáo viên",
  tableSales: "Hoa hồng theo tư vấn viên",
  before: "Hiện tại (trước khi thay đổi)",
  who2: { owner: "Chủ trung tâm (Mẫu)", hr: "Nhân sự (Mẫu)", manager: "Quản lý chi nhánh 1 (Mẫu)" },
  notePanelHr: "Nhân sự chỉ thấy lương, không thấy hoa hồng.",
};

// ---------------------------------------------------------------- fake data (VND integers)

type Person = { name: string; branch: 1 | 2; approved: number; provisional: number };
const TEACHERS: Person[] = [
  { name: "Giáo viên A (Mẫu)", branch: 1, approved: 21_400_000, provisional: 3_200_000 },
  { name: "Giáo viên B (Mẫu)", branch: 2, approved: 18_900_000, provisional: 0 },
  { name: "Giáo viên C (Mẫu)", branch: 1, approved: 16_250_000, provisional: 2_100_000 },
  { name: "Giáo viên D (Mẫu)", branch: 2, approved: 14_800_000, provisional: 0 },
  { name: "Giáo viên E (Mẫu)", branch: 1, approved: 12_600_000, provisional: 1_500_000 },
  { name: "Giáo viên F (Mẫu)", branch: 2, approved: 11_300_000, provisional: 0 },
  { name: "Giáo viên G (Mẫu)", branch: 1, approved: 8_900_000, provisional: 0 },
  { name: "Giáo viên H (Mẫu)", branch: 2, approved: 7_400_000, provisional: 0 },
  { name: "Giáo viên I (Mẫu)", branch: 1, approved: 5_600_000, provisional: 900_000 },
  { name: "Giáo viên K (Mẫu)", branch: 2, approved: 4_100_000, provisional: 0 },
  { name: "Giáo viên L (Mẫu)", branch: 1, approved: 2_700_000, provisional: 0 },
];
const SALES: Person[] = [
  { name: "Tư vấn viên A (Mẫu)", branch: 1, approved: 9_800_000, provisional: 1_400_000 },
  { name: "Tư vấn viên B (Mẫu)", branch: 2, approved: 8_600_000, provisional: 0 },
  { name: "Tư vấn viên C (Mẫu)", branch: 1, approved: 7_100_000, provisional: 800_000 },
  { name: "Tư vấn viên D (Mẫu)", branch: 2, approved: 5_900_000, provisional: 0 },
  { name: "Tư vấn viên E (Mẫu)", branch: 1, approved: 4_300_000, provisional: 600_000 },
  { name: "Tư vấn viên F (Mẫu)", branch: 2, approved: 3_500_000, provisional: 0 },
  { name: "Tư vấn viên G (Mẫu)", branch: 1, approved: 2_200_000, provisional: 0 },
  { name: "Tư vấn viên H (Mẫu)", branch: 2, approved: 1_400_000, provisional: 300_000 },
];

// ---------------------------------------------------------------- formatting

const fmt = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k]));
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const dec1 = (n: number) => (Math.round(n * 10) / 10).toString().replace(".", ",");
/** Compact VND: 21,4 triệu, 850 nghìn. */
function compact(v: number): string {
  if (v >= 1e9) return `${dec1(v / 1e9)} tỷ`;
  if (v >= 1e6) return `${dec1(v / 1e6)} triệu`;
  if (v >= 1e3) return `${Math.round(v / 1e3)} nghìn`;
  return `${v}`;
}
const full = (v: number) => `${v.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".")} ₫`;
const pctOf = (v: number, total: number) => (total > 0 ? Math.round((v / total) * 100) : 0);

// ---------------------------------------------------------------- html helpers

const svg = (d: string) => `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const MENU = svg('<path d="M4 6h16M4 12h16M4 18h16"/>');

type Role = "owner" | "hr" | "manager";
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
<link rel="stylesheet" href="${ctx.base}/pay-people-demo.css">
</head>
<body class="cd">`;

function strip(ctx: Ctx): string {
  const li = (p: PageDef) => `<li${p.id === ctx.current ? ' aria-current="page"' : ""}><a href="${ctx.href(p.id)}">${esc(p.label)}</a></li>`;
  return `<div class="cd-strip"><details><summary>${esc(COPY.strip)} ${esc(COPY.stripMenu)}</summary><ul>
${PAGES.map(li).join("")}<li class="grp"><a href="${ctx.base}/">${esc(COPY.stripBack)}</a></li></ul></details></div>`;
}

function shell(ctx: Ctx, role: Role, body: string): string {
  const nav = COPY.nav
    .filter((n) => !(role === "hr" && n === "Hoa hồng"))
    .map((n) => `<a href="${ctx.href(ctx.current)}"${n === "Báo cáo" ? ' aria-current="page"' : ""}>${esc(n)}</a>`)
    .join("");
  return `${head(ctx, COPY.title)}${strip(ctx)}
<div class="oa-wrap"><aside class="s-side"><div class="s-brand"><span class="p-logo" aria-hidden="true">A</span>${esc(COPY.center)}</div>
<nav class="s-nav" aria-label="${esc(COPY.navLabel)}">${nav}</nav></aside>
<div><header class="oa-bar"><a class="ap-menu" style="display:inline-grid" href="${ctx.href(ctx.current)}" aria-label="${esc(COPY.menu)}">${MENU}</a>
<div class="grow"><strong>${esc(COPY.center)}</strong><span class="small muted" style="display:block">${esc(COPY.who2[role])}</span></div></header>
<main class="oa-main" id="main">${body}</main></div></div>
<script src="${ctx.base}/pay-people-demo.js"></script>
</body>
</html>
`;
}

// ---------------------------------------------------------------- pieces

function filterBar(role: Role): string {
  const branch =
    role === "manager"
      ? ""
      : `<label class="small muted" for="branch">${esc(COPY.branch)}</label><select class="select" id="branch"><option>${esc(COPY.allBranches)}</option><option>Chi nhánh 1</option><option>Chi nhánh 2</option></select>`;
  return `<div class="pp-filters" role="group" aria-label="${esc(COPY.presetsLabel)}"><div class="pp-presets">${COPY.presets.map((p, i) => `<a class="btn" href="#"${i === 1 ? ' aria-current="true"' : ""}>${esc(p)}</a>`).join("")}</div>
${branch}<a class="btn" href="#">${esc(COPY.apply)}</a><a class="btn" href="#">${esc(COPY.export)}</a></div>`;
}

function tiles(role: Role, pay: Person[], com: Person[]): string {
  const T = COPY.tiles;
  const prov = sum(pay.map((p) => p.provisional)) + (role === "hr" ? 0 : sum(com.map((p) => p.provisional)));
  const t = (k: string, v: string, n = "") => `<div class="pp-tile"><span class="k">${esc(k)}</span><span class="v">${esc(v)}</span>${n ? `<span class="n">${esc(n)}</span>` : ""}</div>`;
  const list = [t(T.pay, compact(sum(pay.map((p) => p.approved))))];
  if (role !== "hr") list.push(t(T.commission, compact(sum(com.map((p) => p.approved)))));
  list.push(t(T.provisional, compact(prov)));
  if (role !== "hr") list.push(t(T.draft, compact(DRAFT_COMMISSION)));
  return `<div class="pp-tiles">${list.join("")}</div>`;
}

function trend(role: Role): string {
  const pay = "M10,90 L70,80 L130,84 L190,66 L250,70 L310,52";
  const com = "M10,120 L70,116 L130,112 L190,110 L250,100 L310,96";
  return `<section class="pp-panel pp-trend" aria-label="${esc(COPY.trendTitle)}"><header><h2>${esc(COPY.trendTitle)}</h2><span class="sub">${esc(COPY.currentMonthOpen)}</span></header>
<svg viewBox="0 0 320 140" preserveAspectRatio="none" aria-hidden="true"><path d="${pay}" fill="none" stroke="#1d4ed8" stroke-width="2.5"/>${role === "hr" ? "" : `<path d="${com}" fill="none" stroke="#0f766e" stroke-width="2.5"/>`}<circle cx="310" cy="52" r="4" fill="#fff" stroke="#1d4ed8" stroke-width="2"/></svg>
<div class="legend"><span><i class="sw" style="background:#1d4ed8"></i>${esc(COPY.pay)}</span>${role === "hr" ? "" : `<span><i class="sw" style="background:#0f766e"></i>${esc(COPY.commission)}</span>`}</div>
<p class="pp-help">${esc(COPY.trendNote)}</p></section>`;
}

/** Ranked list: approved only in the bar; provisional as a word below the name; accessible name has both. */
function peoplePanel(title: string, kind: "teacher" | "sales", people: Person[], tableId: string): string {
  const sorted = [...people].sort((a, b) => b.approved - a.approved);
  const total = sum(sorted.map((p) => p.approved));
  const who = COPY.who[kind];
  const shown = sorted.length > TOP_N + 1 ? sorted.slice(0, TOP_N) : sorted;
  const rest = sorted.slice(shown.length);
  // One scale for every bar, including the summed "Còn lại" row, so no bar is cut off.
  const max = Math.max(sorted[0]?.approved ?? 1, sum(rest.map((p) => p.approved)));
  const row = (name: string, approved: number, provisional: number, nm: string, cls = "") => {
    const pct = pctOf(approved, total);
    const aria = nm + (provisional > 0 ? fmt(COPY.rowNameProv, { amount: compact(provisional) }) : "");
    return `<li class="bl-row ${cls}" role="img" aria-label="${esc(aria)}"><span class="bl-lbl">${esc(name)}</span><span class="bl-val">${esc(compact(approved))} <span class="pct">· ${pct}%</span></span>
<span class="bl-track" aria-hidden="true"><span class="bl-bar" style="width:${Math.max(2, Math.round((approved / max) * 100))}%"></span></span>
${provisional > 0 ? `<span class="bl-prov" aria-hidden="true"><i class="hatch"></i>${esc(fmt(COPY.provisionalRow, { amount: compact(provisional) }))}</span>` : ""}</li>`;
  };
  const rows = shown.map((p) => row(p.name, p.approved, p.provisional, fmt(COPY.rowName, { name: p.name, amount: compact(p.approved), pct: pctOf(p.approved, total) }))).join("");
  let restRow = "";
  if (rest.length > 0) {
    const a = sum(rest.map((p) => p.approved));
    const pv = sum(rest.map((p) => p.provisional));
    const label = fmt(COPY.rest, { n: rest.length, who });
    const nm = fmt(COPY.restName, { n: rest.length, who, amount: compact(a), pct: pctOf(a, total) });
    // The rest row is scaled like the others; its bar is neutral grey (not a person).
    restRow = row(label, a, pv, nm, "bl-rest");
  }
  const more = rest.length > 0 ? `<a class="btn btn-sm bl-more" href="#${tableId}" data-open-table="${tableId}">${esc(COPY.viewAll)}</a>` : "";
  return `<section class="pp-panel" aria-labelledby="${tableId}-t"><header><h2 id="${tableId}-t">${esc(title)}</h2></header><p class="pp-help">${esc(COPY.peopleSub)}</p>
<ul class="bl">${rows}${restRow}</ul>${more}</section>`;
}

function branchPanel(role: Role): string {
  const b = (n: 1 | 2) => ({
    pay: sum(TEACHERS.filter((p) => p.branch === n).map((p) => p.approved)),
    com: sum(SALES.filter((p) => p.branch === n).map((p) => p.approved)),
  });
  const data = [b(1), b(2)];
  const maxPay = Math.max(...data.map((d) => d.pay));
  const maxCom = Math.max(...data.map((d) => d.com));
  const rows = [1, 2]
    .map((n, i) => {
      const d = data[i];
      const aria = `Chi nhánh ${n}: ${COPY.pay.toLowerCase()} đã duyệt ${compact(d.pay)}${role === "hr" ? "" : `, ${COPY.commission.toLowerCase()} đã duyệt ${compact(d.com)}`}.`;
      return `<li class="bl-row" role="img" aria-label="${esc(aria)}"><span class="bl-lbl">Chi nhánh ${n}</span><span></span>
<div class="bl-two"><div><span class="small muted">${esc(COPY.pay)} · ${esc(compact(d.pay))}</span><span class="bl-track" style="display:block"><span class="bl-bar" style="width:${Math.round((d.pay / maxPay) * 100)}%"></span></span></div>
${role === "hr" ? "" : `<div><span class="small muted">${esc(COPY.commission)} · ${esc(compact(d.com))}</span><span class="bl-track" style="display:block"><span class="bl-bar bar2" style="width:${Math.round((d.com / maxCom) * 100)}%"></span></span></div>`}</div></li>`;
    })
    .join("");
  return `<section class="pp-panel" aria-labelledby="br-t"><header><h2 id="br-t">${esc(COPY.byBranch)}</h2></header><ul class="bl">${rows}</ul></section>`;
}

function tableBlock(id: string, caption: string, people: Person[], open: boolean): string {
  const sorted = [...people].sort((a, b) => b.approved - a.approved);
  const C = COPY.cols;
  const prov = (v: number) => (v > 0 ? `${COPY.provisionalWord}: ${full(v)}` : "–");
  return `<div class="tbl-wrap"><table class="tbl"><caption>${esc(caption)}</caption><thead><tr><th scope="col">${esc(C.name)}</th><th scope="col">${esc(C.branch)}</th><th scope="col" class="num">${esc(C.approved)}</th><th scope="col" class="num">${esc(C.provisional)}</th></tr></thead><tbody>
${sorted.map((p) => `<tr><th scope="row" style="font-weight:500;text-align:left">${esc(p.name)}</th><td>Chi nhánh ${p.branch}</td><td class="num">${esc(full(p.approved))}</td><td class="num">${esc(prov(p.provisional))}</td></tr>`).join("")}
<tr><th scope="row" style="text-align:left">${esc(C.total)}</th><td></td><td class="num"><strong>${esc(full(sum(sorted.map((p) => p.approved))))}</strong></td><td class="num">${esc(prov(sum(sorted.map((p) => p.provisional))))}</td></tr></tbody></table></div>`;
}

// ---------------------------------------------------------------- pages

function report(ctx: Ctx, role: Role, o: { after: boolean; open?: boolean }): string {
  const pay = role === "manager" ? TEACHERS.filter((p) => p.branch === 1) : TEACHERS;
  const com = role === "hr" ? [] : role === "manager" ? SALES.filter((p) => p.branch === 1) : SALES;
  const scope = role === "manager" ? "Chi nhánh 1" : COPY.allBranches;
  const panels: string[] = [];
  if (o.after) {
    panels.push(peoplePanel(COPY.payPeople, "teacher", pay, "bang-gv"));
    if (role !== "hr") panels.push(peoplePanel(COPY.commissionPeople, "sales", com, "bang-tv"));
  }
  const wide = role === "manager" ? "" : branchPanel(role).replace('class="pp-panel"', `class="pp-panel${role === "owner" || !o.after ? " wide" : ""}"`);
  const tables = o.after
    ? `<details class="pp-table" id="bang"${o.open ? " open" : ""}><summary>${esc(COPY.showTable)}</summary><div class="body">
<div id="bang-gv">${tableBlock("gv", COPY.tableTeacher, pay, true)}</div>${role === "hr" ? "" : `<div id="bang-tv">${tableBlock("tv", COPY.tableSales, com, true)}</div>`}</div></details>`
    : `<details class="pp-table"><summary>${esc(COPY.showTable)}</summary></details>`;
  const body = `${o.after ? "" : `<span class="pp-before-tag">${esc(COPY.before)}</span>`}
<div class="stack-sm"><h1>${esc(COPY.title)}</h1><p class="small muted">${esc(COPY.subtitle)} · ${esc(scope)}</p></div>
${filterBar(role)}${tiles(role, pay, com)}${trend(role)}
<div class="pp-grid">${panels.join("")}${wide}</div>${tables}`;
  return shell(ctx, role, body);
}

export const PAGES: PageDef[] = [
  { id: "before", label: "Trước: chỉ có Theo chi nhánh (chủ trung tâm)", html: (c) => report(c, "owner", { after: false }) },
  { id: "owner", label: "Sau: chủ trung tâm, lương và hoa hồng theo người", html: (c) => report(c, "owner", { after: true }) },
  { id: "owner-table", label: "Sau: chủ trung tâm, bảng số liệu đã mở", html: (c) => report(c, "owner", { after: true, open: true }) },
  { id: "hr", label: "Sau: nhân sự, chỉ lương (không có hoa hồng)", html: (c) => report(c, "hr", { after: true }) },
  { id: "manager", label: "Sau: quản lý chi nhánh 1, chỉ chi nhánh của mình", html: (c) => report(c, "manager", { after: true }) },
];

/** Pages as { relative file path: html }. `base` is the demo's base path ("" or "/repo"). */
export function payPeopleDemoPages(base: string): Record<string, string> {
  const root = `${base}/${PAY_PEOPLE_DEMO_DIR}`;
  const out: Record<string, string> = {};
  for (const p of PAGES) {
    out[`${PAY_PEOPLE_DEMO_DIR}/${p.id}.html`] = p.html({ base, href: (id) => `${root}/${id}`, current: p.id });
  }
  return out;
}

/** Writes the pages and their stylesheets into the demo site folder. */
export function writePayPeopleDemo(outDir: string, base: string) {
  for (const [rel, html] of Object.entries(payPeopleDemoPages(base))) {
    const file = path.join(outDir, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, html);
  }
  const demo = path.join(import.meta.dirname, "demo");
  cpSync(path.join(demo, "consent.css"), path.join(outDir, "consent-demo.css"));
  cpSync(path.join(demo, "alerts-shell.css"), path.join(outDir, "alerts-shell-demo.css"));
  cpSync(path.join(demo, "owner-alerts.css"), path.join(outDir, "owner-alerts-demo.css"));
  cpSync(path.join(demo, "pay-people.css"), path.join(outDir, "pay-people-demo.css"));
  cpSync(path.join(demo, "pay-people.js"), path.join(outDir, "pay-people-demo.js"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const out = path.resolve(arg("out") ?? "pay-people-demo-preview");
  writePayPeopleDemo(out, (arg("base") ?? "").replace(/\/+$/, ""));
  console.log(`Wrote ${PAGES.length} pages to ${out}/${PAY_PEOPLE_DEMO_DIR}/`);
}
