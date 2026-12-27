// Design-only pages for #162 "Báo cáo tuần" (weekly owner summary by email) in the clickable demo (ADR 0015): Settings →
// Báo cáo tuần and the email itself (with every section, and with the alerts and approvals sections left out while their
// features are off). The real settings screen and the worker exist behind FEATURE_WEEKLY_SUMMARY; the owner approves the
// look and the wording here first. Plain static pages (no app code, no database), written into the demo site under
// /design/162/, with only generated, obviously fake sample data. The email text mirrors
// messages/vi.json (`messageTemplates.staffEmail.weeklySummary`); scripts/design/demo-weekly-summary.test.mts compares it with
// the real renderer, so the two cannot drift. Responsive: meant to be looked at at 375 px and at 1280 px.
// Styles: demo/consent.css + demo/alerts-shell.css + demo/owner-alerts.css (shared tokens and shell).
//
//   tsx scripts/design/demo-weekly-summary.mts --out=<dir> [--base=/repo-name]   (writes the pages, for a quick look)
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const WEEKLY_SUMMARY_DEMO_DIR = "design/162";

// ---------------------------------------------------------------- copy (Vietnamese; glossary terms)

const COPY = {
  strip: "Bản thiết kế đề xuất (#162), chưa bật trong ứng dụng. Dữ liệu mẫu, không lưu.",
  stripMenu: "Xem các màn hình khác",
  stripBack: "Về trang chọn vai trò",
  groupSettings: "Cài đặt (chủ trung tâm)",
  groupEmail: "Email gửi cho chủ trung tâm",
  center: "Trung tâm Mẫu A",
  owner: "Chủ trung tâm (Mẫu)",
  menu: "Mở menu",
  navBack: "Điều hướng chính",
  nav: ["Hiệu quả kinh doanh", "Cần duyệt", "Học viên", "Lớp học", "Học phí", "Cài đặt"],
  settingsNav: ["Quy định của trung tâm", "Cảnh báo", "Báo cáo tuần", "Xuất dữ liệu"],
  settings: {
    title: "Báo cáo tuần",
    intro:
      "Mỗi tuần hệ thống gửi email cho chủ trung tâm các số liệu của tuần vừa qua: tiền đã thu, ghi danh mới, ngừng học, chuyên cần, học phí quá hạn, cảnh báo và việc chờ duyệt. Email không nêu tên học viên, phụ huynh hay nhân viên.",
    hint: "Thay đổi có hiệu lực ngay. Báo cáo của một tuần chỉ gửi một lần, kể cả khi bạn đổi ngày gửi.",
    group: "Báo cáo tuần",
    save: "Lưu thay đổi",
    reset: "Bỏ thay đổi",
    enabled: { label: "Gửi báo cáo tuần", help: "Mỗi tuần hệ thống gửi email cho chủ trung tâm các số liệu của tuần vừa qua. Khi tắt, trung tâm không gửi báo cáo tuần." },
    weekday: { label: "Ngày gửi", help: "Báo cáo luôn tính cho tuần đầy đủ từ thứ Hai đến Chủ nhật ngay trước ngày gửi." },
    minute: { label: "Giờ gửi", help: "Giờ theo múi giờ của trung tâm. Nếu hệ thống bị gián đoạn, báo cáo được gửi bù trong cùng ngày." },
    channel: { label: "Kênh gửi", help: "Hiện chỉ gửi qua email. Zalo sẽ có sau khi trung tâm kết nối Zalo." },
    days: ["Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy", "Chủ nhật"],
    email: "Email",
    default: "Mặc định: {value}",
  },
  mail: {
    from: "Từ",
    to: "Đến",
    subject: "Tiêu đề",
    fromValue: "Trung tâm Mẫu A <khong-tra-loi@example.com>",
    toValue: "chu-trung-tam@example.com",
    notice: "Email văn bản thuần, không có tên học viên, phụ huynh hay nhân viên. Đường dẫn cần đăng nhập mới mở được.",
  },
} as const;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// ---------------------------------------------------------------- the email (fake figures)

const NBSP = "\u00a0";
const URL = "https://mau-a.example.com/staff/overview";

/** The email as the owner reads it; `full` false is the version with the alerts and approvals sections left out. */
export function weeklySummaryEmail(full: boolean): { subject: string; text: string } {
  const lines = [
    "Xin chào,",
    "",
    "Dưới đây là báo cáo tuần 14/12 – 20/12/2026 của Trung tâm Mẫu A, tính cho toàn bộ các chi nhánh đang hoạt động.",
    "",
    "Tuần vừa qua",
    `- Tiền đã thu: 42.500.000${NBSP}₫ (tuần trước: 38.200.000${NBSP}₫)`,
    "- Ghi danh mới: 12 (tuần trước: 9)",
    "- Ngừng học: 3 (tuần trước: 5)",
    "- Tỷ lệ chuyên cần: 92% (tuần trước: 90%)",
    "",
    "Tính đến lúc gửi",
    `- Học phí quá hạn: 3.000.000${NBSP}₫ (2 ghi danh)`,
    "- Học viên cần gia hạn: 7",
  ];
  if (full) {
    lines.push(
      "",
      "Cảnh báo đang mở",
      "- Học phí quá hạn cao: 1",
      "- Lớp chưa đủ sĩ số tối thiểu: 2",
      "",
      "Việc đang chờ bạn duyệt",
      "4 việc đang chờ bạn:",
      "- Giảm giá: 2",
      "- Hoàn học phí: 1",
      "- Phiếu lương: 1",
    );
  }
  lines.push("", `Xem tổng quan (cần đăng nhập): ${URL}`, "", "Trân trọng,", "Trung tâm Mẫu A");
  return { subject: "Báo cáo tuần 14/12 – 20/12/2026 của Trung tâm Mẫu A", text: lines.join("\n") };
}

// ---------------------------------------------------------------- html helpers

const svg = (d: string) => `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICONS = { menu: svg('<path d="M4 6h16M4 12h16M4 18h16"/>') };

type PageDef = { id: string; group: "settings" | "email"; label: string; html: (ctx: Ctx) => string };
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
<style>
.ws-mail { background: #fff; border: 1px solid var(--border); border-radius: .5rem; overflow: hidden; }
.ws-mail dl { margin: 0; padding: .75rem 1rem; display: grid; grid-template-columns: auto 1fr; gap: .25rem .75rem; border-bottom: 1px solid var(--border); font-size: .875rem; }
.ws-mail dt { color: var(--muted-fg); }
.ws-mail dd { margin: 0; overflow-wrap: anywhere; }
.ws-mail pre { margin: 0; padding: 1rem; white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; line-height: 1.6; }
.ws-mail a { overflow-wrap: anywhere; }
.ws-field { display: flex; flex-direction: column; gap: .25rem; max-width: 22rem; }
</style>
</head>
<body class="cd">`;

const tail = () => `</body>
</html>
`;

function strip(ctx: Ctx): string {
  const li = (p: PageDef) => `<li${p.id === ctx.current ? ' aria-current="page"' : ""}><a href="${ctx.href(p.id)}">${esc(p.label)}</a></li>`;
  const group = (g: PageDef["group"], name: string) => `<li class="grp">${esc(name)}</li>${PAGES.filter((p) => p.group === g).map(li).join("")}`;
  return `<div class="cd-strip"><details><summary>${esc(COPY.strip)} ${esc(COPY.stripMenu)}</summary><ul>
${group("settings", COPY.groupSettings)}${group("email", COPY.groupEmail)}
<li class="grp"><a href="${ctx.base}/">${esc(COPY.stripBack)}</a></li></ul></details></div>`;
}

function shell(ctx: Ctx, title: string, body: string, current: string): string {
  const nav = COPY.nav
    .map((n) => {
      const sub =
        n === "Cài đặt"
          ? COPY.settingsNav.map((s) => `<a class="sub" href="${ctx.href("settings")}"${s === current ? ' aria-current="page"' : ""}>${esc(s)}</a>`).join("")
          : "";
      return `<a href="${ctx.href("settings")}">${esc(n)}</a>${sub}`;
    })
    .join("");
  return `${head(ctx, title)}${strip(ctx)}
<div class="oa-wrap"><aside class="s-side"><div class="s-brand"><span class="p-logo" aria-hidden="true">A</span>${esc(COPY.center)}</div>
<nav class="s-nav" aria-label="${esc(COPY.navBack)}">${nav}</nav></aside>
<div><header class="oa-bar"><a class="ap-menu" style="display:inline-grid" href="${ctx.href("settings")}" aria-label="${esc(COPY.menu)}">${ICONS.menu}</a>
<div class="grow"><strong>${esc(COPY.center)}</strong><span class="small muted" style="display:block">${esc(COPY.owner)}</span></div></header>
<main class="oa-main" id="main">${body}</main></div></div>${tail()}`;
}

// ---------------------------------------------------------------- settings

function settings(ctx: Ctx, off: boolean): string {
  const S = COPY.settings;
  const days = S.days.map((d, i) => `<option${i === 0 ? " selected" : ""}>${esc(d)}</option>`).join("");
  const body = `<div class="stack-sm"><h1>${esc(S.title)}</h1><p class="small muted">${esc(S.intro)}</p><p class="small muted">${esc(S.hint)}</p></div>
<section class="card" aria-labelledby="g-title"><div class="card-h"><h2 id="g-title">${esc(S.group)}</h2></div><div class="oa-group">
<div class="oa-row"><label class="oa-switch"><input type="checkbox"${off ? "" : " checked"} aria-describedby="en-help"><span class="lbl"><strong>${esc(S.enabled.label)}</strong><span class="small muted" id="en-help">${esc(S.enabled.help)}</span></span></label></div>
<div class="oa-row"><div class="ws-field"><label class="label" for="weekday">${esc(S.weekday.label)}</label><select class="select" id="weekday" aria-describedby="wd-h"${off ? " disabled" : ""}>${days}</select><p class="hint" id="wd-h">${esc(S.weekday.help)}</p><p class="hint">${esc(S.default.replace("{value}", S.days[0]))}</p></div></div>
<div class="oa-row"><div class="ws-field"><label class="label" for="minute">${esc(S.minute.label)}</label><input class="input" id="minute" type="time" value="07:30" aria-describedby="mi-h"${off ? " disabled" : ""}><p class="hint" id="mi-h">${esc(S.minute.help)}</p><p class="hint">${esc(S.default.replace("{value}", "07:30"))}</p></div></div>
<div class="oa-row"><div class="ws-field"><label class="label" for="channel">${esc(S.channel.label)}</label><select class="select" id="channel" aria-describedby="ch-h"${off ? " disabled" : ""}><option selected>${esc(S.email)}</option></select><p class="hint" id="ch-h">${esc(S.channel.help)}</p></div></div>
</div><div class="oa-save"><a class="btn" href="${ctx.href("settings")}">${esc(S.reset)}</a><a class="btn btn-primary" href="${ctx.href("settings")}">${esc(S.save)}</a></div></section>`;
  return shell(ctx, S.title, body, "Báo cáo tuần");
}

// ---------------------------------------------------------------- email

function email(ctx: Ctx, full: boolean): string {
  const m = weeklySummaryEmail(full);
  const M = COPY.mail;
  const text = esc(m.text).replace(URL, `<a href="${ctx.href("settings")}">${URL}</a>`);
  const body = `<div class="stack-sm"><h1>${esc(COPY.groupEmail)}</h1><p class="small muted">${esc(M.notice)}</p></div>
<article class="ws-mail" aria-label="${esc(m.subject)}"><dl><dt>${esc(M.from)}</dt><dd>${esc(M.fromValue)}</dd><dt>${esc(M.to)}</dt><dd>${esc(M.toValue)}</dd><dt>${esc(M.subject)}</dt><dd><strong>${esc(m.subject)}</strong></dd></dl>
<pre>${text}</pre></article>`;
  return shell(ctx, m.subject, body, "");
}

// ---------------------------------------------------------------- page list

export const PAGES: PageDef[] = [
  { id: "settings", group: "settings", label: "Cài đặt, Báo cáo tuần (chủ trung tâm)", html: (c) => settings(c, false) },
  { id: "settings-off", group: "settings", label: "Cài đặt, Báo cáo tuần: đã tắt", html: (c) => settings(c, true) },
  { id: "email", group: "email", label: "Email báo cáo tuần: đầy đủ", html: (c) => email(c, true) },
  { id: "email-short", group: "email", label: "Email báo cáo tuần: không có phần cảnh báo và việc chờ duyệt", html: (c) => email(c, false) },
];

/** Pages as { relative file path: html }. `base` is the demo's base path ("" or "/repo"). */
export function weeklySummaryDemoPages(base: string): Record<string, string> {
  const root = `${base}/${WEEKLY_SUMMARY_DEMO_DIR}`;
  const out: Record<string, string> = {};
  for (const p of PAGES) {
    const ctx: Ctx = { base, href: (id) => `${root}/${id}`, current: p.id };
    out[`${WEEKLY_SUMMARY_DEMO_DIR}/${p.id}.html`] = p.html(ctx);
  }
  return out;
}

/** Writes the pages and their stylesheets into the demo site folder. */
export function writeWeeklySummaryDemo(outDir: string, base: string) {
  for (const [rel, html] of Object.entries(weeklySummaryDemoPages(base))) {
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
  const out = path.resolve(arg("out") ?? "weekly-summary-demo-preview");
  writeWeeklySummaryDemo(out, (arg("base") ?? "").replace(/\/+$/, ""));
  console.log(`Wrote ${PAGES.length} pages to ${out}/${WEEKLY_SUMMARY_DEMO_DIR}/`);
}
