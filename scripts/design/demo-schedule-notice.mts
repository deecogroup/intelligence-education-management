// Design-only pages for two proposed changes, shown in the clickable demo (ADR 0015) BEFORE the real app is touched (#399):
//   item 1  Moving or cancelling a session that has a one-day guest (a student on a make-up credit, a lead on a trial lesson).
//           Proposed: the confirm dialog lists them by name ("Học bù" / "Học thử"), says the bookings are undone (the make-up
//           credit becomes "Chưa dùng" again, the trial place is released) and that staff should contact the family to pick a
//           new day. No automatic message. A result summary repeats the list with the follow-up action.
//   item 7  Class edit form. When the teacher, the room, the weekly pattern or the start date (before the first lesson)
//           changes, a tick box "Thông báo cho phụ huynh/học viên" appears. Ticked by default for room, weekly pattern and
//           start date; unticked for a teacher change (hint: call the families first). The change history records
//           "Đã thông báo" / "Chưa thông báo".
// Static pages written under /design/399/ by build-demo.mts: no app code, no database, only generated, obviously fake data.
// All Vietnamese text is in COPY below (terms from docs/content/glossary.md) and moves to messages/vi.json
// (`sessionEditor.*`, `classForm.notify*`, `classHistory.*`) when the owner approves and the screens are built.
// Responsive: look at every page at 375 px and at 1280 px. Styles: consent.css + alerts-shell.css + owner-alerts.css +
// schedule-notice.css.
//
//   tsx scripts/design/demo-schedule-notice.mts --out=<dir> [--base=/repo-name]   (writes the pages, for a quick look)
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const SCHEDULE_NOTICE_DEMO_DIR = "design/399";

// ---------------------------------------------------------------- copy (Vietnamese; glossary terms)

const COPY = {
  strip: "Bản thiết kế đề xuất (#399), chưa có trong ứng dụng. Dữ liệu mẫu, không lưu.",
  stripMenu: "Xem các màn hình khác",
  stripBack: "Về trang chọn vai trò",
  center: "Trung tâm Mẫu A",
  owner: "Quản lý chi nhánh 1 (Mẫu)",
  menu: "Mở menu",
  navLabel: "Điều hướng chính",
  nav: ["Học viên", "Lớp học", "Học phí", "Báo cáo"],
  before: "Hiện tại (trước khi thay đổi)",
  after: "Đề xuất (sau khi thay đổi)",
  // ---- item 1: move / cancel a session
  sessionsTitle: "Buổi học của lớp {code}",
  sessionsSub: "{course} · {branch}",
  sessionRow: "Buổi {n} · {when}",
  sessionStatus: { scheduled: "Đã lên lịch", moved: "Đã dời", cancelled: "Đã hủy" },
  move: "Dời buổi học",
  cancel: "Hủy buổi học",
  moveTitle: "Dời buổi {n}",
  moveDescription: "Chọn ngày, giờ, phòng học hoặc giáo viên mới cho riêng buổi học này. Lịch học hằng tuần của lớp không đổi.",
  cancelTitle: "Hủy buổi {n}",
  cancelDescription: "Buổi học chuyển sang trạng thái “Đã hủy” và không dùng lại được. Vui lòng chọn lý do.",
  date: "Ngày học",
  time: "Giờ học",
  reason: "Lý do",
  reasonValue: "Giáo viên bận",
  guestsTitle: "Buổi này có {count} học viên đặt chỗ một ngày",
  guestMakeup: "Học bù",
  guestTrial: "Học thử",
  guestMakeupNote: "Dùng lượt học bù",
  guestTrialNote: "Học viên tiềm năng, đặt lịch học thử",
  guestsBody: "Khi {action}, các lịch đặt này bị hủy: lượt học bù trở về “Chưa dùng”, chỗ học thử được trả lại.",
  guestsActionMove: "dời buổi học",
  guestsActionCancel: "hủy buổi học",
  guestsContact: "Hệ thống không tự gửi tin nhắn cho các học viên này. Vui lòng liên hệ phụ huynh để chọn ngày học mới.",
  submitMove: "Dời buổi học và hủy {count} lịch đặt",
  submitCancel: "Hủy buổi học và hủy {count} lịch đặt",
  keepMove: "Không dời",
  keepCancel: "Giữ buổi học",
  resultMovedTitle: "Đã dời buổi {n} sang {when}.",
  resultCancelledTitle: "Đã hủy buổi {n}.",
  resultBody: "Đã hủy lịch đặt của {count} học viên. Hệ thống không tự gửi tin nhắn cho các học viên này: vui lòng liên hệ phụ huynh để chọn ngày học mới.",
  resultMakeup: "Lượt học bù đã trở về “Chưa dùng”",
  resultTrial: "Đã trả lại chỗ học thử",
  resultMakeupAction: "Xếp lịch học bù",
  resultTrialAction: "Đặt lịch học thử",
  resultActionLabel: "{action} cho {name}",
  resultListTitle: "Cần liên hệ",
  // ---- item 7: class edit form
  formTitle: "Sửa lớp {code}",
  formSub: "{course} · {branch}",
  fName: "Tên lớp",
  fTeacher: "Giáo viên",
  fRoom: "Phòng học",
  fStart: "Ngày khai giảng",
  fPattern: "Lịch học hằng tuần",
  fSlot: "Khung giờ {n}",
  changed: "Đã đổi",
  was: "Trước đây: {value}",
  save: "Lưu thay đổi",
  back: "Quay lại",
  notifyTitle: "Thông báo cho phụ huynh/học viên",
  notifyLabel: "Thông báo cho phụ huynh/học viên",
  notifyRoom: "Gửi tin nhắn báo phòng học mới cho {count} học viên đã ghi danh và phụ huynh của học viên. Chỉ gửi cho người đã đồng ý nhận tin.",
  notifyTeacher: "Gửi tin nhắn báo giáo viên mới cho {count} học viên đã ghi danh và phụ huynh của học viên. Chỉ gửi cho người đã đồng ý nhận tin.",
  notifyPattern: "Gửi tin nhắn báo lịch học hằng tuần mới cho {count} học viên đã ghi danh và phụ huynh của học viên. Chỉ gửi cho người đã đồng ý nhận tin.",
  notifyStart: "Gửi tin nhắn báo ngày khai giảng mới cho {count} học viên đã ghi danh và phụ huynh của học viên. Chỉ gửi cho người đã đồng ý nhận tin.",
  teacherHint: "Nên gọi điện giải thích với phụ huynh trước, rồi mới đánh dấu ô này để gửi tin nhắn.",
  lockNote: "Chỉ đổi được ngày khai giảng và lịch học hằng tuần khi lớp chưa có buổi học đã dạy hoặc đã điểm danh.",
  addMakeup: "Thêm một buổi học vào cuối lịch để bù buổi này",
  noBox: "Chỉ đổi tên lớp nên không có thông báo cho phụ huynh/học viên.",
  // ---- history
  historyTitle: "Thay đổi của lớp",
  historyCaption: "Các lần sửa giáo viên, phòng học, lịch học hằng tuần và ngày khai giảng",
  notified: "Đã thông báo",
  notNotified: "Chưa thông báo",
  notifiedCount: "Tin nhắn gửi cho {count} học viên và phụ huynh đã đồng ý nhận tin",
  by: "Bởi {name}",
  kindRoom: "Đổi phòng học",
  kindTeacher: "Đổi giáo viên",
  kindPattern: "Đổi lịch học hằng tuần",
  kindStart: "Đổi ngày khai giảng",
};

// ---------------------------------------------------------------- fake data

const CLASS = { code: "GT-C (Mẫu)", course: "Giao tiếp B1 (Mẫu)", branch: "Chi nhánh 1" };
const FORM_CLASS = { code: "GT-D (Mẫu)", course: "Giao tiếp B1 (Mẫu)", branch: "Chi nhánh 1" }; // nothing taught yet
const GUESTS = [
  { name: "Học viên E (Mẫu)", kind: "makeup" as const },
  { name: "Học viên H (Mẫu)", kind: "trial" as const },
];
const ENROLLED = 12;
const CONSENTED = 10; // only families that agreed to messages are told
const TEACHERS = { old: "Giáo viên A (Mẫu)", now: "Giáo viên B (Mẫu)" };
const ROOMS = { old: "Phòng 101", now: "Phòng 203" };
const PATTERN = { old: ["Thứ 2, 18:00–19:30", "Thứ 4, 18:00–19:30"], now: ["Thứ 3, 18:00–19:30", "Thứ 5, 18:00–19:30"] };
const START = { old: "05/01/2027", now: "12/01/2027" };
const HISTORY = [
  { kind: "kindRoom", from: ROOMS.old, to: ROOMS.now, notified: true, when: "22/12/2026 09:15", who: "Nhân viên A (Mẫu)" },
  { kind: "kindTeacher", from: TEACHERS.old, to: TEACHERS.now, notified: false, when: "18/12/2026 14:40", who: "Nhân viên B (Mẫu)" },
  { kind: "kindPattern", from: PATTERN.old.join(", "), to: PATTERN.now.join(", "), notified: true, when: "10/12/2026 10:05", who: "Nhân viên A (Mẫu)" },
  { kind: "kindStart", from: START.old, to: START.now, notified: true, when: "02/12/2026 16:20", who: "Nhân viên A (Mẫu)" },
] as const;

// ---------------------------------------------------------------- helpers

const fmt = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k]));
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const svg = (d: string) => `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const MENU = svg('<path d="M4 6h16M4 12h16M4 18h16"/>');
const CHECK = svg('<path d="M20 6 9 17l-5-5"/>');

type PageDef = { id: string; label: string; html: (ctx: Ctx) => string };
type Ctx = { base: string; href: (p: PageDef) => string; current: string };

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
</head>
<body class="cd">`;

const self = (ctx: Ctx) => ctx.href(PAGES.find((p) => p.id === ctx.current)!);
const go = (ctx: Ctx, id: string) => ctx.href(PAGES.find((p) => p.id === id)!);

function strip(ctx: Ctx): string {
  const li = (p: PageDef) => `<li${p.id === ctx.current ? ' aria-current="page"' : ""}><a href="${ctx.href(p)}">${esc(p.label)}</a></li>`;
  return `<div class="cd-strip"><details><summary>${esc(COPY.strip)} ${esc(COPY.stripMenu)}</summary><ul>
${PAGES.map(li).join("")}<li class="grp"><a href="${ctx.base}/">${esc(COPY.stripBack)}</a></li></ul></details></div>`;
}

function shell(ctx: Ctx, title: string, current: string, body: string): string {
  const nav = COPY.nav.map((n) => `<a href="${self(ctx)}"${n === current ? ' aria-current="page"' : ""}>${esc(n)}</a>`).join("");
  return `${head(ctx, title)}${strip(ctx)}
<div class="oa-wrap"><aside class="s-side"><div class="s-brand"><span class="p-logo" aria-hidden="true">A</span>${esc(COPY.center)}</div>
<nav class="s-nav" aria-label="${esc(COPY.navLabel)}">${nav}</nav></aside>
<div><header class="oa-bar"><a class="ap-menu" style="display:inline-grid" href="${self(ctx)}" aria-label="${esc(COPY.menu)}">${MENU}</a>
<div class="grow"><strong>${esc(COPY.center)}</strong><span class="small muted" style="display:block">${esc(COPY.owner)}</span></div></header>
<main class="oa-main" id="main">${body}</main></div></div>
</body>
</html>
`;
}

const tag = (after: boolean) => `<span class="wa-tag${after ? " after" : ""}">${esc(after ? COPY.after : COPY.before)}</span>`;

// ---------------------------------------------------------------- item 1: move / cancel dialogs and result

type Kind = "move" | "cancel";

function sessionsBehind(ctx: Ctx, six: "scheduled" | "moved" | "cancelled" = "scheduled"): string {
  const data: { n: number; when: string; s: "scheduled" | "moved" | "cancelled" }[] = [
    { n: 5, when: "09/12/2026, 18:00", s: "scheduled" as const },
    { n: 6, when: six === "moved" ? "20/12/2026, 18:00" : "14/12/2026, 18:00", s: six },
    { n: 7, when: "16/12/2026, 18:00", s: "scheduled" as const },
  ];
  const rows = data
    .map(
      (r) => `<li class="sn-session"><span class="who">${esc(fmt(COPY.sessionRow, { n: r.n, when: r.when }))}</span><span class="chip chip-none">${esc(COPY.sessionStatus[r.s])}</span>
${r.s === "scheduled" ? `<span class="acts"><a class="btn btn-sm" href="${self(ctx)}">${esc(COPY.move)}</a><a class="btn btn-sm" href="${self(ctx)}">${esc(COPY.cancel)}</a></span>` : ""}</li>`,
    )
    .join("");
  return `<div class="stack-sm"><h1>${esc(fmt(COPY.sessionsTitle, { code: CLASS.code }))}</h1><p class="small muted">${esc(fmt(COPY.sessionsSub, CLASS))}</p></div>
<section class="card" aria-label="${esc(fmt(COPY.sessionsTitle, { code: CLASS.code }))}"><ul class="sn-sessions">${rows}</ul></section>`;
}

function guestsBlock(kind: Kind): string {
  const items = GUESTS.map(
    (g) => `<li class="sn-guest"><span class="who">${esc(g.name)}</span><span class="chip ${g.kind === "makeup" ? "chip-granted" : "chip-warn"}">${esc(g.kind === "makeup" ? COPY.guestMakeup : COPY.guestTrial)}</span>
<span class="small muted">${esc(g.kind === "makeup" ? COPY.guestMakeupNote : COPY.guestTrialNote)}</span></li>`,
  ).join("");
  return `<div class="notice notice-warn sn-guests" role="alert"><strong>${esc(fmt(COPY.guestsTitle, { count: GUESTS.length }))}</strong>
<ul class="sn-guest-list">${items}</ul>
<p>${esc(fmt(COPY.guestsBody, { action: kind === "move" ? COPY.guestsActionMove : COPY.guestsActionCancel }))}</p>
<p>${esc(COPY.guestsContact)}</p></div>`;
}

function dialog(ctx: Ctx, o: { after: boolean; kind: Kind }): string {
  const move = o.kind === "move";
  const fields = move
    ? `<div class="sn-fields"><div class="field"><span class="label">${esc(COPY.date)}</span><span class="input sn-val">20/12/2026</span></div><div class="field"><span class="label">${esc(COPY.time)}</span><span class="input sn-val">18:00 – 19:30</span></div></div>`
    : "";
  const reason = `<div class="field"><span class="label">${esc(COPY.reason)}</span><span class="input sn-val">${esc(COPY.reasonValue)}</span></div>`;
  const submit = o.after ? fmt(move ? COPY.submitMove : COPY.submitCancel, { count: GUESTS.length }) : move ? COPY.move : COPY.cancel;
  const keep = move ? COPY.keepMove : COPY.keepCancel;
  const n = 6;
  const title = fmt(move ? COPY.moveTitle : COPY.cancelTitle, { n });
  const result = go(ctx, move ? "move-result" : "cancel-result");
  const primary = move ? "btn-primary" : "btn-danger";
  return `${sessionsBehind(ctx)}
<div class="wa-scrim"><div class="wa-dialog sn-dialog" role="dialog" aria-modal="true" aria-labelledby="sn-t"><h2 id="sn-t">${esc(title)}</h2>
<p class="small muted">${esc(move ? COPY.moveDescription : COPY.cancelDescription)}</p>
${fields}${reason}${move ? "" : `<label class="opt sn-opt"><input type="checkbox" checked><span>${esc(COPY.addMakeup)}</span></label>`}${o.after ? guestsBlock(o.kind) : ""}
<div class="acts"><a class="btn" href="${self(ctx)}">${esc(keep)}</a><a class="btn ${primary}" href="${result}">${esc(submit)}</a></div></div></div>`;
}

function result(ctx: Ctx, kind: Kind): string {
  const move = kind === "move";
  const items = GUESTS.map((g) => {
    const action = g.kind === "makeup" ? COPY.resultMakeupAction : COPY.resultTrialAction;
    return `<li class="sn-guest"><span class="who">${esc(g.name)}</span><span class="chip ${g.kind === "makeup" ? "chip-granted" : "chip-warn"}">${esc(g.kind === "makeup" ? COPY.guestMakeup : COPY.guestTrial)}</span>
<span class="small muted">${esc(g.kind === "makeup" ? COPY.resultMakeup : COPY.resultTrial)}</span>
<a class="btn btn-sm" href="${self(ctx)}" aria-label="${esc(fmt(COPY.resultActionLabel, { action, name: g.name }))}">${esc(action)}</a></li>`;
  }).join("");
  const title = move ? fmt(COPY.resultMovedTitle, { n: 6, when: "20/12/2026, 18:00" }) : fmt(COPY.resultCancelledTitle, { n: 6 });
  return `${tag(true)}
<div class="notice notice-success sn-result" role="status"><strong>${CHECK}<span>${esc(title)}</span></strong>
<p>${esc(fmt(COPY.resultBody, { count: GUESTS.length }))}</p></div>
<section class="card" aria-label="${esc(COPY.resultListTitle)}"><div class="card-h"><h2>${esc(COPY.resultListTitle)}</h2></div><ul class="sn-sessions sn-people">${items}</ul></section>
${sessionsBehind(ctx, move ? "moved" : "cancelled")}`;
}

// ---------------------------------------------------------------- item 7: class edit form

type Change = "none" | "room" | "teacher" | "pattern" | "start" | "name";

function form(ctx: Ctx, o: { after: boolean; change: Change }): string {
  const c = o.change;
  const mark = (on: boolean, was: string) => (on ? `<p class="sn-was"><span class="chip chip-none">${esc(COPY.changed)}</span> ${esc(fmt(COPY.was, { value: was }))}</p>` : "");
  const teacher = c === "teacher" ? TEACHERS.now : TEACHERS.old;
  const room = c === "room" ? ROOMS.now : ROOMS.old;
  const start = c === "start" ? START.now : START.old;
  const pattern = c === "pattern" ? PATTERN.now : PATTERN.old;
  const slots = pattern.map((s, i) => `<div class="field"><span class="label">${esc(fmt(COPY.fSlot, { n: i + 1 }))}</span><span class="input sn-val">${esc(s)}</span></div>`).join("");
  const ticked = c === "room" || c === "pattern" || c === "start";
  const text = { room: COPY.notifyRoom, teacher: COPY.notifyTeacher, pattern: COPY.notifyPattern, start: COPY.notifyStart }[c as "room"] ?? "";
  const box =
    o.after && c !== "none" && c !== "name"
      ? `<section class="card sn-notify" aria-labelledby="sn-n"><div class="card-b stack-sm"><h2 id="sn-n">${esc(COPY.notifyTitle)}</h2>
<label class="opt sn-opt"><input type="checkbox"${ticked ? " checked" : ""}><span>${esc(COPY.notifyLabel)}</span></label>
<p class="small">${esc(fmt(text, { count: ENROLLED }))}</p>
${c === "teacher" ? `<p class="notice notice-info" role="note">${esc(COPY.teacherHint)}</p>` : ""}</div></section>`
      : o.after && c === "name"
        ? `<p class="small muted">${esc(COPY.noBox)}</p>`
        : "";
  const body = `${tag(o.after)}
<div class="stack-sm"><h1>${esc(fmt(COPY.formTitle, { code: FORM_CLASS.code }))}</h1><p class="small muted">${esc(fmt(COPY.formSub, FORM_CLASS))}</p></div>
<section class="card"><div class="card-b sn-form">
<div class="field"><span class="label">${esc(COPY.fName)}</span><span class="input sn-val">${esc(c === "name" ? "Giao tiếp B1 tối (Mẫu)" : "Giao tiếp B1 (Mẫu)")}</span></div>
<div class="field"><span class="label">${esc(COPY.fTeacher)}</span><span class="input sn-val">${esc(teacher)}</span>${mark(c === "teacher", TEACHERS.old)}</div>
<div class="field"><span class="label">${esc(COPY.fRoom)}</span><span class="input sn-val">${esc(room)}</span>${mark(c === "room", ROOMS.old)}</div>
<div class="field"><span class="label">${esc(COPY.fStart)}</span><span class="input sn-val">${esc(start)}</span>${c === "start" ? `${mark(true, START.old)}<p class="hint">${esc(COPY.lockNote)}</p>` : ""}</div>
<fieldset class="opts"><legend class="label">${esc(COPY.fPattern)}</legend><div class="sn-slots">${slots}</div>${mark(c === "pattern", PATTERN.old.join(", "))}${c === "pattern" ? `<p class="hint">${esc(COPY.lockNote)}</p>` : ""}</fieldset></div></section>
${box}
<div class="sn-actions"><a class="btn" href="${self(ctx)}">${esc(COPY.back)}</a><a class="btn btn-primary" href="${self(ctx)}">${esc(COPY.save)}</a></div>`;
  return shell(ctx, fmt(COPY.formTitle, { code: FORM_CLASS.code }), "Lớp học", body);
}

// ---------------------------------------------------------------- history

function history(ctx: Ctx): string {
  const items = HISTORY.map((h) => {
    const chip = h.notified
      ? `<span class="chip chip-granted">${CHECK}${esc(COPY.notified)}</span>`
      : `<span class="chip chip-none">${esc(COPY.notNotified)}</span>`;
    const extra = h.notified ? ` · ${esc(fmt(COPY.notifiedCount, { count: CONSENTED }))}` : "";
    return `<li class="sn-hist"><div class="top"><strong>${esc(COPY[h.kind])}</strong>${chip}</div>
<p>${esc(h.from)} → ${esc(h.to)}</p>
<p class="small muted">${esc(h.when)} · ${esc(fmt(COPY.by, { name: h.who }))}${extra}</p></li>`;
  }).join("");
  const body = `${tag(true)}
<div class="stack-sm"><h1>${esc(fmt(COPY.formTitle, { code: FORM_CLASS.code }))}</h1><p class="small muted">${esc(fmt(COPY.formSub, FORM_CLASS))}</p></div>
<section class="card" aria-label="${esc(COPY.historyTitle)}"><div class="card-h"><h2>${esc(COPY.historyTitle)}</h2><p class="small muted">${esc(COPY.historyCaption)}</p></div><ul class="sn-sessions">${items}</ul></section>`;
  return shell(ctx, COPY.historyTitle, "Lớp học", body);
}

// ---------------------------------------------------------------- page list

export const PAGES: PageDef[] = [
  { id: "move-before", label: "Dời buổi học có học viên đặt chỗ một ngày: trước (hộp thoại không nhắc gì)", html: (c) => shell(c, "Dời buổi học", "Lớp học", `${tag(false)}${dialog(c, { after: false, kind: "move" })}`) },
  { id: "move-after", label: "Dời buổi học: sau (nêu tên học viên Học bù, Học thử)", html: (c) => shell(c, "Dời buổi học", "Lớp học", `${tag(true)}${dialog(c, { after: true, kind: "move" })}`) },
  { id: "move-result", label: "Dời buổi học: kết quả và việc cần liên hệ", html: (c) => shell(c, "Đã dời buổi học", "Lớp học", result(c, "move")) },
  { id: "cancel-before", label: "Hủy buổi học: trước", html: (c) => shell(c, "Hủy buổi học", "Lớp học", `${tag(false)}${dialog(c, { after: false, kind: "cancel" })}`) },
  { id: "cancel-after", label: "Hủy buổi học: sau", html: (c) => shell(c, "Hủy buổi học", "Lớp học", `${tag(true)}${dialog(c, { after: true, kind: "cancel" })}`) },
  { id: "cancel-result", label: "Hủy buổi học: kết quả và việc cần liên hệ", html: (c) => shell(c, "Đã hủy buổi học", "Lớp học", result(c, "cancel")) },
  { id: "form-before", label: "Sửa lớp, đổi phòng học: trước (không có ô thông báo)", html: (c) => form(c, { after: false, change: "room" }) },
  { id: "form-room", label: "Sửa lớp, đổi phòng học: sau (ô thông báo đã tick)", html: (c) => form(c, { after: true, change: "room" }) },
  { id: "form-teacher", label: "Sửa lớp, đổi giáo viên: sau (ô thông báo chưa tick, nên gọi điện trước)", html: (c) => form(c, { after: true, change: "teacher" }) },
  { id: "form-pattern", label: "Sửa lớp, đổi lịch học hằng tuần: sau (đã tick)", html: (c) => form(c, { after: true, change: "pattern" }) },
  { id: "form-start", label: "Sửa lớp, đổi ngày khai giảng: sau (đã tick)", html: (c) => form(c, { after: true, change: "start" }) },
  { id: "form-name", label: "Sửa lớp, chỉ đổi tên lớp: sau (không có ô thông báo)", html: (c) => form(c, { after: true, change: "name" }) },
  { id: "history", label: "Thay đổi của lớp: ghi “Đã thông báo” / “Chưa thông báo”", html: (c) => history(c) },
];

/** Pages as { relative file path: html }. `base` is the demo's base path ("" or "/repo"). */
export function scheduleNoticeDemoPages(base: string): Record<string, string> {
  const out: Record<string, string> = {};
  const href = (p: PageDef) => `${base}/${SCHEDULE_NOTICE_DEMO_DIR}/${p.id}`;
  for (const p of PAGES) out[`${SCHEDULE_NOTICE_DEMO_DIR}/${p.id}.html`] = p.html({ base, href, current: p.id });
  return out;
}

/** Writes the pages and their stylesheets into the demo site folder. */
export function writeScheduleNoticeDemo(outDir: string, base: string) {
  for (const [rel, html] of Object.entries(scheduleNoticeDemoPages(base))) {
    const file = path.join(outDir, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, html);
  }
  const demo = path.join(import.meta.dirname, "demo");
  cpSync(path.join(demo, "consent.css"), path.join(outDir, "consent-demo.css"));
  cpSync(path.join(demo, "alerts-shell.css"), path.join(outDir, "alerts-shell-demo.css"));
  cpSync(path.join(demo, "owner-alerts.css"), path.join(outDir, "owner-alerts-demo.css"));
  cpSync(path.join(demo, "schedule-notice.css"), path.join(outDir, "schedule-notice-demo.css"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const out = path.resolve(arg("out") ?? "schedule-notice-demo-preview");
  writeScheduleNoticeDemo(out, (arg("base") ?? "").replace(/\/+$/, ""));
  console.log(`Wrote ${PAGES.length} pages to ${out}`);
}
