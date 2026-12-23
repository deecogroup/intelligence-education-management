// Design-only pages for #604, in the clickable demo (ADR 0015): the "Thêm học viên vào lớp" dialog ("Xếp lớp") when the student
// already has another class at the same time. Option C of the owner's decision: show the clash and require a manager's reason,
// the same rule as editing or opening a class. Options A (nothing, as today) and B (show the clash and let staff continue) are
// still open; these pages only illustrate C. The real app is not changed. Static pages written under /design/604/ by
// build-demo.mts: no app code, no database, only generated, obviously fake sample data. The Vietnamese text is in COPY; most
// strings are the existing ones in messages/vi.json (`classes.clash.*`, `classes.roster.addDialog.*`);
// the ones marked NEW are proposed and move to messages/vi.json only if the owner picks option C. The pages stay until the
// owner decides; remove them (and docs/design/previews/604/) when the real screens ship or the owner picks A.
//
//   node scripts/design/demo-roster-clash.mts --out=<dir> [--base=/repo-name]
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const ROSTER_CLASH_DEMO_DIR = "design/604";

const COPY = {
  strip: "Bản xem thử (#604), chưa có trong ứng dụng. Dữ liệu mẫu, không lưu.",
  stripMenu: "Xem các màn hình khác",
  stripBack: "Về trang chọn vai trò",
  open: "Chủ trung tâm còn đang chọn: A. Giữ nguyên, không kiểm tra · B. Hiện trùng lịch và cho tiếp tục · C. Hiện trùng lịch; mọi tư vấn viên bị chặn, chỉ quản lý chi nhánh hoặc chủ trung tâm nêu lý do để tiếp tục (đề xuất). Các trang này chỉ minh họa phương án C.",
  center: "Trung tâm Mẫu A",
  menu: "Mở menu",
  navLabel: "Điều hướng chính",
  nav: ["Lớp học", "Học viên", "Báo cáo"],
  who: { desk: "Tư vấn viên (Mẫu)", manager: "Quản lý chi nhánh (Mẫu)" },
  before: "Hiện tại (trước khi thay đổi)",
  beforeNote: "Học viên này đang học lớp TN2-B vào cùng giờ (Thứ Ba, Thứ Năm 18:00–19:30), nhưng hộp thoại không báo gì.",
  pageTitle: "Lớp TN1-A (Mẫu)",
  pageSub: "Chi nhánh 1 · Thứ Ba, Thứ Năm 18:00–19:30 · Phòng 1 (Mẫu)",
  rosterTitle: "Danh sách lớp",
  rosterCount: "1 học viên",
  existing: "Học viên Bé Bình (Mẫu)",
  add: "Thêm học viên",
  // existing, messages/vi.json classes.roster.addDialog
  dTitle: "Thêm học viên vào lớp TN1-A",
  dDescription: "Chỉ hiện học viên của chi nhánh đang học khóa Tiếng Anh 1 (Mẫu) và chưa xếp lớp.",
  selected: "Đã chọn 1 học viên",
  joinedOn: "Ngày vào lớp",
  joinedOnHint: "Học viên có tên trong các buổi học từ ngày này.",
  joinedOnValue: "05/01/2027",
  submit: "Thêm 1 học viên",
  cancel: "Hủy",
  added: "Đã thêm 1 học viên vào lớp.",
  // existing, classes.clash.* (the shared clash panel of editing and opening a class)
  clashTitle: "Trùng lịch",
  groupOverride: "Cần quản lý xác nhận",
  student: "Học viên Bé An (Mẫu) (HV0001) đang học lớp TN2-B – Lớp B (Mẫu) (18:00–19:30).",
  repeated: "8 buổi: Thứ Ba 05/01/2027 · 18:00–19:30, Thứ Năm 07/01/2027 · 18:00–19:30, 12/01/2027, 14/01/2027…",
  reasonPlaceholder: "Chọn lý do",
  reasons: ["Giáo viên đồng ý", "Phụ huynh đồng ý", "Sắp xếp tạm thời", "Quyết định của quản lý", "Lý do khác"],
  // NEW (adapted from classes.clash.managerOnly): a tư vấn viên cannot continue and is told to ask a manager.
  // Who may continue is the tenant setting schedule.clash_override_roles (default: owner and branch manager).
  deskBlocked: "Học viên bị trùng lịch học. Vui lòng nhờ quản lý chi nhánh hoặc chủ trung tâm xếp lớp này.",
  // NEW (adapted from classes.clash.overrideIntro and its "Lý do vẫn lưu lớp"): same sentence shape, "xếp lớp" instead of "lưu lớp"
  managerIntro: "Học viên bị trùng lịch học. Quản lý chi nhánh hoặc chủ trung tâm chọn lý do để vẫn xếp lớp.",
  reasonLabel: "Lý do vẫn xếp lớp",
  // NEW: roster row after the student was added despite the clash
  rowChip: "Xếp dù trùng lịch · Phụ huynh đồng ý",
  // Extra beyond "same rule as editing or opening a class": today the reason is only written to the audit log
  extra: "Phần thêm, chưa có khi sửa hoặc mở lớp: dòng ghi lý do trên danh sách lớp (hiện lý do chỉ ghi vào nhật ký). Chọn phương án C không có nghĩa là đã duyệt phần này.",
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const svg = (d: string) => `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const MENU = svg('<path d="M4 6h16M4 12h16M4 18h16"/>');

type PageDef = { id: string; label: string; html: (ctx: Ctx) => string };
type Ctx = { base: string; href: (id: string) => string; current: string };
type Variant = "before" | "after" | "after-manager" | "after-result";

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
<link rel="stylesheet" href="${ctx.base}/roster-clash-demo.css">
</head>
<body class="cd">`;

function strip(ctx: Ctx): string {
  const li = (p: PageDef) => `<li${p.id === ctx.current ? ' aria-current="page"' : ""}><a href="${ctx.href(p.id)}">${esc(p.label)}</a></li>`;
  return `<div class="rc-top"><div class="cd-strip"><details><summary>${esc(COPY.strip)} ${esc(COPY.stripMenu)}</summary><ul>
${PAGES.map(li).join("")}<li class="grp"><a href="${ctx.base}/">${esc(COPY.stripBack)}</a></li></ul></details></div>
<div class="rc-open"><p>${esc(COPY.open)}</p></div></div>
<div class="rc-stage">`;
}

function clashPanel(intro: string, reasonField: string): string {
  return `<section class="rc-panel" aria-labelledby="cl-t"><h3 id="cl-t">${esc(COPY.clashTitle)}</h3>
<p class="small">${esc(intro)}</p>
<p class="grp">${esc(COPY.groupOverride)}</p>
<ul><li>${esc(COPY.student)}<span class="when">${esc(COPY.repeated)}</span></li></ul>${reasonField}</section>`;
}

function dialog(v: Variant, ctx: Ctx): string {
  const picked = `<div class="rc-picked"><strong>Bé An (Mẫu)</strong><span class="small muted">HV0001 · ${esc(COPY.selected)}</span></div>`;
  const joined = `<div class="field"><label class="label" for="j">${esc(COPY.joinedOn)}</label><input class="input" id="j" value="${COPY.joinedOnValue}" aria-describedby="j-h"><p class="hint" id="j-h">${esc(COPY.joinedOnHint)}</p></div>`;
  let middle = "";
  let submitDisabled = false;
  if (v === "after") {
    middle = clashPanel(COPY.deskBlocked, "");
    submitDisabled = true;
  } else if (v === "after-manager") {
    const opts = [`<option>${esc(COPY.reasonPlaceholder)}</option>`, ...COPY.reasons.map((r, i) => `<option${i === 1 ? " selected" : ""}>${esc(r)}</option>`)].join("");
    middle = clashPanel(COPY.managerIntro, `<div class="field"><label class="label" for="r">${esc(COPY.reasonLabel)} <span class="req" aria-hidden="true">*</span></label><select class="input" id="r">${opts}</select></div>`);
  }
  const tag = v === "before" ? `<span class="pc-before-tag">${esc(COPY.before)}</span><p class="small muted">${esc(COPY.beforeNote)}</p>` : "";
  const submit = submitDisabled
    ? `<button class="btn btn-primary" type="button" disabled aria-disabled="true">${esc(COPY.submit)}</button>`
    : `<a class="btn btn-primary" href="${ctx.href(v === "after-manager" ? "after-result" : "before")}">${esc(COPY.submit)}</a>`;
  return `<div class="scrim"><div class="dialog" role="dialog" aria-modal="true" aria-labelledby="d-t">
<div class="stack-sm">${tag}<h2 id="d-t">${esc(COPY.dTitle)}</h2><p class="small muted">${esc(COPY.dDescription)}</p></div>
<form class="stack" onsubmit="return false">${picked}${joined}${middle}
<div class="dialog-actions">${submit}<a class="btn" href="${ctx.href(ctx.current)}">${esc(COPY.cancel)}</a></div></form></div></div>`;
}

function page(ctx: Ctx, v: Variant): string {
  const nav = COPY.nav.map((n) => `<a href="${ctx.href(ctx.current)}"${n === "Lớp học" ? ' aria-current="page"' : ""}>${esc(n)}</a>`).join("");
  const who = v === "after" ? COPY.who.desk : COPY.who.manager;
  const result = v === "after-result";
  const rows = [
    `<tr><td>${esc(COPY.existing)}</td><td></td></tr>`,
    ...(result ? [`<tr><td>Học viên Bé An (Mẫu)<br><span class="rc-chip">${esc(COPY.rowChip)}</span></td><td></td></tr>`] : []),
  ].join("");
  return `${head(ctx, COPY.dTitle)}${strip(ctx)}
<div class="oa-wrap"><aside class="s-side"><div class="s-brand"><span class="p-logo" aria-hidden="true">A</span>${esc(COPY.center)}</div>
<nav class="s-nav" aria-label="${esc(COPY.navLabel)}">${nav}</nav></aside>
<div><header class="oa-bar"><a class="ap-menu" style="display:inline-grid" href="${ctx.href(ctx.current)}" aria-label="${esc(COPY.menu)}">${MENU}</a>
<div class="grow"><strong>${esc(COPY.center)}</strong><span class="small muted" style="display:block">${esc(who)}</span></div></header>
<main class="oa-main" id="main"><div class="stack-sm"><h1>${esc(COPY.pageTitle)}</h1><p class="small muted">${esc(COPY.pageSub)}</p></div>
${result ? `<p class="toast" role="status">${esc(COPY.added)}</p>` : ""}
<div class="stack-sm"><h2>${esc(COPY.rosterTitle)}</h2><p class="small muted">${result ? "2 học viên" : esc(COPY.rosterCount)}</p></div>
<div><a class="btn" href="${ctx.href(ctx.current)}">+ ${esc(COPY.add)}</a></div>
<div class="tbl-wrap"><table class="tbl"><tbody>${rows}</tbody></table></div>
${result ? `<p class="notice notice-warn rc-extra">${esc(COPY.extra)}</p>` : ""}</main></div></div>
${result ? "" : dialog(v, ctx)}
</div>
</body>
</html>
`;
}

export const PAGES: PageDef[] = [
  { id: "before", label: "Trước: hộp thoại Thêm học viên, không cảnh báo trùng lịch", html: (c) => page(c, "before") },
  { id: "after", label: "Sau (C): tư vấn viên thấy trùng lịch, phải nhờ quản lý", html: (c) => page(c, "after") },
  { id: "after-manager", label: "Sau (C): quản lý chọn lý do rồi tiếp tục", html: (c) => page(c, "after-manager") },
  { id: "after-result", label: "Sau (C): đã thêm học viên, ghi nhận lý do", html: (c) => page(c, "after-result") },
];

/** Pages as { relative file path: html }. `base` is the demo's base path ("" or "/repo"). */
export function rosterClashDemoPages(base: string): Record<string, string> {
  const root = `${base}/${ROSTER_CLASH_DEMO_DIR}`;
  const out: Record<string, string> = {};
  for (const p of PAGES) out[`${ROSTER_CLASH_DEMO_DIR}/${p.id}.html`] = p.html({ base, href: (id) => `${root}/${id}`, current: p.id });
  return out;
}

export function writeRosterClashDemo(outDir: string, base: string) {
  for (const [rel, html] of Object.entries(rosterClashDemoPages(base))) {
    const file = path.join(outDir, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, html);
  }
  const demo = path.join(import.meta.dirname, "demo");
  cpSync(path.join(demo, "consent.css"), path.join(outDir, "consent-demo.css"));
  cpSync(path.join(demo, "alerts-shell.css"), path.join(outDir, "alerts-shell-demo.css"));
  cpSync(path.join(demo, "owner-alerts.css"), path.join(outDir, "owner-alerts-demo.css"));
  cpSync(path.join(demo, "pay-correction.css"), path.join(outDir, "pay-correction-demo.css"));
  cpSync(path.join(demo, "roster-clash.css"), path.join(outDir, "roster-clash-demo.css"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const out = path.resolve(arg("out") ?? "roster-clash-demo-preview");
  writeRosterClashDemo(out, (arg("base") ?? "").replace(/\/+$/, ""));
  console.log(`Wrote ${PAGES.length} pages to ${out}/${ROSTER_CLASH_DEMO_DIR}/`);
}
