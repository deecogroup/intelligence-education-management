// Design-only pages for #163 "Cần duyệt" (the owner's approval inbox on the phone) in the clickable demo (ADR 0015).
//
// These screens are NOT in the app yet: the owner approves the design in the demo first. They are plain static pages
// (no app code, no database), written into the demo site by build-demo.mts under /design/163/, with only generated,
// obviously fake sample data. All Vietnamese text is in the COPY table below: when the screens are built, it moves
// to messages/vi.json (namespace ownerApprovals) key by key. Styles: demo/consent.css (shared tokens) + demo/approvals.css.
//
//   tsx scripts/design/demo-approvals.mts --out=<dir> [--base=/repo-name]   (writes the pages, for a quick look)
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const APPROVALS_DEMO_DIR = "design/163";

// ---------------------------------------------------------------- copy (Vietnamese; glossary terms)

const COPY = {
  strip: "Bản thiết kế đề xuất (#163), chưa có trong ứng dụng. Dữ liệu mẫu, không lưu.",
  stripMenu: "Xem các màn hình khác",
  stripBack: "Về trang chọn vai trò",
  groupList: "Danh sách",
  groupDetail: "Chi tiết và quyết định",
  groupState: "Kết quả và trạng thái khác",
  center: "Trung tâm Mẫu A",
  owner: "Chủ trung tâm (Mẫu)",
  manager: "Quản lý chi nhánh (Mẫu)",
  menu: "Mở menu",
  nav: ["Tổng quan", "Cần duyệt", "Học viên", "Ghi danh", "Lớp học", "Học phí", "Tin nhắn", "Cài đặt"],
  navBack: "Điều hướng chính",
  title: "Cần duyệt",
  waiting: "{n} việc đang chờ bạn",
  branchLabel: "Chi nhánh",
  allBranches: "Tất cả chi nhánh",
  filterAll: "Tất cả",
  filterLabel: "Lọc theo loại",
  oldestFirst: "Việc chờ lâu nhất ở trên cùng.",
  types: {
    discount: "Giảm giá",
    refund: "Hoàn học phí",
    commission_statement: "Bảng hoa hồng",
    pay_statement: "Phiếu lương",
    promotion_draft: "Ưu đãi",
  },
  by: "Người đề xuất",
  byCreated: "Người tạo",
  branch: "Chi nhánh",
  when: "Gửi lúc",
  moreOnDesktop: "Còn việc khác. Mở trên máy tính để xem đầy đủ.",
  back: "Cần duyệt",
  // item detail
  d: {
    student: "Học viên",
    course: "Khóa học",
    listPrice: "Học phí gốc",
    requested: "Số tiền giảm đề xuất",
    after: "Học phí sau giảm",
    reason: "Lý do",
    requestedBy: "Người đề xuất",
    amountRefund: "Số tiền hoàn",
    paid: "Đã đóng",
    attended: "Đã học",
    month: "Tháng",
    base: "Số tiền tính hoa hồng",
    people: "Số người nhận",
    total: "Tổng hoa hồng",
    payTotal: "Tổng lương",
    teachers: "Số giáo viên",
    period: "Kỳ lương",
    offer: "Ưu đãi",
    value: "Mức giảm",
    valid: "Thời gian áp dụng",
    scope: "Áp dụng tại",
    limit: "Số lượt dùng tối đa",
    combinable: "Cộng dồn",
    no: "Không",
    statusNote: "Bản nháp. Chưa có hiệu lực cho đến khi bạn kích hoạt.",
  },
  a: {
    approve: "Duyệt",
    approveAmount: "Duyệt {amount}",
    approveRefund: "Duyệt hoàn tiền",
    approveCommission: "Duyệt bảng hoa hồng",
    approvePay: "Duyệt phiếu lương",
    activate: "Kích hoạt ưu đãi",
    change: "Sửa số tiền",
    decline: "Từ chối",
    desktopOnly: "Muốn sửa số liệu, mở trên máy tính.",
    cannotDecline: "Bảng này chỉ duyệt được. Nếu chưa đúng, nhờ kế toán tạo lại.",
    promoNote: "Muốn sửa nội dung ưu đãi, mở trên máy tính.",
    cancel: "Hủy",
  },
  sheetChange: {
    title: "Sửa số tiền giảm",
    hint: "Chỉ được giảm số tiền, không tăng. Đề xuất ban đầu: {amount}.",
    label: "Số tiền giảm mới (₫)",
    error: "Số tiền mới phải lớn hơn 0 và không lớn hơn {amount}.",
    submit: "Duyệt với số tiền này",
  },
  sheetDecline: {
    title: "Từ chối đề xuất",
    label: "Ghi chú cho người đề xuất",
    hint: "Ví dụ: Chưa đủ điều kiện giảm giá, vui lòng gặp quản lý.",
    error: "Vui lòng nhập ghi chú khi từ chối.",
    submit: "Từ chối",
  },
  sheetRefund: {
    title: "Duyệt hoàn học phí",
    intro: "Chọn cách hoàn và ngày hoàn tiền cho học viên.",
    method: "Hình thức hoàn",
    methods: ["Chuyển khoản", "Tiền mặt"],
    date: "Ngày hoàn",
    submit: "Duyệt hoàn tiền",
  },
  // result states
  done: {
    approved: "Đã duyệt",
    approvedDiscount: "Đã duyệt giảm giá {amount} cho học viên An (Mẫu).",
    changed: "Đã duyệt với số tiền mới",
    changedText: "Đã duyệt giảm giá {amount} (đề xuất {old}) cho học viên An (Mẫu).",
    declined: "Đã từ chối",
    declinedText: "Đã từ chối đề xuất. Ghi chú của bạn được gửi cho người đề xuất.",
    activated: "Đã kích hoạt",
    activatedText: "Ưu đãi “Ưu đãi tựu trường (Mẫu)” đang áp dụng từ hôm nay.",
    next: "Việc tiếp theo",
    remaining: "Còn {n} việc đang chờ.",
    toList: "Về danh sách",
  },
  empty: { title: "Không có việc nào cần duyệt", text: "Khi có đề xuất mới, bạn sẽ thấy ở đây.", action: "Về trang tổng quan" },
  empty_filter: "Không có việc loại này đang chờ.",
  noAccess: { title: "Bạn không có quyền xem trang này", text: "Chỉ chủ trung tâm duyệt các việc này. Nếu cần, vui lòng liên hệ chủ trung tâm.", action: "Về trang tổng quan" },
};

const fmt = (s: string, vars: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ""));

// ---------------------------------------------------------------- sample data (generated, fake)

type Type = keyof typeof COPY.types;
type Item = {
  id: string; type: Type; title: string; sub: string; branch: string; by: string; when: string; amount: string; amountLabel: string; detail: string;
};

// Oldest first, as the list is sorted.
const ITEMS: Item[] = [
  { id: "refund", type: "refund", title: "Hoàn học phí cho học viên Bình (Mẫu)", sub: "Khóa Tiếng Anh Mẫu B1", branch: "Chi nhánh 2", by: "Kế toán Mẫu 1", when: "14/12/2026 16:40", amount: "3.600.000 ₫", amountLabel: "Số tiền hoàn", detail: "detail-refund" },
  { id: "commission", type: "commission_statement", title: "Bảng hoa hồng tháng 11/2026", sub: "4 nhân viên tư vấn", branch: "Chi nhánh 1", by: "Kế toán Mẫu 1", when: "15/12/2026 08:05", amount: "18.450.000 ₫", amountLabel: "Tổng hoa hồng", detail: "detail-commission" },
  { id: "discount", type: "discount", title: "Giảm giá cho học viên An (Mẫu)", sub: "Khóa Tiếng Anh Mẫu A1", branch: "Chi nhánh 1", by: "Tư vấn viên Mẫu 1", when: "15/12/2026 09:15", amount: "1.200.000 ₫", amountLabel: "Số tiền giảm", detail: "detail-discount" },
  { id: "pay", type: "pay_statement", title: "Phiếu lương tháng 11/2026", sub: "9 giáo viên", branch: "Chi nhánh 2", by: "Kế toán Mẫu 1", when: "16/12/2026 10:30", amount: "42.300.000 ₫", amountLabel: "Tổng lương", detail: "detail-pay" },
  { id: "discount2", type: "discount", title: "Giảm giá cho học viên Chi (Mẫu)", sub: "Khóa Tiếng Anh Mẫu A2", branch: "Chi nhánh 2", by: "Tư vấn viên Mẫu 2", when: "17/12/2026 14:20", amount: "500.000 ₫", amountLabel: "Số tiền giảm", detail: "detail-discount" },
  { id: "refund2", type: "refund", title: "Hoàn học phí cho học viên Dũng (Mẫu)", sub: "Khóa Tiếng Anh Mẫu A1", branch: "Chi nhánh 1", by: "Kế toán Mẫu 2", when: "17/12/2026 15:05", amount: "2.100.000 ₫", amountLabel: "Số tiền hoàn", detail: "detail-refund" },
  { id: "promo", type: "promotion_draft", title: "Ưu đãi tựu trường (Mẫu)", sub: "Giảm 10% học phí", branch: "Tất cả chi nhánh", by: "Quản lý Mẫu 1", when: "18/12/2026 08:50", amount: "10%", amountLabel: "Mức giảm", detail: "detail-promotion" },
];
const TYPE_ORDER: Type[] = ["discount", "refund", "commission_statement", "pay_statement", "promotion_draft"];
const countOf = (t?: Type) => ITEMS.filter((i) => !t || i.type === t).length;

// ---------------------------------------------------------------- html helpers

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const svg = (d: string) => `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICONS = {
  chevron: svg('<path d="m9 6 6 6-6 6"/>'),
  back: svg('<path d="m15 6-6 6 6 6"/>'),
  menu: svg('<path d="M4 6h16M4 12h16M4 18h16"/>'),
  check: svg('<path d="m5 12 5 5 9-10"/>'),
  x: svg('<path d="M6 6l12 12M18 6 6 18"/>'),
  inbox: svg('<path d="M3 13h5l1 3h6l1-3h5"/><path d="M5 5h14l2 8v6H3v-6z"/>'),
  lock: svg('<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>'),
  alert: svg('<circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/>'),
};

type PageDef = { id: string; group: "list" | "detail" | "state"; label: string; html: (ctx: Ctx) => string };
type Ctx = { base: string; href: (id: string) => string; current: string };

const head = (ctx: Ctx, title: string) => `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)}</title>
<link rel="stylesheet" href="${ctx.base}/consent-demo.css">
<link rel="stylesheet" href="${ctx.base}/approvals-demo.css">
</head>
<body class="cd">`;

const tail = (ctx: Ctx) => `<script src="${ctx.base}/approvals-demo.js"></script>
</body>
</html>
`;

function strip(ctx: Ctx): string {
  const li = (p: PageDef) => `<li${p.id === ctx.current ? ' aria-current="page"' : ""}><a href="${ctx.href(p.id)}">${esc(p.label)}</a></li>`;
  const group = (g: PageDef["group"], name: string) => `<li class="grp">${esc(name)}</li>${PAGES.filter((p) => p.group === g).map(li).join("")}`;
  return `<div class="cd-strip"><details><summary>${esc(COPY.strip)} ${esc(COPY.stripMenu)}</summary><ul>
${group("list", COPY.groupList)}${group("detail", COPY.groupDetail)}${group("state", COPY.groupState)}
<li class="grp"><a href="${ctx.base}/">${esc(COPY.stripBack)}</a></li></ul></details></div>`;
}

/** Owner shell: sidebar on a desktop, a top bar on a phone. `who` is the signed-in role shown in the corner. */
function shell(ctx: Ctx, title: string, body: string, opts: { who?: string; owner?: boolean; modal?: string } = {}): string {
  const owner = opts.owner !== false;
  const nav = COPY.nav.filter((n, i) => owner || i !== 1);
  return `${head(ctx, title)}${strip(ctx)}
<div class="ap-wrap"><aside class="s-side"><div class="s-brand"><span class="p-logo" aria-hidden="true">A</span>${esc(COPY.center)}</div>
<nav class="s-nav" aria-label="${esc(COPY.navBack)}">${nav.map((n) => `<a href="${ctx.href("inbox")}"${n === COPY.title ? ' aria-current="page"' : ""}>${esc(n)}${n === COPY.title ? `<span class="badge">${countOf()}</span>` : ""}</a>`).join("")}</nav></aside>
<div><header class="ap-top"><a class="ap-menu" href="${ctx.href("inbox")}" aria-label="${esc(COPY.menu)}">${ICONS.menu}</a><div class="grow"><strong>${esc(COPY.center)}</strong><span class="small muted">${esc(opts.who ?? COPY.owner)}</span></div></header>
<div class="ap-top-d"><span></span><span class="small muted">${esc(opts.who ?? COPY.owner)}</span></div>
<main class="ap-main" id="main">${body}</main></div></div>${opts.modal ?? ""}${tail(ctx)}`;
}

// ---- list

const typeChip = (t: Type) => `<span class="ap-type t-${t}">${esc(COPY.types[t])}</span>`;

function itemRow(ctx: Ctx, i: Item): string {
  return `<li><a class="ap-item" href="${ctx.href(i.detail)}">
<div class="body">${typeChip(i.type)}<span class="title">${esc(i.title)}</span>
<span class="meta">${esc(i.branch)} · ${esc(i.by)}</span><span class="meta">${esc(i.when)}</span></div>
<div class="side"><span class="ap-amount" aria-label="${esc(i.amountLabel)}: ${esc(i.amount)}">${esc(i.amount)}</span><span class="go">${ICONS.chevron}</span></div></a></li>`;
}

function inboxBody(ctx: Ctx, filter?: Type): string {
  const shown = ITEMS.filter((i) => !filter || i.type === filter);
  const chip = (label: string, n: number, active: boolean, href: string) => `<a class="ap-chip" href="${href}"${active ? ' aria-current="true"' : ""}>${esc(label)} <b>${n}</b></a>`;
  return `<div class="ap-head"><h1>${esc(COPY.title)}</h1><p class="small muted">${esc(fmt(COPY.waiting, { n: countOf() }))}. ${esc(COPY.oldestFirst)}</p></div>
<div class="row" style="flex-wrap:wrap"><label class="small muted" for="branch">${esc(COPY.branchLabel)}</label><select class="select" id="branch"><option>${esc(COPY.allBranches)}</option></select></div>
<nav class="ap-chips" aria-label="${esc(COPY.filterLabel)}">${chip(COPY.filterAll, countOf(), !filter, ctx.href("inbox"))}${TYPE_ORDER.map((t) => chip(COPY.types[t], countOf(t), filter === t, ctx.href(t === "refund" ? "inbox-refund" : "inbox"))).join("")}</nav>
<ul class="ap-list">${shown.map((i) => itemRow(ctx, i)).join("")}</ul>
<p class="small muted ap-more">${esc(COPY.moreOnDesktop)}</p>`;
}

const inbox = (ctx: Ctx) => shell(ctx, COPY.title, inboxBody(ctx));
const inboxRefund = (ctx: Ctx) => shell(ctx, COPY.title, inboxBody(ctx, "refund"));

const empty = (ctx: Ctx) =>
  shell(ctx, COPY.title, `<div class="ap-head"><h1>${esc(COPY.title)}</h1></div>
<div class="stack ap-done"><span class="ap-icon nil" aria-hidden="true">${ICONS.inbox}</span><h2>${esc(COPY.empty.title)}</h2><p class="muted">${esc(COPY.empty.text)}</p>
<a class="btn btn-block" style="max-width:20rem" href="${ctx.href("inbox")}">${esc(COPY.empty.action)}</a></div>`);

const noAccess = (ctx: Ctx) =>
  shell(ctx, COPY.noAccess.title, `<div class="stack ap-done ap-lock"><span class="ap-icon nil" aria-hidden="true">${ICONS.lock}</span><h1>${esc(COPY.noAccess.title)}</h1><p class="muted">${esc(COPY.noAccess.text)}</p>
<a class="btn btn-primary btn-block" href="${ctx.href("inbox")}">${esc(COPY.noAccess.action)}</a></div>`, { who: COPY.manager, owner: false });

// ---- detail

const facts = (rows: [string, string][]) => `<dl class="ap-facts">${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>`;

function detail(ctx: Ctx, item: Item, o: { rows: [string, string][]; quote?: string; notice?: string; actions: string; sheet?: string }): string {
  const D = COPY.d;
  const body = `<div class="ap-head"><a class="ap-back" href="${ctx.href("inbox")}">${ICONS.back}${esc(COPY.back)}</a>${typeChip(item.type)}<h1>${esc(item.title)}</h1>
<p class="small muted">${esc(item.sub)}</p><p class="ap-big" aria-label="${esc(item.amountLabel)}: ${esc(item.amount)}">${esc(item.amount)}<span class="small muted" style="font-weight:400"> ${esc(item.amountLabel.toLowerCase())}</span></p></div>
<div class="ap-cols"><div class="stack">
${o.quote ? `<section class="card"><div class="card-b stack-sm"><h2>${esc(D.reason)}</h2><p class="ap-quote">${esc(o.quote)}</p></div></section>` : ""}
<section class="card"><div class="card-b">${facts([[D.requestedBy, item.by], [COPY.branch, item.branch], [COPY.when, item.when], ...o.rows])}</div></section>
${o.notice ? `<p class="notice notice-info">${esc(o.notice)}</p>` : ""}</div>
<div class="ap-actions"><div class="in">${o.actions}</div></div></div>`;
  return shell(ctx, item.title, body, { modal: o.sheet });
}

const A = COPY.a;
const D = COPY.d;
const byId = (id: string) => ITEMS.find((i) => i.id === id)!;

const discountRows: [string, string][] = [[D.student, "An (Mẫu)"], [D.course, "Khóa Tiếng Anh Mẫu A1"], [D.listPrice, "6.000.000 ₫"], [D.after, "4.800.000 ₫"]];
const discountQuote = "Học viên đăng ký cùng em trai, phụ huynh xin giảm theo chính sách anh chị em.";

const discountActions = (ctx: Ctx) => `<a class="btn btn-primary btn-block" href="${ctx.href("done-approved")}">${esc(fmt(A.approveAmount, { amount: "1.200.000 ₫" }))}</a>
<div class="pair"><a class="btn" href="${ctx.href("discount-change")}">${esc(A.change)}</a><a class="btn btn-outline-danger" href="${ctx.href("discount-decline")}">${esc(A.decline)}</a></div>`;

const discountDetail = (ctx: Ctx, sheet?: string) => detail(ctx, byId("discount"), { rows: discountRows, quote: discountQuote, actions: discountActions(ctx), sheet });

const sheet = (title: string, inner: string, id = "dlg") => `<div class="scrim"><div class="dialog" role="dialog" aria-modal="true" aria-labelledby="${id}-title"><h2 id="${id}-title">${esc(title)}</h2>${inner}</div></div>`;

const errP = (id: string, text: string, shown: boolean) => `<p class="err" id="${id}" data-err role="alert"${shown ? "" : " hidden"}>${ICONS.alert}<span>${esc(text)}</span></p>`;

const changeSheet = (ctx: Ctx, error: boolean) => sheet(COPY.sheetChange.title, `<form class="stack" data-ap-form="amount" data-max="1200000" data-next="${ctx.href("done-changed")}" novalidate>
<p class="small muted">${esc(fmt(COPY.sheetChange.hint, { amount: "1.200.000 ₫" }))}</p>
<div class="field"><label class="label" for="amount">${esc(COPY.sheetChange.label)}</label>
<input class="input input-money" id="amount" name="amount" inputmode="numeric" autocomplete="off" value="${error ? "1.500.000" : "1.000.000"}" aria-describedby="amount-err"${error ? ' aria-invalid="true"' : ""}>
${errP("amount-err", fmt(COPY.sheetChange.error, { amount: "1.200.000 ₫" }), error)}</div>
<div class="ap-sheet-actions"><button type="submit" class="btn btn-primary btn-block">${esc(COPY.sheetChange.submit)}</button><a class="btn btn-block" href="${ctx.href("detail-discount")}">${esc(A.cancel)}</a></div></form>`, "chg");

const declineSheet = (ctx: Ctx, error: boolean, back: string, next: string, hint = COPY.sheetDecline.hint) => sheet(COPY.sheetDecline.title, `<form class="stack" data-ap-form="note" data-next="${next}" novalidate>
<div class="field"><label class="label" for="note">${esc(COPY.sheetDecline.label)} <span class="req" aria-hidden="true">*</span></label>
<textarea class="textarea" id="note" name="note" maxlength="500" aria-describedby="note-hint note-err"${error ? ' aria-invalid="true"' : ""}></textarea>
<p class="hint" id="note-hint">${esc(hint)}</p>${errP("note-err", COPY.sheetDecline.error, error)}</div>
<div class="ap-sheet-actions"><button type="submit" class="btn btn-danger btn-block">${esc(COPY.sheetDecline.submit)}</button><a class="btn btn-block" href="${back}">${esc(A.cancel)}</a></div></form>`, "dec");

const refundRows: [string, string][] = [[D.student, "Bình (Mẫu)"], [D.course, "Khóa Tiếng Anh Mẫu B1"], [D.paid, "7.200.000 ₫"], [D.attended, "12 / 24 buổi"]];
const refundQuote = "Gia đình chuyển nơi ở, xin hoàn học phí các buổi chưa học.";
const refundActions = (ctx: Ctx) => `<a class="btn btn-primary btn-block" href="${ctx.href("refund-approve")}">${esc(A.approveRefund)}</a>
<a class="btn btn-outline-danger btn-block" href="${ctx.href("refund-decline")}">${esc(A.decline)}</a>`;
const refundDetail = (ctx: Ctx, s?: string) => detail(ctx, byId("refund"), { rows: refundRows, quote: refundQuote, actions: refundActions(ctx), sheet: s });

const refundApproveSheet = (ctx: Ctx) => sheet(COPY.sheetRefund.title, `<form class="stack" data-ap-form="none" data-next="${ctx.href("done-approved-refund")}" novalidate>
<p class="small muted">${esc(COPY.sheetRefund.intro)}</p>
<div class="field"><label class="label" for="method">${esc(COPY.sheetRefund.method)}</label><select class="select" id="method" name="method" style="min-height:3rem">${COPY.sheetRefund.methods.map((m) => `<option>${esc(m)}</option>`).join("")}</select></div>
<div class="field"><label class="label" for="paidOn">${esc(COPY.sheetRefund.date)}</label><input class="input" id="paidOn" name="paidOn" inputmode="numeric" value="18/12/2026" style="min-height:3rem"></div>
<div class="ap-sheet-actions"><button type="submit" class="btn btn-primary btn-block">${esc(COPY.sheetRefund.submit)}</button><a class="btn btn-block" href="${ctx.href("detail-refund")}">${esc(A.cancel)}</a></div></form>`, "rf");

const commissionDetail = (ctx: Ctx) => detail(ctx, byId("commission"), {
  rows: [[D.month, "11/2026"], [D.base, "246.000.000 ₫"], [D.people, "4"]],
  notice: A.cannotDecline,
  actions: `<a class="btn btn-primary btn-block" href="${ctx.href("done-approved-commission")}">${esc(A.approveCommission)}</a><p class="note">${esc(A.desktopOnly)}</p>`,
});

const payDetail = (ctx: Ctx) => detail(ctx, byId("pay"), {
  rows: [[D.period, "11/2026"], [D.teachers, "9"], [D.payTotal, "42.300.000 ₫"]],
  notice: A.cannotDecline,
  actions: `<a class="btn btn-primary btn-block" href="${ctx.href("done-approved-pay")}">${esc(A.approvePay)}</a><p class="note">${esc(A.desktopOnly)}</p>`,
});

const promoDetail = (ctx: Ctx) => detail(ctx, byId("promo"), {
  rows: [[D.offer, "Ưu đãi tựu trường (Mẫu)"], [D.value, "Giảm 10% học phí"], [D.valid, "01/01/2027 – 31/01/2027"], [D.scope, "Tất cả chi nhánh"], [D.limit, "50"], [D.combinable, D.no]],
  notice: D.statusNote,
  actions: `<a class="btn btn-primary btn-block" href="${ctx.href("done-activated")}">${esc(A.activate)}</a><p class="note">${esc(A.promoNote)}</p>`,
});

// ---- result

function done(ctx: Ctx, o: { title: string; text: string; kind: "ok" | "no" }): string {
  return shell(ctx, o.title, `<div class="stack ap-done"><span class="ap-icon ${o.kind}" aria-hidden="true" role="img">${o.kind === "ok" ? ICONS.check : ICONS.x}</span>
<div class="stack-sm" role="status"><h1>${esc(o.title)}</h1><p class="muted">${esc(o.text)}</p><p class="small muted">${esc(fmt(COPY.done.remaining, { n: countOf() - 1 }))}</p></div>
<div class="stack-sm" style="width:100%;max-width:20rem"><a class="btn btn-primary btn-block" style="min-height:3.25rem" href="${ctx.href("inbox")}">${esc(COPY.done.next)}</a><a class="btn btn-block" href="${ctx.href("inbox")}">${esc(COPY.done.toList)}</a></div></div>`);
}

// ---------------------------------------------------------------- page list

export const PAGES: PageDef[] = [
  { id: "inbox", group: "list", label: "Danh sách (điện thoại và máy tính)", html: inbox },
  { id: "inbox-refund", group: "list", label: "Danh sách, lọc theo “Hoàn học phí”", html: inboxRefund },
  { id: "detail-discount", group: "detail", label: "Giảm giá: duyệt, sửa số tiền, từ chối", html: (c) => discountDetail(c) },
  { id: "discount-change", group: "detail", label: "Giảm giá: sửa số tiền", html: (c) => discountDetail(c, changeSheet(c, false)) },
  { id: "discount-change-error", group: "detail", label: "Giảm giá: số tiền lớn hơn đề xuất", html: (c) => discountDetail(c, changeSheet(c, true)) },
  { id: "discount-decline", group: "detail", label: "Giảm giá: từ chối kèm ghi chú", html: (c) => discountDetail(c, declineSheet(c, false, c.href("detail-discount"), c.href("done-declined"))) },
  { id: "discount-decline-error", group: "detail", label: "Giảm giá: thiếu ghi chú", html: (c) => discountDetail(c, declineSheet(c, true, c.href("detail-discount"), c.href("done-declined"))) },
  { id: "detail-refund", group: "detail", label: "Hoàn học phí: duyệt hoặc từ chối", html: (c) => refundDetail(c) },
  { id: "refund-approve", group: "detail", label: "Hoàn học phí: chọn hình thức và ngày", html: (c) => refundDetail(c, refundApproveSheet(c)) },
  { id: "refund-decline", group: "detail", label: "Hoàn học phí: từ chối kèm ghi chú", html: (c) => refundDetail(c, declineSheet(c, false, c.href("detail-refund"), c.href("done-declined"), "Ví dụ: Chưa đủ giấy tờ, vui lòng bổ sung.")) },
  { id: "detail-commission", group: "detail", label: "Bảng hoa hồng: chỉ duyệt", html: commissionDetail },
  { id: "detail-pay", group: "detail", label: "Phiếu lương: chỉ duyệt", html: payDetail },
  { id: "detail-promotion", group: "detail", label: "Ưu đãi nháp: chỉ kích hoạt", html: promoDetail },
  { id: "done-approved", group: "state", label: "Đã duyệt giảm giá", html: (c) => done(c, { kind: "ok", title: COPY.done.approved, text: fmt(COPY.done.approvedDiscount, { amount: "1.200.000 ₫" }) }) },
  { id: "done-changed", group: "state", label: "Đã duyệt với số tiền mới", html: (c) => done(c, { kind: "ok", title: COPY.done.changed, text: fmt(COPY.done.changedText, { amount: "1.000.000 ₫", old: "1.200.000 ₫" }) }) },
  { id: "done-declined", group: "state", label: "Đã từ chối", html: (c) => done(c, { kind: "no", title: COPY.done.declined, text: COPY.done.declinedText }) },
  { id: "done-approved-refund", group: "state", label: "Đã duyệt hoàn học phí", html: (c) => done(c, { kind: "ok", title: COPY.done.approved, text: "Đã duyệt hoàn 3.600.000 ₫ cho học viên Bình (Mẫu), chuyển khoản ngày 18/12/2026." }) },
  { id: "done-approved-commission", group: "state", label: "Đã duyệt bảng hoa hồng", html: (c) => done(c, { kind: "ok", title: COPY.done.approved, text: "Đã duyệt bảng hoa hồng tháng 11/2026 của Chi nhánh 1." }) },
  { id: "done-approved-pay", group: "state", label: "Đã duyệt phiếu lương", html: (c) => done(c, { kind: "ok", title: COPY.done.approved, text: "Đã duyệt phiếu lương tháng 11/2026 của Chi nhánh 2." }) },
  { id: "done-activated", group: "state", label: "Đã kích hoạt ưu đãi", html: (c) => done(c, { kind: "ok", title: COPY.done.activated, text: COPY.done.activatedText }) },
  { id: "empty", group: "state", label: "Không còn việc nào", html: empty },
  { id: "no-access", group: "state", label: "Không có quyền (quản lý chi nhánh)", html: noAccess },
];

/** Pages as { relative file path: html }. `base` is the demo's base path ("" or "/repo"). */
export function approvalsDemoPages(base: string): Record<string, string> {
  const root = `${base}/${APPROVALS_DEMO_DIR}`;
  const out: Record<string, string> = {};
  for (const p of PAGES) {
    const ctx: Ctx = { base, href: (id) => `${root}/${id}`, current: p.id };
    out[`${APPROVALS_DEMO_DIR}/${p.id}.html`] = p.html(ctx);
  }
  return out;
}

/** Writes the pages and their stylesheets and script into the demo site folder. */
export function writeApprovalsDemo(outDir: string, base: string) {
  for (const [rel, html] of Object.entries(approvalsDemoPages(base))) {
    const file = path.join(outDir, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, html);
  }
  const demo = path.join(import.meta.dirname, "demo");
  cpSync(path.join(demo, "consent.css"), path.join(outDir, "consent-demo.css"));
  cpSync(path.join(demo, "approvals.css"), path.join(outDir, "approvals-demo.css"));
  cpSync(path.join(demo, "approvals.js"), path.join(outDir, "approvals-demo.js"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const out = path.resolve(arg("out") ?? "approvals-demo-preview");
  writeApprovalsDemo(out, (arg("base") ?? "").replace(/\/+$/, ""));
  console.log(`Wrote ${PAGES.length} pages to ${out}/${APPROVALS_DEMO_DIR}/`);
}
