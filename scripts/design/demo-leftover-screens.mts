// Design-only pages for four small screen changes, shown in the clickable demo (ADR 0015) BEFORE the real app is touched (#553,
// follow-ups from the review of PR 549):
//   1  An all-day leave block shows "Cả ngày" instead of 00:00–24:00 (staff weekly calendar, teacher timetable).
//   2  Sales and accountants see a neutral "Bận" (times only, no "Nghỉ", no reason) for a teacher's leave at their own branch.
//   3  The shared make-up lesson list shows the course and the level of each lesson.
//   4  The class edit form shows ONE capacity warning instead of two overlapping ones.
// Static pages written under /design/553/ by build-demo.mts: no app code, no database, only generated, obviously fake data.
// All Vietnamese text is in COPY below (terms from docs/content/glossary.md) and moves to messages/vi.json when approved.
// Responsive: look at every page at 375 px and at 1280 px. Styles: consent.css + alerts-shell.css + owner-alerts.css +
// schedule-notice.css + leftover-screens.css.
//
//   tsx scripts/design/demo-leftover-screens.mts --out=<dir> [--base=/repo-name]   (writes the pages, for a quick look)
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const LEFTOVER_SCREENS_DEMO_DIR = "design/553";

const COPY = {
  strip: "Bản thiết kế đề xuất (#553), chưa có trong ứng dụng. Dữ liệu mẫu, không lưu.",
  stripMenu: "Xem các màn hình khác",
  stripBack: "Về trang chọn vai trò",
  center: "Trung tâm Mẫu A",
  menu: "Mở menu",
  navLabel: "Điều hướng chính",
  nav: ["Lịch học", "Lớp học", "Học viên", "Học phí"],
  before: "Hiện tại (trước khi thay đổi)",
  after: "Đề xuất (sau khi thay đổi)",
  // ---- items 1 and 2: calendar
  calTitle: "Lịch tuần theo giáo viên",
  calSub: "Chi nhánh 1 · Tuần 21/12/2026 – 27/12/2026",
  noItemsDay: "Không có buổi học nào.",
  teacherCol: "Giáo viên",
  days: ["Thứ 2 21/12", "Thứ 3 22/12", "Thứ 4 23/12", "Thứ 5 24/12", "Thứ 6 25/12"],
  leave: "Nghỉ",
  busy: "Bận",
  allDay: "Cả ngày",
  allDayRange: "00:00–24:00",
  noLeaveNote: "Giờ dạy hoặc giờ nghỉ của giáo viên ở chi nhánh khác chỉ hiện là “Bận”. Lịch nghỉ của giáo viên tại chi nhánh này không hiện ở đây, hãy hỏi quản lý chi nhánh hoặc nhân sự trước khi xếp lịch.",
  roleOwner: "Người xem: Quản lý chi nhánh 1 (Mẫu)",
  roleSales: "Người xem: Nhân viên tư vấn (Mẫu)",
  roleAccountant: "Người xem: Kế toán (Mẫu)",
  salesNote: "Giờ bận của giáo viên ở chi nhánh này. Không hiển thị lý do.",
  ttTitle: "Thời khóa biểu của tôi",
  ttSub: "Thứ 4, 23/12/2026",
  ttSession: "Lớp GT-C (Mẫu) · Phòng 101",
  // ---- item 3: shared make-up lessons
  mkTitle: "Xếp lịch học bù cho Học viên E (Mẫu)",
  mkSub: "Giao tiếp B1 (Mẫu) · Trình độ B1",
  sharedLegend: "Buổi học bù riêng đã có",
  sharedHint: "Học viên có thể học chung với một buổi học bù riêng đã được xếp, nếu còn chỗ. Phòng, giáo viên và giờ học giữ nguyên.",
  sharedSeats: "Còn {left} chỗ ({taken}/{capacity})",
  sharedCourse: "Khóa học: {course}",
  sharedLevel: "Trình độ: {level}",
  sharedSameCourse: "Cùng khóa học",
  sharedOtherCourse: "Khác khóa học",
  sharedNew: "Xếp một buổi học bù riêng mới",
  // ---- item 4: class edit form
  formTitle: "Sửa lớp GT-D (Mẫu)",
  formSub: "Giao tiếp B1 (Mẫu) · Chi nhánh 1",
  fMax: "Sĩ số tối đa",
  fMin: "Sĩ số tối thiểu để mở lớp",
  fRoom: "Phòng học",
  fRoomValue: "Phòng 101 (12 chỗ)",
  warnRoomMax: "Sĩ số tối đa lớn hơn sức chứa phòng ({room} chỗ). Lớp vẫn được lưu nhưng chỉ nhận tối đa {room} học viên.",
  warnRoomCount: "Lớp đã có {count} học viên, nhiều hơn sức chứa phòng ({room} chỗ). Phòng không đổi nên vẫn lưu được; hãy cân nhắc đổi phòng hoặc chuyển bớt học viên.",
  warnMerged: "{name} chỉ có {room} chỗ, ít hơn sĩ số tối đa ({max}) và ít hơn số học viên hiện có ({count}). Lớp vẫn được lưu nhưng chỉ nhận tối đa {room} học viên. Hãy cân nhắc đổi phòng hoặc chuyển bớt học viên.",
  save: "Lưu thay đổi",
  back: "Quay lại",
};

const fmt = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k]));
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const MENU = `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h16"/></svg>`;

type PageDef = { id: string; label: string; html: (ctx: Ctx) => string };
type Ctx = { base: string; href: (p: PageDef) => string; current: string };

const self = (ctx: Ctx) => ctx.href(PAGES.find((p) => p.id === ctx.current)!);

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
<link rel="stylesheet" href="${ctx.base}/schedule-notice-demo.css">
<link rel="stylesheet" href="${ctx.base}/leftover-screens-demo.css">
</head>
<body class="cd">`;

function strip(ctx: Ctx): string {
  const li = (p: PageDef) => `<li${p.id === ctx.current ? ' aria-current="page"' : ""}><a href="${ctx.href(p)}">${esc(p.label)}</a></li>`;
  return `<div class="cd-strip"><details><summary>${esc(COPY.strip)} ${esc(COPY.stripMenu)}</summary><ul>
${PAGES.map(li).join("")}<li class="grp"><a href="${ctx.base}/">${esc(COPY.stripBack)}</a></li></ul></details></div>`;
}

function shell(ctx: Ctx, title: string, current: string, who: string, body: string): string {
  const nav = COPY.nav.map((n) => `<a href="${self(ctx)}"${n === current ? ' aria-current="page"' : ""}>${esc(n)}</a>`).join("");
  return `${head(ctx, title)}${strip(ctx)}
<div class="oa-wrap"><aside class="s-side"><div class="s-brand"><span class="p-logo" aria-hidden="true">A</span>${esc(COPY.center)}</div>
<nav class="s-nav" aria-label="${esc(COPY.navLabel)}">${nav}</nav></aside>
<div><header class="oa-bar"><a class="ap-menu" style="display:inline-grid" href="${self(ctx)}" aria-label="${esc(COPY.menu)}">${MENU}</a>
<div class="grow"><strong>${esc(COPY.center)}</strong><span class="small muted" style="display:block">${esc(who)}</span></div></header>
<main class="oa-main" id="main">${body}</main></div></div>
</body>
</html>
`;
}

const tag = (after: boolean) => `<span class="wa-tag${after ? " after" : ""}">${esc(after ? COPY.after : COPY.before)}</span>`;

// ---------------------------------------------------------------- items 1 and 2: calendar and timetable

type Blk = { kind: "leave" | "busy" | "session"; when: string; text?: string };

/** One cell per day for each teacher. Teacher A has a whole day of leave (Wed) and a morning of leave (Thu). */
function calendar(opts: { rows: { name: string; cells: Blk[][] }[]; note?: string }): string {
  const cell = (blocks: Blk[]) =>
    blocks
      .map((b) => `<div class="lf-blk lf-${b.kind}"><span class="lf-when">${esc(b.when)}</span>${b.text ? `<span>${esc(b.text)}</span>` : ""}</div>`)
      .join("");
  // Phone (below 640 px): one list per day, like the real screen below md.
  const list = COPY.days
    .map((d, i) => {
      const entries = opts.rows.flatMap((r) => r.cells[i].map((b) => ({ r, b })));
      const inner = entries.length
        ? `<ul>${entries.map(({ r, b }) => `<li><span class="small muted">${esc(r.name)}</span><div class="lf-blk lf-${b.kind}"><span class="lf-when">${esc(b.when)}</span>${b.text ? `<span>${esc(b.text)}</span>` : ""}</div></li>`).join("")}</ul>`
        : `<p class="small muted">${esc(COPY.noItemsDay)}</p>`;
      return `<li><h3>${esc(d)}</h3>${inner}</li>`;
    })
    .join("");
  const body = opts.rows
    .map((r) => `<tr><th scope="row">${esc(r.name)}</th>${r.cells.map((c) => `<td>${cell(c)}</td>`).join("")}</tr>`)
    .join("");
  return `<section class="card" aria-label="${esc(COPY.calTitle)}"><div class="card-h"><h2>${esc(COPY.calTitle)}</h2><p class="small muted">${esc(COPY.calSub)}</p></div>
<ol class="lf-list">${list}</ol>
<div class="lf-scroll"><table class="lf-cal"><thead><tr><th scope="col">${esc(COPY.teacherCol)}</th>${COPY.days.map((d) => `<th scope="col">${esc(d)}</th>`).join("")}</tr></thead><tbody>${body}</tbody></table></div>
${opts.note ? `<p class="small muted lf-note">${esc(opts.note)}</p>` : ""}</section>`;
}

const SESSION: Blk = { kind: "session", when: "18:00–19:30", text: "GT-C (Mẫu)" };
const SESSION2: Blk = { kind: "session", when: "17:30–19:00", text: "GT-A (Mẫu)" };

function calendarRows(o: { allDayText: string; partWhen: string; label: string; showLeave: boolean }) {
  const all: Blk | null = o.showLeave ? { kind: o.label === COPY.busy ? "busy" : "leave", when: o.allDayText, text: o.label } : null;
  const part: Blk | null = o.showLeave ? { kind: o.label === COPY.busy ? "busy" : "leave", when: o.partWhen, text: o.label } : null;
  return [
    { name: "Giáo viên A (Mẫu)", cells: [[SESSION], [], all ? [all] : [], part ? [part] : [], [SESSION]] },
    { name: "Giáo viên B (Mẫu)", cells: [[], [SESSION2], [SESSION2], [], [SESSION2]] },
  ];
}

function timetable(o: { allDayText: string }): string {
  return `<section class="card" aria-label="${esc(COPY.ttTitle)}"><div class="card-h"><h2>${esc(COPY.ttTitle)}</h2><p class="small muted">${esc(COPY.ttSub)}</p></div>
<ul class="sn-sessions"><li class="sn-session lf-tt"><span class="who">${esc(o.allDayText)}</span><span class="chip chip-none">${esc(COPY.leave)}</span></li>
<li class="sn-session lf-tt"><span class="who">17:30–19:00</span><span>${esc(COPY.ttSession)}</span></li></ul></section>`;
}

function allDay(ctx: Ctx, after: boolean): string {
  const t = after ? COPY.allDay : COPY.allDayRange;
  return shell(
    ctx,
    COPY.calTitle,
    "Lịch học",
    COPY.roleOwner,
    `${tag(after)}${calendar({ rows: calendarRows({ allDayText: t, partWhen: "08:00–12:00", label: COPY.leave, showLeave: true }) })}${timetable({ allDayText: t })}`,
  );
}

function sales(ctx: Ctx, after: boolean, accountant: boolean): string {
  return shell(
    ctx,
    COPY.calTitle,
    "Lịch học",
    accountant ? COPY.roleAccountant : COPY.roleSales,
    `${tag(after)}${calendar({
      rows: calendarRows({ allDayText: COPY.allDay, partWhen: "08:00–12:00", label: COPY.busy, showLeave: after }),
      note: after ? COPY.salesNote : COPY.noLeaveNote,
    })}`,
  );
}

// ---------------------------------------------------------------- item 3: shared make-up lessons

const SHARED = [
  { when: "24/12/2026 · 18:00–19:30", left: 2, taken: 3, capacity: 5, course: "Giao tiếp B1 (Mẫu)", level: "B1", same: true },
  { when: "26/12/2026 · 09:00–10:30", left: 1, taken: 4, capacity: 5, course: "Giao tiếp A2 (Mẫu)", level: "A2", same: false },
];

function makeup(ctx: Ctx, after: boolean): string {
  const items = SHARED.map((s, i) => {
    const extra = after
      ? `<span class="lf-meta"><span>${esc(fmt(COPY.sharedCourse, { course: s.course }))}</span><span>${esc(fmt(COPY.sharedLevel, { level: s.level }))}</span><span class="chip ${s.same ? "chip-granted" : "chip-warn"}">${esc(s.same ? COPY.sharedSameCourse : COPY.sharedOtherCourse)}</span></span>`
      : "";
    return `<label class="opt sn-opt lf-shared"><input type="radio" name="shared"${i === 0 ? " checked" : ""}><span><strong>${esc(s.when)}</strong>
<span class="small muted lf-seats">${esc(fmt(COPY.sharedSeats, { left: s.left, taken: s.taken, capacity: s.capacity }))}</span>${extra}</span></label>`;
  }).join("");
  const body = `${tag(after)}
<div class="stack-sm"><h1>${esc(COPY.mkTitle)}</h1><p class="small muted">${esc(COPY.mkSub)}</p></div>
<section class="card"><div class="card-b stack-sm"><fieldset class="opts"><legend class="label">${esc(COPY.sharedLegend)}</legend>
<p class="small muted">${esc(COPY.sharedHint)}</p>${items}
<label class="opt sn-opt lf-shared"><input type="radio" name="shared"><span><strong>${esc(COPY.sharedNew)}</strong></span></label></fieldset></div></section>`;
  return shell(ctx, COPY.mkTitle, "Học viên", COPY.roleOwner, body);
}

// ---------------------------------------------------------------- item 4: class edit form

function classForm(ctx: Ctx, after: boolean): string {
  const v = { room: 12, max: 16, count: 14, name: "Phòng 101" };
  const warns = after
    ? `<p class="notice notice-warn" role="status" data-testid="class-capacity-merged">${esc(fmt(COPY.warnMerged, v))}</p>`
    : `<p class="notice notice-warn" role="status">${esc(fmt(COPY.warnRoomMax, v))}</p>
<p class="notice notice-warn" role="status">${esc(fmt(COPY.warnRoomCount, v))}</p>`;
  const body = `${tag(after)}
<div class="stack-sm"><h1>${esc(COPY.formTitle)}</h1><p class="small muted">${esc(COPY.formSub)}</p></div>
<section class="card"><div class="card-b sn-form">
<div class="field"><span class="label">${esc(COPY.fRoom)}</span><span class="input sn-val">${esc(COPY.fRoomValue)}</span></div>
<div class="sn-slots"><div class="field"><span class="label">${esc(COPY.fMax)}</span><span class="input sn-val">${v.max}</span></div>
<div class="field"><span class="label">${esc(COPY.fMin)}</span><span class="input sn-val">6</span></div></div>
${warns}
</div></section>
<div class="sn-actions"><a class="btn" href="${self(ctx)}">${esc(COPY.back)}</a><a class="btn btn-primary" href="${self(ctx)}">${esc(COPY.save)}</a></div>`;
  return shell(ctx, COPY.formTitle, "Lớp học", COPY.roleOwner, body);
}

// ---------------------------------------------------------------- page list

export const PAGES: PageDef[] = [
  { id: "allday-before", label: "1. Nghỉ cả ngày: trước (hiện cả khoảng giờ trong ngày)", html: (c) => allDay(c, false) },
  { id: "allday-after", label: "1. Nghỉ cả ngày: sau (“Cả ngày”)", html: (c) => allDay(c, true) },
  { id: "busy-before", label: "2. Nhân viên tư vấn xem lịch giáo viên nghỉ: trước (không thấy gì)", html: (c) => sales(c, false, false) },
  { id: "busy-after", label: "2. Nhân viên tư vấn: sau (khối “Bận”, chỉ có giờ)", html: (c) => sales(c, true, false) },
  { id: "busy-accountant-after", label: "2. Kế toán: sau (khối “Bận”, chỉ có giờ)", html: (c) => sales(c, true, true) },
  { id: "makeup-before", label: "3. Buổi học bù riêng đã có: trước (không có khóa học, trình độ)", html: (c) => makeup(c, false) },
  { id: "makeup-after", label: "3. Buổi học bù riêng đã có: sau (khóa học và trình độ)", html: (c) => makeup(c, true) },
  { id: "class-form-before", label: "4. Sửa lớp, vượt sức chứa phòng: trước (hai cảnh báo)", html: (c) => classForm(c, false) },
  { id: "class-form-after", label: "4. Sửa lớp, vượt sức chứa phòng: sau (một cảnh báo)", html: (c) => classForm(c, true) },
];

/** Pages as { relative file path: html }. `base` is the demo's base path ("" or "/repo"). */
export function leftoverScreensDemoPages(base: string): Record<string, string> {
  const out: Record<string, string> = {};
  const href = (p: PageDef) => `${base}/${LEFTOVER_SCREENS_DEMO_DIR}/${p.id}`;
  for (const p of PAGES) out[`${LEFTOVER_SCREENS_DEMO_DIR}/${p.id}.html`] = p.html({ base, href, current: p.id });
  return out;
}

/** Writes the pages and their stylesheets into the demo site folder. */
export function writeLeftoverScreensDemo(outDir: string, base: string) {
  for (const [rel, html] of Object.entries(leftoverScreensDemoPages(base))) {
    const file = path.join(outDir, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, html);
  }
  const demo = path.join(import.meta.dirname, "demo");
  cpSync(path.join(demo, "consent.css"), path.join(outDir, "consent-demo.css"));
  cpSync(path.join(demo, "alerts-shell.css"), path.join(outDir, "alerts-shell-demo.css"));
  cpSync(path.join(demo, "owner-alerts.css"), path.join(outDir, "owner-alerts-demo.css"));
  cpSync(path.join(demo, "schedule-notice.css"), path.join(outDir, "schedule-notice-demo.css"));
  cpSync(path.join(demo, "leftover-screens.css"), path.join(outDir, "leftover-screens-demo.css"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const out = path.resolve(arg("out") ?? "leftover-screens-demo-preview");
  writeLeftoverScreensDemo(out, (arg("base") ?? "").replace(/\/+$/, ""));
  console.log(`Wrote ${PAGES.length} pages to ${out}`);
}
