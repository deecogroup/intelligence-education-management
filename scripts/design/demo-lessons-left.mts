// Design-only pages for #638: the new field "Ưu đãi gia hạn sớm cho khóa học theo buổi" on Settings -> Quy định của trung tâm,
// group "Tư vấn và bán hàng" (tenant setting `promotions.early_renewal_sessions_left`, moves to the `sales` group once approved).
//
// DEMO ONLY: the real app is not touched. Plain static pages (no app code, no database), written into the demo site by
// build-demo.mts under /design/638/, with only generated, obviously fake sample data. All Vietnamese text is in COPY below and
// mirrors messages/vi.json (namespace `centerRules`); the new strings move there when the field is built.
// Responsive: look at every page at 375 px and at 1280 px. Styles: demo/consent.css + demo/alerts-shell.css + demo/owner-alerts.css.
//
//   tsx scripts/design/demo-lessons-left.mts --out=<dir> [--base=/repo-name]   (writes the pages, for a quick look)
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const LESSONS_LEFT_DEMO_DIR = "design/638";

export const COPY = {
  strip: "Bản thiết kế đề xuất (#638), chưa có trong ứng dụng. Dữ liệu mẫu, không lưu.",
  stripMenu: "Xem các màn hình khác",
  stripBack: "Về trang chọn vai trò",
  center: "Trung tâm Mẫu A",
  owner: "Chủ trung tâm (Mẫu)",
  manager: "Quản lý chi nhánh (Mẫu)",
  menu: "Mở menu",
  navBack: "Điều hướng chính",
  nav: ["Hiệu quả kinh doanh", "Cần duyệt", "Học viên", "Lớp học", "Học phí", "Cài đặt"],
  settingsNav: ["Quy định của trung tâm", "Cảnh báo", "Xuất dữ liệu"],
  title: "Quy định của trung tâm",
  intro: "Các quy định chung của trung tâm. Trung tâm dùng giá trị mặc định cho đến khi chủ trung tâm thay đổi.",
  introReadOnly: "Chỉ chủ trung tâm được thay đổi các quy định này. Bạn chỉ có thể xem.",
  groupNav: "Nhóm quy định",
  groups: ["Tin nhắn tự động", "Học phí", "Lịch học", "Chăm sóc học viên", "Tư vấn và bán hàng", "Cổng thông tin", "Cảnh báo"],
  activeGroup: "Tư vấn và bán hàng",
  on: "Bật",
  default: "Mặc định: {value}",
  save: "Lưu",
  reset: "Bỏ thay đổi",
  errorSummary: "Chưa lưu được. Vui lòng kiểm tra các ô báo lỗi.",
  // Existing fields of the group (messages/vi.json, centerRules.sales).
  targetsManager: {
    label: "Quản lý chi nhánh đặt chỉ tiêu",
    help: "Khi bật, quản lý chi nhánh được đặt chỉ tiêu hằng tháng cho tư vấn viên của chi nhánh mình. Khi tắt, chỉ chủ trung tâm đặt chỉ tiêu.",
  },
  targetCounts: {
    label: "Ghi danh tính vào chỉ tiêu",
    help: "Chọn loại ghi danh được tính vào chỉ tiêu ghi danh trên trang Tổng quan bán hàng. Mỗi ghi danh được tính vào tháng có khoản thanh toán đầu tiên.",
    value: "Ghi danh mới và gia hạn",
  },
  // NEW field (proposed text).
  lessonsLeft: {
    label: "Ưu đãi gia hạn sớm cho khóa học theo buổi: khi còn từ số buổi này trở xuống",
    help: "Ví dụ 3: học viên còn 3 buổi hoặc ít hơn (và còn ít nhất 1 buổi) được ưu đãi gia hạn sớm. Để trống thì khóa học theo buổi không có ưu đãi gia hạn sớm theo số buổi còn lại. Thay đổi chỉ ảnh hưởng đến giá tính sau đó.",
    unit: "buổi",
    range: "Số nguyên từ 1 đến 50",
    placeholder: "Chưa đặt",
    notSet: "Chưa đặt",
    defaultValue: "Chưa đặt",
    error: "Giá trị phải là số nguyên từ 1 đến 50, hoặc để trống.",
  },
};

const fmt = (s: string, vars: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ""));
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const svg = (d: string) => `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICONS = {
  menu: svg('<path d="M4 6h16M4 12h16M4 18h16"/>'),
  err: svg('<circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/>'),
};

export type Variant = { owner: boolean; field: boolean; value: string; error?: boolean };
export type PageDef = { id: string; label: string; v: Variant };
export type Ctx = { base: string; href: (id: string) => string; current: string; pages?: PageDef[]; strip?: string; help?: string };

export const PAGES: PageDef[] = [
  { id: "before", label: "Trước: nhóm Tư vấn và bán hàng, chưa có ô mới (chủ trung tâm)", v: { owner: true, field: false, value: "" } },
  { id: "after", label: "Sau: ô mới để trống (chủ trung tâm)", v: { owner: true, field: true, value: "" } },
  { id: "after-set", label: "Sau: ô mới đã nhập 3 buổi (chủ trung tâm)", v: { owner: true, field: true, value: "3" } },
  { id: "after-error", label: "Sau: giá trị ngoài khoảng cho phép (chủ trung tâm)", v: { owner: true, field: true, value: "60", error: true } },
  { id: "after-manager", label: "Sau: quản lý chi nhánh chỉ xem (điện thoại)", v: { owner: false, field: true, value: "3" } },
];

function strip(ctx: Ctx): string {
  const li = (ctx.pages ?? PAGES).map((p) => `<li${p.id === ctx.current ? ' aria-current="page"' : ""}><a href="${ctx.href(p.id)}">${esc(p.label)}</a></li>`).join("");
  return `<div class="cd-strip"><details><summary>${esc(ctx.strip ?? COPY.strip)} ${esc(COPY.stripMenu)}</summary><ul>${li}<li class="grp"><a href="${ctx.base}/">${esc(COPY.stripBack)}</a></li></ul></details></div>`;
}

function shell(ctx: Ctx, body: string, v: Variant): string {
  const nav = COPY.nav
    .filter((n) => v.owner || (n !== "Cần duyệt" && n !== "Cài đặt"))
    .map((n) => {
      const sub = n === "Cài đặt" ? COPY.settingsNav.map((s) => `<a class="sub" href="${ctx.href(ctx.current)}"${s === COPY.title ? ' aria-current="page"' : ""}>${esc(s)}</a>`).join("") : "";
      return `<a href="${ctx.href(ctx.current)}">${esc(n)}</a>${sub}`;
    })
    .join("");
  return `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(COPY.title)}</title>
<link rel="stylesheet" href="${ctx.base}/consent-demo.css">
<link rel="stylesheet" href="${ctx.base}/alerts-shell-demo.css">
<link rel="stylesheet" href="${ctx.base}/owner-alerts-demo.css">
<link rel="stylesheet" href="${ctx.base}/lessons-left-demo.css">
</head>
<body class="cd">${strip(ctx)}
<div class="oa-wrap"><aside class="s-side"><div class="s-brand"><span class="p-logo" aria-hidden="true">A</span>${esc(COPY.center)}</div>
<nav class="s-nav" aria-label="${esc(COPY.navBack)}">${nav}</nav></aside>
<div><header class="oa-bar"><a class="ap-menu" style="display:inline-grid" href="${ctx.href(ctx.current)}" aria-label="${esc(COPY.menu)}">${ICONS.menu}</a>
<div class="grow"><strong>${esc(COPY.center)}</strong><span class="small muted" style="display:block">${esc(v.owner ? COPY.owner : COPY.manager)}</span></div></header>
<main class="oa-main" id="main">${body}</main></div></div>
</body>
</html>
`;
}

export function page(ctx: Ctx, v: Variant): string {
  const L = COPY.lessonsLeft;
  const ro = !v.owner;
  const dis = ro ? " disabled" : "";
  const tabs = COPY.groups.map((g) => `<a class="oa-tab" href="${ctx.href(ctx.current)}"${g === COPY.activeGroup ? ' aria-current="page"' : ""}>${esc(g)}</a>`).join("");
  const toggle = `<div class="oa-row"><label class="oa-switch"><input type="checkbox" checked${dis} aria-describedby="r1-h"><span class="lbl"><strong>${esc(COPY.targetsManager.label)}</strong><span class="small muted" id="r1-h">${esc(COPY.targetsManager.help)}</span></span></label></div>`;
  const select = `<div class="oa-row"><div class="field"><label class="label" for="r2">${esc(COPY.targetCounts.label)}</label><select class="select ll-select" id="r2"${dis} aria-describedby="r2-h"><option>${esc(COPY.targetCounts.value)}</option></select><p class="hint" id="r2-h">${esc(COPY.targetCounts.help)}</p></div></div>`;
  const shown = ro && v.value === "" ? L.notSet : v.value;
  const field = v.field
    ? `<div class="oa-row ll-new"><div class="field"><label class="label" for="r3">${esc(L.label)}</label>
<div class="oa-num"><input class="input" id="r3" inputmode="numeric" value="${esc(shown)}" placeholder="${esc(L.placeholder)}"${dis} aria-describedby="r3-h r3-r${v.error ? " r3-e" : ""}"${v.error ? ' aria-invalid="true"' : ""}>${ro ? "" : `<span class="u">${esc(L.unit)}</span>`}</div>
<p class="hint" id="r3-h">${esc(ctx.help ?? L.help)}</p>
<p class="hint" id="r3-r">${esc(L.range)} · ${esc(fmt(COPY.default, { value: L.defaultValue }))}</p>
${v.error ? `<p class="err" id="r3-e" role="alert">${ICONS.err}<span>${esc(L.error)}</span></p>` : ""}</div></div>`
    : "";
  const save = ro ? "" : `<div class="oa-save"><a class="btn" href="${ctx.href(ctx.current)}">${esc(COPY.reset)}</a><a class="btn btn-primary" href="${ctx.href(v.error ? "after-error" : ctx.current)}">${esc(COPY.save)}</a></div>`;
  const body = `<div class="stack-sm"><h1>${esc(COPY.title)}</h1><p class="small muted">${esc(ro ? COPY.introReadOnly : COPY.intro)}</p></div>
<nav class="oa-tabs" aria-label="${esc(COPY.groupNav)}">${tabs}</nav>
${v.error ? `<p class="notice notice-danger" role="alert">${esc(COPY.errorSummary)}</p>` : ""}
<section class="card" aria-labelledby="g-title"><div class="card-h"><h2 id="g-title">${esc(COPY.activeGroup)}</h2></div><div class="oa-group">${toggle}${select}${field}</div>${save}</section>`;
  return shell(ctx, body, v);
}

/** Pages as { relative file path: html }. `base` is the demo's base path ("" or "/repo"). */
export function lessonsLeftDemoPages(base: string): Record<string, string> {
  const root = `${base}/${LESSONS_LEFT_DEMO_DIR}`;
  const out: Record<string, string> = {};
  for (const p of PAGES) {
    const ctx: Ctx = { base, href: (id) => `${root}/${id}`, current: p.id };
    out[`${LESSONS_LEFT_DEMO_DIR}/${p.id}.html`] = page(ctx, p.v);
  }
  return out;
}

export function writeLessonsLeftDemo(outDir: string, base: string, extra: Record<string, string> = {}) {
  for (const [rel, html] of Object.entries({ ...lessonsLeftDemoPages(base), ...extra })) {
    const file = path.join(outDir, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, html);
  }
  const demo = path.join(import.meta.dirname, "demo");
  cpSync(path.join(demo, "consent.css"), path.join(outDir, "consent-demo.css"));
  cpSync(path.join(demo, "alerts-shell.css"), path.join(outDir, "alerts-shell-demo.css"));
  cpSync(path.join(demo, "owner-alerts.css"), path.join(outDir, "owner-alerts-demo.css"));
  cpSync(path.join(demo, "lessons-left.css"), path.join(outDir, "lessons-left-demo.css"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const out = path.resolve(arg("out") ?? "lessons-left-demo-preview");
  writeLessonsLeftDemo(out, (arg("base") ?? "").replace(/\/+$/, ""));
  console.log(`Wrote ${PAGES.length} pages to ${out}/${LESSONS_LEFT_DEMO_DIR}/`);
}
