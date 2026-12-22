// Design-only pages for two proposed changes, shown in the clickable demo (ADR 0015) BEFORE the real app is touched:
//   #395 item 4  "Danh sách chờ" of a class that is no longer "Chờ mở lớp". Today the app hides "Thêm vào danh sách chờ",
//                "Mời ghi danh" AND the withdraw button (canEdit is false unless the class is planned) and shows a note.
//                Proposed: still no add and no offer, but "Rút khỏi danh sách chờ" is available on each entry (the service
//                already allows withdrawing in any class status).
//   #422 item 6  Attendance sheet: when correcting an old make-up mark is blocked because the make-up credit was booked
//                into another lesson (error `attendance.makeup_moved`), the sheet highlights that student's row and says who
//                and what to do. Saving stays all-or-nothing.
// Static pages written under /design/395/ and /design/422/ by build-demo.mts: no app code, no database, only generated,
// obviously fake sample data. All Vietnamese text is in COPY below (terms from docs/content/glossary.md) and moves to
// messages/vi.json (`waitingList.*`, `attendance.errors.*`) when the owner approves and the screens are built.
// Responsive: look at every page at 375 px and at 1280 px. Styles: consent.css + alerts-shell.css + owner-alerts.css + waiting-attendance.css.
//
//   tsx scripts/design/demo-waiting-attendance.mts --out=<dir> [--base=/repo-name]   (writes the pages, for a quick look)
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const WAITING_DEMO_DIR = "design/395";
export const ATTENDANCE_DEMO_DIR = "design/422";

// ---------------------------------------------------------------- copy (Vietnamese; glossary terms)

const COPY = {
  strip395: "Bản thiết kế đề xuất (#395), chưa có trong ứng dụng. Dữ liệu mẫu, không lưu.",
  strip422: "Bản thiết kế đề xuất (#422), chưa có trong ứng dụng. Dữ liệu mẫu, không lưu.",
  stripMenu: "Xem các màn hình khác",
  stripBack: "Về trang chọn vai trò",
  center: "Trung tâm Mẫu A",
  owner: "Quản lý chi nhánh 1 (Mẫu)",
  menu: "Mở menu",
  navLabel: "Điều hướng chính",
  nav: ["Học viên", "Lớp học", "Học phí", "Báo cáo"],
  before: "Hiện tại (trước khi thay đổi)",
  after: "Đề xuất (sau khi thay đổi)",
  // ---- #395
  classTitle: "Lớp {code}",
  classSub: "{course} · {branch}",
  classStatus: { open: "Đã mở lớp", finished: "Đã kết thúc", cancelled: "Đã hủy" },
  tabs: ["Thông tin", "Học viên", "Buổi học", "Danh sách chờ", "Lên trình độ"],
  waitTitle: "Danh sách chờ",
  waitCount: "Đang chờ {count} học viên",
  add: "Thêm vào danh sách chờ",
  offer: "Mời ghi danh",
  withdraw: "Rút khỏi danh sách chờ",
  withdrawLabel: "Rút {name} khỏi danh sách chờ",
  offerBadge: "Đã mời ghi danh",
  addedOn: "Thêm ngày {date}",
  // New note for a class that is not "Chờ mở lớp" but still has entries (replaces the old note "notPlanned" there).
  // The note the app shows today (messages/vi.json waitingList.notPlanned).
  oldNote: "Lớp không còn ở trạng thái “Chờ mở lớp” nên không thêm học viên vào danh sách chờ được.",
  closedNote: "Lớp đang ở trạng thái “{status}” nên không thêm học viên hay mời ghi danh từ danh sách chờ được. Bạn vẫn rút học viên khỏi danh sách chờ được.",
  dialogTitle: "Rút {name} khỏi danh sách chờ?",
  dialogBody: "Mã học viên {code}. Nếu thêm lại, học viên sẽ đứng ở cuối danh sách.",
  dialogSubmit: "Rút khỏi danh sách chờ",
  dialogCancel: "Không rút",
  // ---- #422
  sheetTitle: "Điểm danh",
  sheetSub: "Lớp {code} · Buổi {n} ngày {date}",
  afterWindow: "Đã hết hạn giáo viên sửa điểm danh. Khi sửa điểm danh đã lưu, cần chọn lý do; lý do được ghi vào nhật ký thao tác.",
  status: { present: "Có mặt", absent: "Vắng không phép", late: "Đi trễ", excused: "Vắng có phép" },
  tag: "Học bù",
  changedFrom: "Đã lưu: {from}. Bạn đang đổi thành: {to}.",
  progress: "Đã điểm danh {marked}/{total} học viên",
  save: "Lưu điểm danh",
  // The current message: generic, at the top of the page, no row marked.
  oldError: "Lượt học bù của buổi này đã được xếp sang buổi khác nên chưa sửa được điểm danh. Vui lòng nhờ nhân viên văn phòng xem lại lịch học bù.",
  newErrorTitle: "Chưa lưu được điểm danh. Không có thay đổi nào được lưu.",
  newErrorBody: "Lượt học bù của {name} đã được xếp vào buổi học khác nên chưa sửa được điểm danh của học viên này.",
  newErrorFix1: "Đặt lại điểm danh của {name} như cũ để lưu các thay đổi còn lại.",
  newErrorFix2: "Muốn sửa điểm danh của {name}: nhờ nhân viên văn phòng hủy lịch học bù đã xếp, rồi sửa lại.",
  newErrorTaught: "Nếu buổi học bù đã xếp đó đã diễn ra, lịch học bù không hủy được nữa. Khi đó, vui lòng nhờ nhân viên văn phòng xem lại lượt học bù của {name}.",
  rowWhy: "Học bù đã xếp sang buổi học khác nên chưa đổi được. Đặt lại như cũ để lưu.",
  putBack: "Đặt lại như cũ",
  putBackLabel: "Đặt lại điểm danh của {name} như cũ",
  goToRow: "Đến dòng của {name}",
};

// ---------------------------------------------------------------- fake data

const ENTRIES = [
  { name: "Học viên A (Mẫu)", code: "HV-0101", date: "02/11/2026", offered: true },
  { name: "Học viên B (Mẫu)", code: "HV-0102", date: "05/11/2026", offered: false },
  { name: "Học viên C (Mẫu)", code: "HV-0103", date: "19/11/2026", offered: false },
];
const SHEET: { name: string; code: string; saved: keyof typeof COPY.status; now: keyof typeof COPY.status; makeup?: boolean; blocked?: boolean }[] = [
  { name: "Học viên D (Mẫu)", code: "HV-0201", saved: "present", now: "present" },
  { name: "Học viên E (Mẫu)", code: "HV-0202", saved: "excused", now: "present", makeup: true, blocked: true },
  { name: "Học viên F (Mẫu)", code: "HV-0203", saved: "absent", now: "excused" },
  { name: "Học viên G (Mẫu)", code: "HV-0204", saved: "present", now: "late" },
];

// ---------------------------------------------------------------- helpers

const fmt = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k]));
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const svg = (d: string) => `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const MENU = svg('<path d="M4 6h16M4 12h16M4 18h16"/>');
const WARN = svg('<path d="M12 9v4M12 17h.01"/><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/>');

type PageDef = { id: string; dir: string; label: string; html: (ctx: Ctx) => string };
type Ctx = { base: string; href: (p: PageDef) => string; current: string; dir: string };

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
<link rel="stylesheet" href="${ctx.base}/waiting-attendance-demo.css">
</head>
<body class="cd">`;

function strip(ctx: Ctx): string {
  const li = (p: PageDef) => `<li${p.dir === ctx.dir && p.id === ctx.current ? ' aria-current="page"' : ""}><a href="${ctx.href(p)}">${esc(p.label)}</a></li>`;
  const text = ctx.dir === WAITING_DEMO_DIR ? COPY.strip395 : COPY.strip422;
  return `<div class="cd-strip"><details><summary>${esc(text)} ${esc(COPY.stripMenu)}</summary><ul>
${PAGES.map(li).join("")}<li class="grp"><a href="${ctx.base}/">${esc(COPY.stripBack)}</a></li></ul></details></div>`;
}

function shell(ctx: Ctx, title: string, current: string, body: string): string {
  const nav = COPY.nav.map((n) => `<a href="${ctx.href(PAGES.find((p) => p.dir === ctx.dir && p.id === ctx.current)!)}"${n === current ? ' aria-current="page"' : ""}>${esc(n)}</a>`).join("");
  const self = ctx.href(PAGES.find((p) => p.dir === ctx.dir && p.id === ctx.current)!);
  return `${head(ctx, title)}${strip(ctx)}
<div class="oa-wrap"><aside class="s-side"><div class="s-brand"><span class="p-logo" aria-hidden="true">A</span>${esc(COPY.center)}</div>
<nav class="s-nav" aria-label="${esc(COPY.navLabel)}">${nav}</nav></aside>
<div><header class="oa-bar"><a class="ap-menu" style="display:inline-grid" href="${self}" aria-label="${esc(COPY.menu)}">${MENU}</a>
<div class="grow"><strong>${esc(COPY.center)}</strong><span class="small muted" style="display:block">${esc(COPY.owner)}</span></div></header>
<main class="oa-main" id="main">${body}</main></div></div>
</body>
</html>
`;
}

const tag = (after: boolean) => `<span class="wa-tag${after ? " after" : ""}">${esc(after ? COPY.after : COPY.before)}</span>`;

// ---------------------------------------------------------------- #395

function waiting(ctx: Ctx, o: { after: boolean; status: keyof typeof COPY.classStatus; dialog?: boolean }): string {
  const statusText = COPY.classStatus[o.status];
  const tabs = COPY.tabs.map((t) => `<a href="${ctx.href(PAGES.find((p) => p.dir === ctx.dir && p.id === ctx.current)!)}"${t === "Danh sách chờ" ? ' aria-current="page"' : ""}>${esc(t)}</a>`).join("");
  const items = ENTRIES.map((e, i) => {
    const offered = e.offered ? ` <span class="chip chip-none">${esc(COPY.offerBadge)}</span>` : "";
    const self = ctx.href(PAGES.find((p) => p.dir === ctx.dir && p.id === ctx.current)!);
    const acts = o.after
      ? `<a class="btn btn-sm btn-outline-danger" href="${o.dialog ? self : ctx.href(PAGES.find((p) => p.id === "after-dialog")!)}" aria-label="${esc(fmt(COPY.withdrawLabel, { name: e.name }))}">${esc(COPY.withdraw)}</a>`
      : "";
    return `<li class="wa-item"><span class="wa-pos">${i + 1}.</span><div><div class="who">${esc(e.name)}${offered}</div><div class="small muted">${esc(e.code)} · ${esc(fmt(COPY.addedOn, { date: e.date }))}</div></div><span></span>${acts ? `<div class="acts">${acts}</div>` : ""}</li>`;
  }).join("");
  const note = `<p class="notice notice-info" role="note">${esc(o.after ? fmt(COPY.closedNote, { status: statusText }) : COPY.oldNote)}</p>`;
  const dialog = o.dialog
    ? `<div class="wa-scrim"><div class="wa-dialog" role="dialog" aria-modal="true" aria-labelledby="wd-t"><h2 id="wd-t">${esc(fmt(COPY.dialogTitle, { name: ENTRIES[1].name }))}</h2>
<p class="small muted">${esc(fmt(COPY.dialogBody, { code: ENTRIES[1].code }))}</p>
<div class="acts"><a class="btn" href="${ctx.href(PAGES.find((p) => p.id === "after")!)}">${esc(COPY.dialogCancel)}</a><a class="btn btn-danger" href="${ctx.href(PAGES.find((p) => p.id === "after")!)}">${esc(COPY.dialogSubmit)}</a></div></div></div>`
    : "";
  const body = `${tag(o.after)}
<div class="stack-sm"><div class="wa-head"><h1>${esc(fmt(COPY.classTitle, { code: "GT-D (Mẫu)" }))} <span class="chip chip-none">${esc(statusText)}</span></h1></div><p class="small muted">${esc(fmt(COPY.classSub, { course: "Giao tiếp B1 (Mẫu)", branch: "Chi nhánh 1" }))}</p></div>
<nav class="wa-tabs" aria-label="${esc(COPY.classTitle.replace("{code}", "GT-D (Mẫu)"))}">${tabs}</nav>
<div class="wa-head"><h2>${esc(COPY.waitTitle)} · ${esc(fmt(COPY.waitCount, { count: ENTRIES.length }))}</h2></div>
${note}
<section class="card" aria-label="${esc(COPY.waitTitle)}"><ul class="wa-list">${items}</ul></section>${dialog}`;
  return shell(ctx, `${COPY.waitTitle} · ${statusText}`, "Lớp học", body);
}

// ---------------------------------------------------------------- #422

function sheet(ctx: Ctx, o: { after: boolean }): string {
  const self = ctx.href(PAGES.find((p) => p.dir === ctx.dir && p.id === ctx.current)!);
  const blocked = SHEET.find((s) => s.blocked)!;
  const rows = SHEET.map((s, i) => {
    const hl = o.after && s.blocked;
    const seg = (Object.keys(COPY.status) as (keyof typeof COPY.status)[])
      .map((k) => `<a class="btn" href="${self}" role="button" aria-pressed="${k === s.now}">${esc(COPY.status[k])}</a>`)
      .join("");
    const changed = s.saved !== s.now ? `<p class="was">${esc(fmt(COPY.changedFrom, { from: COPY.status[s.saved], to: COPY.status[s.now] }))}</p>` : "";
    const why = hl
      ? `<p class="why" role="alert">${WARN}<span>${esc(COPY.rowWhy)}</span></p><div><a class="btn btn-sm" href="${self}" aria-label="${esc(fmt(COPY.putBackLabel, { name: s.name }))}">${esc(COPY.putBack)}</a></div>`
      : "";
    const mk = s.makeup ? ` <span class="chip chip-none">${esc(COPY.tag)}</span>` : "";
    return `<li class="wa-row${hl ? " blocked" : ""}" id="row-${i + 1}"${hl ? ' aria-invalid="true"' : ""}><div class="top"><span class="name">${i + 1}. ${esc(s.name)}${mk}</span><span class="small muted">${esc(s.code)}</span></div>
<div class="wa-seg" role="group" aria-label="${esc(s.name)}">${seg}</div>${changed}${why}</li>`;
  }).join("");
  const err = o.after
    ? `<div class="notice notice-danger wa-notice" role="alert"><strong>${esc(COPY.newErrorTitle)}</strong><p>${esc(fmt(COPY.newErrorBody, { name: blocked.name }))}</p>
<ul><li>${esc(fmt(COPY.newErrorFix1, { name: blocked.name }))}</li><li>${esc(fmt(COPY.newErrorFix2, { name: blocked.name }))}</li></ul>
<p class="small">${esc(fmt(COPY.newErrorTaught, { name: blocked.name }))}</p>
<div><a class="btn btn-sm" href="#row-2">${esc(fmt(COPY.goToRow, { name: blocked.name }))}</a></div></div>`
    : `<div class="notice notice-danger wa-save-error" role="alert">${esc(COPY.oldError)}</div>`;
  const body = `${tag(o.after)}
<div class="stack-sm"><h1>${esc(COPY.sheetTitle)}</h1><p class="small muted">${esc(fmt(COPY.sheetSub, { code: "GT-C (Mẫu)", n: 6, date: "14/12/2026" }))}</p></div>
<p class="notice notice-info">${esc(COPY.afterWindow)}</p>
${o.after ? err : ""}
<section class="card" aria-label="${esc(COPY.sheetTitle)}"><ul class="wa-sheet">${rows}</ul>
${o.after ? "" : err}
<div class="wa-save"><span class="small muted">${esc(fmt(COPY.progress, { marked: SHEET.length, total: SHEET.length }))}</span><a class="btn btn-primary" href="${self}">${esc(COPY.save)}</a></div></section>`;
  return shell(ctx, COPY.sheetTitle, "Lớp học", body);
}

// ---------------------------------------------------------------- page list

export const PAGES: PageDef[] = [
  { id: "before", dir: WAITING_DEMO_DIR, label: "Danh sách chờ, lớp đã kết thúc: trước (không có nút nào, chỉ có ghi chú)", html: (c) => waiting(c, { after: false, status: "finished" }) },
  { id: "after", dir: WAITING_DEMO_DIR, label: "Danh sách chờ, lớp đã kết thúc: sau (chỉ rút khỏi danh sách chờ)", html: (c) => waiting(c, { after: true, status: "finished" }) },
  { id: "after-open", dir: WAITING_DEMO_DIR, label: "Danh sách chờ, lớp đã mở: sau", html: (c) => waiting(c, { after: true, status: "open" }) },
  { id: "after-cancelled", dir: WAITING_DEMO_DIR, label: "Danh sách chờ, lớp đã hủy: sau", html: (c) => waiting(c, { after: true, status: "cancelled" }) },
  { id: "after-dialog", dir: WAITING_DEMO_DIR, label: "Danh sách chờ: hộp thoại xác nhận rút", html: (c) => waiting(c, { after: true, status: "finished", dialog: true }) },
  { id: "before", dir: ATTENDANCE_DEMO_DIR, label: "Điểm danh, học bù đã xếp sang buổi khác: trước (thông báo chung, trên nút lưu)", html: (c) => sheet(c, { after: false }) },
  { id: "after", dir: ATTENDANCE_DEMO_DIR, label: "Điểm danh, học bù đã xếp sang buổi khác: sau (tô dòng, nêu tên)", html: (c) => sheet(c, { after: true }) },
];

/** Pages as { relative file path: html }. `base` is the demo's base path ("" or "/repo"). */
export function waitingAttendanceDemoPages(base: string): Record<string, string> {
  const out: Record<string, string> = {};
  const href = (p: PageDef) => `${base}/${p.dir}/${p.id}`;
  for (const p of PAGES) out[`${p.dir}/${p.id}.html`] = p.html({ base, href, current: p.id, dir: p.dir });
  return out;
}

/** Writes the pages and their stylesheets into the demo site folder. */
export function writeWaitingAttendanceDemo(outDir: string, base: string) {
  for (const [rel, html] of Object.entries(waitingAttendanceDemoPages(base))) {
    const file = path.join(outDir, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, html);
  }
  const demo = path.join(import.meta.dirname, "demo");
  cpSync(path.join(demo, "consent.css"), path.join(outDir, "consent-demo.css"));
  cpSync(path.join(demo, "alerts-shell.css"), path.join(outDir, "alerts-shell-demo.css"));
  cpSync(path.join(demo, "owner-alerts.css"), path.join(outDir, "owner-alerts-demo.css"));
  cpSync(path.join(demo, "waiting-attendance.css"), path.join(outDir, "waiting-attendance-demo.css"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const out = path.resolve(arg("out") ?? "waiting-attendance-demo-preview");
  writeWaitingAttendanceDemo(out, (arg("base") ?? "").replace(/\/+$/, ""));
  console.log(`Wrote ${PAGES.length} pages to ${out}`);
}
