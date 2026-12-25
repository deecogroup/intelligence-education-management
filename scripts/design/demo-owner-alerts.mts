// Design-only pages for #161 "Cảnh báo" (owner alerts) in the clickable demo (ADR 0015): Settings → Cảnh báo, the alert
// panel on the owner's overview (owner and branch manager views) and the alert item in the bell list.
//
// The real screens exist behind FEATURE_OWNER_ALERTS but are kept to what the tests need; the owner approves the design
// here first. These are plain static pages (no app code, no database), written into the demo site by build-demo.mts under
// /design/161/, with only generated, obviously fake sample data. All Vietnamese text is in the COPY table below and mirrors
// messages/vi.json (namespaces `ownerAlerts`, `centerRules.alerts.*`, `notifications`). Responsive: every page is meant to be
// looked at at 375 px and at 1280 px. Styles: demo/consent.css + demo/alerts-shell.css (shared tokens, shell, copied from the retired approvals demo) + demo/owner-alerts.css.
//
//   tsx scripts/design/demo-owner-alerts.mts --out=<dir> [--base=/repo-name]   (writes the pages, for a quick look)
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const OWNER_ALERTS_DEMO_DIR = "design/161";

// ---------------------------------------------------------------- copy (Vietnamese; glossary terms)

const COPY = {
  strip: "Bản thiết kế đề xuất (#161), chưa hoàn thiện trong ứng dụng. Dữ liệu mẫu, không lưu.",
  stripMenu: "Xem các màn hình khác",
  stripBack: "Về trang chọn vai trò",
  groupSettings: "Cài đặt (chủ trung tâm)",
  groupOverview: "Trang tổng quan",
  groupBell: "Thông báo",
  center: "Trung tâm Mẫu A",
  owner: "Chủ trung tâm (Mẫu)",
  manager: "Quản lý chi nhánh (Mẫu)",
  menu: "Mở menu",
  navBack: "Điều hướng chính",
  nav: ["Hiệu quả kinh doanh", "Cần duyệt", "Học viên", "Lớp học", "Học phí", "Cài đặt"],
  settingsNav: ["Quy định của trung tâm", "Cảnh báo", "Xuất dữ liệu"],
  settings: {
    title: "Cảnh báo",
    intro:
      "Mỗi sáng hệ thống kiểm tra từng chi nhánh và báo cho bạn khi có việc cần chú ý. Mỗi cảnh báo chỉ báo một lần khi bắt đầu, rồi nằm trên trang Hiệu quả kinh doanh cho đến khi hết. Tắt một cảnh báo thì nó biến mất khỏi trang ngay.",
    hint: "Ngưỡng dùng chung cho mọi chi nhánh. Thay đổi có hiệu lực ở lần kiểm tra sáng hôm sau; cảnh báo đã tắt ẩn ngay.",
    group: "Cảnh báo",
    on: "Bật",
    range: "Từ {min} đến {max} {unit}",
    default: "Mặc định: {value}",
    save: "Lưu thay đổi",
    reset: "Bỏ thay đổi",
    saved: "Đã lưu quy định.",
    errorOutOfRange: "Giá trị phải từ {min} đến {max}.",
    errorSummary: "Chưa lưu được. Vui lòng sửa ô báo lỗi.",
  },
  // The 16 settings: label and help as in messages/vi.json (centerRules.alerts.*).
  alerts: [
    {
      key: "behind_target",
      label: "Cảnh báo chậm chỉ tiêu doanh số",
      help: "Báo cho chủ trung tâm khi doanh số tháng này của một chi nhánh thấp hơn mức cần đạt tính theo ngày. Chi nhánh chưa có chỉ tiêu doanh số thì không bao giờ có cảnh báo này.",
      fields: [
        { label: "Bắt đầu kiểm tra từ ngày", help: "Ngày trong tháng bắt đầu so sánh doanh số với chỉ tiêu. Những ngày đầu tháng doanh số còn ít nên chưa kiểm tra.", value: "10", unit: "ngày", min: 1, max: 28, def: "10 ngày" },
        { label: "Mức cần đạt so với chỉ tiêu theo ngày", help: "Cảnh báo khi doanh số từ đầu tháng thấp hơn tỷ lệ phần trăm này của chỉ tiêu tính theo số ngày đã qua. Ví dụ 80: đến giữa tháng, doanh số dưới 40% chỉ tiêu tháng thì báo.", value: "80", unit: "%", min: 1, max: 100, def: "80 %" },
      ],
    },
    {
      key: "renewals_drop",
      label: "Cảnh báo tỷ lệ gia hạn giảm",
      help: "Báo khi tỷ lệ gia hạn của tháng trước giảm so với ba tháng trước đó. Gia hạn đang chờ kết quả không được tính.",
      fields: [
        { label: "Mức giảm tỷ lệ gia hạn", help: "Số điểm phần trăm tỷ lệ gia hạn tháng trước thấp hơn ba tháng trước đó thì báo. Ví dụ 10: từ 80% xuống 70% là báo.", value: "10", unit: "%", min: 1, max: 100, def: "10 %" },
        { label: "Số gia hạn đã có kết quả tối thiểu", help: "Mỗi giai đoạn cần có ít nhất chừng này gia hạn đã có kết quả (đã gia hạn hoặc không gia hạn) thì mới so sánh, để số ít không gây báo nhầm.", value: "5", unit: "", min: 1, max: 1000, def: "5" },
      ],
    },
    {
      key: "overdue_high",
      label: "Cảnh báo học phí quá hạn cao",
      help: "Báo khi tổng học phí quá hạn của một chi nhánh vượt mức bên dưới.",
      fields: [{ label: "Mức học phí quá hạn gây cảnh báo", help: "Cảnh báo khi tổng học phí quá hạn của chi nhánh lớn hơn số tiền này.", value: "20.000.000", unit: "₫", min: "1.000.000", max: "10.000.000.000", def: "20.000.000 ₫" }],
    },
    {
      key: "class_under_minimum",
      label: "Cảnh báo lớp chưa đủ sĩ số",
      help: "Báo khi có lớp đã mở, hoặc lớp chờ mở sắp khai giảng, mà số học viên ít hơn sĩ số tối thiểu. Lớp không đặt sĩ số tối thiểu thì không tính.",
      fields: [{ label: "Lớp chờ mở được báo trước ngày khai giảng", help: "Lớp chờ mở lớp được kiểm tra khi còn chừng này ngày nữa đến ngày khai giảng. Lớp đã mở lớp luôn được kiểm tra.", value: "14", unit: "ngày", min: 0, max: 90, def: "14 ngày" }],
    },
    {
      key: "leavers_spike",
      label: "Cảnh báo học viên ngừng học tăng",
      help: "Báo khi số học viên ngừng học của tháng trước ở một chi nhánh tăng cao so với trung bình ba tháng trước đó.",
      fields: [
        { label: "Mức tăng học viên ngừng học", help: "Cảnh báo khi số học viên ngừng học tháng trước cao hơn trung bình mỗi tháng của ba tháng trước đó từ tỷ lệ phần trăm này. Ví dụ 50: trung bình 6 học viên, tháng trước 9 học viên thì báo.", value: "50", unit: "%", min: 1, max: 1000, def: "50 %" },
        { label: "Số học viên ngừng học tối thiểu", help: "Chỉ báo khi tháng trước có ít nhất chừng này học viên ngừng học, để số ít không gây báo nhầm.", value: "5", unit: "", min: 1, max: 1000, def: "5" },
      ],
    },
    {
      key: "approvals_waiting",
      label: "Cảnh báo việc chờ duyệt lâu",
      help: "Báo cho chủ trung tâm khi có việc trong mục Cần duyệt đã chờ quá lâu. Cảnh báo này tính cho cả trung tâm, không theo chi nhánh.",
      fields: [{ label: "Thời gian chờ duyệt gây cảnh báo", help: "Cảnh báo khi có việc chờ duyệt từ chừng này giờ trở lên.", value: "48", unit: "giờ", min: 1, max: 720, def: "48 giờ" }],
    },
  ],
  accountant: {
    label: "Kế toán xem được cảnh báo",
    help: "Khi bật, kế toán thấy và nhận thông báo các cảnh báo của chi nhánh mình (không gồm cảnh báo việc chờ duyệt). Mặc định tắt: chỉ chủ trung tâm và quản lý chi nhánh.",
  },
  overview: {
    title: "Hiệu quả kinh doanh",
    subtitle: "Tiền thu và học phí theo tháng",
    tabs: ["Tiền", "Học viên và tăng trưởng"],
    month: "Tháng 12/2026",
    tiles: ["Doanh thu đã ghi nhận", "Tiền thu", "Học phí quá hạn", "Giảm giá"],
    branch: "Chi nhánh",
    allBranches: "Tất cả chi nhánh",
    apply: "Xem",
  },
  panel: {
    title: "Cảnh báo cần chú ý",
    count: "{n} cảnh báo",
    since: "Từ {date}",
    allCenter: "Toàn trung tâm",
  },
  bell: {
    title: "Thông báo",
    unread: "Chưa đọc",
    open: "Xem cảnh báo",
    since: "Từ {date}",
    cleared: "Cảnh báo này đã hết.",
    bell: "Thông báo, {n} chưa đọc",
  },
  kind: {
    behind_target: "Chậm chỉ tiêu doanh số: doanh số tháng này dưới {percent}% mức cần đạt theo ngày",
    renewals_drop: "Tỷ lệ gia hạn tháng trước giảm từ {points} điểm % so với ba tháng trước",
    overdue_high: "Học phí quá hạn trên {amount}",
    class_under_minimum: "Có lớp chưa đủ sĩ số tối thiểu (lớp đã mở, hoặc khai giảng trong {days} ngày tới)",
    leavers_spike: "Học viên ngừng học tháng trước tăng từ {percent}% so với trung bình ba tháng trước",
    approvals_waiting: "Có việc chờ duyệt từ {hours} giờ trở lên",
  },
  bellKind: {
    behind_target: "{branch} đang chậm so với chỉ tiêu doanh số tháng này.",
    renewals_drop: "Tỷ lệ gia hạn tháng trước của {branch} giảm.",
    overdue_high: "Học phí quá hạn của {branch} đang cao.",
    class_under_minimum: "{branch} có lớp chưa đủ sĩ số tối thiểu.",
    leavers_spike: "Số học viên ngừng học tháng trước của {branch} tăng cao.",
    approvals_waiting: "Có việc chờ bạn duyệt đã lâu, tính cho toàn trung tâm.",
  },
};

const fmt = (s: string, vars: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ""));

// ---------------------------------------------------------------- sample data (generated, fake)

type Kind = keyof typeof COPY.kind;
type Alert = { kind: Kind; branch: string | null; since: string; vars: Record<string, string | number> };
const T = { behind_target: { percent: 80 }, renewals_drop: { points: 10 }, overdue_high: { amount: "20.000.000 ₫" }, class_under_minimum: { days: 14 }, leavers_spike: { percent: 50 }, approvals_waiting: { hours: 48 } } as const;
const ALERTS: Alert[] = [
  { kind: "approvals_waiting", branch: null, since: "18/12/2026", vars: T.approvals_waiting },
  { kind: "overdue_high", branch: "Chi nhánh 2", since: "17/12/2026", vars: T.overdue_high },
  { kind: "class_under_minimum", branch: "Chi nhánh 1", since: "15/12/2026", vars: T.class_under_minimum },
  { kind: "behind_target", branch: "Chi nhánh 2", since: "12/12/2026", vars: T.behind_target },
  { kind: "leavers_spike", branch: "Chi nhánh 1", since: "03/12/2026", vars: T.leavers_spike },
];

// ---------------------------------------------------------------- html helpers

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const svg = (d: string) => `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICONS = {
  chevron: svg('<path d="m9 6 6 6-6 6"/>'),
  menu: svg('<path d="M4 6h16M4 12h16M4 18h16"/>'),
  alert: svg('<path d="M12 3 2 20h20z"/><path d="M12 10v4M12 17h.01"/>'),
  bell: svg('<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10 21a2 2 0 0 0 4 0"/>'),
  err: svg('<circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/>'),
};

type PageDef = { id: string; group: "settings" | "overview" | "bell"; label: string; html: (ctx: Ctx) => string };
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
</head>
<body class="cd">`;

const tail = () => `</body>
</html>
`;

function strip(ctx: Ctx): string {
  const li = (p: PageDef) => `<li${p.id === ctx.current ? ' aria-current="page"' : ""}><a href="${ctx.href(p.id)}">${esc(p.label)}</a></li>`;
  const group = (g: PageDef["group"], name: string) => `<li class="grp">${esc(name)}</li>${PAGES.filter((p) => p.group === g).map(li).join("")}`;
  return `<div class="cd-strip"><details><summary>${esc(COPY.strip)} ${esc(COPY.stripMenu)}</summary><ul>
${group("settings", COPY.groupSettings)}${group("overview", COPY.groupOverview)}${group("bell", COPY.groupBell)}
<li class="grp"><a href="${ctx.base}/">${esc(COPY.stripBack)}</a></li></ul></details></div>`;
}

/** Staff shell: sidebar on a desktop, a top bar on a phone. */
function shell(ctx: Ctx, title: string, body: string, o: { who?: string; manager?: boolean; current: string; bellCount?: number } = { current: "" }): string {
  const who = o.who ?? COPY.owner;
  const nav = COPY.nav
    .filter((n) => !(o.manager && (n === "Cần duyệt" || n === "Cài đặt")))
    .map((n) => {
      const here = n === o.current;
      const sub =
        n === "Cài đặt" && !o.manager
          ? COPY.settingsNav.map((s) => `<a class="sub" href="${ctx.href("settings")}"${s === o.current ? ' aria-current="page"' : ""}>${esc(s)}</a>`).join("")
          : "";
      return `<a href="${ctx.href(n === "Hiệu quả kinh doanh" ? "overview" : "settings")}"${here ? ' aria-current="page"' : ""}>${esc(n)}</a>${sub}`;
    })
    .join("");
  const bell = `<a class="oa-bellbtn" href="${ctx.href("bell")}" aria-label="${esc(fmt(COPY.bell.bell, { n: o.bellCount ?? 3 }))}">${ICONS.bell}<span class="dot">${o.bellCount ?? 3}</span></a>`;
  return `${head(ctx, title)}${strip(ctx)}
<div class="oa-wrap"><aside class="s-side"><div class="s-brand"><span class="p-logo" aria-hidden="true">A</span>${esc(COPY.center)}</div>
<nav class="s-nav" aria-label="${esc(COPY.navBack)}">${nav}</nav></aside>
<div><header class="oa-bar"><a class="ap-menu" style="display:inline-grid" href="${ctx.href("overview")}" aria-label="${esc(COPY.menu)}">${ICONS.menu}</a>
<div class="grow"><strong>${esc(COPY.center)}</strong><span class="small muted" style="display:block">${esc(who)}</span></div>${bell}</header>
<main class="oa-main" id="main">${body}</main></div></div>${tail()}`;
}

// ---------------------------------------------------------------- panel and overview

const alertTitle = (a: Alert) => fmt(COPY.kind[a.kind], a.vars as Record<string, string | number>);

function panel(ctx: Ctx, items: Alert[]): string {
  const rows = items
    .map(
      (a) => `<li><a class="oa-item" href="${ctx.href("overview")}" aria-label="${esc(`${alertTitle(a)}, ${a.branch ?? COPY.panel.allCenter}`)}">
<span class="t"><strong>${esc(alertTitle(a))}</strong><span class="m">${esc(a.branch ?? COPY.panel.allCenter)} · ${esc(fmt(COPY.panel.since, { date: a.since }))}</span></span><span class="go">${ICONS.chevron}</span></a></li>`,
    )
    .join("");
  return `<section class="oa-panel" aria-labelledby="oa-title"><div class="head">${ICONS.alert}<h2 id="oa-title">${esc(COPY.panel.title)}</h2><span class="oa-count">${esc(fmt(COPY.panel.count, { n: items.length }))}</span></div><ul class="oa-list">${rows}</ul></section>`;
}

function overview(ctx: Ctx, items: Alert[], o: { manager?: boolean }): string {
  const O = COPY.overview;
  const body = `<div class="stack-sm"><h1>${esc(O.title)}</h1><p class="small muted">${esc(O.subtitle)}</p></div>
<nav class="oa-tabs" aria-label="${esc(O.title)}">${O.tabs.map((t, i) => `<a class="oa-tab" href="${ctx.href("overview")}"${i === 0 ? ' aria-current="page"' : ""}>${esc(t)}</a>`).join("")}</nav>
<div class="row" style="flex-wrap:wrap"><span class="small muted">${esc(O.month)}</span>${o.manager ? "" : `<label class="small muted" for="branch">${esc(O.branch)}</label><select class="select" id="branch"><option>${esc(O.allBranches)}</option></select>`}<button class="btn btn-sm" type="button">${esc(O.apply)}</button></div>
${items.length > 0 ? panel(ctx, items) : ""}
<div class="oa-tiles">${O.tiles.map((t) => `<div class="oa-tile"><span class="k">${esc(t)}</span><span class="v"></span></div>`).join("")}</div>`;
  return shell(ctx, O.title, body, { current: "Hiệu quả kinh doanh", who: o.manager ? COPY.manager : COPY.owner, manager: o.manager });
}

// ---------------------------------------------------------------- settings

function field(f: (typeof COPY.alerts)[number]["fields"][number], id: string, error: boolean): string {
  const S = COPY.settings;
  return `<div class="field"><label class="label" for="${id}">${esc(f.label)}</label>
<div class="oa-num"><input class="input" id="${id}" inputmode="numeric" value="${esc(error ? "0" : f.value)}" aria-describedby="${id}-h${error ? ` ${id}-e` : ""}"${error ? ' aria-invalid="true"' : ""}>${f.unit ? `<span class="u">${esc(f.unit)}</span>` : ""}</div>
<p class="hint" id="${id}-h">${esc(f.help)}</p>
<p class="hint">${esc(fmt(S.range, { min: f.min, max: f.max, unit: f.unit }).trim())} · ${esc(fmt(S.default, { value: f.def }))}</p>
${error ? `<p class="err" id="${id}-e" role="alert">${ICONS.err}<span>${esc(fmt(S.errorOutOfRange, { min: f.min, max: f.max }))}</span></p>` : ""}</div>`;
}

function settings(ctx: Ctx, error: boolean): string {
  const S = COPY.settings;
  const rows = COPY.alerts
    .map((a, i) => {
      const fields = a.fields.map((f, j) => field(f, `${a.key}-${j}`, error && a.key === "overdue_high")).join("");
      return `<div class="oa-row"><label class="oa-switch"><input type="checkbox" checked aria-describedby="${a.key}-help"><span class="lbl"><strong>${esc(a.label)}</strong><span class="small muted" id="${a.key}-help">${esc(a.help)}</span></span></label>
<div class="oa-fields">${fields}</div></div>${i === COPY.alerts.length - 1 ? "" : ""}`;
    })
    .join("");
  const acc = `<div class="oa-row"><label class="oa-switch"><input type="checkbox" aria-describedby="acc-help"><span class="lbl"><strong>${esc(COPY.accountant.label)}</strong><span class="small muted" id="acc-help">${esc(COPY.accountant.help)}</span></span></label></div>`;
  const body = `<div class="stack-sm"><h1>${esc(S.title)}</h1><p class="small muted">${esc(S.intro)}</p><p class="small muted">${esc(S.hint)}</p></div>
${error ? `<p class="notice notice-danger" role="alert">${esc(S.errorSummary)}</p>` : ""}
<section class="card" aria-labelledby="g-title"><div class="card-h"><h2 id="g-title">${esc(S.group)}</h2></div><div class="oa-group">${rows}${acc}</div>
<div class="oa-save"><a class="btn" href="${ctx.href("settings")}">${esc(S.reset)}</a><a class="btn btn-primary" href="${ctx.href(error ? "settings-error" : "settings")}">${esc(S.save)}</a></div></section>`;
  return shell(ctx, S.title, body, { current: "Cảnh báo" });
}

// ---------------------------------------------------------------- bell

function bellList(ctx: Ctx): string {
  const B = COPY.bell;
  const items: { a: Alert; unread: boolean; cleared: boolean; when: string }[] = [
    { a: ALERTS[0], unread: true, cleared: false, when: "18/12/2026" },
    { a: ALERTS[1], unread: true, cleared: false, when: "17/12/2026" },
    { a: ALERTS[2], unread: true, cleared: false, when: "15/12/2026" },
    { a: ALERTS[3], unread: false, cleared: true, when: "12/12/2026" },
  ];
  const li = items
    .map(({ a, unread, cleared, when }) => {
      const text = fmt(COPY.bellKind[a.kind], { branch: a.branch ?? "" });
      return `<li><div class="oa-note"><div class="top"><p class="small" style="min-width:0;overflow-wrap:anywhere">${esc(text)}</p>${unread ? `<span class="oa-badge">${esc(B.unread)}</span>` : ""}</div>
<p class="small muted">${esc(fmt(B.since, { date: a.since }))}${cleared ? ` · ${esc(B.cleared)}` : ""}</p>
<div class="foot"><span class="small muted">${esc(when)}</span><a class="btn btn-sm" href="${ctx.href("overview")}">${esc(B.open)}</a></div></div></li>`;
    })
    .join("");
  return shell(ctx, B.title, `<h1>${esc(B.title)}</h1><ul class="oa-bell">${li}</ul>`, { current: "", bellCount: 3 });
}

// ---------------------------------------------------------------- page list

export const PAGES: PageDef[] = [
  { id: "settings", group: "settings", label: "Cài đặt, Cảnh báo (chủ trung tâm)", html: (c) => settings(c, false) },
  { id: "settings-error", group: "settings", label: "Cài đặt, Cảnh báo: giá trị ngoài khoảng cho phép", html: (c) => settings(c, true) },
  { id: "overview", group: "overview", label: "Hiệu quả kinh doanh: bảng cảnh báo (chủ trung tâm)", html: (c) => overview(c, ALERTS, {}) },
  { id: "overview-manager", group: "overview", label: "Hiệu quả kinh doanh: bảng cảnh báo (quản lý chi nhánh 1)", html: (c) => overview(c, ALERTS.filter((a) => a.branch === "Chi nhánh 1"), { manager: true }) },
  { id: "overview-none", group: "overview", label: "Hiệu quả kinh doanh: không có cảnh báo (không hiện bảng)", html: (c) => overview(c, [], {}) },
  { id: "bell", group: "bell", label: "Thông báo: cảnh báo trong chuông", html: bellList },
];

/** Pages as { relative file path: html }. `base` is the demo's base path ("" or "/repo"). */
export function ownerAlertsDemoPages(base: string): Record<string, string> {
  const root = `${base}/${OWNER_ALERTS_DEMO_DIR}`;
  const out: Record<string, string> = {};
  for (const p of PAGES) {
    const ctx: Ctx = { base, href: (id) => `${root}/${id}`, current: p.id };
    out[`${OWNER_ALERTS_DEMO_DIR}/${p.id}.html`] = p.html(ctx);
  }
  return out;
}

/** Writes the pages and their stylesheets into the demo site folder. */
export function writeOwnerAlertsDemo(outDir: string, base: string) {
  for (const [rel, html] of Object.entries(ownerAlertsDemoPages(base))) {
    const file = path.join(outDir, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, html);
  }
  const demo = path.join(import.meta.dirname, "demo");
  cpSync(path.join(demo, "consent.css"), path.join(outDir, "consent-demo.css"));
  cpSync(path.join(demo, "alerts-shell.css"), path.join(outDir, "alerts-shell-demo.css"));
  cpSync(path.join(demo, "owner-alerts.css"), path.join(outDir, "owner-alerts-demo.css"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const out = path.resolve(arg("out") ?? "owner-alerts-demo-preview");
  writeOwnerAlertsDemo(out, (arg("base") ?? "").replace(/\/+$/, ""));
  console.log(`Wrote ${PAGES.length} pages to ${out}/${OWNER_ALERTS_DEMO_DIR}/`);
}
