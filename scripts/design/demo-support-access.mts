// Design-only pages for #185 "Truy cập hỗ trợ" (platform support access, ADR 0027 §12, screens 1-11) in the clickable demo
// (ADR 0015). The owner approves the design here before anything is built. Plain static pages: no app code, no database,
// no form and no request, so nothing here can sign in, ask for access or approve it. All fields are read-only and every
// button is a link to the next design page. Only generated, obviously fake sample data. Text is in COPY below (the real
// screens will move it to messages/vi.json); terms are in docs/content/glossary.md,
// section "Platform support access (#185, ADR 0027)".
//
// The answers to the open questions of ADR 0027 §10 are still the product owner's. Everything that depends on them is in
// POLICY, so a different answer is a change there (and, for question 3, a new design: see the note on POLICY).
//
//   tsx scripts/design/demo-support-access.mts --out=<dir> [--base=/repo-name]   (writes the pages, for a quick look)
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const SUPPORT_ACCESS_DEMO_DIR = "design/185";

// ---------------------------------------------------------------- the open questions (ADR 0027 §10), recommended defaults

export const POLICY = {
  // Q1: the center owner approves every visit; no emergency way round it.
  approvalShort: "Chủ trung tâm duyệt từng phiên.",
  approvalRule:
    "Bộ phận hỗ trợ chỉ xem được dữ liệu sau khi chủ trung tâm duyệt. Mỗi phiên cần một yêu cầu riêng, không gia hạn được.",
  // Q3: no personal data. A different answer also needs new screens, an ADR amendment and passkeys (ADR 0027 §5).
  noPersonalData: "Chỉ xem số liệu và trạng thái. Không có tên, số điện thoại, hồ sơ học viên hay số tiền. Không sửa được gì.",
  visible: [
    "Tổng quan trung tâm: chi nhánh, số lớp theo trạng thái, số tài khoản nhân viên theo vai trò, số học viên hoạt động",
    "Gửi tin nhắn 7 ngày qua: số tin theo loại, trạng thái và mã lỗi",
    "Nhập từ Excel 30 ngày qua: loại dữ liệu, chi nhánh, trạng thái, thời gian, số dòng",
  ],
  hidden: [
    "Họ tên, số điện thoại, email, địa chỉ của bất kỳ ai",
    "Hồ sơ học viên, phụ huynh, giáo viên, điểm danh, nhận xét buổi học",
    "Học phí, thanh toán, lương, hoa hồng và mọi số tiền",
    "Nội dung tin nhắn, ghi chú, tên file, xuất và tải dữ liệu",
  ],
  // Q4: support types the exact subdomain; there is no list of centers.
  findHint: "Nhập đúng địa chỉ riêng của trung tâm. Không có danh sách tất cả trung tâm.",
  // Q6: the center sees a support code, not a name.
  supportCode: "HT-01",
  codeHint: "Trung tâm thấy mã nhân viên hỗ trợ, không thấy họ tên. Khi cần, nền tảng cho biết đó là ai.",
  // Row 76 of docs/decisions/defaults.md (still open) and ADR 0027 §5.
  minutes: [15, 30, 60],
  defaultMinutes: 30,
  lapseHours: 24,
} as const;

// ---------------------------------------------------------------- copy (Vietnamese; glossary terms)

const COPY = {
  strip: "Bản thiết kế đề xuất (#185), chưa có trong ứng dụng. Dữ liệu mẫu, không lưu.",
  stripMenu: "Xem các màn hình khác",
  stripBack: "Về trang chọn vai trò",
  groupAdmin: "Trang hỗ trợ (nhân viên nền tảng)",
  groupVisit: "Trong phiên hỗ trợ",
  groupCenter: "Chủ trung tâm",
  adminTitle: "Trang hỗ trợ",
  signOut: "Đăng xuất",
  center: "Trung tâm Mẫu A",
  subdomain: "trung-tam-mau",
  owner: "Chủ trung tâm (Mẫu)",
  email: "ho-tro-01@nen-tang.example",
  centerNav: ["Hiệu quả kinh doanh", "Cần duyệt", "Học viên", "Lớp học", "Học phí", "Cài đặt"],
  settingsNav: ["Quy định của trung tâm", "Truy cập hỗ trợ", "Nhật ký thao tác"],
  signIn: {
    title: "Đăng nhập trang hỗ trợ",
    intro: "Dành cho nhân viên hỗ trợ của nền tảng. Nhân viên trung tâm đăng nhập tại địa chỉ riêng của trung tâm.",
    email: "Email",
    password: "Mật khẩu",
    code: "Mã xác nhận",
    codeHint: "6 chữ số trong ứng dụng tạo mã trên điện thoại.",
    submit: "Đăng nhập",
    error: "Email, mật khẩu hoặc mã xác nhận không đúng. Vui lòng thử lại.",
    locked:
      "Có quá nhiều lần thử đăng nhập. Vui lòng đợi 15 phút rồi thử lại. Nếu vẫn không được, liên hệ người vận hành hệ thống.",
    noReset: "Quên mật khẩu hoặc mất điện thoại: liên hệ người vận hành hệ thống. Không có đặt lại qua email.",
  },
  setup: {
    title: "Thiết lập tài khoản hỗ trợ",
    intro: "Liên kết này dùng một lần và hết hạn sau 30 phút.",
    step1: "Bước 1: Đặt mật khẩu",
    password: "Mật khẩu mới",
    passwordHint: "Từ 14 đến 128 ký tự.",
    step2: "Bước 2: Thêm vào ứng dụng tạo mã",
    step2Hint: "Mở ứng dụng tạo mã trên điện thoại, chọn thêm tài khoản rồi nhập khóa thiết lập dưới đây.",
    key: "Khóa thiết lập",
    keyValue: "MAU0 KHON GDUN GDUO C000",
    open: "Mở bằng ứng dụng tạo mã",
    code: "Mã xác nhận",
    codeHint: "Nhập 6 chữ số ứng dụng đang hiện để hoàn tất.",
    submit: "Kích hoạt tài khoản",
    codeError: "Mã xác nhận không đúng. Vui lòng nhập mã mới nhất trong ứng dụng.",
    expiredTitle: "Liên kết không còn dùng được",
    expiredBody: "Liên kết đã hết hạn hoặc đã được dùng. Liên hệ người vận hành hệ thống để nhận liên kết mới.",
  },
  home: {
    title: "Yêu cầu truy cập",
    find: "Tìm trung tâm",
    address: "Địa chỉ riêng",
    search: "Tìm",
    notFound: "Không tìm thấy trung tâm đang hoạt động với địa chỉ này.",
    found: "Đang hoạt động",
    request: "Gửi yêu cầu truy cập",
    mine: "Yêu cầu của tôi",
    withdraw: "Rút yêu cầu",
    open: "Mở phiên",
    detail: "Xem chi tiết",
  },
  form: {
    title: "Yêu cầu truy cập",
    reason: "Lý do",
    text: "Mô tả việc cần hỗ trợ",
    textHint: "Từ 10 đến 500 ký tự. Chủ trung tâm đọc được. Không ghi tên, số điện thoại hay thông tin của bất kỳ ai.",
    textValue: "Trung tâm báo tin nhắn nhắc học phí chưa đến phụ huynh từ sáng nay. Cần xem trạng thái gửi.",
    textShort: "Lỗi tin",
    length: "Thời lượng",
    minutes: "{n} phút",
    submit: "Gửi yêu cầu",
    cancel: "Hủy",
    error: "Mô tả phải có ít nhất 10 ký tự.",
    summary: "Chưa gửi được. Vui lòng sửa ô báo lỗi.",
    lapse: "Nếu chủ trung tâm không trả lời trong {h} giờ, yêu cầu hết hạn.",
  },
  reasons: ["Kiểm tra gửi tin nhắn", "Kiểm tra nhập từ Excel", "Hỗ trợ thiết lập trung tâm", "Việc khác"],
  openVisit: {
    title: "Mở phiên hỗ trợ",
    approved: "Chủ trung tâm đã duyệt lúc 09:12 30/12/2026.",
    code: "Mã xác nhận",
    codeHint: "Nhập mã mới trong ứng dụng tạo mã. Mã đã dùng để đăng nhập không dùng lại được.",
    logged: "Sẽ ghi vào nhật ký thao tác của trung tâm",
    items: ["Giờ mở và giờ kết thúc phiên", "Mỗi lần mở một màn hình", "Mã nhân viên hỗ trợ {code}"],
    clock: "Đồng hồ {n} phút chạy từ khi bấm Mở phiên. Không gia hạn được.",
    submit: "Mở phiên",
    error: "Mã xác nhận không đúng hoặc đã được dùng. Vui lòng nhập mã mới.",
    sees: "Bạn sẽ xem được",
  },
  visit: {
    banner: "Phiên hỗ trợ: chỉ xem",
    left: "Còn {t}",
    until: "Kết thúc lúc {time}",
    end: "Kết thúc phiên",
    tabs: ["Tổng quan", "Gửi tin nhắn", "Nhập từ Excel"],
    asOf: "Mỗi lần mở màn hình đều được ghi vào nhật ký của trung tâm.",
  },
  overview: {
    info: "Thông tin trung tâm",
    name: "Tên trung tâm",
    address: "Địa chỉ riêng",
    status: "Trạng thái",
    active: "Đang hoạt động",
    zone: "Múi giờ",
    zoneValue: "Asia/Ho_Chi_Minh",
    branches: "Chi nhánh",
    branchCols: ["Mã", "Chi nhánh", "Trạng thái"],
    classes: "Số lớp theo trạng thái",
    classCols: ["Trạng thái", "Số lớp"],
    staff: "Tài khoản nhân viên",
    staffCols: ["Vai trò", "Đang hoạt động", "Đã mời", "Ngừng hoạt động"],
    students: "Số học viên hoạt động trong tháng",
    studentCols: ["Chi nhánh", "10/2026", "11/2026", "12/2026"],
  },
  delivery: {
    title: "Gửi tin nhắn, 7 ngày qua",
    oldest: "Tin đang chờ lâu nhất",
    oldestValue: "3 giờ 20 phút",
    family: "Tin gửi gia đình",
    staff: "Tin gửi nhân viên",
    cols: ["Loại tin", "Trạng thái", "Mã lỗi", "Số tin"],
    note: "Không có người nhận, số điện thoại, nội dung hay chi phí.",
  },
  imports: {
    title: "Nhập từ Excel, 30 ngày qua",
    cols: ["Loại dữ liệu", "Chi nhánh", "Trạng thái", "Bắt đầu", "Kết thúc", "Số dòng"],
    note: "Không có tên file, nội dung dòng, file lỗi hay người thực hiện. Lần nhập lịch sử thanh toán không hiện ở đây.",
  },
  closed: {
    ended: { title: "Phiên hỗ trợ đã kết thúc", body: "Phiên kết thúc lúc 09:41 30/12/2026. Cần xem tiếp thì gửi yêu cầu mới để chủ trung tâm duyệt." },
    byOwner: { title: "Chủ trung tâm đã kết thúc phiên", body: "Bạn không còn xem được dữ liệu của trung tâm này. Cần xem tiếp thì gửi yêu cầu mới." },
    expired: { title: "Phiên đã hết giờ", body: "Hết 30 phút lúc 09:45 30/12/2026. Phiên không gia hạn được. Gửi yêu cầu mới nếu còn cần." },
    declined: { title: "Yêu cầu bị từ chối", body: "Chủ trung tâm đã từ chối yêu cầu. Liên hệ trung tâm qua kênh hỗ trợ trước khi gửi lại." },
    lapsed: { title: "Yêu cầu đã hết hạn", body: "Chủ trung tâm chưa trả lời trong 24 giờ. Gửi yêu cầu mới nếu còn cần." },
    back: "Về danh sách yêu cầu",
  },
  bell: {
    title: "Thông báo",
    unread: "Chưa đọc",
    open: "Xem yêu cầu",
    items: [
      { text: "Bộ phận hỗ trợ ({code}) xin truy cập trung tâm trong {n} phút. Vui lòng duyệt hoặc từ chối.", when: "09:05 30/12/2026", unread: true },
      { text: "Phiên hỗ trợ của {code} đã kết thúc.", when: "14:30 12/12/2026", unread: false },
      { text: "Bộ phận hỗ trợ ({code}) đã bắt đầu phiên hỗ trợ.", when: "14:02 12/12/2026", unread: false },
    ],
  },
  access: {
    title: "Truy cập hỗ trợ",
    intro: "Khi bạn cần trợ giúp, nhân viên hỗ trợ của nền tảng có thể xin xem một phần thông tin của trung tâm.",
    waiting: "Chờ bạn duyệt",
    who: "Người yêu cầu",
    whoValue: "Bộ phận hỗ trợ, mã {code}",
    reason: "Lý do",
    text: "Mô tả",
    asked: "Gửi lúc",
    length: "Thời lượng",
    lapses: "Hết hạn lúc",
    sees: "Bộ phận hỗ trợ sẽ xem được",
    notSees: "Không xem được",
    approve: "Duyệt",
    decline: "Từ chối",
    approveNote: "Đồng hồ chỉ bắt đầu khi nhân viên hỗ trợ mở phiên. Bạn có thể hủy duyệt trước khi phiên mở, hoặc kết thúc phiên đang mở bất cứ lúc nào.",
    approvedToast: "Đã duyệt yêu cầu truy cập.",
    declinedToast: "Đã từ chối yêu cầu truy cập.",
    approvedState: "Đã duyệt, chưa mở phiên",
    openNow: "Đang có phiên hỗ trợ",
    opened: "Mở lúc",
    ends: "Tự kết thúc lúc",
    screens: "Màn hình đã xem",
    endNow: "Kết thúc ngay",
    endTitle: "Kết thúc phiên hỗ trợ ngay?",
    endBody: "Nhân viên hỗ trợ {code} sẽ không xem được thêm gì. Muốn xem lại phải xin bạn duyệt một yêu cầu mới.",
    endedToast: "Đã kết thúc phiên hỗ trợ.",
    cancelApproval: "Hủy duyệt",
    cancelledToast: "Đã hủy duyệt yêu cầu truy cập.",
    cancelledState: "Đã hủy duyệt",
    keep: "Hủy",
    history: "Lịch sử",
    historyCols: ["Gửi lúc", "Mã hỗ trợ", "Lý do", "Mô tả", "Thời lượng", "Trạng thái", "Màn hình đã xem"],
    none: "Chưa có yêu cầu truy cập nào",
    noneBody: "Khi bộ phận hỗ trợ xin xem thông tin của trung tâm, yêu cầu sẽ hiện ở đây để bạn duyệt.",
    refused: "Bạn không có quyền xem trang này.",
  },
  audit: {
    title: "Nhật ký thao tác",
    intro: "Ai đã làm gì trong trung tâm, mới nhất ở trên. Chỉ chủ trung tâm xem được trang này.",
    filter: "Thao tác",
    filterValue: "Tất cả thao tác hỗ trợ",
    apply: "Lọc",
    cols: ["Thời gian", "Người thực hiện", "Thao tác", "Đối tượng", "Chi nhánh"],
    allCenter: "Toàn trung tâm",
  },
};

const fmt = (s: string, vars: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ""));
const CODE = POLICY.supportCode;

// ---------------------------------------------------------------- html helpers

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

type Group = "admin" | "visit" | "center";
type PageDef = { id: string; group: Group; label: string; html: (ctx: Ctx) => string };
type Ctx = { base: string; href: (id: string) => string; current: string };

function document(ctx: Ctx, title: string, body: string): string {
  const li = (p: PageDef) => `<li${p.id === ctx.current ? ' aria-current="page"' : ""}><a href="${ctx.href(p.id)}">${esc(p.label)}</a></li>`;
  const group = (g: Group, name: string) => `<li class="grp">${esc(name)}</li>${PAGES.filter((p) => p.group === g).map(li).join("")}`;
  return `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)}</title>
<link rel="stylesheet" href="${ctx.base}/consent-demo.css">
<link rel="stylesheet" href="${ctx.base}/alerts-shell-demo.css">
<link rel="stylesheet" href="${ctx.base}/owner-alerts-demo.css">
<link rel="stylesheet" href="${ctx.base}/support-access-demo.css">
</head>
<body class="cd">
<div class="cd-strip"><details><summary>${esc(COPY.strip)} ${esc(COPY.stripMenu)}</summary><ul>
${group("admin", COPY.groupAdmin)}${group("visit", COPY.groupVisit)}${group("center", COPY.groupCenter)}
<li class="grp"><a href="${ctx.base}/">${esc(COPY.stripBack)}</a></li></ul></details></div>
${body}
</body>
</html>
`;
}

const btn = (ctx: Ctx, to: string, label: string, kind = "") => `<a class="btn${kind ? ` ${kind}` : ""}" href="${ctx.href(to)}">${esc(label)}</a>`;
const alertBox = (kind: "danger" | "warn" | "info", text: string, role = "status") => `<p class="notice notice-${kind}" role="${role}">${esc(text)}</p>`;
const card = (title: string, body: string) => `<section class="card"><div class="card-h"><h2>${esc(title)}</h2></div><div class="card-b stack">${body}</div></section>`;
const facts = (rows: [string, string][]) => `<dl class="facts">${rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl>`;
const bullets = (items: readonly string[]) => `<ul class="sa-list">${items.map((i) => `<li>${esc(i)}</li>`).join("")}</ul>`;

/** A table on a desktop; on a phone each row is a small card with the column names (no sideways scroll). */
const table = (caption: string, cols: readonly string[], rows: string[][]) =>
  `<table class="sa-table"><caption class="sr-only">${esc(caption)}</caption><thead><tr>${cols.map((c) => `<th scope="col">${esc(c)}</th>`).join("")}</tr></thead>
<tbody>${rows.map((r) => `<tr>${r.map((v, i) => `<td data-label="${esc(cols[i])}">${esc(v)}</td>`).join("")}</tr>`).join("")}</tbody></table>`;

type Field = { id: string; label: string; value: string; type?: string; hint?: string; error?: string; area?: boolean };
/** Read-only on purpose: nobody can type a real password or code into the public demo. */
function field(f: Field): string {
  const describedBy = [f.hint ? `${f.id}-h` : "", f.error ? `${f.id}-e` : ""].filter(Boolean).join(" ");
  const attrs = `id="${f.id}" readonly autocomplete="off"${describedBy ? ` aria-describedby="${describedBy}"` : ""}${f.error ? ' aria-invalid="true"' : ""}`;
  const control = f.area
    ? `<textarea class="textarea" ${attrs}>${esc(f.value)}</textarea>`
    : `<input class="input" type="${f.type ?? "text"}" value="${esc(f.value)}" ${attrs}>`;
  return `<div class="field"><label class="label" for="${f.id}">${esc(f.label)}</label>${control}
${f.hint ? `<p class="hint" id="${f.id}-h">${esc(f.hint)}</p>` : ""}${f.error ? `<p class="err" id="${f.id}-e" role="alert">${esc(f.error)}</p>` : ""}</div>`;
}

const badge = (text: string, tone: "wait" | "ok" | "no" | "off" | "live") => `<span class="sa-badge sa-${tone}">${esc(text)}</span>`;

// ---------------------------------------------------------------- admin host shell

/** The admin host: its own plain header, no center branding, no center menu. */
function adminShell(ctx: Ctx, title: string, main: string, signedIn = true): string {
  const account = signedIn
    ? `<span class="sa-who"><span class="small muted">${esc(CODE)}</span><a class="btn btn-sm" href="${ctx.href("sign-in")}">${esc(COPY.signOut)}</a></span>`
    : "";
  return document(ctx, title, `<header class="sa-bar"><strong>${esc(COPY.adminTitle)}</strong>${account}</header><main class="sa-main${signedIn ? "" : " sa-narrow"}" id="main">${main}</main>`);
}

// ---------------------------------------------------------------- 1. sign-in

function signIn(ctx: Ctx, state: "plain" | "error" | "locked"): string {
  const S = COPY.signIn;
  const notice = state === "error" ? alertBox("danger", S.error, "alert") : state === "locked" ? alertBox("warn", S.locked, "alert") : "";
  return adminShell(
    ctx,
    S.title,
    `<h1>${esc(S.title)}</h1><p class="small muted">${esc(S.intro)}</p>${notice}
<div class="card"><div class="card-b stack">${field({ id: "email", label: S.email, value: COPY.email, type: "email" })}
${field({ id: "password", label: S.password, value: "mat-khau-gia", type: "password" })}
${field({ id: "code", label: S.code, value: state === "plain" ? "000000" : "", hint: S.codeHint })}
${btn(ctx, "home", S.submit, "btn-primary btn-block")}</div></div>
<p class="small muted">${esc(S.noReset)}</p>`,
    false,
  );
}

// ---------------------------------------------------------------- 2. first-time setup

function setup(ctx: Ctx, state: "plain" | "code-error" | "expired"): string {
  const S = COPY.setup;
  if (state === "expired") {
    return adminShell(ctx, S.expiredTitle, `<h1>${esc(S.expiredTitle)}</h1><p>${esc(S.expiredBody)}</p>`, false);
  }
  return adminShell(
    ctx,
    S.title,
    `<h1>${esc(S.title)}</h1><p class="small muted">${esc(S.intro)}</p>
${card(S.step1, field({ id: "new-password", label: S.password, value: "mat-khau-gia-rat-dai", type: "password", hint: S.passwordHint }))}
${card(
  S.step2,
  `<p class="small">${esc(S.step2Hint)}</p><div><p class="label">${esc(S.key)}</p><p class="sa-key">${esc(S.keyValue)}</p></div>
<p><span class="btn btn-block" aria-disabled="true">${esc(S.open)}</span></p>
${field({ id: "code", label: S.code, value: state === "plain" ? "000000" : "123456", hint: S.codeHint, error: state === "code-error" ? S.codeError : undefined })}
${btn(ctx, "sign-in", S.submit, "btn-primary btn-block")}`,
)}`,
    false,
  );
}

// ---------------------------------------------------------------- 3. admin home

type Tone = "wait" | "ok" | "no" | "off" | "live";
const REQUESTS: { center: string; reason: string; minutes: number; when: string; state: string; tone: Tone; action?: [string, string] }[] = [
  { center: "Trung tâm Mẫu A", reason: COPY.reasons[0], minutes: 30, when: "09:05 30/12/2026", state: "Đã duyệt", tone: "ok", action: [COPY.home.open, "open-visit"] },
  { center: "Trung tâm Mẫu B", reason: COPY.reasons[1], minutes: 15, when: "08:40 30/12/2026", state: "Chờ duyệt", tone: "wait", action: [COPY.home.withdraw, "home"] },
  { center: "Trung tâm Mẫu C", reason: COPY.reasons[2], minutes: 60, when: "10:00 22/12/2026", state: "Đã kết thúc", tone: "off", action: [COPY.home.detail, "ended"] },
  { center: "Trung tâm Mẫu A", reason: COPY.reasons[3], minutes: 30, when: "15:20 18/12/2026", state: "Đã từ chối", tone: "no", action: [COPY.home.detail, "declined"] },
  { center: "Trung tâm Mẫu B", reason: COPY.reasons[0], minutes: 30, when: "16:00 15/12/2026", state: "Yêu cầu hết hạn", tone: "off", action: [COPY.home.detail, "lapsed"] },
  { center: "Trung tâm Mẫu C", reason: COPY.reasons[0], minutes: 15, when: "09:30 10/12/2026", state: "Đã rút", tone: "off" },
];

function home(ctx: Ctx, state: "plain" | "found" | "not-found"): string {
  const H = COPY.home;
  const result =
    state === "found"
      ? `<div class="sa-result"><div><strong>${esc(COPY.center)}</strong> ${badge(H.found, "ok")}<p class="small muted">${esc(COPY.subdomain)}</p></div>${btn(ctx, "request", H.request, "btn-primary")}</div>`
      : state === "not-found"
        ? alertBox("warn", H.notFound)
        : "";
  const rows = REQUESTS.map(
    (r) => `<li class="sa-row"><div class="sa-grow"><strong>${esc(r.center)}</strong> ${badge(r.state, r.tone)}
<p class="small muted">${esc(r.reason)} · ${esc(fmt(COPY.form.minutes, { n: r.minutes }))} · ${esc(r.when)}</p></div>${
      r.action ? btn(ctx, r.action[1], r.action[0], r.tone === "ok" ? "btn-primary" : "") : ""
    }</li>`,
  ).join("");
  return adminShell(
    ctx,
    H.title,
    `<h1>${esc(H.title)}</h1><p class="small muted">${esc(POLICY.approvalRule)}</p>
${card(
  H.find,
  `${field({ id: "subdomain", label: H.address, value: state === "plain" ? "" : state === "found" ? COPY.subdomain : "trung-tam-khong-co", hint: POLICY.findHint })}
<div>${btn(ctx, "home-found", H.search)}</div>${result}`,
)}
<h2>${esc(H.mine)}</h2><ul class="sa-rows">${rows}</ul>`,
  );
}

// ---------------------------------------------------------------- 4. request form

function request(ctx: Ctx, error: boolean): string {
  const F = COPY.form;
  const reasons = COPY.reasons.map((r, i) => `<label class="opt"><input type="radio" name="reason"${i === 0 ? " checked" : ""} disabled><span>${esc(r)}</span></label>`).join("");
  const lengths = POLICY.minutes
    .map((m) => `<label class="opt"><input type="radio" name="minutes"${m === POLICY.defaultMinutes ? " checked" : ""} disabled><span>${esc(fmt(F.minutes, { n: m }))}</span></label>`)
    .join("");
  return adminShell(
    ctx,
    F.title,
    `<a class="tabs-back" href="${ctx.href("home")}">${esc(COPY.closed.back)}</a><h1>${esc(F.title)}</h1><p><strong>${esc(COPY.center)}</strong> <span class="muted small">${esc(COPY.subdomain)}</span></p>
${error ? alertBox("danger", F.summary, "alert") : ""}
<fieldset class="opts"><legend class="label">${esc(F.reason)}</legend>${reasons}</fieldset>
${field({ id: "text", label: F.text, value: error ? F.textShort : F.textValue, hint: F.textHint, error: error ? F.error : undefined, area: true })}
<fieldset class="opts sa-inline"><legend class="label">${esc(F.length)}</legend>${lengths}</fieldset>
${alertBox("info", `${POLICY.approvalShort} ${fmt(F.lapse, { h: POLICY.lapseHours })}`)}
<div class="sa-actions">${btn(ctx, "home", F.cancel)}${btn(ctx, error ? "request-error" : "home", F.submit, "btn-primary")}</div>`,
  );
}

// ---------------------------------------------------------------- 5. open an approved visit

function openVisit(ctx: Ctx, error: boolean): string {
  const O = COPY.openVisit;
  return adminShell(
    ctx,
    O.title,
    `<a class="tabs-back" href="${ctx.href("home")}">${esc(COPY.closed.back)}</a><h1>${esc(O.title)}</h1><p><strong>${esc(COPY.center)}</strong> ${badge("Đã duyệt", "ok")}</p><p class="small muted">${esc(O.approved)}</p>
${card(O.sees, `${bullets(POLICY.visible)}<p class="small muted">${esc(POLICY.noPersonalData)}</p>`)}
${card(O.logged, bullets(O.items.map((i) => fmt(i, { code: CODE }))))}
${field({ id: "code", label: O.code, value: error ? "123456" : "000000", hint: O.codeHint, error: error ? O.error : undefined })}
${alertBox("warn", fmt(O.clock, { n: POLICY.defaultMinutes }))}
<div class="sa-actions">${btn(ctx, "home", COPY.form.cancel)}${btn(ctx, "overview", O.submit, "btn-primary")}</div>`,
  );
}

// ---------------------------------------------------------------- 6 and 7. inside a visit

const VIEW_PAGES = ["overview", "delivery", "imports"] as const;

function visit(ctx: Ctx, view: (typeof VIEW_PAGES)[number], content: string): string {
  const V = COPY.visit;
  const title = `${V.tabs[VIEW_PAGES.indexOf(view)]} · ${COPY.center}`;
  const tabs = VIEW_PAGES.map((v, i) => `<a class="oa-tab" href="${ctx.href(v)}"${v === view ? ' aria-current="page"' : ""}>${esc(V.tabs[i])}</a>`).join("");
  return adminShell(
    ctx,
    title,
    `<div class="sa-banner" role="region" aria-label="${esc(V.banner)}"><div class="sa-grow"><strong>${esc(V.banner)}</strong>
<span class="small">${esc(COPY.center)} · <span class="sa-time">${esc(fmt(V.left, { t: "27:45" }))}</span> · ${esc(fmt(V.until, { time: "09:45" }))}</span></div>${btn(ctx, "ended", V.end, "btn-danger")}</div>
<h1>${esc(V.tabs[VIEW_PAGES.indexOf(view)])}</h1>
<nav class="oa-tabs" aria-label="${esc(V.banner)}">${tabs}</nav>
<p class="small muted">${esc(POLICY.noPersonalData)} ${esc(V.asOf)}</p>
${content}`,
  );
}

function overview(ctx: Ctx): string {
  const O = COPY.overview;
  return visit(
    ctx,
    "overview",
    `${card(O.info, facts([[O.name, COPY.center], [O.address, COPY.subdomain], [O.status, O.active], [O.zone, O.zoneValue]]))}
${card(O.branches, table(O.branches, O.branchCols, [["CN1", "Chi nhánh 1", O.active], ["CN2", "Chi nhánh 2", O.active]]))}
${card(O.classes, table(O.classes, O.classCols, [["Chờ mở lớp", "2"], ["Đã mở lớp", "14"], ["Đã kết thúc", "31"], ["Đã hủy", "1"]]))}
${card(
  O.staff,
  table(O.staff, O.staffCols, [
    ["Chủ trung tâm", "1", "0", "0"],
    ["Quản lý chi nhánh", "2", "0", "0"],
    ["Kế toán", "1", "1", "0"],
    ["Tư vấn viên", "3", "0", "1"],
    ["Giáo viên", "9", "2", "1"],
  ]),
)}
${card(O.students, table(O.students, O.studentCols, [["Chi nhánh 1", "118", "124", "121"], ["Chi nhánh 2", "76", "79", "83"]]))}`,
  );
}

function delivery(ctx: Ctx): string {
  const D = COPY.delivery;
  return visit(
    ctx,
    "delivery",
    `<p><strong>${esc(D.title)}</strong></p><p class="small">${esc(D.oldest)}: <strong>${esc(D.oldestValue)}</strong></p>
${card(
  D.family,
  table(D.family, D.cols, [
    ["Nhắc đóng học phí", "Gửi lỗi", "zalo_template_rejected", "23"],
    ["Nhắc đóng học phí", "Đang chờ gửi", "—", "17"],
    ["Báo vắng mặt", "Đã gửi", "—", "64"],
    ["Nhận xét buổi học", "Đã gửi", "—", "212"],
    ["Thay đổi lịch học", "Bỏ qua (chưa có đồng ý)", "—", "5"],
  ]),
)}
${card(D.staff, table(D.staff, D.cols, [["Báo cáo tuần", "Đã gửi", "—", "3"]]))}
<p class="small muted">${esc(D.note)}</p>`,
  );
}

function imports(ctx: Ctx): string {
  const I = COPY.imports;
  return visit(
    ctx,
    "imports",
    `${card(
      I.title,
      table(I.title, I.cols, [
        ["Học viên và phụ huynh", "CN1", "Đã nhập", "10:02 28/12/2026", "10:03 28/12/2026", "240"],
        ["Lớp học và danh sách lớp", "CN2", "Đã hoàn tác", "16:15 20/12/2026", "16:16 20/12/2026", "18"],
        ["Giáo viên", "CN1", "Đã nhập", "09:00 05/12/2026", "09:00 05/12/2026", "11"],
      ]),
    )}<p class="small muted">${esc(I.note)}</p>`,
  );
}

// ---------------------------------------------------------------- 8. visit over

function closed(ctx: Ctx, which: "ended" | "byOwner" | "expired" | "declined" | "lapsed"): string {
  const c = COPY.closed[which];
  return adminShell(ctx, c.title, `<h1>${esc(c.title)}</h1><p><strong>${esc(COPY.center)}</strong></p><p>${esc(c.body)}</p><div>${btn(ctx, "home", COPY.closed.back, "btn-primary")}</div>`);
}

// ---------------------------------------------------------------- 9 to 11. the center owner

function centerShell(ctx: Ctx, title: string, current: string, main: string, bellCount = 1): string {
  const nav = COPY.centerNav
    .map((n) => {
      const sub =
        n === "Cài đặt"
          ? COPY.settingsNav
              .map((s) => `<a class="sub" href="${ctx.href(s === "Nhật ký thao tác" ? "owner-audit-log" : "owner-access-open")}"${s === current ? ' aria-current="page"' : ""}>${esc(s)}</a>`)
              .join("")
          : "";
      return `<a href="${ctx.href("owner-access-open")}">${esc(n)}</a>${sub}`;
    })
    .join("");
  const bell = `<a class="btn btn-sm" href="${ctx.href("owner-notifications")}">${esc(COPY.bell.title)}${bellCount ? ` <span class="sa-badge sa-wait">${bellCount}</span>` : ""}</a>`;
  return document(
    ctx,
    title,
    `<div class="oa-wrap"><aside class="s-side"><div class="s-brand"><span class="p-logo" aria-hidden="true">A</span>${esc(COPY.center)}</div>
<nav class="s-nav" aria-label="Điều hướng chính">${nav}</nav></aside>
<div><header class="sa-bar"><div><strong>${esc(COPY.center)}</strong><span class="small muted sa-block">${esc(COPY.owner)}</span></div>${bell}</header>
<main class="oa-main" id="main">${main}</main></div></div>`,
  );
}

function notifications(ctx: Ctx): string {
  const B = COPY.bell;
  const items = B.items
    .map(
      (n) => `<li><div class="oa-note"><div class="sa-note-top"><p class="small">${esc(fmt(n.text, { code: CODE, n: POLICY.defaultMinutes }))}</p>${n.unread ? badge(B.unread, "wait") : ""}</div>
<div class="sa-note-foot"><span class="small muted">${esc(n.when)}</span>${n.unread ? btn(ctx, "owner-request", B.open, "btn-primary") : ""}</div></div></li>`,
    )
    .join("");
  return centerShell(ctx, B.title, "", `<h1>${esc(B.title)}</h1><ul class="oa-bell">${items}</ul>`);
}

const requestFacts = () => {
  const A = COPY.access;
  return `${facts([
    [A.who, fmt(A.whoValue, { code: CODE })],
    [A.reason, COPY.reasons[0]],
    [A.length, fmt(COPY.form.minutes, { n: POLICY.defaultMinutes })],
    [A.asked, "09:05 30/12/2026"],
    [A.lapses, "09:05 31/12/2026"],
  ])}<div><p class="small muted">${esc(A.text)}</p><p class="ap-quote">${esc(COPY.form.textValue)}</p></div>`;
};

/** Phone first: the decision buttons stay at the bottom of the screen. */
function ownerRequest(ctx: Ctx): string {
  const A = COPY.access;
  return centerShell(
    ctx,
    A.title,
    "Truy cập hỗ trợ",
    `<h1>${esc(A.title)}</h1><p>${badge(A.waiting, "wait")}</p>
${card(COPY.form.title, `${requestFacts()}<p class="hint">${esc(POLICY.codeHint)}</p>`)}
${card(A.sees, `${bullets(POLICY.visible)}<p class="label">${esc(A.notSees)}</p>${bullets(POLICY.hidden)}`)}
<p class="small muted">${esc(A.approveNote)}</p>
<div class="sa-decide">${btn(ctx, "owner-request-declined", A.decline, "btn-outline-danger")}${btn(ctx, "owner-request-approved", A.approve, "btn-primary")}</div>`,
  );
}

/** One history line: when it was asked, by whom, the category and written reason, the minutes asked for, the outcome. */
function historyRow(asked: string, code: string, reason: string, text: string, minutes: number, state: string, screens = "—"): string[] {
  return [asked, code, reason, text, fmt(COPY.form.minutes, { n: minutes }), state, screens];
}

function historyRows(extra: string[][] = []): string[][] {
  return [
    ...extra,
    historyRow("08:30 21/12/2026", CODE, COPY.reasons[2], "Trung tâm cần kiểm tra lại phần thiết lập chi nhánh mới.", 30, "Đã rút"),
    historyRow("13:50 12/12/2026", CODE, COPY.reasons[1], "Trung tâm báo tệp Excel nhập chưa đủ số dòng.", 30, "Đã kết thúc", "Tổng quan, Nhập từ Excel"),
    historyRow("15:10 03/12/2026", "HT-02", COPY.reasons[3], "Trung tâm hỏi vì sao một màn hình hiện chậm.", 60, "Đã từ chối"),
    historyRow("10:40 25/11/2026", CODE, COPY.reasons[0], "Trung tâm báo tin nhắn vắng mặt đến muộn.", 15, "Yêu cầu hết hạn"),
  ];
}

const history = (extra: string[][] = []) => card(COPY.access.history, table(COPY.access.history, COPY.access.historyCols, historyRows(extra)));

function ownerAccess(ctx: Ctx, state: "open" | "confirm" | "ended" | "approved" | "cancelled" | "declined" | "empty"): string {
  const A = COPY.access;
  const head = `<h1>${esc(A.title)}</h1><p class="small muted">${esc(A.intro)} ${esc(POLICY.approvalRule)}</p>`;
  let body = "";
  if (state === "empty") {
    body = `<div class="card"><div class="card-b stack-sm"><h2>${esc(A.none)}</h2><p class="small muted">${esc(A.noneBody)}</p></div></div>`;
  } else if (state === "open" || state === "confirm") {
    body = `<section class="card sa-live"><div class="card-h"><h2>${esc(A.openNow)}</h2></div><div class="card-b stack">
${facts([
  [A.who, fmt(A.whoValue, { code: CODE })],
  [A.reason, COPY.reasons[0]],
  [A.length, fmt(COPY.form.minutes, { n: POLICY.defaultMinutes })],
  [A.opened, "09:15 30/12/2026"],
  [A.ends, "09:45 30/12/2026"],
  [A.screens, "Tổng quan (09:15), Gửi tin nhắn (09:17)"],
])}<div><p class="small muted">${esc(A.text)}</p><p class="ap-quote">${esc(COPY.form.textValue)}</p></div>
<div>${btn(ctx, "owner-access-end", A.endNow, "btn-danger btn-block")}</div></div></section>${history()}`;
  } else if (state === "approved") {
    body = `<div class="notice notice-info" role="status">${esc(A.approvedToast)}</div>
${card(A.approvedState, `${requestFacts()}<p class="small muted">${esc(A.approveNote)}</p><div>${btn(ctx, "owner-access-cancelled", A.cancelApproval, "btn-outline-danger")}</div>`)}${history()}`;
  } else {
    // Only a visit that was opened has "ended" and screens seen; an approval taken back before that has neither.
    const [toast, outcome, screens] = {
      ended: [A.endedToast, "Đã kết thúc", "Tổng quan, Gửi tin nhắn"],
      cancelled: [A.cancelledToast, A.cancelledState, "—"],
      declined: [A.declinedToast, "Đã từ chối", "—"],
    }[state];
    const row = historyRow("09:05 30/12/2026", CODE, COPY.reasons[0], COPY.form.textValue, POLICY.defaultMinutes, outcome, screens);
    body = `<div class="notice notice-info" role="status">${esc(toast)}</div>${history([row])}`;
  }
  const modal =
    state === "confirm"
      ? `<div class="scrim"><div class="dialog" role="dialog" aria-modal="true" aria-labelledby="end-title"><h2 id="end-title">${esc(A.endTitle)}</h2><p class="small">${esc(fmt(A.endBody, { code: CODE }))}</p>
<div class="dialog-actions">${btn(ctx, "owner-access-ended", A.endNow, "btn-danger")}${btn(ctx, "owner-access-open", A.keep)}</div></div></div>`
      : "";
  return centerShell(ctx, A.title, "Truy cập hỗ trợ", `${head}${body}${modal}`, 0);
}

function ownerRefused(ctx: Ctx): string {
  return document(ctx, COPY.access.title, `<main class="sa-main sa-narrow" id="main"><h1>${esc(COPY.access.title)}</h1>${alertBox("warn", COPY.access.refused, "alert")}</main>`);
}

function auditLog(ctx: Ctx): string {
  const L = COPY.audit;
  const support = `Bộ phận hỗ trợ (${CODE})`;
  const object = "Truy cập hỗ trợ";
  const row = (time: string, who: string, action: string) => [time, who, action, object, L.allCenter];
  const rows = [
    // Newest first: the refusal is support trying to open a screen after the owner ended the visit.
    row("09:32 30/12/2026", support, "Bị từ chối xem màn hình hỗ trợ"),
    row("09:31 30/12/2026", COPY.owner, "Kết thúc phiên hỗ trợ"),
    row("09:17 30/12/2026", support, "Xem màn hình: Gửi tin nhắn"),
    row("09:15 30/12/2026", support, "Xem màn hình: Tổng quan"),
    row("09:15 30/12/2026", support, "Mở phiên hỗ trợ"),
    row("09:12 30/12/2026", COPY.owner, "Duyệt yêu cầu truy cập"),
    row("09:05 30/12/2026", support, "Gửi yêu cầu truy cập"),
    row("08:50 21/12/2026", support, "Rút yêu cầu truy cập"),
    row("15:25 03/12/2026", COPY.owner, "Từ chối yêu cầu truy cập"),
  ];
  return centerShell(
    ctx,
    L.title,
    "Nhật ký thao tác",
    `<h1>${esc(L.title)}</h1><p class="small muted">${esc(L.intro)}</p>
<div class="sa-filter"><div class="field sa-grow"><label class="label" for="action">${esc(L.filter)}</label><select class="select" id="action"><option>${esc(L.filterValue)}</option></select></div>${btn(ctx, "owner-audit-log", L.apply)}</div>
${table(L.title, L.cols, rows)}`,
    0,
  );
}

// ---------------------------------------------------------------- page list

export const PAGES: PageDef[] = [
  { id: "sign-in", group: "admin", label: "1. Đăng nhập trang hỗ trợ", html: (c) => signIn(c, "plain") },
  { id: "sign-in-error", group: "admin", label: "1. Đăng nhập: sai thông tin", html: (c) => signIn(c, "error") },
  { id: "sign-in-locked", group: "admin", label: "1. Đăng nhập: thử quá nhiều lần", html: (c) => signIn(c, "locked") },
  { id: "setup", group: "admin", label: "2. Thiết lập lần đầu", html: (c) => setup(c, "plain") },
  { id: "setup-code-error", group: "admin", label: "2. Thiết lập: sai mã xác nhận", html: (c) => setup(c, "code-error") },
  { id: "setup-expired", group: "admin", label: "2. Thiết lập: liên kết hết hạn", html: (c) => setup(c, "expired") },
  { id: "home", group: "admin", label: "3. Yêu cầu của tôi", html: (c) => home(c, "plain") },
  { id: "home-found", group: "admin", label: "3. Tìm thấy trung tâm", html: (c) => home(c, "found") },
  { id: "home-not-found", group: "admin", label: "3. Không tìm thấy trung tâm", html: (c) => home(c, "not-found") },
  { id: "request", group: "admin", label: "4. Gửi yêu cầu truy cập", html: (c) => request(c, false) },
  { id: "request-error", group: "admin", label: "4. Gửi yêu cầu: mô tả quá ngắn", html: (c) => request(c, true) },
  { id: "open-visit", group: "admin", label: "5. Mở phiên đã được duyệt", html: (c) => openVisit(c, false) },
  { id: "open-visit-error", group: "admin", label: "5. Mở phiên: sai mã xác nhận", html: (c) => openVisit(c, true) },
  { id: "overview", group: "visit", label: "6. Tổng quan trung tâm", html: overview },
  { id: "delivery", group: "visit", label: "7. Gửi tin nhắn", html: delivery },
  { id: "imports", group: "visit", label: "7. Nhập từ Excel", html: imports },
  { id: "ended", group: "visit", label: "8. Phiên đã kết thúc", html: (c) => closed(c, "ended") },
  { id: "ended-by-owner", group: "visit", label: "8. Chủ trung tâm đã kết thúc phiên", html: (c) => closed(c, "byOwner") },
  { id: "expired", group: "visit", label: "8. Phiên hết giờ", html: (c) => closed(c, "expired") },
  { id: "declined", group: "visit", label: "8. Yêu cầu bị từ chối", html: (c) => closed(c, "declined") },
  { id: "lapsed", group: "visit", label: "8. Yêu cầu hết hạn", html: (c) => closed(c, "lapsed") },
  { id: "owner-notifications", group: "center", label: "9. Thông báo", html: notifications },
  { id: "owner-request", group: "center", label: "9. Duyệt hoặc từ chối yêu cầu", html: ownerRequest },
  { id: "owner-request-approved", group: "center", label: "9. Đã duyệt yêu cầu", html: (c) => ownerAccess(c, "approved") },
  { id: "owner-access-cancelled", group: "center", label: "9. Đã hủy duyệt (chưa mở phiên)", html: (c) => ownerAccess(c, "cancelled") },
  { id: "owner-request-declined", group: "center", label: "9. Đã từ chối yêu cầu", html: (c) => ownerAccess(c, "declined") },
  { id: "owner-access-open", group: "center", label: "10. Truy cập hỗ trợ: đang có phiên", html: (c) => ownerAccess(c, "open") },
  { id: "owner-access-end", group: "center", label: "10. Xác nhận Kết thúc ngay", html: (c) => ownerAccess(c, "confirm") },
  { id: "owner-access-ended", group: "center", label: "10. Đã kết thúc phiên", html: (c) => ownerAccess(c, "ended") },
  { id: "owner-access-empty", group: "center", label: "10. Chưa có yêu cầu nào", html: (c) => ownerAccess(c, "empty") },
  { id: "owner-access-refused", group: "center", label: "10. Nhân viên không phải chủ trung tâm", html: ownerRefused },
  { id: "owner-audit-log", group: "center", label: "11. Nhật ký thao tác", html: auditLog },
];

/** Pages as { relative file path: html }. `base` is the demo's base path ("" or "/repo"). */
export function supportAccessDemoPages(base: string): Record<string, string> {
  const root = `${base}/${SUPPORT_ACCESS_DEMO_DIR}`;
  const out: Record<string, string> = {};
  for (const p of PAGES) out[`${SUPPORT_ACCESS_DEMO_DIR}/${p.id}.html`] = p.html({ base, href: (id) => `${root}/${id}`, current: p.id });
  return out;
}

/** Writes the pages and their stylesheets into the demo site folder. */
export function writeSupportAccessDemo(outDir: string, base: string) {
  for (const [rel, html] of Object.entries(supportAccessDemoPages(base))) {
    const file = path.join(outDir, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, html);
  }
  const demo = path.join(import.meta.dirname, "demo");
  cpSync(path.join(demo, "consent.css"), path.join(outDir, "consent-demo.css"));
  cpSync(path.join(demo, "alerts-shell.css"), path.join(outDir, "alerts-shell-demo.css"));
  cpSync(path.join(demo, "owner-alerts.css"), path.join(outDir, "owner-alerts-demo.css"));
  cpSync(path.join(demo, "support-access.css"), path.join(outDir, "support-access-demo.css"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const out = path.resolve(arg("out") ?? "support-access-demo-preview");
  writeSupportAccessDemo(out, (arg("base") ?? "").replace(/\/+$/, ""));
  console.log(`Wrote ${PAGES.length} pages to ${out}/${SUPPORT_ACCESS_DEMO_DIR}/`);
}
