// Illustration pages for #177, in the clickable demo (ADR 0015): the steps of the import wizard with the new kinds "Giáo viên", "Phòng học" and
// "Lớp học" (teachers, rooms, classes; ADR 0022). The owner approved these pages and the real screens follow them (the app's first step
// is captured at /staff/students/import); a static crawl cannot upload a file, so these pages show the later steps. Static pages written
// under /design/177/ by build-demo.mts: no app code, no database, only generated, obviously fake sample data. The Vietnamese text is in
// COPY and moves to messages/vi.json (`import.*`) when the owner approves. Look at every page at 375 px and at 1280 px.
//
//   node scripts/design/demo-import-schedule.mts --out=<dir> [--base=/repo-name]
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const IMPORT_SCHEDULE_DEMO_DIR = "design/177";

const COPY = {
  strip: "Minh họa các bước của màn hình nhập dữ liệu (#177). Dữ liệu mẫu, không lưu.",
  stripMenu: "Xem các màn hình khác",
  stripBack: "Về trang chọn vai trò",
  title: "Nhập dữ liệu từ file",
  steps: ["Bước 1: Tải file", "Bước 2: Ghép cột", "Bước 3: Kiểm tra dữ liệu", "Bước 4: Xác nhận nhập", "Bước 5: Kết quả"],
  // step 1
  kind: "Loại dữ liệu",
  kinds: ["Học viên và phụ huynh", "Ghi danh (khóa học đang học và đã học)", "Phòng học", "Giáo viên", "Lớp học và danh sách lớp"],
  orderHint: "Thứ tự nên nhập cho trung tâm mới: học viên, ghi danh, phòng học, giáo viên, rồi lớp học. Lớp học cần có sẵn khóa học, giáo viên, phòng học và ghi danh đang học của học viên.",
  hrNote: "Bạn là nhân sự: bạn chỉ nhập được file giáo viên.",
  branch: "Chi nhánh",
  file: "File Excel hoặc CSV",
  upload: "Tải lên và xem trước",
  // teachers check
  tTitle: "Kiểm tra file giáo viên",
  tBlock: "Còn 2 dòng chờ bạn chọn. Chọn giáo viên đã có, tạo giáo viên mới hoặc bỏ qua dòng.",
  possible: "Có thể là giáo viên đã có",
  candidate: "Giáo viên đã có",
  candBranches: "Chi nhánh",
  candWhy: "Trùng",
  whySamePhone: "số điện thoại",
  whyName: "họ và tên",
  choose: "Chọn cách xử lý",
  optLink: "Gắn giáo viên này vào chi nhánh",
  optCreate: "Tạo giáo viên mới",
  optSkip: "Bỏ qua dòng",
  linkedDefault: "Sẽ gắn giáo viên đã có vào chi nhánh này (cùng họ tên và số điện thoại). Chỉ bổ sung số điện thoại hoặc email còn trống, không sửa thông tin đang có.",
  noContact: "Dòng này không có số điện thoại và email, nên chỉ so khớp theo họ và tên.",
  newTeacher: "Sẽ tạo giáo viên mới",
  contactNever: "Số điện thoại và email của giáo viên đã có không hiện ở đây.",
  // classes
  cTitle: "Kiểm tra file lớp học",
  unreadable: "Không đọc được lịch học",
  inFile: "Trong file",
  unreadableWhy: "Khoảng ngày viết ngược hoặc chưa rõ (ví dụ “T6-T2” hay “T2-T4-T6”) nên hệ thống không tự đoán. Khoảng ngày cần đi từ ngày đầu đến ngày cuối, như “T2-T6” (thứ hai đến thứ sáu). Hãy nhập các buổi trong tuần, hoặc bỏ qua lớp này, hoặc sửa file rồi tải lại.",
  typeSlots: "Nhập các buổi trong tuần",
  weekday: "Thứ",
  start: "Bắt đầu",
  end: "Kết thúc",
  addSlot: "Thêm buổi",
  applySlots: "Dùng lịch này",
  skipClass: "Bỏ qua lớp này",
  later: "Xếp lịch sau",
  laterHint: "Lớp và lịch hàng tuần được tạo, chưa tạo buổi học. Mở lớp sau ở màn hình Lớp học.",
  // clashes
  clashTitle: "Kiểm tra xếp lịch",
  roomClash: "Phòng học đã có lớp khác",
  roomClashBody: "Lớp MN-02 cùng phòng Phòng A1 với lớp MN-01 của chính file này vào Thứ Hai 18:00–19:30. Không thể nhập lớp này cho đến khi đổi phòng hoặc bỏ qua.",
  teacherClash: "Giáo viên trùng lịch",
  teacherClashBody: "Giáo viên A (Mẫu) đã có lớp TN1-A vào Thứ Tư 18:00–19:30. Chủ trung tâm hoặc quản lý chi nhánh có thể vẫn nhập, kèm lý do.",
  reason: "Lý do vẫn nhập các lớp trùng giáo viên",
  reasons: ["Giáo viên đồng ý", "Sắp xếp tạm thời", "Quyết định của quản lý"],
  salesNote: "Bạn là tư vấn viên: vui lòng nhờ quản lý chi nhánh hoặc chủ trung tâm xếp các lớp trùng giáo viên.",
  closed: "Có buổi rơi vào ngày nghỉ của trung tâm: các buổi này được bỏ qua và lùi về cuối.",
  // confirm
  confTitle: "Xác nhận nhập lớp học",
  conf: [
    ["Lớp sẽ tạo mới", "3"],
    ["Lớp đã có, chỉ thêm học viên", "1"],
    ["Học viên sẽ xếp lớp", "24"],
    ["Lớp xếp lịch sau", "1"],
    ["Buổi học sẽ tạo", "96"],
  ],
  running: "Lớp đang chạy (khai giảng trước hôm nay): chỉ tạo các buổi từ hôm nay trở đi. Số buổi đã học (lấy từ file, hoặc tính theo lịch trừ ngày nghỉ) được giữ để đánh số và bài học tiếp theo. Buổi đã qua, điểm danh và lương của các buổi đó không được tạo.",
  joinFrom: "Học viên vào lớp từ buổi đầu tiên được xếp, không lùi về trước.",
  commit: "Nhập dữ liệu",
  back: "Quay lại",
  allOrNothing: "Lưu tất cả hoặc không lưu gì. Có thể hoàn tác cả file.",
  // undo
  undoTitle: "Hoàn tác lần nhập",
  undoBlocked: "Chưa hoàn tác được: có dữ liệu đã được dùng sau khi nhập.",
  used: [
    ["Lớp MN-01", "Đã có buổi học được dạy"],
    ["Phòng A1", "Đã được dùng để đặt phòng"],
    ["Giáo viên B (Mẫu)", "Đã được xếp thêm lớp khác"],
  ],
  roles: { owner: "Chủ trung tâm (Mẫu)", hr: "Nhân sự (Mẫu)", sales: "Tư vấn viên (Mẫu)" },
  center: "Trung tâm Mẫu A",
};

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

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
<link rel="stylesheet" href="${ctx.base}/import-schedule-demo.css">
</head>
<body class="cd">`;

function strip(ctx: Ctx): string {
  const li = (p: PageDef) => `<li${p.id === ctx.current ? ' aria-current="page"' : ""}><a href="${ctx.href(p.id)}">${esc(p.label)}</a></li>`;
  return `<div class="cd-strip"><details><summary>${esc(COPY.strip)} ${esc(COPY.stripMenu)}</summary><ul>
${PAGES.map(li).join("")}<li class="grp"><a href="${ctx.base}/">${esc(COPY.stripBack)}</a></li></ul></details></div>`;
}

function shell(ctx: Ctx, title: string, who: string, step: number, body: string): string {
  const steps = COPY.steps.map((s, i) => `<span${i === step ? ' class="on" aria-current="step"' : ""}>${esc(s)}</span>`).join("");
  return `${head(ctx, title)}${strip(ctx)}
<main class="is-main" id="main"><div class="stack-sm"><h1>${esc(title)}</h1><p class="small muted">${esc(COPY.center)} · ${esc(who)}</p></div>
<p class="is-steps">${steps}</p>
${body}
</main>
</body>
</html>
`;
}

const field = (id: string, label: string, control: string, hint = "") =>
  `<div class="field"><label class="label" for="${id}">${esc(label)}</label>${control}${hint ? `<p class="hint">${esc(hint)}</p>` : ""}</div>`;
const select = (id: string, options: string[], selected = 0) =>
  `<select class="input" id="${id}">${options.map((o, i) => `<option${i === selected ? " selected" : ""}>${esc(o)}</option>`).join("")}</select>`;

function upload(ctx: Ctx, who: "owner" | "hr"): string {
  const kinds = who === "hr" ? [COPY.kinds[3]] : COPY.kinds;
  return shell(
    ctx,
    COPY.title,
    COPY.roles[who],
    0,
    `<form class="stack" onsubmit="return false">
${field("br", COPY.branch, select("br", ["Chi nhánh 1", "Chi nhánh 2"]))}
${field("kind", COPY.kind, select("kind", kinds, who === "hr" ? 0 : 4), COPY.orderHint)}
${who === "hr" ? `<p class="notice notice-info" role="status">${esc(COPY.hrNote)}</p>` : ""}
${field("file", COPY.file, `<input class="input" id="file" type="file">`)}
<div><button class="btn btn-primary" type="submit">${esc(COPY.upload)}</button></div></form>`,
  );
}

function teachersCheck(ctx: Ctx): string {
  const cand = (name: string, branches: string, why: string) =>
    `<div class="is-cand"><strong>${esc(name)}</strong><span class="small muted">${esc(COPY.candBranches)}: ${esc(branches)} · ${esc(COPY.candWhy)} ${esc(why)}</span></div>`;
  const opts = (first: string) => select("o", [first, COPY.optCreate, COPY.optSkip]);
  return shell(
    ctx,
    COPY.tTitle,
    COPY.roles.hr,
    2,
    `<p class="notice notice-warn" role="alert">${esc(COPY.tBlock)}</p>
<div class="is-row"><div class="head"><strong>Giáo viên A (Mẫu)</strong><span class="chip">Sẵn sàng</span></div><p class="small muted">${esc(COPY.linkedDefault)}</p>${cand("Giáo viên A (Mẫu)", "Chi nhánh 2", `${COPY.whySamePhone}, ${COPY.whyName}`)}</div>
<div class="is-row"><div class="head"><strong>Giáo viên Hai (Mẫu)</strong><span class="chip chip-none">${esc(COPY.possible)}</span></div>
${cand("Giáo viên Khác (Mẫu)", "Chi nhánh 2", COPY.whySamePhone)}${cand("Giáo viên Hai Mẫu", "Chi nhánh 2", COPY.whyName)}
${field("c1", COPY.choose, select("c1", ["Giáo viên Khác (Mẫu), Chi nhánh 2", "Giáo viên Hai Mẫu, Chi nhánh 2", COPY.optCreate, COPY.optSkip], 2), COPY.contactNever)}</div>
<div class="is-row"><div class="head"><strong>Giáo viên Ba (Mẫu)</strong><span class="chip chip-none">${esc(COPY.possible)}</span></div><p class="small muted">${esc(COPY.noContact)}</p>
${cand("Giáo viên Ba (Mẫu)", "Chi nhánh 1", COPY.whyName)}${field("c2", COPY.choose, opts(COPY.optLink))}</div>
<div class="is-row"><div class="head"><strong>Giáo viên Bốn (Mẫu)</strong><span class="chip">Sẵn sàng</span></div><p class="small muted">${esc(COPY.newTeacher)}</p></div>`,
  );
}

function classesFix(ctx: Ctx): string {
  const slot = (day: string) =>
    `<div class="is-slots">${field("d" + day, COPY.weekday, select("d" + day, ["Hai", "Ba", "Tư", "Năm", "Sáu", "Bảy", "Chủ nhật"], day === "1" ? 0 : 2))}${field("s" + day, COPY.start, `<input class="input" id="s${day}" value="18:00">`)}${field("e" + day, COPY.end, `<input class="input" id="e${day}" value="19:30">`)}</div>`;
  return shell(
    ctx,
    COPY.cTitle,
    COPY.roles.sales,
    2,
    `<div class="is-row err"><div class="head"><strong>MN-03 · Lớp Mầm non 3 (Mẫu)</strong><span class="chip chip-none">${esc(COPY.unreadable)}</span></div>
<p>${esc(COPY.inFile)}: <span class="is-quote">T6-T2 18:00-19:30</span></p>
<p class="small muted">${esc(COPY.unreadableWhy)}</p>
<div class="stack"><strong>${esc(COPY.typeSlots)}</strong>${slot("1")}${slot("3")}<div class="is-actions"><button class="btn" type="button">${esc(COPY.addSlot)}</button><button class="btn btn-primary" type="button">${esc(COPY.applySlots)}</button></div></div>
<div class="is-actions"><button class="btn" type="button">${esc(COPY.skipClass)}</button></div></div>`,
  );
}

function classesClash(ctx: Ctx, role: "owner" | "sales"): string {
  const reason = role === "owner"
    ? field("rs", COPY.reason, select("rs", COPY.reasons))
    : `<p class="notice notice-info" role="status">${esc(COPY.salesNote)}</p>`;
  return shell(
    ctx,
    COPY.clashTitle,
    COPY.roles[role],
    2,
    `<div class="is-row err"><div class="head"><strong>MN-02</strong><span class="chip chip-none">${esc(COPY.roomClash)}</span></div><p class="small">${esc(COPY.roomClashBody)}</p>
<div class="is-actions"><button class="btn" type="button">${esc(COPY.later)}</button><button class="btn" type="button">${esc(COPY.skipClass)}</button></div><p class="hint">${esc(COPY.laterHint)}</p></div>
<div class="is-row"><div class="head"><strong>MN-04</strong><span class="chip chip-none">${esc(COPY.teacherClash)}</span></div><p class="small">${esc(COPY.teacherClashBody)}</p>${reason}</div>
<p class="notice notice-warn" role="status">${esc(COPY.closed)}</p>`,
  );
}

function confirm(ctx: Ctx): string {
  const rows = COPY.conf.map(([a, b]) => `<tr><td>${esc(a)}</td><td style="text-align:right"><strong>${esc(b)}</strong></td></tr>`).join("");
  return shell(
    ctx,
    COPY.confTitle,
    COPY.roles.owner,
    3,
    `<div class="tbl-wrap"><table class="tbl"><tbody>${rows}</tbody></table></div>
<p class="notice notice-info" role="status">${esc(COPY.running)}</p><p class="small muted">${esc(COPY.joinFrom)}</p><p class="small muted">${esc(COPY.allOrNothing)}</p>
<div class="is-actions"><button class="btn btn-primary" type="button">${esc(COPY.commit)}</button><a class="btn" href="${ctx.href("classes-clash-owner")}">${esc(COPY.back)}</a></div>`,
  );
}

function undoBlocked(ctx: Ctx): string {
  const rows = COPY.used.map(([a, b]) => `<tr><td>${esc(a)}</td><td>${esc(b)}</td></tr>`).join("");
  return shell(ctx, COPY.undoTitle, COPY.roles.owner, 4, `<p class="notice notice-danger" role="alert">${esc(COPY.undoBlocked)}</p><div class="tbl-wrap"><table class="tbl"><tbody>${rows}</tbody></table></div>`);
}

export const PAGES: PageDef[] = [
  { id: "upload", label: "Bước 1: chọn loại dữ liệu mới (chủ trung tâm)", html: (c) => upload(c, "owner") },
  { id: "upload-hr", label: "Bước 1: nhân sự chỉ thấy file giáo viên", html: (c) => upload(c, "hr") },
  { id: "teachers-check", label: "Bước 3: file giáo viên, chọn giáo viên đã có", html: teachersCheck },
  { id: "classes-schedule-fix", label: "Bước 3: file lớp học, lịch không đọc được", html: classesFix },
  { id: "classes-clash-owner", label: "Bước 3: file lớp học, trùng lịch (chủ trung tâm)", html: (c) => classesClash(c, "owner") },
  { id: "classes-clash-sales", label: "Bước 3: file lớp học, trùng lịch (tư vấn viên)", html: (c) => classesClash(c, "sales") },
  { id: "classes-confirm", label: "Bước 4: xác nhận nhập lớp học", html: confirm },
  { id: "undo-blocked", label: "Hoàn tác bị từ chối, nêu rõ dữ liệu đã dùng", html: undoBlocked },
];

/** Pages as { relative file path: html }. `base` is the demo's base path ("" or "/repo"). */
export function importScheduleDemoPages(base: string): Record<string, string> {
  const root = `${base}/${IMPORT_SCHEDULE_DEMO_DIR}`;
  const out: Record<string, string> = {};
  for (const p of PAGES) out[`${IMPORT_SCHEDULE_DEMO_DIR}/${p.id}.html`] = p.html({ base, href: (id) => `${root}/${id}`, current: p.id });
  return out;
}

export function writeImportScheduleDemo(outDir: string, base: string) {
  for (const [rel, html] of Object.entries(importScheduleDemoPages(base))) {
    const file = path.join(outDir, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, html);
  }
  const demo = path.join(import.meta.dirname, "demo");
  cpSync(path.join(demo, "consent.css"), path.join(outDir, "consent-demo.css"));
  cpSync(path.join(demo, "alerts-shell.css"), path.join(outDir, "alerts-shell-demo.css"));
  cpSync(path.join(demo, "owner-alerts.css"), path.join(outDir, "owner-alerts-demo.css"));
  cpSync(path.join(demo, "import-schedule.css"), path.join(outDir, "import-schedule-demo.css"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const out = path.resolve(arg("out") ?? "import-schedule-demo-preview");
  writeImportScheduleDemo(out, (arg("base") ?? "").replace(/\/+$/, ""));
  console.log(`Wrote ${PAGES.length} pages to ${out}/${IMPORT_SCHEDULE_DEMO_DIR}/`);
}
