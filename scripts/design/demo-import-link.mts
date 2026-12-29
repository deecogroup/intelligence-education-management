// Design-only pages for #646: where staff find the import wizard (/staff/students/import). Proposal for the owner to OK; the real menu is not
// changed yet. Static pages under /design/646/ written by build-demo.mts: no app code, no database, only generated, obviously fake sample data.
// The Vietnamese text is in COPY and moves to messages/vi.json (`shell.staff.nav.import`, `import.open`) when the owner approves.
// Look at every page at 375 px (the menu is shown open) and at 1280 px (sidebar).
//
//   node scripts/design/demo-import-link.mts --out=<dir> [--base=/repo-name]
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const IMPORT_LINK_DEMO_DIR = "design/646";

const COPY = {
  strip: "Bản thiết kế đề xuất (#646): lối vào màn hình nhập từ Excel. Dữ liệu mẫu, không lưu.",
  stripMenu: "Xem các màn hình khác",
  stripBack: "Về trang chọn vai trò",
  center: "Trung tâm Mẫu A",
  menu: "Mở menu",
  navLabel: "Điều hướng chính",
  importLabel: "Nhập từ Excel",
  title: "Nhập dữ liệu từ file",
  youCanImport: "Bạn nhập được các loại dữ liệu sau",
  open: "Nhập từ Excel",
  roles: { owner: "Chủ trung tâm (Mẫu)", hr: "Nhân sự (Mẫu)", sales: "Tư vấn viên (Mẫu)", accountant: "Kế toán (Mẫu)" },
  kinds: {
    students: "Học viên và phụ huynh",
    enrolments: "Ghi danh (khóa học đang học và đã học)",
    syllabus: "Chương trình học của khóa học (danh sách bài học)",
    payments: "Lịch sử thanh toán (các khoản đã đóng)",
    rooms: "Phòng học",
    teachers: "Giáo viên",
    classes: "Lớp học và danh sách lớp",
  },
  // Each role's menu, in the order of the real staff menu; "Nhập từ Excel" is the one new line.
  nav: {
    owner: ["Tổng quan", "Hiệu quả kinh doanh", "Học viên", "Nhập từ Excel", "Ghi danh", "Khóa học", "Lớp học", "Giáo viên", "Học phí", "Báo cáo", "Cài đặt"],
    hr: ["Tổng quan", "Giáo viên", "Nhập từ Excel", "Lịch nghỉ", "Bảng lương"],
    sales: ["Tổng quan", "Học viên", "Ghi danh", "Lớp học", "Nhập từ Excel", "Phòng học", "Hoa hồng"],
    accountant: ["Tổng quan", "Học viên", "Học phí", "Nhập từ Excel", "Bảng lương", "Báo cáo"],
  },
  why: {
    owner: "Chủ trung tâm và quản lý chi nhánh thấy mục này ngay dưới “Học viên”, và nhập được mọi loại dữ liệu trong chi nhánh của mình.",
    hr: "Nhân sự không có mục “Học viên”, nên mục này nằm ngay dưới “Giáo viên” và chỉ có loại “Giáo viên”.",
    sales: "Tư vấn viên chỉ nhập được file lớp học, nên mục này nằm cạnh “Lớp học”.",
    accountant: "Kế toán chỉ nhập được lịch sử thanh toán, nên mục này nằm cạnh “Học phí”.",
  },
  // Second way in: a button on the list the file is about (opens the wizard with the kind already chosen).
  teachersTitle: "Giáo viên",
  classesTitle: "Lớp học",
  addTeacher: "Thêm giáo viên",
  addClass: "Thêm lớp học",
  buttonHint: "Nút mở màn hình nhập từ Excel với loại dữ liệu đã chọn sẵn.",
  teacherCols: ["Giáo viên", "Chi nhánh", "Trạng thái"],
  teacherRows: [["Giáo viên A (Mẫu)", "Chi nhánh 1", "Đang dạy"], ["Giáo viên B (Mẫu)", "Chi nhánh 1", "Đang dạy"], ["Giáo viên C (Mẫu)", "Chi nhánh 2", "Đang dạy"]],
  classCols: ["Lớp", "Chi nhánh", "Học viên"],
  classRows: [["MN-01 · Lớp Mầm non 1 (Mẫu)", "Chi nhánh 1", "12"], ["MN-02 · Lớp Mầm non 2 (Mẫu)", "Chi nhánh 1", "9"], ["TN1-A · Lớp Thiếu nhi A (Mẫu)", "Chi nhánh 2", "14"]],
  noAccess: "Người không có quyền nhập (giáo viên, nhân sự ở mục học viên…) không thấy mục này.",
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
type Role = "owner" | "hr" | "sales" | "accountant";
type PageDef = { id: string; label: string; html: (ctx: Ctx) => string };
type Ctx = { base: string; href: (id: string) => string; current: string };

const MENU_ICON = `<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16"/></svg>`;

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
<link rel="stylesheet" href="${ctx.base}/import-schedule-demo.css">
<link rel="stylesheet" href="${ctx.base}/import-link-demo.css">
</head>
<body class="cd">`;

function strip(ctx: Ctx): string {
  const li = (p: PageDef) => `<li${p.id === ctx.current ? ' aria-current="page"' : ""}><a href="${ctx.href(p.id)}">${esc(p.label)}</a></li>`;
  return `<div class="cd-strip"><details><summary>${esc(COPY.strip)} ${esc(COPY.stripMenu)}</summary><ul>
${PAGES.map(li).join("")}<li class="grp"><a href="${ctx.base}/">${esc(COPY.stripBack)}</a></li></ul></details></div>`;
}

/** Staff shell: sidebar on a desktop; on a phone the top bar with the menu shown open (`open`). */
function shell(ctx: Ctx, title: string, role: Role, targetId: string, body: string, open: boolean): string {
  const items = COPY.nav[role]
    .map((n) => {
      const isImport = n === COPY.importLabel;
      const here = isImport && ctx.current.startsWith("menu-");
      return `<a href="${ctx.href(isImport ? `menu-${role}` : targetId)}"${here ? ' aria-current="page"' : ""}${isImport ? ' class="il-new"' : ""}>${esc(n)}</a>`;
    })
    .join("");
  return `${head(ctx, title)}${strip(ctx)}
<div class="oa-wrap"><aside class="s-side"><div class="s-brand"><span class="p-logo" aria-hidden="true">A</span>${esc(COPY.center)}</div>
<nav class="s-nav" aria-label="${esc(COPY.navLabel)}">${items}</nav></aside>
<div><header class="oa-bar"><a class="ap-menu" style="display:inline-grid" href="${ctx.href(targetId)}" aria-label="${esc(COPY.menu)}">${MENU_ICON}</a>
<div class="grow"><strong>${esc(COPY.center)}</strong><span class="small muted" style="display:block">${esc(COPY.roles[role])}</span></div></header>
${open ? `<nav class="il-drawer s-nav" aria-label="${esc(COPY.navLabel)}">${items}</nav>` : ""}
<main class="oa-main" id="main">${body}</main></div></div>
</body>
</html>
`;
}

function menuPage(ctx: Ctx, role: Role, kinds: (keyof typeof COPY.kinds)[]): string {
  const rows = kinds.map((k) => `<li>${esc(COPY.kinds[k])}</li>`).join("");
  return shell(
    ctx,
    COPY.title,
    role,
    `menu-${role}`,
    `<h1>${esc(COPY.title)}</h1>
<p class="notice notice-info" role="status">${esc(COPY.why[role])}</p>
<section class="il-card"><h2>${esc(COPY.youCanImport)}</h2><ul>${rows}</ul></section>`,
    true,
  );
}

function listPage(ctx: Ctx, role: Role, title: string, add: string, cols: string[], rows: string[][], kindLabel: string, menuId: string): string {
  const th = cols.map((c) => `<th scope="col">${esc(c)}</th>`).join("");
  const tr = rows.map((r) => `<tr>${r.map((c) => `<td>${esc(c)}</td>`).join("")}</tr>`).join("");
  return shell(
    ctx,
    title,
    role,
    menuId,
    `<div class="il-title"><h1>${esc(title)}</h1><div class="il-actions"><a class="btn" href="${ctx.href(menuId)}" aria-describedby="il-hint">${esc(COPY.open)}</a><button class="btn btn-primary" type="button">${esc(add)}</button></div></div>
<p class="small muted" id="il-hint">${esc(COPY.buttonHint)} (${esc(kindLabel)})</p>
<div class="tbl-wrap"><table class="tbl"><thead><tr>${th}</tr></thead><tbody>${tr}</tbody></table></div>`,
    false,
  );
}

export const PAGES: PageDef[] = [
  { id: "menu-owner", label: "Menu chủ trung tâm và quản lý chi nhánh", html: (c) => menuPage(c, "owner", ["students", "enrolments", "syllabus", "payments", "rooms", "teachers", "classes"]) },
  { id: "menu-hr", label: "Menu nhân sự", html: (c) => menuPage(c, "hr", ["teachers"]) },
  { id: "menu-sales", label: "Menu tư vấn viên", html: (c) => menuPage(c, "sales", ["classes"]) },
  { id: "menu-accountant", label: "Menu kế toán", html: (c) => menuPage(c, "accountant", ["payments"]) },
  { id: "teachers-hr", label: "Danh sách giáo viên của nhân sự: nút Nhập từ Excel", html: (c) => listPage(c, "hr", COPY.teachersTitle, COPY.addTeacher, COPY.teacherCols, COPY.teacherRows, COPY.kinds.teachers, "menu-hr") },
  { id: "classes-sales", label: "Danh sách lớp của tư vấn viên: nút Nhập từ Excel", html: (c) => listPage(c, "sales", COPY.classesTitle, COPY.addClass, COPY.classCols, COPY.classRows, COPY.kinds.classes, "menu-sales") },
];

/** Pages as { relative file path: html }. `base` is the demo's base path ("" or "/repo"). */
export function importLinkDemoPages(base: string): Record<string, string> {
  const root = `${base}/${IMPORT_LINK_DEMO_DIR}`;
  const out: Record<string, string> = {};
  for (const p of PAGES) out[`${IMPORT_LINK_DEMO_DIR}/${p.id}.html`] = p.html({ base, href: (id) => `${root}/${id}`, current: p.id });
  return out;
}

export function writeImportLinkDemo(outDir: string, base: string) {
  for (const [rel, html] of Object.entries(importLinkDemoPages(base))) {
    const file = path.join(outDir, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, html);
  }
  const demo = path.join(import.meta.dirname, "demo");
  cpSync(path.join(demo, "consent.css"), path.join(outDir, "consent-demo.css"));
  cpSync(path.join(demo, "alerts-shell.css"), path.join(outDir, "alerts-shell-demo.css"));
  cpSync(path.join(demo, "owner-alerts.css"), path.join(outDir, "owner-alerts-demo.css"));
  cpSync(path.join(demo, "import-schedule.css"), path.join(outDir, "import-schedule-demo.css"));
  cpSync(path.join(demo, "import-link.css"), path.join(outDir, "import-link-demo.css"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const out = path.resolve(arg("out") ?? "import-link-demo-preview");
  writeImportLinkDemo(out, (arg("base") ?? "").replace(/\/+$/, ""));
  console.log(`Wrote ${PAGES.length} pages to ${out}/${IMPORT_LINK_DEMO_DIR}/`);
}
