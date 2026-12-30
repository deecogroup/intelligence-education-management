// Design pages for #172 "Thông tin thêm của học viên" in the clickable demo (ADR 0015, decision record 0025). The owner approved these
// pages (the menu entry and page title read "Thông tin thêm của học viên"); the real screens are built from them behind FEATURE_STUDENT_FIELDS
// (/staff/settings/student-fields, the student form and profile, the import mapping, the attendance sheets) and are kept to this look. The pages stay
// as the reference. Static pages written under /design/172/ by build-demo.mts: no app code, no database, only generated, obviously fake sample
// data. The Vietnamese text is in COPY; the real screens read the same words from messages/vi.json.
// Look at every page at 375 px and at 1280 px.
//
//   node scripts/design/demo-student-fields.mts --out=<dir> [--base=/repo-name]
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const STUDENT_FIELDS_DEMO_DIR = "design/172";

const COPY = {
  strip: "Bản thiết kế đã được duyệt (#172). Dữ liệu mẫu, không lưu.",
  stripMenu: "Xem các màn hình khác",
  stripBack: "Về trang chọn vai trò",
  groupOwner: "Chủ trung tâm: cài đặt (máy tính và điện thoại)",
  groupStaff: "Văn phòng: hồ sơ và file nhập",
  groupTeacher: "Giáo viên và nhân sự: chỉ thấy trường được cho phép",
  center: "Trung tâm Mẫu A",
  nav: ["Tổng quan", "Học viên tiềm năng", "Học viên", "Ghi danh", "Lớp học", "Giáo viên", "Học phí", "Báo cáo", "Cài đặt"],
  subnav: ["Quy định của trung tâm", "Tin nhắn", "Cảnh báo", "Thông tin thêm của học viên"],
  menu: "Menu",
  roles: { owner: "Chủ trung tâm (Mẫu)", manager: "Quản lý chi nhánh (Mẫu)", hr: "Nhân sự (Mẫu)" },
  // settings
  title: "Thông tin thêm của học viên",
  intro: "Thêm thông tin riêng của trung tâm vào hồ sơ học viên, ví dụ ca học ở trường. Chủ trung tâm là người thêm và sửa trường.",
  inUse: "{n} / 20 trường đang dùng",
  add: "Thêm trường",
  required: "Bắt buộc",
  teachersSee: "Giáo viên xem được",
  hrSee: "Nhân sự xem được",
  officeOnly: "Chỉ văn phòng xem",
  edit: "Sửa",
  remove: "Gỡ trường",
  moveUp: "Chuyển lên",
  moveDown: "Chuyển xuống",
  types: { text: "Văn bản", number: "Số", date: "Ngày", list: "Danh sách lựa chọn", listShort: "Danh sách" },
  removedTitle: "Trường đã gỡ",
  removedHint: "Trường đã gỡ bị ẩn ở mọi nơi: form, hồ sơ, danh sách lớp, file nhập. Giá trị đã nhập vẫn được giữ.",
  removedOn: "Gỡ ngày {date} · còn giá trị của {n} học viên",
  restore: "Dùng lại trường",
  // dialog add / edit
  addTitle: "Thêm trường",
  editTitle: "Sửa trường",
  label: "Tên trường",
  labelHint: "Tối đa 60 ký tự. Ví dụ: Ca học ở trường.",
  labelTaken: "Đã có trường đang dùng với tên này. Vui lòng chọn tên khác.",
  type: "Loại",
  typeHint: "Không đổi được loại sau khi tạo. Muốn đổi, hãy gỡ trường rồi thêm trường mới.",
  options: "Các lựa chọn",
  optionsHint: "Tối đa 50 lựa chọn. Đổi tên một lựa chọn thì mọi học viên đã chọn sẽ thấy tên mới.",
  optionN: "Lựa chọn {n}",
  addOption: "Thêm lựa chọn",
  removeOption: "Gỡ lựa chọn",
  optionRemovedNote: "Học viên đã chọn lựa chọn này vẫn giữ giá trị. Lựa chọn không còn hiện khi nhập cho học viên khác.",
  optionRestore: "Dùng lại",
  optionRemovedChip: "Đã gỡ",
  requiredHint: "Form học viên sẽ yêu cầu nhập. Học viên đã có và file nhập vẫn được lưu khi để trống.",
  teachersHint: "Giáo viên thấy trường này trên danh sách lớp của mình.",
  hrHint: "Nhân sự thấy trường này trên danh sách điểm danh của chi nhánh.",
  visibleTitle: "Ai xem được",
  visibleHint: "Giáo viên và nhân sự chỉ thấy trường được bật ở đây. Văn phòng (chủ trung tâm, quản lý chi nhánh, kế toán, tư vấn viên) luôn thấy.",
  save: "Lưu",
  cancel: "Hủy",
  // remove dialog
  removeTitle: "Gỡ trường “{label}”?",
  removeItems: [
    "Trường ẩn khỏi form học viên, hồ sơ, danh sách lớp, file nhập và báo cáo.",
    "Giá trị đã nhập ở {n} học viên được giữ lại, chỉ bị ẩn.",
    "Giáo viên và nhân sự không còn thấy trường này.",
    "Có thể dùng lại trường bất cứ lúc nào ở mục “Trường đã gỡ”, giá trị cũ hiện lại.",
  ],
  keep: "Giữ trường",
  removedToast: "Đã gỡ trường “{label}”. Giá trị của {n} học viên được giữ lại.",
  restoredToast: "Đã dùng lại trường “{label}” cùng giá trị cũ.",
  // student form and profile
  studentTitle: "Sửa hồ sơ học viên",
  studentInfo: "Thông tin học viên",
  extra: "Thông tin thêm",
  extraHint: "Các trường riêng của trung tâm. Trường có dấu * là bắt buộc.",
  fullName: "Họ và tên",
  dob: "Ngày sinh",
  school: "Trường",
  schoolGrade: "Lớp ở trường",
  none: "Chưa có",
  choose: "Chọn một lựa chọn",
  requiredError: "Vui lòng nhập {field}.",
  numberError: "Vui lòng nhập một số hợp lệ (tối đa 12 chữ số, 4 chữ số thập phân).",
  placeholderDate: "dd/mm/yyyy",
  editProfile: "Sửa hồ sơ",
  enrol: "Ghi danh",
  statusStudying: "Đang học",
  profileNote: "Trường đã gỡ không hiện ở đây. Giá trị vẫn được giữ.",
  // import
  importTitle: "Nhập dữ liệu từ file",
  steps: ["Bước 1: Tải file", "Bước 2: Ghép cột", "Bước 3: Kiểm tra dữ liệu", "Bước 4: Xác nhận nhập", "Bước 5: Kết quả"],
  mapTitle: "Ghép cột trong file với thông tin học viên",
  mapIntro: "Mỗi cột trong file được nhập vào một thông tin của học viên. Thông tin thêm của trung tâm nằm trong nhóm riêng của danh sách.",
  colInFile: "Cột trong file",
  colSample: "Ví dụ trong file",
  colInto: "Nhập vào",
  groupBuiltin: "Thông tin học viên",
  groupCustom: "Thông tin thêm",
  skipCol: "Không nhập cột này",
  customTag: "Thông tin thêm",
  listMatchHint: "Giá trị trong cột phải trùng tên một lựa chọn của danh sách. Giá trị khác sẽ để trống.",
  mapNext: "Kiểm tra dữ liệu",
  back: "Quay lại",
  checkTitle: "Kiểm tra file học viên",
  checkIntro: "Các dòng dưới đây vẫn được nhập; chỉ ô có vấn đề để trống. Bạn có thể sửa file rồi tải lại.",
  rowN: "Dòng {n}",
  invalidValue: "{field} có giá trị không hợp lệ, sẽ để trống.",
  requiredValue: "{field} là trường bắt buộc nhưng ô này để trống. Học viên vẫn được nhập, trường này để trống.",
  // teacher / HR
  tClass: "TN1-A",
  tWhen: "Thứ Năm, 10/12/2026 · 18:00–19:30",
  tBack: "Buổi học",
  tTitle: "Điểm danh",
  tMarked: "Đã điểm danh 1/3 học viên",
  tSave: "Lưu điểm danh",
  present: "Có mặt",
  absent: "Vắng không phép",
  late: "Đi trễ",
  excused: "Vắng có phép",
  hrTitle: "Điểm danh buổi học",
  hrSub: "Lớp TN1-A · Thứ Năm, 10/12/2026 · 18:00–19:30 · Chi nhánh 1",
  hrReadOnly: "Chỉ xem",
  student: "Học viên",
  status: "Trạng thái",
  tNav: ["Hôm nay", "Thời khóa biểu", "Báo cáo", "Cá nhân"],
};

// The sample fields (fake). "Ca học ở trường" is on the form of every page; sort order is the order here.
type FieldType = "text" | "number" | "date" | "list";
type Field = { id: string; label: string; type: FieldType; required: boolean; teachers: boolean; hr: boolean; options?: string[] };
const FIELDS: Field[] = [
  { id: "shift", label: "Ca học ở trường", type: "list", required: true, teachers: true, hr: true, options: ["Sáng", "Chiều", "Cả ngày"] },
  { id: "nick", label: "Tên gọi ở nhà", type: "text", required: false, teachers: true, hr: false },
  { id: "siblings", label: "Số anh chị em", type: "number", required: false, teachers: false, hr: true },
  { id: "enrolled", label: "Ngày nhập học ở trường", type: "date", required: true, teachers: false, hr: false },
];
const REMOVED = { label: "Đội tuyển (cũ)", type: "text" as FieldType, date: "12/12/2026", n: 14 };

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const fmt = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k]));

const ICON = {
  up: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m18 15-6-6-6 6"/></svg>`,
  down: `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`,
  menu: `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16"/></svg>`,
  back: `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>`,
  dot: `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><circle cx="12" cy="12" r="8"/></svg>`,
  alert: `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/></svg>`,
};

type Ctx = { base: string; href: (id: string) => string; current: string };
type PageDef = { id: string; group: "owner" | "staff" | "teacher"; label: string; html: (ctx: Ctx) => string };

const head = (ctx: Ctx, title: string) => `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)}</title>
<link rel="stylesheet" href="${ctx.base}/consent-demo.css">
<link rel="stylesheet" href="${ctx.base}/student-fields-demo.css">
</head>
<body class="cd">`;

function strip(ctx: Ctx): string {
  const grp = (g: PageDef["group"], title: string) =>
    `<li class="grp">${esc(title)}</li>${PAGES.filter((p) => p.group === g)
      .map((p) => `<li${p.id === ctx.current ? ' aria-current="page"' : ""}><a href="${ctx.href(p.id)}">${esc(p.label)}</a></li>`)
      .join("")}`;
  return `<div class="cd-strip"><details><summary>${esc(COPY.strip)} ${esc(COPY.stripMenu)}</summary><ul>
${grp("owner", COPY.groupOwner)}${grp("staff", COPY.groupStaff)}${grp("teacher", COPY.groupTeacher)}<li class="grp"><a href="${ctx.base}/">${esc(COPY.stripBack)}</a></li></ul></details></div>`;
}

const tail = `</body>\n</html>\n`;

// ---------------------------------------------------------------- shells

function staffShell(ctx: Ctx, title: string, who: string, active: "students" | "settings-fields", body: string, modal = ""): string {
  const side = COPY.nav
    .map((n) => {
      const cur = (active === "students" && n === "Học viên") || (active === "settings-fields" && n === "Cài đặt");
      const subs = n === "Cài đặt" && active === "settings-fields" ? COPY.subnav.map((s) => `<a class="sub" href="${ctx.href("settings")}"${s === "Thông tin thêm của học viên" ? ' aria-current="page"' : ""}>${esc(s)}</a>`).join("") : "";
      return `<a href="${ctx.href(n === "Cài đặt" ? "settings" : "student-profile")}"${cur && !subs ? ' aria-current="page"' : ""}>${esc(n)}</a>${subs}`;
    })
    .join("");
  const drawer = `<details class="sf-drawer"><summary>${esc(COPY.menu)}</summary><nav aria-label="Điều hướng chính">${COPY.nav
    .map((n) => `<a href="${ctx.href(n === "Cài đặt" ? "settings" : "student-profile")}"${(n === "Học viên" && active === "students") || (n === "Cài đặt" && active === "settings-fields") ? ' aria-current="page"' : ""}>${esc(n === "Cài đặt" && active === "settings-fields" ? "Cài đặt: Thông tin thêm của học viên" : n)}</a>`)
    .join("")}</nav></details>`;
  return `${head(ctx, title)}${strip(ctx)}
<header class="sf-bar"><span class="p-logo" aria-hidden="true">A</span><strong>${esc(COPY.center)}</strong><span class="small">${esc(who)}</span><span class="sf-avatar" aria-hidden="true">${esc(who[0])}</span></header>
${drawer}
<div class="sf-wrap"><nav class="sf-side" aria-label="Điều hướng chính">${side}</nav>
<div><main class="sf-main" id="main">${body}</main></div></div>${modal}${tail}`;
}

function teacherShell(ctx: Ctx, title: string, body: string, save = false): string {
  const nav = COPY.tNav.map((n, i) => `<a href="${ctx.href("teacher-roster")}"${i === 0 ? ' aria-current="page"' : ""}>${ICON.dot}<span>${esc(n)}</span></a>`).join("");
  return `${head(ctx, title)}${strip(ctx)}
<header class="sf-bar"><span class="p-logo" aria-hidden="true">A</span><strong>${esc(COPY.center)}</strong><span class="sf-avatar" aria-hidden="true">G</span></header>
<main class="tc-main" id="main">${body}</main>
${save ? `<div class="tc-save"><button class="btn btn-primary" type="button">${esc(COPY.tSave)}</button></div>` : ""}
<nav class="tc-nav" aria-label="Điều hướng chính">${nav}</nav>${tail}`;
}

const field = (id: string, label: string, control: string, hint = "", err = "", req = false) =>
  `<div class="field"><label class="label" for="${id}">${esc(label)}${req ? ' <span class="req" aria-hidden="true">*</span>' : ""}</label>${control}${hint ? `<p class="hint" id="${id}-h">${esc(hint)}</p>` : ""}${err ? `<p class="err" id="${id}-e" role="alert">${ICON.alert}<span>${esc(err)}</span></p>` : ""}</div>`;
const input = (id: string, value = "", extra = "") => `<input class="input" id="${id}" value="${esc(value)}" ${extra}>`;
const select = (id: string, options: string[], selected = -1, extra = "") =>
  `<select class="input" id="${id}" ${extra}>${selected < 0 ? `<option value="" selected>${esc(COPY.choose)}</option>` : ""}${options.map((o, i) => `<option${i === selected ? " selected" : ""}>${esc(o)}</option>`).join("")}</select>`;
const check = (id: string, label: string, hint: string, on: boolean) =>
  `<div class="stack-sm"><label class="opt" for="${id}"><input type="checkbox" id="${id}"${on ? " checked" : ""} aria-describedby="${id}-h">${esc(label)}</label><p class="hint" id="${id}-h">${esc(hint)}</p></div>`;
const typeLabel = (t: FieldType) => (t === "list" ? COPY.types.listShort : COPY.types[t]);

// ---------------------------------------------------------------- settings

function fieldRow(ctx: Ctx, f: Field, i: number, n: number): string {
  const chips = [
    `<span class="chip chip-type">${esc(typeLabel(f.type))}</span>`,
    f.required ? `<span class="chip chip-req">${esc(COPY.required)}</span>` : "",
    f.teachers ? `<span class="chip chip-on">${esc(COPY.teachersSee)}</span>` : "",
    f.hr ? `<span class="chip chip-on">${esc(COPY.hrSee)}</span>` : "",
    !f.teachers && !f.hr ? `<span class="chip chip-none">${esc(COPY.officeOnly)}</span>` : "",
  ].join("");
  return `<li class="sf-item"><div class="stack-sm"><span class="name">${esc(f.label)}</span><div class="meta">${chips}</div></div>
<div class="acts"><button class="btn sf-icon-btn" type="button" aria-label="${esc(`${COPY.moveUp}: ${f.label}`)}"${i === 0 ? " disabled" : ""}>${ICON.up}</button><button class="btn sf-icon-btn" type="button" aria-label="${esc(`${COPY.moveDown}: ${f.label}`)}"${i === n - 1 ? " disabled" : ""}>${ICON.down}</button>
<a class="btn" href="${ctx.href(f.type === "list" ? "settings-edit" : "settings-add")}">${esc(COPY.edit)}</a><a class="btn btn-outline-danger" href="${ctx.href("settings-remove")}">${esc(COPY.remove)}</a></div></li>`;
}

function settingsBody(ctx: Ctx, o: { removed?: boolean; toast?: string; restored?: boolean } = {}): string {
  const active = o.removed ? FIELDS.filter((f) => f.id !== "nick") : o.restored ? [...FIELDS.slice(0, 3), FIELDS[3]] : FIELDS;
  const shown = o.restored ? FIELDS : active;
  const removedRows = o.removed
    ? `<li class="sf-item off"><div class="stack-sm"><span class="name">Tên gọi ở nhà</span><div class="meta"><span class="chip chip-type">${esc(COPY.types.text)}</span><span class="small muted">${esc(fmt(COPY.removedOn, { date: "27/12/2026", n: 31 }))}</span></div></div><div class="acts"><a class="btn" href="${ctx.href("settings-restored")}">${esc(COPY.restore)}</a></div></li>`
    : "";
  const oldRemoved = `<li class="sf-item off"><div class="stack-sm"><span class="name">${esc(REMOVED.label)}</span><div class="meta"><span class="chip chip-type">${esc(COPY.types[REMOVED.type])}</span><span class="small muted">${esc(fmt(COPY.removedOn, { date: REMOVED.date, n: REMOVED.n }))}</span></div></div><div class="acts"><a class="btn" href="${ctx.href("settings-restored")}">${esc(COPY.restore)}</a></div></li>`;
  return `<div class="sf-head"><div class="stack-sm"><h1>${esc(COPY.title)}</h1><p class="small muted" style="max-width:40rem">${esc(COPY.intro)}</p></div>
<div class="btns"><a class="btn btn-primary" href="${ctx.href("settings-add")}">${esc(COPY.add)}</a></div></div>
${o.toast ? `<div class="toast sf-toast" role="status">${esc(o.toast)}</div>` : ""}
<section class="sf-section" aria-labelledby="in-use"><h2 id="in-use" class="vh">${esc(COPY.title)}</h2><p class="small muted sf-count">${esc(fmt(COPY.inUse, { n: shown.length }))}</p>
<ul class="sf-list">${shown.map((f, i) => fieldRow(ctx, f, i, shown.length)).join("")}</ul></section>
<section class="sf-section" aria-labelledby="gone"><h2 id="gone">${esc(COPY.removedTitle)}</h2><p class="small muted">${esc(COPY.removedHint)}</p>
<ul class="sf-list">${removedRows}${o.restored ? "" : oldRemoved}</ul></section>`;
}

const settingsPage = (ctx: Ctx, o: Parameters<typeof settingsBody>[1] = {}, modal = "") =>
  staffShell(ctx, COPY.title, COPY.roles.owner, "settings-fields", settingsBody(ctx, o), modal);

const optionRow = (n: number, value: string, o: { arch?: boolean; first?: boolean; last?: boolean } = {}) =>
  `<div class="sf-opt-row${o.arch ? " arch" : ""}"><input class="input" aria-label="${esc(fmt(COPY.optionN, { n }))}" value="${esc(value)}"${o.arch ? " readonly" : ""}>
${o.arch ? `<span class="chip chip-none">${esc(COPY.optionRemovedChip)}</span><button class="btn" type="button">${esc(COPY.optionRestore)}</button><span></span>` : `<button class="btn sf-icon-btn" type="button" aria-label="${esc(COPY.moveUp)}"${o.first ? " disabled" : ""}>${ICON.up}</button><button class="btn sf-icon-btn" type="button" aria-label="${esc(COPY.moveDown)}"${o.last ? " disabled" : ""}>${ICON.down}</button><button class="btn btn-outline-danger" type="button" aria-label="${esc(`${COPY.removeOption}: ${value}`)}">${esc(COPY.removeOption)}</button>`}</div>`;

function fieldDialog(ctx: Ctx, o: { mode: "add" | "edit"; error?: boolean }): string {
  const list = o.mode === "edit" || o.error;
  const label = o.mode === "edit" ? "Ca học ở trường" : o.error ? "Tên gọi ở nhà" : "";
  const typeCtl = o.mode === "edit" ? `<div class="sf-readonly" id="ty">${esc(COPY.types.list)}</div>` : select("ty", [COPY.types.text, COPY.types.number, COPY.types.date, COPY.types.list], o.error ? 3 : 0);
  const opts = list
    ? `<div class="field" role="group" aria-labelledby="opt-l"><span class="label" id="opt-l">${esc(COPY.options)}</span><div class="stack-sm">
${o.mode === "edit"
  ? optionRow(1, "Sáng", { first: true }) + optionRow(2, "Chiều") + optionRow(3, "Cả ngày", { last: true }) + optionRow(4, "Buổi tối (cũ)", { arch: true })
  : optionRow(1, "Sáng", { first: true }) + optionRow(2, "", { last: true })}
<div><button class="btn" type="button">${esc(COPY.addOption)}</button></div></div><p class="hint">${esc(COPY.optionsHint)}</p>${o.mode === "edit" ? `<p class="hint">${esc(COPY.optionRemovedNote)}</p>` : ""}</div>`
    : "";
  return `<div class="scrim"><div class="dialog dialog-wide" role="dialog" aria-modal="true" aria-labelledby="dlg-t">
<h2 id="dlg-t">${esc(o.mode === "edit" ? COPY.editTitle : COPY.addTitle)}</h2>
<form class="stack" onsubmit="return false">
${field("lb", COPY.label, input("lb", label, `maxlength="60"${o.error ? ' aria-invalid="true" aria-describedby="lb-e"' : ""}`), o.error ? "" : COPY.labelHint, o.error ? COPY.labelTaken : "", true)}
${field("ty", COPY.type, typeCtl, COPY.typeHint)}
${opts}
${check("rq", COPY.required, COPY.requiredHint, o.mode === "edit")}
<fieldset class="opts"><legend class="label">${esc(COPY.visibleTitle)}</legend><p class="hint" style="margin-bottom:.5rem">${esc(COPY.visibleHint)}</p>
${check("vt", COPY.teachersSee, COPY.teachersHint, o.mode === "edit")}${check("vh", COPY.hrSee, COPY.hrHint, o.mode === "edit")}</fieldset>
<div class="dialog-actions row-end"><a class="btn" href="${ctx.href("settings")}">${esc(COPY.cancel)}</a><a class="btn btn-primary" href="${ctx.href("settings")}">${esc(COPY.save)}</a></div></form></div></div>`;
}

function removeDialog(ctx: Ctx): string {
  const items = COPY.removeItems.map((t) => `<li>${esc(fmt(t, { n: 31 }))}</li>`).join("");
  return `<div class="scrim"><div class="dialog" role="alertdialog" aria-modal="true" aria-labelledby="dlg-t" aria-describedby="dlg-b">
<h2 id="dlg-t">${esc(fmt(COPY.removeTitle, { label: "Tên gọi ở nhà" }))}</h2><div id="dlg-b"><ul>${items}</ul></div>
<div class="dialog-actions"><a class="btn btn-block btn-danger" href="${ctx.href("settings-removed")}">${esc(COPY.remove)}</a><a class="btn btn-block" href="${ctx.href("settings")}">${esc(COPY.keep)}</a></div></div></div>`;
}

// ---------------------------------------------------------------- student form and profile

const VALUES = { shift: "Sáng", nick: "Bin", siblings: "2", enrolled: "05/09/2026" };

function control(f: Field, o: { error?: boolean; empty?: boolean }): string {
  const v = o.empty ? "" : VALUES[f.id as keyof typeof VALUES];
  const id = `cf-${f.id}`;
  const bad = o.error && f.id === "enrolled";
  const extra = `${bad ? 'aria-invalid="true" aria-describedby="' + id + '-e"' : ""}`;
  if (f.type === "list") return select(id, f.options!, v ? f.options!.indexOf(v) : -1, extra);
  if (f.type === "number") return input(id, v, `inputmode="decimal" ${extra}`);
  if (f.type === "date") return input(id, v, `inputmode="numeric" placeholder="${COPY.placeholderDate}" ${extra}`);
  return input(id, v, `maxlength="500" ${extra}`);
}

function studentForm(ctx: Ctx, error: boolean): string {
  const body = `<div class="stack-sm"><a class="tabs-back" href="${ctx.href("student-profile")}">${ICON.back}Danh sách học viên</a><h1>${esc(COPY.studentTitle)}</h1></div>
<form class="stack" onsubmit="return false">
<section class="card"><div class="card-h"><h2>${esc(COPY.studentInfo)}</h2></div><div class="card-b sf-form-grid">
${field("fn", COPY.fullName, input("fn", "Huỳnh Khánh Anh (Mẫu)"), "", "", true)}${field("db", COPY.dob, input("db", "09/08/2020", 'inputmode="numeric"'))}
${field("sc", COPY.school, input("sc", "Trường THCS Mẫu số 3"))}${field("gr", COPY.schoolGrade, input("gr", "Lớp 1"))}</div></section>
<section class="card" aria-labelledby="extra-t"><div class="card-h stack-sm"><h2 id="extra-t">${esc(COPY.extra)}</h2><p class="small muted">${esc(COPY.extraHint)}</p></div><div class="card-b sf-form-grid">
${FIELDS.map((f) => {
  const empty = error && f.id === "enrolled";
  return field(`cf-${f.id}`, f.label, control(f, { error, empty }), "", empty ? fmt(COPY.requiredError, { field: f.label }) : "", f.required);
}).join("")}</div></section>
<div class="sf-form-actions"><a class="btn" href="${ctx.href("student-profile")}">${esc(COPY.cancel)}</a><button type="submit" class="btn btn-primary">${esc(COPY.save)}</button></div></form>`;
  return staffShell(ctx, COPY.studentTitle, COPY.roles.manager, "students", body);
}

function studentProfile(ctx: Ctx): string {
  const dl = (rows: [string, string, boolean?][]) => `<dl class="sf-facts">${rows.map(([k, v, e]) => `<div><dt>${esc(k)}</dt><dd${e ? ' class="empty"' : ""}>${esc(v)}</dd></div>`).join("")}</dl>`;
  const body = `<div class="stack-sm"><a class="tabs-back" href="${ctx.href("student-profile")}">${ICON.back}Danh sách học viên</a>
<div class="sf-head"><div class="stack-sm"><div class="row" style="flex-wrap:wrap"><h1>Huỳnh Khánh Anh (Mẫu)</h1><span class="chip chip-granted">${esc(COPY.statusStudying)}</span></div><p class="small muted">HVA0011 · Chi nhánh 1</p></div>
<div class="btns"><a class="btn btn-primary" href="${ctx.href("student-profile")}">${esc(COPY.enrol)}</a><a class="btn" href="${ctx.href("student-form")}">${esc(COPY.editProfile)}</a></div></div></div>
<div class="sf-form-grid">
<section class="card"><div class="card-h"><h2>${esc(COPY.studentInfo)}</h2></div><div class="card-b">${dl([[COPY.dob, "09/08/2020"], [COPY.school, "Trường THCS Mẫu số 3"], [COPY.schoolGrade, "Lớp 1"], ["Trình độ", "B1"], ["Chi nhánh", "Chi nhánh 1"]])}</div></section>
<section class="card" aria-labelledby="extra-t"><div class="card-h row" style="justify-content:space-between"><h2 id="extra-t">${esc(COPY.extra)}</h2><a class="btn btn-sm" href="${ctx.href("student-form")}">${esc(COPY.edit)}</a></div><div class="card-b stack">${dl([[FIELDS[0].label, "Sáng"], [FIELDS[1].label, "Bin"], [FIELDS[2].label, COPY.none, true], [FIELDS[3].label, "05/09/2026"]])}<p class="hint">${esc(COPY.profileNote)}</p></div></section></div>`;
  return staffShell(ctx, "Huỳnh Khánh Anh (Mẫu)", COPY.roles.manager, "students", body);
}

// ---------------------------------------------------------------- import

const FILE_COLS: { col: string; sample: string; into: string; custom?: boolean; hint?: string }[] = [
  { col: "Họ tên", sample: "Lê Bảo Thùy (Mẫu)", into: "Họ và tên" },
  { col: "Ngày sinh", sample: "14/03/2019", into: "Ngày sinh" },
  { col: "Ca học", sample: "Sáng", into: "Ca học ở trường", custom: true, hint: COPY.listMatchHint },
  { col: "Biệt danh", sample: "Su", into: "Tên gọi ở nhà", custom: true },
  { col: "Ghi chú khác", sample: "Đón muộn thứ Sáu", into: COPY.skipCol },
];

function importMapping(ctx: Ctx): string {
  const targets = (selected: string) =>
    `<select class="input" aria-label="${esc(COPY.colInto)}"><optgroup label="${esc(COPY.groupBuiltin)}"><option${selected === "Họ và tên" ? " selected" : ""}>Họ và tên</option><option${selected === "Ngày sinh" ? " selected" : ""}>Ngày sinh</option><option>Trường</option><option>Lớp ở trường</option></optgroup>
<optgroup label="${esc(COPY.groupCustom)}">${FIELDS.map((f) => `<option${selected === f.label ? " selected" : ""}>${esc(f.label)}</option>`).join("")}</optgroup>
<option${selected === COPY.skipCol ? " selected" : ""}>${esc(COPY.skipCol)}</option></select>`;
  const rows = FILE_COLS.map(
    (r) => `<div class="sf-map-row${r.custom ? " custom" : ""}"><div><strong>${esc(r.col)}</strong>${r.custom ? ` <span class="chip chip-on">${esc(COPY.customTag)}</span>` : ""}</div><div class="sample">${esc(COPY.colSample)}: ${esc(r.sample)}</div><div class="stack-sm">${targets(r.into)}${r.hint ? `<p class="hint">${esc(r.hint)}</p>` : ""}</div></div>`,
  ).join("");
  const body = `<div class="stack-sm"><h1>${esc(COPY.importTitle)}</h1><p class="small muted">${esc(COPY.center)} · ${esc(COPY.roles.manager)}</p></div>
<p class="sf-steps">${COPY.steps.map((s, i) => `<span${i === 1 ? ' class="on" aria-current="step"' : ""}>${esc(s)}</span>`).join("")}</p>
<div class="stack-sm"><h2>${esc(COPY.mapTitle)}</h2><p class="small muted">${esc(COPY.mapIntro)}</p></div>
<div class="sf-map">${rows}</div>
<div class="sf-form-actions"><a class="btn" href="${ctx.href("student-profile")}">${esc(COPY.back)}</a><a class="btn btn-primary" href="${ctx.href("import-check")}">${esc(COPY.mapNext)}</a></div>`;
  return staffShell(ctx, COPY.mapTitle, COPY.roles.manager, "students", body);
}

function importCheck(ctx: Ctx): string {
  const items = [
    [fmt(COPY.rowN, { n: 4 }), fmt(COPY.invalidValue, { field: "Ca học ở trường" })],
    [fmt(COPY.rowN, { n: 9 }), fmt(COPY.requiredValue, { field: "Ngày nhập học ở trường" })],
    [fmt(COPY.rowN, { n: 17 }), fmt(COPY.invalidValue, { field: "Số anh chị em" })],
  ];
  const body = `<div class="stack-sm"><h1>${esc(COPY.checkTitle)}</h1><p class="small muted">${esc(COPY.center)} · ${esc(COPY.roles.manager)}</p></div>
<p class="sf-steps">${COPY.steps.map((s, i) => `<span${i === 2 ? ' class="on" aria-current="step"' : ""}>${esc(s)}</span>`).join("")}</p>
<p class="notice notice-warn" role="status">${esc(COPY.checkIntro)}</p>
<ul class="sf-problems">${items.map(([w, t]) => `<li><span class="where">${esc(w)}</span>${esc(t)}</li>`).join("")}</ul>
<div class="sf-form-actions"><a class="btn" href="${ctx.href("import-mapping")}">${esc(COPY.back)}</a><a class="btn btn-primary" href="${ctx.href("student-profile")}">Tiếp tục</a></div>`;
  return staffShell(ctx, COPY.checkTitle, COPY.roles.manager, "students", body);
}

// ---------------------------------------------------------------- teacher and HR

const ROSTER = [
  { n: 1, name: "Lê Bảo Thùy (Mẫu)", code: "HVA0007", shift: "Sáng", nick: "Su", siblings: "1", marked: "present" },
  { n: 2, name: "Đặng Minh Khoa (Mẫu)", code: "HVA0012", shift: "Chiều", nick: "", siblings: "", marked: "" },
  { n: 3, name: "Võ Thu Hà (Mẫu)", code: "HVA0014", shift: "Cả ngày", nick: "Na", siblings: "3", marked: "" },
];

function teacherRoster(ctx: Ctx): string {
  const btn = (key: string, label: string, marked: string) => `<button class="btn" type="button" aria-pressed="${marked === key}">${esc(label)}</button>`;
  const cards = ROSTER.map((s) => {
    const extra = [["Ca học ở trường", s.shift], ["Tên gọi ở nhà", s.nick]].filter(([, v]) => v);
    return `<article class="tc-student" aria-label="${esc(s.name)}"><div><div class="nm"><span class="muted">${s.n}</span> ${esc(s.name)}</div><div class="small muted">${esc(s.code)}</div></div>
<ul class="tc-extra" aria-label="${esc(COPY.extra)}">${extra.map(([k, v]) => `<li><span>${esc(k)}:</span> ${esc(v)}</li>`).join("")}</ul>
<div class="tc-status">${btn("present", COPY.present, s.marked)}${btn("absent", COPY.absent, s.marked)}${btn("late", COPY.late, s.marked)}${btn("excused", COPY.excused, s.marked)}</div></article>`;
  }).join("");
  return teacherShell(
    ctx,
    COPY.tTitle,
    `<div class="stack-sm"><a class="tabs-back" href="${ctx.href("teacher-roster")}">${ICON.back}${esc(COPY.tBack)}</a><h1>${esc(COPY.tTitle)}</h1><p><strong>${esc(COPY.tClass)}</strong></p><p class="small muted">${esc(COPY.tWhen)}</p></div>
<p class="small">${esc(COPY.tMarked)}</p>${cards}`,
    true,
  );
}

function hrAttendance(ctx: Ctx): string {
  const st = ["Có mặt", "Vắng có phép", "Chưa điểm danh"];
  const rows = ROSTER.map((s, i) => `<li class="hr-row"><div><div class="nm">${esc(s.name)}</div><div class="small muted">${esc(s.code)}</div></div><div><span class="chip ${i === 0 ? "chip-granted" : "chip-none"}">${esc(st[i])}</span></div>
<dl><div><dt>Ca học ở trường: </dt><dd>${esc(s.shift)}</dd></div><div><dt>Số anh chị em: </dt><dd>${esc(s.siblings || COPY.none)}</dd></div></dl></li>`).join("");
  const body = `<div class="stack-sm"><h1>${esc(COPY.hrTitle)}</h1><p class="small muted">${esc(COPY.hrSub)}</p><p><span class="chip chip-none">${esc(COPY.hrReadOnly)}</span></p></div>
<ul class="hr-rows"><li class="hr-head" aria-hidden="true"><span>${esc(COPY.student)}</span><span>${esc(COPY.status)}</span><span>Ca học ở trường</span><span>Số anh chị em</span></li>${rows}</ul>`;
  return staffShell(ctx, COPY.hrTitle, COPY.roles.hr, "students", body);
}

// ---------------------------------------------------------------- page list

export const PAGES: PageDef[] = [
  { id: "settings", group: "owner", label: "Cài đặt, Thông tin thêm của học viên: danh sách", html: (c) => settingsPage(c) },
  { id: "settings-add", group: "owner", label: "Thêm trường", html: (c) => settingsPage(c, {}, fieldDialog(c, { mode: "add" })) },
  { id: "settings-add-error", group: "owner", label: "Thêm trường: tên bị trùng, loại danh sách", html: (c) => settingsPage(c, {}, fieldDialog(c, { mode: "add", error: true })) },
  { id: "settings-edit", group: "owner", label: "Sửa trường dạng danh sách (đổi tên, sắp xếp, gỡ lựa chọn)", html: (c) => settingsPage(c, {}, fieldDialog(c, { mode: "edit" })) },
  { id: "settings-remove", group: "owner", label: "Gỡ trường: giải thích giá trị được giữ", html: (c) => settingsPage(c, {}, removeDialog(c)) },
  { id: "settings-removed", group: "owner", label: "Sau khi gỡ: mục Trường đã gỡ, Dùng lại trường", html: (c) => settingsPage(c, { removed: true, toast: fmt(COPY.removedToast, { label: "Tên gọi ở nhà", n: 31 }) }) },
  { id: "settings-restored", group: "owner", label: "Sau khi dùng lại trường", html: (c) => settingsPage(c, { restored: true, toast: fmt(COPY.restoredToast, { label: REMOVED.label }) }) },
  { id: "student-profile", group: "staff", label: "Hồ sơ học viên: mục Thông tin thêm", html: studentProfile },
  { id: "student-form", group: "staff", label: "Form học viên: mục Thông tin thêm", html: (c) => studentForm(c, false) },
  { id: "student-form-error", group: "staff", label: "Form học viên: thiếu trường bắt buộc", html: (c) => studentForm(c, true) },
  { id: "import-mapping", group: "staff", label: "Nhập file: ghép cột có thông tin thêm", html: importMapping },
  { id: "import-check", group: "staff", label: "Nhập file: kiểm tra giá trị thông tin thêm", html: importCheck },
  { id: "teacher-roster", group: "teacher", label: "Giáo viên (điện thoại): danh sách lớp chỉ có trường được cho phép", html: teacherRoster },
  { id: "hr-attendance", group: "teacher", label: "Nhân sự: điểm danh chi nhánh, chỉ xem", html: hrAttendance },
];

/** Pages as { relative file path: html }. `base` is the demo's base path ("" or "/repo"). */
export function studentFieldsDemoPages(base: string): Record<string, string> {
  const root = `${base}/${STUDENT_FIELDS_DEMO_DIR}`;
  const out: Record<string, string> = {};
  for (const p of PAGES) out[`${STUDENT_FIELDS_DEMO_DIR}/${p.id}.html`] = p.html({ base, href: (id) => `${root}/${id}`, current: p.id });
  return out;
}

export function writeStudentFieldsDemo(outDir: string, base: string) {
  for (const [rel, html] of Object.entries(studentFieldsDemoPages(base))) {
    const file = path.join(outDir, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, html);
  }
  const demo = path.join(import.meta.dirname, "demo");
  cpSync(path.join(demo, "consent.css"), path.join(outDir, "consent-demo.css"));
  cpSync(path.join(demo, "student-fields.css"), path.join(outDir, "student-fields-demo.css"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const out = path.resolve(arg("out") ?? "student-fields-demo-preview");
  writeStudentFieldsDemo(out, (arg("base") ?? "").replace(/\/+$/, ""));
  console.log(`Wrote ${PAGES.length} pages to ${out}/${STUDENT_FIELDS_DEMO_DIR}/`);
}
