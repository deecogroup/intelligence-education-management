// Design-only pages for #651: the hint on the merge preview ("Gộp hồ sơ", side by side view of two students) that says the extra fields
// ("Thông tin thêm") of both records are combined. Proposal for the owner to OK; the real screen (src/app/staff/students/[studentId]/merge) is
// not changed here. Static pages under /design/651/ written by build-demo.mts: no app code, no database, only generated, obviously fake sample data.
// The Vietnamese text is in COPY; the hint moves to messages/vi.json (`recordMerge.compare.customHint`) when the owner approves.
// Rule shown: the hint appears under the "Thông tin thêm" row only when the two records' extra fields differ (that row is then in the list of
// differences); when they are identical the row is collapsed under "Giống nhau" and there is no hint. Removed fields are never named.
// Look at every page at 375 px and at 1280 px.
//
//   node scripts/design/demo-merge-hint.mts --out=<dir> [--base=/repo-name]
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const MERGE_HINT_DEMO_DIR = "design/651";

const COPY = {
  strip: "Bản thiết kế đề xuất (#651): gợi ý khi gộp thông tin thêm. Dữ liệu mẫu, không lưu.",
  stripMenu: "Xem các màn hình khác",
  stripBack: "Về trang chọn vai trò",
  center: "Trung tâm Mẫu A",
  role: "Chủ trung tâm (Mẫu)",
  menu: "Menu",
  navLabel: "Điều hướng chính",
  nav: ["Tổng quan", "Học viên tiềm năng", "Học viên", "Ghi danh", "Lớp học", "Giáo viên", "Học phí", "Báo cáo", "Cài đặt"],
  title: "Gộp hồ sơ học viên",
  back: "Quay lại hồ sơ",
  keptRecord: "Hồ sơ giữ lại",
  mergedRecord: "Hồ sơ được gộp (sẽ lưu trữ)",
  differences: "Thông tin khác nhau",
  field: "Thông tin",
  keep: "Giữ lại",
  take: "Lấy từ hồ sơ được gộp",
  sameSummary: "Giống nhau ({count})",
  // The new text. One sentence for the rule, one for what the choice does.
  hint: "Giá trị chỉ một hồ sơ có sẽ được giữ lại. Lựa chọn của bạn chỉ quyết định ở những mục cả hai hồ sơ đều có giá trị.",
  confirm: "Gộp hồ sơ",
  keptName: "Học viên mẫu trùng hồ sơ · HV-MAU-171A",
  mergedName: "Học viên mẫu trùng hồ sơ · HV-MAU-171B",
  rowsDiffer: [
    { label: "Trường", kept: "Trường Tiểu học mẫu A", merged: "Trường Tiểu học mẫu B" },
    { label: "Thông tin thêm", kept: "Ca học ở trường: Sáng; Tên gọi ở nhà: Bin (Mẫu)", merged: "Ca học ở trường: Chiều; Số anh chị em: 2" },
  ],
  rowsSame: [
    { label: "Họ tên", value: "Học viên mẫu trùng hồ sơ" },
    { label: "Ngày sinh", value: "01/05/2016" },
    { label: "Thông tin thêm", value: "Ca học ở trường: Sáng; Số anh chị em: 2" },
  ],
  rowsSameOnlySchool: [{ label: "Trường", kept: "Trường Tiểu học mẫu A", merged: "Trường Tiểu học mẫu B" }],
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
type PageDef = { id: string; label: string; html: (ctx: Ctx) => string };
type Ctx = { base: string; href: (id: string) => string; current: string };

const MENU_ICON = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16"/></svg>`;
const INFO_ICON = `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/></svg>`;

function strip(ctx: Ctx): string {
  const li = (p: PageDef) => `<li${p.id === ctx.current ? ' aria-current="page"' : ""}><a href="${ctx.href(p.id)}">${esc(p.label)}</a></li>`;
  return `<div class="cd-strip"><details><summary>${esc(COPY.strip)} ${esc(COPY.stripMenu)}</summary><ul>
${PAGES.map(li).join("")}<li class="grp"><a href="${ctx.base}/">${esc(COPY.stripBack)}</a></li></ul></details></div>`;
}

function row(label: string, kept: string, merged: string, hint: boolean, idx: number): string {
  const opt = (side: string, text: string, on: boolean) =>
    `<label class="mh-opt${on ? " on" : ""}"><input type="radio" name="r${idx}"${on ? " checked" : ""} aria-label="${esc(`${label}: ${text}`)}"><span>${esc(text)}</span></label>`;
  return `<fieldset class="mh-row" style="margin:0;border-left:0;border-right:0;border-bottom:0"${hint ? ' data-testid="merge-row-custom_fields"' : ""}><legend class="sr-only">${esc(label)}</legend>
<span class="mh-label" aria-hidden="true">${esc(label)}</span>${opt("kept", kept, true)}${opt("merged", merged, false)}${
    hint ? `<p class="mh-hint" role="note" data-testid="merge-custom-hint">${INFO_ICON}<span>${esc(COPY.hint)}</span></p>` : ""
  }</fieldset>`;
}

function page(ctx: Ctx, rows: { label: string; kept: string; merged: string }[], same: { label: string; value: string }[]): string {
  const items = COPY.nav.map((n) => `<a href="${ctx.href(ctx.current)}"${n === "Học viên" ? ' aria-current="page"' : ""}>${esc(n)}</a>`).join("");
  const body = rows.map((r, i) => row(r.label, r.kept, r.merged, r.label === "Thông tin thêm", i)).join("");
  const dl = same.map((s) => `<dt>${esc(s.label)}</dt><dd>${esc(s.value)}</dd>`).join("");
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
<link rel="stylesheet" href="${ctx.base}/merge-hint-demo.css">
<style>.sr-only{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}</style>
</head>
<body class="cd">${strip(ctx)}
<div class="oa-wrap"><aside class="s-side"><div class="s-brand"><span class="p-logo" aria-hidden="true">A</span>${esc(COPY.center)}</div>
<nav class="s-nav" aria-label="${esc(COPY.navLabel)}">${items}</nav></aside>
<div><header class="oa-bar"><button class="ap-menu" type="button" aria-label="${esc(COPY.menu)}">${MENU_ICON}</button>
<div class="grow"><strong>${esc(COPY.center)}</strong><span class="small muted" style="display:block">${esc(COPY.role)}</span></div></header>
<main class="oa-main" id="main"><a class="tabs-back" href="${ctx.href(ctx.current)}">${esc(COPY.back)}</a><h1>${esc(COPY.title)}</h1>
<div class="mh-recs"><div class="mh-rec"><span class="chip chip-granted">${esc(COPY.keptRecord)}</span><p>${esc(COPY.keptName)}</p></div>
<div class="mh-rec"><span class="chip chip-none">${esc(COPY.mergedRecord)}</span><p>${esc(COPY.mergedName)}</p></div></div>
<section class="stack-sm" style="display:flex;flex-direction:column;gap:.75rem"><h2 style="font-size:1rem;margin:0">${esc(COPY.differences)}</h2>
<div class="mh-rows"><div class="mh-head" aria-hidden="true"><span>${esc(COPY.field)}</span><span>${esc(COPY.keep)}</span><span>${esc(COPY.take)}</span></div>${body}</div>
<details class="mh-same"><summary>${esc(COPY.sameSummary.replace("{count}", String(same.length)))}</summary><dl>${dl}</dl></details></section>
<div><button class="btn btn-primary" type="button">${esc(COPY.confirm)}</button></div>
</main></div></div>
</body>
</html>
`;
}

export const PAGES: PageDef[] = [
  { id: "differ", label: "Thông tin thêm khác nhau: có gợi ý", html: (c) => page(c, COPY.rowsDiffer, COPY.rowsSame.slice(0, 2)) },
  { id: "same", label: "Thông tin thêm giống nhau: không có gợi ý", html: (c) => page(c, COPY.rowsSameOnlySchool, COPY.rowsSame) },
];

/** Pages as { relative file path: html }. `base` is the demo's base path ("" or "/repo"). */
export function mergeHintDemoPages(base: string): Record<string, string> {
  const root = `${base}/${MERGE_HINT_DEMO_DIR}`;
  const out: Record<string, string> = {};
  for (const p of PAGES) out[`${MERGE_HINT_DEMO_DIR}/${p.id}.html`] = p.html({ base, href: (id) => `${root}/${id}`, current: p.id });
  return out;
}

export function writeMergeHintDemo(outDir: string, base: string) {
  for (const [rel, html] of Object.entries(mergeHintDemoPages(base))) {
    const file = path.join(outDir, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, html);
  }
  const demo = path.join(import.meta.dirname, "demo");
  cpSync(path.join(demo, "consent.css"), path.join(outDir, "consent-demo.css"));
  cpSync(path.join(demo, "alerts-shell.css"), path.join(outDir, "alerts-shell-demo.css"));
  cpSync(path.join(demo, "owner-alerts.css"), path.join(outDir, "owner-alerts-demo.css"));
  cpSync(path.join(demo, "merge-hint.css"), path.join(outDir, "merge-hint-demo.css"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const out = path.resolve(arg("out") ?? "merge-hint-demo-preview");
  writeMergeHintDemo(out, (arg("base") ?? "").replace(/\/+$/, ""));
  console.log(`Wrote ${PAGES.length} pages to ${out}/${MERGE_HINT_DEMO_DIR}/`);
}
