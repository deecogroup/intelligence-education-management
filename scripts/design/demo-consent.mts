// Design-only pages for #175 "Rút lại đồng ý" in the clickable demo (ADR 0015, ADR 0010 §5).
//
// These screens are NOT in the app yet: the owner approves the design in the demo first. They are plain
// static pages (no app code, no database), written into the demo site by build-demo.mts under
// /design/175/, with only generated, obviously fake sample data. All Vietnamese text is in the COPY
// table below: when the screens are built, it moves to messages/vi.json (namespaces portalConsentSettings
// and students.consent) key by key.
//
//   tsx scripts/design/demo-consent.mts --out=<dir> [--base=/repo-name]   (writes the pages, for a quick look)
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const CONSENT_DEMO_DIR = "design/175";

// ---------------------------------------------------------------- copy (Vietnamese; glossary terms)

const COPY = {
  strip: "Bản thiết kế đề xuất (#175), chưa có trong ứng dụng. Dữ liệu mẫu, không lưu.",
  stripMenu: "Xem các màn hình khác",
  stripBack: "Về trang chọn vai trò",
  groupPortal: "Cổng thông tin (điện thoại)",
  groupStaff: "Văn phòng (máy tính)",
  center: "Trung tâm Mẫu A",
  nav: { home: "Trang chủ", schedule: "Lịch học", learning: "Học tập", tuition: "Học phí", more: "Thêm" },
  more: { title: "Thêm", absence: "Báo vắng", attendance: "Điểm danh và lượt học bù", results: "Kết quả học tập", syllabus: "Chương trình học", consent: "Cài đặt đồng ý", signOut: "Đăng xuất" },
  consent: {
    title: "Cài đặt đồng ý",
    back: "Thêm",
    introParent: "Phụ huynh có thể rút lại hoặc đồng ý lại bất cứ lúc nào. Mỗi thay đổi được trung tâm lưu lại kèm ngày.",
    introStudent: "Bạn có thể rút lại hoặc đồng ý lại bất cứ lúc nào. Mỗi thay đổi được trung tâm lưu lại kèm ngày.",
    child: "Học viên {name}",
    self: "Bạn",
    messages: { label: "Nhận tin nhắn", description: "Trung tâm gửi thông báo về lịch học, điểm danh, học phí và nhận xét buổi học qua Zalo hoặc tin nhắn." },
    portal: { label: "Cổng thông tin", description: "Xem lịch học, điểm danh, kết quả học tập và học phí trên cổng thông tin này." },
    portalStudent: { label: "Cổng thông tin", description: "Bạn xem lịch học, điểm danh, kết quả học tập và học phí trên cổng thông tin này." },
    dataUse: { label: "Sử dụng dữ liệu", description: "Trung tâm lưu và dùng thông tin để tổ chức việc học, chỉ trong phạm vi trung tâm." },
    dataUseFixed: "Muốn thay đổi nội dung này, vui lòng liên hệ trung tâm.",
    granted: "Đã đồng ý",
    withdrawn: "Đã rút lại",
    grantedOn: "Đồng ý ngày {date}",
    withdrawnOn: "Rút lại ngày {date}",
    withdraw: "Rút lại đồng ý",
    grantAgain: "Đồng ý lại",
    messagesWithdrawHint: "Trung tâm sẽ không gửi tin nhắn về học viên này nữa, kể cả tin đang chờ gửi. Mã xác nhận đăng nhập vẫn được gửi.",
    messagesWithdrawHintStudent: "Trung tâm sẽ không gửi tin nhắn cho bạn nữa, kể cả tin đang chờ gửi. Mã xác nhận đăng nhập vẫn được gửi.",
    toastMessagesWithdrawn: "Đã lưu. Trung tâm sẽ không gửi tin nhắn nữa.",
    toastMessagesGranted: "Đã lưu. Trung tâm có thể gửi tin nhắn.",
    toastPortalGranted: "Đã lưu. Thông tin học tập hiện lại trên cổng.",
    hiddenNotice: "Cổng thông tin đang ẩn thông tin của học viên này. Chọn “Đồng ý lại” để xem lại.",
    hiddenNoticeParentOfAdult: "Học viên đã rút lại đồng ý dùng cổng thông tin, nên Phụ huynh không xem được thông tin của học viên này trên cổng.",
    adultReadOnlyParent: "Học viên đã đủ 18 tuổi, nên chỉ học viên tự thay đổi được. Phụ huynh chỉ xem.",
    adultYou: "Bạn đã đủ 18 tuổi, nên chỉ bạn quyết định các nội dung này.",
    adultYouParents: "Nếu bạn rút lại đồng ý dùng cổng thông tin, Phụ huynh của bạn cũng không xem được thông tin của bạn trên cổng.",
    adultBadge: "Từ 18 tuổi",
  },
  confirm: {
    titleChild: "Rút lại đồng ý dùng cổng thông tin cho học viên {name}?",
    titleSelf: "Rút lại đồng ý dùng cổng thông tin?",
    parentSeeNo: "Phụ huynh sẽ không xem được lịch học, điểm danh, kết quả học tập và học phí của học viên này trên cổng.",
    selfSeeNo: "Bạn sẽ không xem được lịch học, điểm danh, kết quả học tập và học phí của bạn trên cổng.",
    parentsToo: "Phụ huynh của bạn cũng không xem được thông tin của bạn trên cổng.",
    kept: "Trung tâm vẫn lưu hồ sơ học tập để tổ chức việc học và vẫn liên hệ khi cần.",
    againOk: "Phụ huynh có thể đồng ý lại trong Cài đặt đồng ý, thông tin sẽ hiện lại ngay.",
    againOkSelf: "Bạn có thể đồng ý lại trong Cài đặt đồng ý, thông tin sẽ hiện lại ngay.",
    lastChild: "Đây là học viên cuối cùng trên tài khoản này, nên Phụ huynh sẽ bị đăng xuất. Muốn dùng lại cổng, vui lòng liên hệ trung tâm.",
    lastSelf: "Bạn sẽ bị đăng xuất. Muốn dùng lại cổng, vui lòng liên hệ trung tâm.",
    withdraw: "Rút lại đồng ý",
    keep: "Giữ nguyên",
    afterToast: "Đã rút lại đồng ý dùng cổng thông tin cho học viên {name}.",
  },
  signedOut: {
    title: "Đăng nhập",
    parent: "Phụ huynh đã rút lại đồng ý dùng cổng thông tin. Muốn dùng lại, vui lòng liên hệ trung tâm.",
    student: "Bạn đã rút lại đồng ý dùng cổng thông tin. Muốn dùng lại, vui lòng liên hệ trung tâm.",
    phone: "Số điện thoại",
    phonePlaceholder: "09xx xxx xxx",
    send: "Gửi mã xác nhận",
  },
  staff: {
    nav: ["Tổng quan", "Học viên", "Ghi danh", "Lớp học", "Học phí", "Tin nhắn", "Cài đặt"],
    branch: "Chi nhánh",
    allBranches: "Tất cả chi nhánh",
    crumbStudents: "Học viên",
    consent: "Xác nhận đồng ý",
    record: "Ghi nhận xác nhận",
    scope: "Nội dung",
    decision: "Quyết định",
    date: "Ngày",
    decidedBy: "Người quyết định",
    via: { portal: "Qua cổng thông tin", staff: "Nhân viên ghi nhận" },
    by: { parent: "Phụ huynh", student: "Học viên", staff: "Nhân viên" },
    note: "Ghi chú",
    noNote: "Không có",
    history: "Lịch sử",
    historyNote: "Mỗi lần ghi nhận được lưu lại, không ghi đè lần trước.",
    recordedBy: "Ghi nhận bởi {name}",
    portalWithdrawnAlert: "Phụ huynh đã rút lại đồng ý dùng cổng thông tin qua cổng. Muốn đồng ý lại, nhân viên cần ghi chú lý do.",
    form: {
      title: "Ghi nhận xác nhận",
      scopes: "Nội dung",
      decision: "Quyết định",
      granted: "Đồng ý",
      withdrawn: "Rút lại đồng ý",
      givenBy: "Người xác nhận",
      note: "Ghi chú",
      noteHint: "Bắt buộc khi rút lại đồng ý, hoặc khi đồng ý lại sau khi phụ huynh đã rút trên cổng thông tin. Ví dụ: Phụ huynh gọi điện ngày 17/12 xin ngừng nhận tin nhắn.",
      noteError: "Vui lòng nhập ghi chú khi ghi nhận rút lại đồng ý.",
      save: "Lưu",
      cancel: "Hủy",
    },
  },
  scopeNames: { messages: "Nhận tin nhắn", portal: "Cổng thông tin", data_use: "Sử dụng dữ liệu" },
};

const fmt = (s: string, vars: Record<string, string>) => s.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? "");

// ---------------------------------------------------------------- sample data (generated, fake)

const AN = "An (Mẫu)";
const BINH = "Bình (Mẫu)";
const CHI = "Chi (Mẫu)";

// ---------------------------------------------------------------- html helpers

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const svg = (d: string) => `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICONS = {
  home: svg('<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/>'),
  calendar: svg('<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M8 2v4M16 2v4M3 10h18"/>'),
  book: svg('<path d="M4 4.5A2.5 2.5 0 0 1 6.5 2H20v17H6.5A2.5 2.5 0 0 0 4 21.5z"/>'),
  wallet: svg('<path d="M3 7h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M3 7l12-4v4"/>'),
  more: svg('<circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/>'),
  chevron: svg('<path d="m9 6 6 6-6 6"/>'),
  back: svg('<path d="m15 6-6 6 6 6"/>'),
  shield: svg('<path d="M12 3 5 6v6c0 4.5 3 7.5 7 9 4-1.5 7-4.5 7-9V6z"/><path d="m9 12 2 2 4-4"/>'),
  out: svg('<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5M21 12H9"/>'),
  absent: svg('<circle cx="9" cy="7" r="4"/><path d="M3 21v-1a6 6 0 0 1 12 0v1M17 8l5 5M22 8l-5 5"/>'),
  ticket: svg('<path d="M3 9a2 2 0 0 0 0 6v3h18v-3a2 2 0 0 1 0-6V6H3z"/>'),
  check: svg('<path d="M9 3h6v3H9z"/><path d="M5 5h2v1h10V5h2v16H5z"/><path d="m9 14 2 2 4-4"/>'),
  alert: svg('<circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/>'),
};

type PageDef = { id: string; group: "portal" | "staff"; label: string; html: (ctx: Ctx) => string };
type Ctx = { base: string; href: (id: string) => string; current: string };

const head = (ctx: Ctx, title: string) => `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)}</title>
<link rel="stylesheet" href="${ctx.base}/consent-demo.css">
</head>
<body class="cd">`;

const tail = (ctx: Ctx) => `<div class="toast" role="status" hidden></div>
<script src="${ctx.base}/consent-demo.js"></script>
</body>
</html>
`;

function strip(ctx: Ctx): string {
  const li = (p: PageDef) => `<li${p.id === ctx.current ? ' aria-current="page"' : ""}><a href="${ctx.href(p.id)}">${esc(p.label)}</a></li>`;
  return `<div class="cd-strip"><details><summary>${esc(COPY.strip)} ${esc(COPY.stripMenu)}</summary><ul>
<li class="grp">${esc(COPY.groupPortal)}</li>${PAGES.filter((p) => p.group === "portal").map(li).join("")}
<li class="grp">${esc(COPY.groupStaff)}</li>${PAGES.filter((p) => p.group === "staff").map(li).join("")}
<li class="grp"><a href="${ctx.base}/">${esc(COPY.stripBack)}</a></li></ul></details></div>`;
}

// ---- portal shell

function portalShell(ctx: Ctx, title: string, active: keyof typeof COPY.nav, body: string, opts: { modal?: string } = {}): string {
  const nav: [keyof typeof COPY.nav, string][] = [["home", ICONS.home], ["schedule", ICONS.calendar], ["learning", ICONS.book], ["tuition", ICONS.wallet], ["more", ICONS.more]];
  return `${head(ctx, title)}${strip(ctx)}
<div class="p-wrap">
<header class="p-head"><span class="p-logo" aria-hidden="true">A</span><strong>${esc(COPY.center)}</strong></header>
<main class="p-main" id="main">${body}</main>
<nav class="p-nav" aria-label="Điều hướng chính">${nav.map(([k, ic]) => `<a href="${k === "more" ? ctx.href("portal-more") : ctx.href("portal-consent")}"${k === active ? ' aria-current="page"' : ""}>${ic}<span>${esc(COPY.nav[k])}</span></a>`).join("")}</nav>
</div>${opts.modal ?? ""}${tail(ctx)}`;
}

type ScopeState = { decision: "granted" | "withdrawn"; date: string };

/** One scope row. `mode`: flip (changes at once), confirm (portal withdraw goes to the confirmation page), fixed (read only). */
function scopeRow(o: {
  label: string; description: string; state: ScopeState; mode: "flip" | "confirm" | "fixed"; confirmHref?: string;
  hint?: string; toastGranted?: string; toastWithdrawn?: string; fixedNote?: string;
}): string {
  const granted = o.state.decision === "granted";
  const when = fmt(granted ? COPY.consent.grantedOn : COPY.consent.withdrawnOn, { date: o.state.date });
  const chip = `<span class="chip ${granted ? "chip-granted" : "chip-withdrawn"}" data-chip>${esc(granted ? COPY.consent.granted : COPY.consent.withdrawn)}</span>`;
  let action = "";
  if (o.mode === "flip") {
    action = `<button type="button" class="btn btn-block ${granted ? "btn-outline-danger" : "btn-primary"}" data-flip="${granted ? "withdrawn" : "granted"}">${esc(granted ? COPY.consent.withdraw : COPY.consent.grantAgain)}</button>`;
  } else if (o.mode === "confirm") {
    action = granted
      ? `<a class="btn btn-block btn-outline-danger" href="${o.confirmHref}">${esc(COPY.consent.withdraw)}</a>`
      : `<button type="button" class="btn btn-block btn-primary" data-flip="granted">${esc(COPY.consent.grantAgain)}</button>`;
  } else if (o.fixedNote) {
    action = `<p class="hint">${esc(o.fixedNote)}</p>`;
  }
  // The hint about what stops is shown right before withdrawing, so it is visible while granted.
  const hintShown = o.hint && o.mode === "flip" ? `<p class="hint" data-withdraw-hint${granted ? "" : " hidden"}>${esc(o.hint)}</p>` : "";
  return `<div class="scope" data-scope-row data-toast-granted="${esc(o.toastGranted ?? COPY.consent.toastPortalGranted)}" data-toast-withdrawn="${esc(o.toastWithdrawn ?? "")}">
<div class="scope-top"><div class="stack-sm grow"><span class="scope-name">${esc(o.label)}</span><p class="small muted">${esc(o.description)}</p></div>${chip}</div>
<p class="who" data-when>${esc(when)}</p>${hintShown}
${action ? `<div class="scope-actions">${action}</div>` : ""}</div>`;
}

function childCard(o: {
  name: string; badge?: string; messages: ScopeState; portal: ScopeState; dataUse: ScopeState; self?: boolean;
  messagesMode: "flip" | "fixed"; portalMode: "confirm" | "fixed"; confirmHref?: string; notice?: { kind: "info" | "warn"; text: string };
}): string {
  const title = o.self ? COPY.consent.self : fmt(COPY.consent.child, { name: o.name });
  const portalCopy = o.self ? COPY.consent.portalStudent : COPY.consent.portal;
  return `<section class="card" aria-label="${esc(title)}">
<div class="card-h"><h2 class="child-name">${esc(title)}${o.badge ? `<span class="chip chip-none">${esc(o.badge)}</span>` : ""}</h2></div>
${o.notice ? `<div class="card-b" style="padding-bottom:0"><p class="notice notice-${o.notice.kind}">${esc(o.notice.text)}</p></div>` : ""}
${scopeRow({ label: COPY.consent.messages.label, description: COPY.consent.messages.description, state: o.messages, mode: o.messagesMode, hint: o.self ? COPY.consent.messagesWithdrawHintStudent : COPY.consent.messagesWithdrawHint, toastGranted: COPY.consent.toastMessagesGranted, toastWithdrawn: COPY.consent.toastMessagesWithdrawn })}
${scopeRow({ label: portalCopy.label, description: portalCopy.description, state: o.portal, mode: o.portalMode, confirmHref: o.confirmHref })}
${scopeRow({ label: COPY.consent.dataUse.label, description: COPY.consent.dataUse.description, state: o.dataUse, mode: "fixed", fixedNote: COPY.consent.dataUseFixed })}
</section>`;
}

const backLink = (ctx: Ctx) => `<a class="tabs-back" href="${ctx.href("portal-more")}">${ICONS.back}${esc(COPY.consent.back)}</a>`;
const G = (date: string): ScopeState => ({ decision: "granted", date });
const W = (date: string): ScopeState => ({ decision: "withdrawn", date });

// ---- portal pages

const portalMore = (ctx: Ctx) =>
  portalShell(ctx, COPY.more.title, "more", `<div class="stack"><h1>${esc(COPY.more.title)}</h1><ul class="stack-sm" style="list-style:none;margin:0;padding:0">
${[["absent", COPY.more.absence], ["ticket", COPY.more.attendance], ["check", COPY.more.results], ["book", COPY.more.syllabus]].map(([i, t]) => `<li><span class="link-row">${ICONS[i as keyof typeof ICONS]}<span class="grow">${esc(t)}</span>${ICONS.chevron}</span></li>`).join("")}
<li><a class="link-row new" href="${ctx.href("portal-consent")}">${ICONS.shield}<span class="grow">${esc(COPY.more.consent)}</span>${ICONS.chevron}</a></li></ul>
<span class="link-row" style="color:var(--destructive)!important">${ICONS.out}<span class="grow">${esc(COPY.more.signOut)}</span></span></div>`);

const portalConsent = (ctx: Ctx) =>
  portalShell(ctx, COPY.consent.title, "more", `<div class="stack">${backLink(ctx)}<h1>${esc(COPY.consent.title)}</h1><p class="small muted">${esc(COPY.consent.introParent)}</p>
${childCard({ name: AN, messages: G("05/11/2026"), portal: G("05/11/2026"), dataUse: G("05/11/2026"), messagesMode: "flip", portalMode: "confirm", confirmHref: ctx.href("portal-consent-confirm") })}
${childCard({ name: BINH, messages: W("10/12/2026"), portal: G("05/11/2026"), dataUse: G("05/11/2026"), messagesMode: "flip", portalMode: "confirm", confirmHref: ctx.href("portal-consent-confirm") })}</div>`);

function confirmDialog(ctx: Ctx, o: { self?: boolean; last?: boolean; name: string; ok: string; cancel: string }): string {
  const t = COPY.confirm;
  const items = o.self
    ? [t.selfSeeNo, t.parentsToo, t.kept, o.last ? t.lastSelf : t.againOkSelf]
    : [t.parentSeeNo, t.kept, o.last ? t.lastChild : t.againOk];
  return `<div class="scrim"><div class="dialog" role="alertdialog" aria-modal="true" aria-labelledby="dlg-title" aria-describedby="dlg-body">
<h2 id="dlg-title">${esc(o.self ? t.titleSelf : fmt(t.titleChild, { name: o.name }))}</h2>
<div id="dlg-body" class="stack-sm"><ul>${items.map((x, i) => `<li${o.last && i === items.length - 1 ? ' style="font-weight:600"' : ""}>${esc(x)}</li>`).join("")}</ul></div>
<div class="dialog-actions"><a class="btn btn-block btn-danger" href="${o.ok}">${esc(t.withdraw)}</a><a class="btn btn-block" href="${o.cancel}">${esc(t.keep)}</a></div></div></div>`;
}

const portalConfirm = (ctx: Ctx) =>
  portalShell(ctx, COPY.consent.title, "more", portalConsent(ctx).match(/<main[^>]*>([\s\S]*)<\/main>/)![1], {
    modal: confirmDialog(ctx, { name: AN, ok: ctx.href("portal-consent-after"), cancel: ctx.href("portal-consent") }),
  });

const portalAfter = (ctx: Ctx) =>
  portalShell(ctx, COPY.consent.title, "more", `<div class="stack">${backLink(ctx)}<h1>${esc(COPY.consent.title)}</h1><p class="small muted">${esc(COPY.consent.introParent)}</p>
${childCard({ name: AN, messages: G("05/11/2026"), portal: W("17/12/2026"), dataUse: G("05/11/2026"), messagesMode: "flip", portalMode: "confirm", confirmHref: ctx.href("portal-consent-confirm"), notice: { kind: "warn", text: COPY.consent.hiddenNotice } })}
${childCard({ name: BINH, messages: W("10/12/2026"), portal: G("05/11/2026"), dataUse: G("05/11/2026"), messagesMode: "flip", portalMode: "confirm", confirmHref: ctx.href("portal-consent-confirm") })}</div>
<div class="toast" role="status">${esc(fmt(COPY.confirm.afterToast, { name: AN }))}</div>`);

const lastChildBody = (ctx: Ctx) => `<div class="stack">${backLink(ctx)}<h1>${esc(COPY.consent.title)}</h1><p class="small muted">${esc(COPY.consent.introParent)}</p>
${childCard({ name: AN, messages: G("05/11/2026"), portal: G("05/11/2026"), dataUse: G("05/11/2026"), messagesMode: "flip", portalMode: "confirm", confirmHref: ctx.href("portal-consent-confirm-last") })}</div>`;

const portalConfirmLast = (ctx: Ctx) =>
  portalShell(ctx, COPY.consent.title, "more", lastChildBody(ctx), {
    modal: confirmDialog(ctx, { name: AN, last: true, ok: ctx.href("portal-signed-out"), cancel: ctx.href("portal-consent-one") }),
  });

const portalConsentOne = (ctx: Ctx) => portalShell(ctx, COPY.consent.title, "more", lastChildBody(ctx));

const signedOut = (text: string) => (ctx: Ctx) => `${head(ctx, COPY.signedOut.title)}${strip(ctx)}
<div class="p-wrap"><header class="p-head"><span class="p-logo" aria-hidden="true">A</span><strong>${esc(COPY.center)}</strong></header>
<main class="p-main"><div class="sign-card stack"><h1>${esc(COPY.signedOut.title)}</h1>
<p class="notice notice-info" role="status">${esc(text)}</p>
<div class="field"><label class="label" for="phone">${esc(COPY.signedOut.phone)}</label><input class="input" id="phone" inputmode="tel" placeholder="${esc(COPY.signedOut.phonePlaceholder)}"></div>
<button type="button" class="btn btn-primary btn-block">${esc(COPY.signedOut.send)}</button></div></main></div>${tail(ctx)}`;

const portalStudent = (ctx: Ctx) =>
  portalShell(ctx, COPY.consent.title, "more", `<div class="stack">${backLink(ctx)}<h1>${esc(COPY.consent.title)}</h1><p class="small muted">${esc(COPY.consent.introStudent)}</p>
<p class="notice notice-info">${esc(COPY.consent.adultYou)} ${esc(COPY.consent.adultYouParents)}</p>
${childCard({ name: CHI, self: true, messages: G("02/10/2026"), portal: G("02/10/2026"), dataUse: G("02/10/2026"), messagesMode: "flip", portalMode: "confirm", confirmHref: ctx.href("portal-consent-confirm-student") })}</div>`);

const portalConfirmStudent = (ctx: Ctx) =>
  portalShell(ctx, COPY.consent.title, "more", portalStudent(ctx).match(/<main[^>]*>([\s\S]*)<\/main>/)![1], {
    modal: confirmDialog(ctx, { self: true, last: true, name: CHI, ok: ctx.href("portal-signed-out-student"), cancel: ctx.href("portal-consent-student") }),
  });

const portalAdultChild = (ctx: Ctx) =>
  portalShell(ctx, COPY.consent.title, "more", `<div class="stack">${backLink(ctx)}<h1>${esc(COPY.consent.title)}</h1><p class="small muted">${esc(COPY.consent.introParent)}</p>
${childCard({ name: AN, messages: G("05/11/2026"), portal: G("05/11/2026"), dataUse: G("05/11/2026"), messagesMode: "flip", portalMode: "confirm", confirmHref: ctx.href("portal-consent-confirm") })}
${childCard({ name: CHI, badge: COPY.consent.adultBadge, messages: G("02/10/2026"), portal: W("12/12/2026"), dataUse: G("02/10/2026"), messagesMode: "fixed", portalMode: "fixed", notice: { kind: "info", text: `${COPY.consent.adultReadOnlyParent} ${COPY.consent.hiddenNoticeParentOfAdult}` } })}</div>`);

// ---- staff pages

function staffShell(ctx: Ctx, title: string, crumbs: string, body: string): string {
  return `${head(ctx, title)}${strip(ctx)}
<div class="s-wrap"><aside class="s-side"><div class="s-brand"><span class="p-logo" aria-hidden="true">A</span>${esc(COPY.center)}</div>
<nav class="s-nav" aria-label="Điều hướng chính">${COPY.staff.nav.map((n, i) => `<a href="${ctx.href("staff-student")}"${i === 1 ? ' aria-current="page"' : ""}>${esc(n)}</a>`).join("")}</nav></aside>
<div><header class="s-top"><div class="row"><label class="small muted" for="branch">${esc(COPY.staff.branch)}</label><select class="select" id="branch"><option>${esc(COPY.staff.allBranches)}</option></select></div><span class="small muted">Chủ trung tâm (Mẫu)</span></header>
<main class="s-main" id="main"><p class="crumbs muted">${crumbs}</p>${body}</main></div></div>${tail(ctx)}`;
}

const crumbs = (ctx: Ctx, last: string) => `<a href="${ctx.href("staff-student")}">${esc(COPY.staff.crumbStudents)}</a> / <a href="${ctx.href("staff-student")}">Học viên ${esc(AN)}</a>${last ? ` / ${esc(last)}` : ""}`;

type HistRow = { scope: string; decision: "granted" | "withdrawn"; date: string; by: "parent" | "student" | "staff"; via: "portal" | "staff"; note?: string; who?: string };

const chipOf = (d: "granted" | "withdrawn") => `<span class="chip ${d === "granted" ? "chip-granted" : "chip-withdrawn"}">${esc(d === "granted" ? "Đã đồng ý" : "Đã rút lại")}</span>`;
const decisionRow = (r: HistRow, withScope = true) => `<tr>${withScope ? `<td>${esc(r.scope)}</td>` : ""}<td>${chipOf(r.decision)}</td><td>${esc(r.date)}</td><td>${esc(COPY.staff.by[r.by])}<div class="who">${esc(r.who ? fmt(COPY.staff.recordedBy, { name: r.who }) : COPY.staff.via[r.via])}</div></td><td>${r.note ? esc(r.note) : `<span class="muted">${esc(COPY.staff.noNote)}</span>`}</td></tr>`;

const staffStudent = (ctx: Ctx) => {
  const N = COPY.scopeNames;
  const latest: HistRow[] = [
    { scope: N.messages, decision: "withdrawn", date: "10/12/2026", by: "staff", via: "staff", who: "Nhân viên Mẫu 1", note: "Phụ huynh gọi điện ngày 10/12 xin ngừng nhận tin nhắn Zalo." },
    { scope: N.portal, decision: "withdrawn", date: "15/12/2026", by: "parent", via: "portal" },
    { scope: N.data_use, decision: "granted", date: "05/11/2026", by: "parent", via: "portal" },
  ];
  const history: HistRow[] = [
    { scope: N.portal, decision: "withdrawn", date: "15/12/2026", by: "parent", via: "portal" },
    { scope: N.messages, decision: "withdrawn", date: "10/12/2026", by: "staff", via: "staff", who: "Nhân viên Mẫu 1", note: "Phụ huynh gọi điện ngày 10/12 xin ngừng nhận tin nhắn Zalo." },
    { scope: N.messages, decision: "granted", date: "05/11/2026", by: "parent", via: "portal" },
    { scope: N.portal, decision: "granted", date: "05/11/2026", by: "parent", via: "portal" },
    { scope: N.data_use, decision: "granted", date: "05/11/2026", by: "parent", via: "portal" },
  ];
  const head3 = (first: boolean) => `<tr>${first ? `<th scope="col">${esc(COPY.staff.scope)}</th>` : ""}<th scope="col">${esc(COPY.staff.decision)}</th><th scope="col">${esc(COPY.staff.date)}</th><th scope="col">${esc(COPY.staff.decidedBy)}</th><th scope="col">${esc(COPY.staff.note)}</th></tr>`;
  return staffShell(ctx, `${COPY.staff.consent} – Học viên ${AN}`, crumbs(ctx, ""), `<div class="row" style="justify-content:space-between;flex-wrap:wrap"><div><h1>Học viên ${esc(AN)}</h1><p class="small muted">Đang học · Chi nhánh 1 · Phụ huynh: Phụ huynh Mẫu 1</p></div></div>
<section class="card" aria-labelledby="consent-title"><div class="card-h row" style="justify-content:space-between;flex-wrap:wrap"><h2 id="consent-title">${esc(COPY.staff.consent)}</h2><a class="btn btn-sm btn-primary" href="${ctx.href("staff-consent-form")}">${esc(COPY.staff.record)}</a></div>
<div class="card-b stack"><p class="notice notice-warn">${esc(COPY.staff.portalWithdrawnAlert)}</p>
<div class="tbl-wrap"><table class="tbl"><thead>${head3(true)}</thead><tbody>${latest.map((r) => decisionRow(r)).join("")}</tbody></table></div>
<div class="stack-sm"><h2>${esc(COPY.staff.history)}</h2><p class="hint">${esc(COPY.staff.historyNote)}</p></div>
<div class="tbl-wrap"><table class="tbl"><thead>${head3(true)}</thead><tbody>${history.map((r) => decisionRow(r)).join("")}</tbody></table></div></div></section>`);
};

const staffForm = (error: boolean) => (ctx: Ctx) => {
  const F = COPY.staff.form;
  const noteId = "note";
  return staffShell(ctx, F.title, crumbs(ctx, COPY.staff.consent), `<h1>${esc(F.title)}</h1>
<form class="card" data-consent-form${error ? " data-show-error" : ""} novalidate><div class="card-b stack" style="max-width:40rem">
<fieldset class="opts"><legend class="label">${esc(F.scopes)}</legend>
${(["messages", "portal", "data_use"] as const).map((k, i) => `<label class="opt"><input type="checkbox" name="scope" value="${k}"${i < 2 ? " checked" : ""}>${esc(COPY.scopeNames[k])}</label>`).join("")}</fieldset>
<fieldset class="opts"><legend class="label">${esc(F.decision)}</legend>
<label class="opt"><input type="radio" name="decision" value="granted"${error ? "" : " checked"}>${esc(F.granted)}</label>
<label class="opt"><input type="radio" name="decision" value="withdrawn"${error ? " checked" : ""}>${esc(F.withdrawn)}</label></fieldset>
<div class="field"><label class="label" for="by">${esc(F.givenBy)}</label><select class="select" id="by"><option>Phụ huynh Mẫu 1</option><option>Phụ huynh Mẫu 2</option></select></div>
<div class="field"><label class="label" for="${noteId}">${esc(F.note)} <span class="req" data-note-star${error ? "" : " hidden"} aria-hidden="true">*</span></label>
<textarea class="textarea" id="${noteId}" name="note" maxlength="500" aria-describedby="note-hint note-error"${error ? ' aria-invalid="true"' : ""}></textarea>
<div class="row" style="align-items:flex-start;justify-content:space-between"><p class="hint" id="note-hint">${esc(F.noteHint)}</p><span class="counter" data-count>0/500</span></div>
<p class="err" id="note-error" data-note-error role="alert"${error ? "" : " hidden"}>${ICONS.alert}<span>${esc(F.noteError)}</span></p></div>
<div class="row" style="justify-content:flex-end;flex-wrap:wrap"><a class="btn" href="${ctx.href("staff-student")}">${esc(F.cancel)}</a><button type="submit" class="btn btn-primary">${esc(F.save)}</button></div>
</div></form>`);
};

// ---------------------------------------------------------------- page list

export const PAGES: PageDef[] = [
  { id: "portal-more", group: "portal", label: "Thêm: có mục “Cài đặt đồng ý”", html: portalMore },
  { id: "portal-consent", group: "portal", label: "Phụ huynh, hai học viên", html: portalConsent },
  { id: "portal-consent-confirm", group: "portal", label: "Xác nhận rút lại cổng thông tin", html: portalConfirm },
  { id: "portal-consent-after", group: "portal", label: "Sau khi rút lại (còn học viên khác)", html: portalAfter },
  { id: "portal-consent-one", group: "portal", label: "Phụ huynh, một học viên", html: portalConsentOne },
  { id: "portal-consent-confirm-last", group: "portal", label: "Xác nhận rút lại, học viên cuối cùng", html: portalConfirmLast },
  { id: "portal-signed-out", group: "portal", label: "Đã đăng xuất (phụ huynh)", html: signedOut(COPY.signedOut.parent) },
  { id: "portal-consent-student", group: "portal", label: "Học viên từ 18 tuổi", html: portalStudent },
  { id: "portal-consent-confirm-student", group: "portal", label: "Học viên từ 18 tuổi: xác nhận rút lại", html: portalConfirmStudent },
  { id: "portal-signed-out-student", group: "portal", label: "Đã đăng xuất (học viên)", html: signedOut(COPY.signedOut.student) },
  { id: "portal-consent-adult-child", group: "portal", label: "Phụ huynh xem học viên từ 18 tuổi", html: portalAdultChild },
  { id: "staff-student", group: "staff", label: "Hồ sơ học viên: mục Xác nhận đồng ý", html: staffStudent },
  { id: "staff-consent-form", group: "staff", label: "Biểu mẫu ghi nhận xác nhận", html: staffForm(false) },
  { id: "staff-consent-form-error", group: "staff", label: "Biểu mẫu: thiếu ghi chú", html: staffForm(true) },
];

/** Pages as { relative file path: html }. `base` is the demo's base path ("" or "/repo"). */
export function consentDemoPages(base: string): Record<string, string> {
  const root = `${base}/${CONSENT_DEMO_DIR}`;
  const out: Record<string, string> = {};
  for (const p of PAGES) {
    const ctx: Ctx = { base, href: (id) => `${root}/${id}`, current: p.id };
    out[`${CONSENT_DEMO_DIR}/${p.id}.html`] = p.html(ctx);
  }
  return out;
}

/** Writes the pages and their stylesheet and script into the demo site folder. */
export function writeConsentDemo(outDir: string, base: string) {
  for (const [rel, html] of Object.entries(consentDemoPages(base))) {
    const file = path.join(outDir, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, html);
  }
  for (const f of ["consent.css", "consent.js"]) {
    cpSync(path.join(import.meta.dirname, "demo", f), path.join(outDir, `consent-demo.${f.split(".")[1]}`));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const out = path.resolve(arg("out") ?? "consent-demo-preview");
  writeConsentDemo(out, (arg("base") ?? "").replace(/\/+$/, ""));
  console.log(`Wrote ${PAGES.length} pages to ${out}/${CONSENT_DEMO_DIR}/`);
}
