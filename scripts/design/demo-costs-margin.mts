// Design-only pages for #159 "Chi phí và lãi gộp" (known costs and the teaching margin, ADR 0024) in the clickable demo
// (ADR 0015). The real screen is not built yet: the owner approves the design here first. Static pages written into the demo
// site by build-demo.mts under /design/159/: no app code, no database, only generated, obviously fake sample data (all
// figures below are made up, no center name, no price list). Every number comes from one small model (below), so the
// pages add up the way the page must: courses plus "Chưa tách theo khóa học" equal the branch, branches equal the total,
// margin = revenue - approved pay - approved commission - message costs.
//
// All Vietnamese text is in the COPY table; it moves to messages/vi.json (`ownerOverview.costs.*`) when the screen is built.
// Look: docs/design/report-dashboards.md (header, filter bar, KPI row, trend, breakdown panels, folded table, states).
// Responsive: look at every page at 375 px and at 1280 px. Styles: consent.css + alerts-shell.css + owner-alerts.css + pay-people.css + costs-margin.css.
//
//   tsx scripts/design/demo-costs-margin.mts --out=<dir> [--base=/repo-name]   (writes the pages, for a quick look)
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const COSTS_MARGIN_DEMO_DIR = "design/159";

// ---------------------------------------------------------------- copy (Vietnamese; glossary terms)

const COPY = {
  strip:
    "Bản thiết kế đề xuất (#159), chưa có trong ứng dụng. Dữ liệu mẫu, không lưu.",
  stripMenu: "Xem các màn hình khác",
  stripBack: "Về trang chọn vai trò",
  center: "Trung tâm Mẫu A",
  menu: "Mở menu",
  navLabel: "Điều hướng chính",
  sectionsLabel: "Các phần của hiệu quả kinh doanh",
  sections: {
    money: "Tiền và doanh thu",
    students: "Học viên và tăng trưởng",
    teaching: "Giảng dạy và phụ huynh",
    costs: "Chi phí và lãi gộp",
    compare: "So sánh chi nhánh",
  },
  who: {
    owner: "Chủ trung tâm (Mẫu)",
    manager: "Quản lý chi nhánh 1 (Mẫu)",
    accountant: "Kế toán (Mẫu)",
  },
  title: "Chi phí và lãi gộp",
  subtitle: "Lãi gộp giảng dạy theo tháng, chi nhánh và khóa học",
  scopeManager: "Chi nhánh bạn quản lý: {branch}",
  month: "Tháng",
  branch: "Chi nhánh",
  allBranches: "Tất cả chi nhánh",
  apply: "Áp dụng",
  monthName: "Tháng {m}/{y}",
  // terms (glossary): "Chưa trừ", "Chưa tách theo khóa học", "Tin nhắn chưa có chi phí", "Quà tặng chưa ghi giá trị"
  tiles: {
    margin: "Lãi gộp giảng dạy",
    revenue: "Doanh thu đã ghi nhận",
    pay: "Lương giáo viên",
    commission: "Hoa hồng",
    messages: "Chi phí tin nhắn",
  },
  provisional: "Tạm tính",
  negative: "Âm",
  notDeducted: "Chưa trừ: {amount}",
  ofRevenue: "{pct}% doanh thu",
  excludes: "Không gồm thuê mặt bằng, lương văn phòng và quảng cáo.",
  monthOpen: "Tháng này chưa kết thúc",
  messageCount: "{n} tin nhắn",
  versusPrev: "so với tháng trước",
  prevZero: "Tháng trước: 0",
  rise: "Tăng {amount} ({pct}%) so với tháng trước",
  fall: "Giảm {amount} ({pct}%) so với tháng trước",
  riseAmount: "Tăng {amount} so với tháng trước",
  fallAmount: "Giảm {amount} so với tháng trước",
  noChange: "Không đổi so với tháng trước",
  // provisional notice
  provTitle: "Tạm tính.",
  provBody:
    "Lãi gộp chỉ trừ lương và hoa hồng đã duyệt. Chưa trừ {amount}: {parts}. Khi các khoản này được duyệt, lãi gộp thay đổi theo.",
  provPay: "lương bản nháp {amount}",
  provCommission: "hoa hồng bản nháp {amount}",
  provUnfiled: "hoa hồng chưa vào bảng {amount}",
  // help
  howTitle: "Cách tính",
  howBody:
    "Lãi gộp giảng dạy = doanh thu đã ghi nhận trừ lương giáo viên đã duyệt, hoa hồng đã duyệt và chi phí tin nhắn. Không gồm thuê mặt bằng, lương văn phòng và quảng cáo, nên đây chưa phải kết quả kinh doanh của cả trung tâm.",
  // trend panels
  trendTitle: "Diễn biến theo tháng",
  trendSub: "Doanh thu đã ghi nhận và lãi gộp giảng dạy, triệu đồng",
  costsTitle: "Chi phí theo tháng",
  costsSub:
    "Lương giáo viên và hoa hồng đã duyệt, triệu đồng. Chi phí tin nhắn quá nhỏ để vẽ chung, xem ở ô riêng.",
  legendRevenue: "Doanh thu đã ghi nhận",
  legendMargin: "Lãi gộp giảng dạy",
  legendPay: "Lương giáo viên",
  legendCommission: "Hoa hồng",
  monthOpenCaption:
    "Tháng {m}/{y} chưa kết thúc: điểm tròn rỗng và nét chấm là số tạm tính.",
  viewTable: "Xem bảng số liệu",
  monthLink: "{month}: {parts}",
  // breakdowns
  byBranch: "Lãi gộp theo chi nhánh",
  byBranchSub: "Xếp từ cao xuống thấp, kèm tỷ lệ trên doanh thu.",
  byCourse: "Lãi gộp theo khóa học",
  byCourseSub:
    "Chi phí được tính cho khóa học khi biết khoản đó thuộc khóa nào.",
  notSplit: "Chưa tách theo khóa học",
  notSplitHelp:
    "Khoản thuộc chi nhánh nhưng không thuộc khóa học nào: thưởng thêm trên phiếu lương, thưởng bậc hoa hồng, tin xin đồng ý. Hệ thống không chia các khoản này theo tỷ lệ.",
  notSplitHow: "“Chưa tách theo khóa học” là gì?",
  notSplitOnly: "Chỉ có chi phí",
  courseSum:
    "Cộng các khóa học và dòng “Chưa tách theo khóa học” bằng lãi gộp của {scope}: {amount}.",
  courseSumNegative:
    "Cộng các khóa học và dòng “Chưa tách theo khóa học” bằng lãi gộp của {scope}: −{amount}.",
  referenceTitle: "Chỉ để xem, không trừ vào lãi gộp",
  referenceSub: "Hai khoản này không cộng với nhau và không cộng vào chi phí.",
  discounts: "Giảm giá đã áp dụng",
  discountsNote:
    "{n} khoản. Đã được trừ khi tính doanh thu, nên không trừ thêm.",
  rewards: "Quà giới thiệu",
  rewardsNote:
    "{n} quà đã trao. Quà dạng mã giảm giá sẽ làm giảm doanh thu khi mã được dùng.",
  // notes
  notesTitle: "Cần biết khi đọc số liệu",
  noteMessages: "Tin nhắn chưa có chi phí: {n}",
  noteMessagesBody:
    "Zalo chưa báo giá cho các tin này nên chi phí tin nhắn có thể thấp hơn thực tế. Số sẽ đúng khi trung tâm ghi giá mẫu tin.",
  noteGifts: "Quà tặng chưa ghi giá trị: {n}",
  noteGiftsBody:
    "Các quà này được đếm nhưng chưa có số tiền trong quà giới thiệu.",
  noteNoPrice: "Ghi danh chưa có học phí: {n}",
  noteNoPriceBody:
    "Các ghi danh này chưa có doanh thu, nên chưa nằm trong lãi gộp.",
  noteList: "Xem danh sách",
  noteBadge: "{n} lưu ý",
  // table
  tableMonths: "Theo tháng",
  tableCourses: "Theo khóa học, {month}",
  cols: {
    month: "Tháng",
    revenue: "Doanh thu",
    pay: "Lương",
    commission: "Hoa hồng",
    messages: "Tin nhắn",
    margin: "Lãi gộp",
    pending: "Chưa trừ",
    course: "Khóa học",
    branch: "Chi nhánh",
    state: "Tình trạng",
  },
  stateFinal: "Đã chốt",
  total: "Cộng",
  // states
  emptyTitle: "Chưa có dữ liệu trong khoảng này",
  emptyBody:
    "Doanh thu, lương và hoa hồng hiện ở đây khi trung tâm đã có ghi danh và phiếu lương được duyệt.",
  emptyAction: "Xem {month}",
  forbiddenTitle: "Bạn không có quyền xem trang này",
  forbiddenBack: "Về Tiền và doanh thu",
  // settings
  settingsTitle: "Quy định của trung tâm",
  settingsIntro:
    "Các quy định chung của trung tâm. Trung tâm dùng giá trị mặc định cho đến khi chủ trung tâm thay đổi.",
  settingsGroup: "Học phí",
  settingsRows: [
    {
      label: "Ai xem lương theo từng giáo viên trong báo cáo",
      help: "Báo cáo Lương và hoa hồng có phần Theo giáo viên, cho thấy lương của từng giáo viên. Chủ trung tâm luôn xem được. Chọn thêm những vai trò được xem phần này ở chi nhánh của mình. Mỗi lần xem được ghi vào nhật ký thao tác.",
      options: [
        ["Quản lý chi nhánh", true],
        ["Kế toán", true],
        ["Nhân sự", true],
      ],
    },
    {
      label: "Ai xem chi phí và lãi gộp giảng dạy",
      help: "Chủ trung tâm luôn xem được trang Chi phí và lãi gộp, nơi có lương giáo viên, hoa hồng, chi phí tin nhắn và lãi gộp giảng dạy. Chọn thêm vai trò được xem trang này ở chi nhánh của mình. Vai trò không được chọn sẽ không vào được trang, dù đã xem được lương hoặc hoa hồng ở nơi khác, vì các số đó cộng lại thành lãi gộp. Nhân sự, tư vấn viên và giáo viên không bao giờ xem được.",
      options: [
        ["Quản lý chi nhánh", true],
        ["Kế toán", false],
      ],
    },
  ],
  save: "Lưu thay đổi",
  reset: "Bỏ thay đổi",
  settingsNav: ["Quy định của trung tâm", "Cảnh báo", "Xuất dữ liệu"],
};

const fmt = (s: string, v: Record<string, string | number>) =>
  s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? ""));

// ---------------------------------------------------------------- the model (generated, fake; VND integers)

const MONTHS = [
  "2025-12",
  "2026-01",
  "2026-02",
  "2026-03",
  "2026-04",
  "2026-05",
  "2026-06",
  "2026-07",
  "2026-08",
  "2026-09",
  "2026-10",
  "2026-11",
  "2026-12",
] as const;
const CURRENT = 12; // 2026-12 has not ended
const NOV = 11;
const AUG = 8;
type BranchId = 1 | 2;
type Variant = "normal" | "negative";
type Line = {
  rev: number;
  payA: number;
  payD: number;
  comA: number;
  comD: number;
  comU: number;
  msg: number;
};

const tr = (x: number) => Math.round(x * 1000) * 1000; // triệu (a decimal) to VND, in whole thousands
const RAW: Record<
  BranchId,
  { rev: number[]; pay: number[]; com: number[]; msg: number[] }
> = {
  1: {
    rev: [115, 118, 121, 117, 126, 131, 129, 135, 138, 142, 147, 153, 158],
    pay: [49.5, 51, 52, 50, 54, 56, 55, 58, 59, 61, 63, 65, 38],
    com: [6.9, 7.1, 7.4, 6.8, 7.9, 8.2, 8, 8.6, 8.8, 9.1, 9.5, 10, 0],
    msg: [
      0.41, 0.42, 0.4, 0.41, 0.45, 0.47, 0.46, 0.48, 0.5, 0.52, 0.54, 0.56,
      0.58,
    ],
  },
  2: {
    rev: [82, 84, 86, 83, 88, 92, 95, 97, 101, 104, 106, 109, 112],
    pay: [40, 41, 42, 40, 43, 44, 45, 46, 47, 48, 49, 50, 29],
    com: [4.5, 4.6, 4.8, 4.4, 5, 5.2, 5.5, 5.6, 5.9, 6, 6.2, 6.4, 0],
    msg: [
      0.27, 0.28, 0.27, 0.28, 0.3, 0.31, 0.32, 0.33, 0.34, 0.35, 0.36, 0.37,
      0.38,
    ],
  },
};
/** What the December figures still wait for (draft pay statements, draft commission statements, commission on no statement). */
const PENDING_DEC: Record<
  BranchId,
  { payD: number; comD: number; comU: number }
> = {
  1: { payD: 28, comD: 7.4, comU: 3 },
  2: { payD: 22, comD: 4.6, comU: 2 },
};
/** August of the "negative" variant: a slow summer month with the same teachers on the pay roll. */
const NEG_AUG: Record<BranchId, { rev: number; pay: number; com: number }> = {
  1: { rev: 80, pay: 72, com: 12 },
  2: { rev: 52, pay: 54, com: 6 },
};

function branchLine(b: BranchId, i: number, v: Variant): Line {
  const r = RAW[b];
  let rev = r.rev[i];
  let pay = r.pay[i];
  let com = r.com[i];
  if (v === "negative" && i === AUG) ({ rev, pay, com } = NEG_AUG[b]);
  const dec = i === CURRENT ? PENDING_DEC[b] : { payD: 0, comD: 0, comU: 0 };
  return {
    rev: tr(rev),
    payA: tr(pay),
    payD: tr(dec.payD),
    comA: tr(com),
    comD: tr(dec.comD),
    comU: tr(dec.comU),
    msg: tr(r.msg[i]),
  };
}
const addLines = (a: Line, b: Line): Line => ({
  rev: a.rev + b.rev,
  payA: a.payA + b.payA,
  payD: a.payD + b.payD,
  comA: a.comA + b.comA,
  comD: a.comD + b.comD,
  comU: a.comU + b.comU,
  msg: a.msg + b.msg,
});
const ZERO: Line = {
  rev: 0,
  payA: 0,
  payD: 0,
  comA: 0,
  comD: 0,
  comU: 0,
  msg: 0,
};
const lineOf = (bs: BranchId[], i: number, v: Variant) =>
  bs.reduce((acc, b) => addLines(acc, branchLine(b, i, v)), ZERO);
export const marginOf = (l: Line) => l.rev - l.payA - l.comA - l.msg;
export const pendingOf = (l: Line) => l.payD + l.comD + l.comU;
const isProvisional = (l: Line, i: number) => i === CURRENT || pendingOf(l) > 0;

// Courses: fake names, revenue shares and cost weights per branch.
const COURSES = [
  "Khóa thiếu nhi (Mẫu)",
  "Khóa giao tiếp (Mẫu)",
  "Khóa luyện thi (Mẫu)",
  "Khóa sơ cấp (Mẫu)",
  "Khóa thiếu niên (Mẫu)",
];
const SHARE: Record<BranchId, number[]> = {
  1: [28, 26, 22, 14, 10],
  2: [24, 30, 18, 16, 12],
};
const PAY_W = [1.0, 0.95, 1.1, 1.0, 1.15];
const COM_W = [1.0, 1.1, 1.05, 0.9, 0.95];
/** Amounts of a branch that belong to no course (pay bonus, commission tier bonus, consent requests). */
function noCourse(
  b: BranchId,
  i: number,
  v: Variant,
): { pay: number; com: number; msg: number } {
  const l = branchLine(b, i, v);
  const base =
    b === 1
      ? { pay: tr(1.2), com: tr(1.5), msg: 60_000 }
      : { pay: tr(0.8), com: tr(1.0), msg: 40_000 };
  if (v === "negative" && i === AUG && b === 2) base.pay = tr(6);
  return {
    pay: Math.min(base.pay, l.payA),
    com: Math.min(base.com, l.comA),
    msg: Math.min(base.msg, l.msg),
  };
}
/** Splits an integer by weights; the remainder goes to the largest weights, so the parts add up exactly. */
export function splitInt(total: number, weights: number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0) return weights.map(() => 0);
  const parts = weights.map((w) => Math.floor((total * w) / sum));
  let rest = total - parts.reduce((a, b) => a + b, 0);
  const order = weights
    .map((w, k) => [w, k] as const)
    .sort((x, y) => y[0] - x[0]);
  for (let k = 0; rest > 0; k = (k + 1) % order.length, rest--)
    parts[order[k][1]] += 1;
  return parts;
}
export type CourseRow = {
  name: string;
  rev: number;
  pay: number;
  com: number;
  msg: number;
  margin: number;
};
export function coursesOf(
  bs: BranchId[],
  i: number,
  v: Variant,
): {
  rows: CourseRow[];
  none: { pay: number; com: number; msg: number; margin: number };
} {
  const rows: CourseRow[] = COURSES.map((name) => ({
    name,
    rev: 0,
    pay: 0,
    com: 0,
    msg: 0,
    margin: 0,
  }));
  const none = { pay: 0, com: 0, msg: 0, margin: 0 };
  for (const b of bs) {
    const l = branchLine(b, i, v);
    const nc = noCourse(b, i, v);
    const rev = splitInt(l.rev, SHARE[b]);
    const pay = splitInt(
      l.payA - nc.pay,
      rev.map((x, k) => x * PAY_W[k]),
    );
    const com = splitInt(
      l.comA - nc.com,
      rev.map((x, k) => x * COM_W[k]),
    );
    const msg = splitInt(l.msg - nc.msg, rev);
    rows.forEach((r, k) => {
      r.rev += rev[k];
      r.pay += pay[k];
      r.com += com[k];
      r.msg += msg[k];
    });
    none.pay += nc.pay;
    none.com += nc.com;
    none.msg += nc.msg;
  }
  for (const r of rows) r.margin = r.rev - r.pay - r.com - r.msg;
  none.margin = -(none.pay + none.com + none.msg);
  return { rows, none };
}

// Reference figures and notes (fake counts).
const REF = {
  discountsVnd: tr(8.4),
  discountsN: 14,
  rewardsVnd: tr(1.6),
  rewardsN: 4,
};
const MESSAGES_SENT = 1240;
const thousands = (n: number) =>
  n.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");

// ---------------------------------------------------------------- formatting

const esc = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const dec1 = (n: number) =>
  (Math.round(n * 10) / 10).toString().replace(".", ",");
const MINUS = "\u2212";
/** Compact VND: 21,4 triệu, 850 nghìn; a negative amount gets a real minus sign. */
export function compact(v: number): string {
  if (v < 0) return `${MINUS}${compact(-v)}`;
  if (v >= 1e9) return `${dec1(v / 1e9)} tỷ`;
  if (v >= 1e6) return `${dec1(v / 1e6)} triệu`;
  if (v >= 1e3) return `${Math.round(v / 1e3)} nghìn`;
  return `${v} ₫`;
}
export const full = (v: number) =>
  `${v < 0 ? MINUS : ""}${Math.abs(v)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ".")} ₫`;
const spct = (n: number) => `${n < 0 ? MINUS : ""}${Math.abs(n)}`;
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 100) : 0);
const monthName = (i: number) =>
  fmt(COPY.monthName, {
    m: String(Number(MONTHS[i].slice(5))).padStart(2, "0"),
    y: MONTHS[i].slice(0, 4),
  });
const monthShort = (i: number) => {
  const m = Number(MONTHS[i].slice(5));
  const y = MONTHS[i].slice(2, 4);
  return i === 0 || m === 1 ? `T${m}/${y}` : `T${m}`;
};
const monthBare = (i: number) =>
  i === 0 || Number(MONTHS[i].slice(5)) === 1
    ? `T${Number(MONTHS[i].slice(5))}<br>/${MONTHS[i].slice(2, 4)}`
    : String(Number(MONTHS[i].slice(5)));

// ---------------------------------------------------------------- html helpers

const svg = (d: string) =>
  `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICONS = {
  menu: svg('<path d="M4 6h16M4 12h16M4 18h16"/>'),
  info: svg('<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>'),
  lock: svg(
    '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
  ),
  chart: svg('<path d="M4 20V4M4 20h16"/><path d="m8 15 4-4 3 3 5-6"/>'),
};

type Role = "owner" | "manager" | "accountant";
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
<link rel="stylesheet" href="${ctx.base}/pay-people-demo.css">
<link rel="stylesheet" href="${ctx.base}/costs-margin-demo.css">
</head>
<body class="cd">`;

function strip(ctx: Ctx): string {
  const li = (p: PageDef) =>
    `<li${p.id === ctx.current ? ' aria-current="page"' : ""}><a href="${ctx.href(p.id)}">${esc(p.label)}</a></li>`;
  return `<div class="cd-strip"><details><summary>${esc(COPY.strip)} ${esc(COPY.stripMenu)}</summary><ul>
${PAGES.map(li).join("")}<li class="grp"><a href="${ctx.base}/">${esc(COPY.stripBack)}</a></li></ul></details></div>`;
}

const NAV: Record<Role, string[]> = {
  owner: [
    "Hiệu quả kinh doanh",
    "Cần duyệt",
    "Học viên",
    "Lớp học",
    "Học phí",
    "Cài đặt",
  ],
  manager: ["Hiệu quả kinh doanh", "Học viên", "Lớp học", "Học phí"],
  accountant: ["Hiệu quả kinh doanh", "Học phí", "Bảng lương"],
};

/** Staff shell: sidebar on a desktop, a top bar on a phone. */
function shell(
  ctx: Ctx,
  role: Role,
  title: string,
  body: string,
  current: string,
  settingsOpen = false,
): string {
  const nav = NAV[role]
    .map((n) => {
      const sub =
        n === "Cài đặt" && settingsOpen
          ? COPY.settingsNav
              .map(
                (s) =>
                  `<a class="sub" href="${ctx.href("settings")}"${s === COPY.settingsNav[0] ? ' aria-current="page"' : ""}>${esc(s)}</a>`,
              )
              .join("")
          : "";
      const target =
        n === "Cài đặt"
          ? "settings"
          : role === "accountant"
            ? "refused"
            : role === "manager"
              ? "manager"
              : "owner";
      return `<a href="${ctx.href(target)}"${n === current ? ' aria-current="page"' : ""}>${esc(n)}</a>${sub}`;
    })
    .join("");
  return `${head(ctx, title)}${strip(ctx)}
<div class="oa-wrap"><aside class="s-side"><div class="s-brand"><span class="p-logo" aria-hidden="true">A</span>${esc(COPY.center)}</div>
<nav class="s-nav" aria-label="${esc(COPY.navLabel)}">${nav}</nav></aside>
<div><header class="oa-bar"><a class="ap-menu" style="display:inline-grid" href="${ctx.href(ctx.current)}" aria-label="${esc(COPY.menu)}">${ICONS.menu}</a>
<div class="grow"><strong>${esc(COPY.center)}</strong><span class="small muted" style="display:block">${esc(COPY.who[role])}</span></div></header>
<main class="oa-main" id="main">${body}</main></div></div>
<script src="${ctx.base}/pay-people-demo.js"></script>
</body>
</html>
`;
}

// ---------------------------------------------------------------- pieces

/** Tabs of Hiệu quả kinh doanh; the costs tab only for someone allowed (never rendered for a refused role). */
function sectionTabs(
  ctx: Ctx,
  o: { costs: boolean; compare: boolean },
): string {
  const S = COPY.sections;
  const items: [string, string, boolean][] = [
    [S.money, "money", false],
    [S.students, "students", false],
    [S.teaching, "teaching", false],
  ];
  if (o.costs) items.push([S.costs, "owner", true]);
  if (o.compare) items.push([S.compare, "compare", false]);
  return `<nav class="ap-chips" aria-label="${esc(COPY.sectionsLabel)}">${items
    .map(
      ([label, , here]) =>
        `<a class="ap-chip" href="${ctx.href(ctx.current)}"${here ? ' aria-current="page"' : ""}>${esc(label)}</a>`,
    )
    .join("")}</nav>`;
}

function header(scope: string, extra = ""): string {
  return `<div class="stack-sm"><h1>${esc(COPY.title)}</h1><p class="small muted">${esc(COPY.subtitle)} · ${esc(scope)}${extra}</p></div>`;
}

function filterBar(o: {
  month: number;
  branch: "all" | BranchId | null;
}): string {
  const opts = MONTHS.map((_, i) => i)
    .reverse()
    .map(
      (i) =>
        `<option${i === o.month ? " selected" : ""}>${esc(monthName(i))}</option>`,
    )
    .join("");
  const branch =
    o.branch === null
      ? ""
      : `<label class="small muted" for="branch">${esc(COPY.branch)}</label><select class="select" id="branch"><option${o.branch === "all" ? " selected" : ""}>${esc(COPY.allBranches)}</option><option${o.branch === 1 ? " selected" : ""}>Chi nhánh 1</option><option${o.branch === 2 ? " selected" : ""}>Chi nhánh 2</option></select>`;
  return `<div class="pp-filters" role="group" aria-label="${esc(COPY.month)}"><label class="small muted" for="month">${esc(COPY.month)}</label><select class="select" id="month">${opts}</select>${branch}<a class="btn" href="#">${esc(COPY.apply)}</a></div>`;
}

const provChip = () => `<span class="cm-prov">${esc(COPY.provisional)}</span>`;
const negChip = () => `<span class="cm-neg">${esc(COPY.negative)}</span>`;

function sparkline(vals: number[]): string {
  const min = Math.min(...vals);
  const max = Math.max(...vals);
  const span = max - min || 1;
  const pts = vals
    .map(
      (v, k) =>
        `${((k / Math.max(1, vals.length - 1)) * 70 + 1).toFixed(1)},${(22 - ((v - min) / span) * 20).toFixed(1)}`,
    )
    .join(" ");
  return `<svg class="cm-spark" viewBox="0 0 72 24" aria-hidden="true"><polyline points="${pts}" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round" stroke-linecap="round"/></svg>`;
}

/** Change chip against the previous month: arrow and sign carry the meaning, colour only tints it. */
function delta(cur: number, prev: number, moreIsBetter: boolean): string {
  if (cur === prev)
    return `<span class="cm-delta flat">${esc(COPY.noChange)}</span>`;
  const up = cur > prev;
  const good = up === moreIsBetter;
  const cls = good ? "good" : "bad";
  const diff = Math.abs(cur - prev);
  if (prev === 0)
    return `<span class="cm-delta flat">${esc(COPY.prevZero)}</span>`;
  if (prev < 0) {
    const text = `${up ? "+" : MINUS}${compact(diff)}`;
    return `<span class="cm-delta ${cls}"><span aria-hidden="true">${up ? "▲" : "▼"} ${esc(text)}</span><span class="cm-sr">${esc(fmt(up ? COPY.riseAmount : COPY.fallAmount, { amount: full(diff) }))}</span></span>`;
  }
  const p = Math.round((diff / Math.abs(prev)) * 100);
  return `<span class="cm-delta ${cls}"><span aria-hidden="true">${up ? "▲" : "▼"} ${up ? "+" : MINUS}${p}%</span><span class="cm-sr">${esc(fmt(up ? COPY.rise : COPY.fall, { amount: full(diff), pct: p }))}</span></span>`;
}

type TileIn = {
  cls?: string;
  label: string;
  value: number;
  chips: string;
  spark: number[];
  note: string;
  tone?: "neg";
};
function tile(t: TileIn): string {
  return `<div class="cm-tile ${t.cls ?? ""}"><span class="k">${esc(t.label)}</span>
<span class="v${t.tone === "neg" ? " neg" : ""}">${esc(compact(t.value))}<span class="cm-sr"> (${esc(full(t.value))})</span></span>
<span class="cm-meta">${t.chips}${t.spark.length > 1 ? sparkline(t.spark) : ""}</span>
<span class="n">${t.note}</span></div>`;
}

type View = {
  bs: BranchId[];
  i: number;
  v: Variant;
  scope: string;
  messagesNoCost: number;
};

function tiles(w: View): string {
  const cur = lineOf(w.bs, w.i, w.v);
  const prov = isProvisional(cur, w.i);
  const open = w.i === CURRENT;
  const prev = w.i > 0 ? lineOf(w.bs, w.i - 1, w.v) : cur;
  const upto = open ? w.i : w.i + 1; // the month still open is left out of the sparklines
  const series = (f: (l: Line) => number) =>
    MONTHS.slice(0, upto).map((_, k) => f(lineOf(w.bs, k, w.v)));
  const m = marginOf(cur);
  const chips = (c: number, p: number, better: boolean, provisional = false) =>
    open
      ? provisional
        ? provChip()
        : ""
      : delta(c, p, better) + (provisional ? provChip() : "");
  const pend = pendingOf(cur);
  const note = (s: string) => esc(s);
  const marginNote = [
    m > 0 && cur.rev > 0
      ? `<span>${esc(fmt(COPY.ofRevenue, { pct: spct(Math.round((m / cur.rev) * 100)) }))}</span>`
      : "",
    prov
      ? `<strong>${esc(fmt(COPY.notDeducted, { amount: compact(pend) }))}</strong>`
      : "",
    `<span>${esc(COPY.excludes)}</span>`,
  ].join("");
  const costNote = (pending: number) =>
    pending > 0
      ? `<strong>${esc(fmt(COPY.notDeducted, { amount: compact(pending) }))}</strong>`
      : "";
  const msgNote = `${note(fmt(COPY.messageCount, { n: thousands(w.bs.length === 2 ? MESSAGES_SENT : Math.round(MESSAGES_SENT * (w.bs[0] === 1 ? 0.6 : 0.4))) }))}${w.messagesNoCost > 0 ? `<a class="cm-link" href="#luu-y">${esc(fmt(COPY.noteMessages, { n: w.messagesNoCost }))}</a>` : ""}`;
  return `<div class="cm-tiles">
${tile({ cls: "main", label: COPY.tiles.margin, value: m, chips: (m < 0 ? negChip() : "") + chips(m, marginOf(prev), true, prov), spark: series(marginOf), note: marginNote, tone: m < 0 ? "neg" : undefined })}
${tile({ label: COPY.tiles.revenue, value: cur.rev, chips: open ? "" : delta(cur.rev, prev.rev, true), spark: series((l) => l.rev), note: open ? note(COPY.monthOpen) : "" })}
${tile({ label: COPY.tiles.pay, value: cur.payA, chips: chips(cur.payA, prev.payA, false, cur.payD > 0), spark: series((l) => l.payA), note: costNote(cur.payD) })}
${tile({ label: COPY.tiles.commission, value: cur.comA, chips: chips(cur.comA, prev.comA, false, cur.comD + cur.comU > 0), spark: series((l) => l.comA), note: costNote(cur.comD + cur.comU) })}
${tile({ label: COPY.tiles.messages, value: cur.msg, chips: open ? "" : delta(cur.msg, prev.msg, false), spark: series((l) => l.msg), note: msgNote })}
</div>`;
}

function provNotice(w: View): string {
  const cur = lineOf(w.bs, w.i, w.v);
  if (!isProvisional(cur, w.i)) return "";
  const parts = [
    cur.payD > 0 ? fmt(COPY.provPay, { amount: compact(cur.payD) }) : "",
    cur.comD > 0 ? fmt(COPY.provCommission, { amount: compact(cur.comD) }) : "",
    cur.comU > 0 ? fmt(COPY.provUnfiled, { amount: compact(cur.comU) }) : "",
  ].filter(Boolean);
  return `<p class="notice notice-warn cm-prov-note" role="note"><strong>${esc(COPY.provTitle)}</strong> ${esc(fmt(COPY.provBody, { amount: compact(pendingOf(cur)), parts: parts.join("; ") }))}</p>`;
}

// ---- trend chart (HTML + one stretched SVG, so labels and markers are never distorted)

type Series = {
  name: string;
  vals: number[];
  color: string;
  dash: string;
  marker: "circle" | "square";
};
function niceTicks(min: number, max: number): number[] {
  const span = Math.max(max - Math.min(min, 0), 1);
  const raw = span / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step =
    [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? 10 * pow;
  const lo = Math.floor(Math.min(min, 0) / step) * step;
  const hi = Math.ceil(max / step) * step;
  const out: number[] = [];
  for (let t = lo; t <= hi + step / 2; t += step)
    out.push(Math.round(t * 1e6) / 1e6);
  return out;
}

function trendPanel(o: {
  id: string;
  title: string;
  sub: string;
  series: Series[];
  selected: number;
  v: Variant;
  namesOf: (i: number) => string;
}): string {
  const n = MONTHS.length;
  const all = o.series.flatMap((s) => s.vals);
  const ticks = niceTicks(Math.min(...all) / 1e6, Math.max(...all) / 1e6);
  const lo = ticks[0];
  const hi = ticks[ticks.length - 1];
  const y = (v: number) => ((v / 1e6 - lo) / (hi - lo)) * 100; // percent from the bottom
  const x = (k: number) => ((k + 0.5) / n) * 100;
  const grid = ticks
    .map(
      (t) =>
        `<line x1="0" x2="100" y1="${100 - ((t - lo) / (hi - lo)) * 100}" y2="${100 - ((t - lo) / (hi - lo)) * 100}" class="${t === 0 ? "zero" : "g"}" vector-effect="non-scaling-stroke"/>`,
    )
    .join("");
  const labels = ticks
    .map(
      (t) =>
        `<span class="cm-y" style="bottom:${((t - lo) / (hi - lo)) * 100}%">${t < 0 ? MINUS : ""}${Math.abs(t)}</span>`,
    )
    .join("");
  const lines = o.series
    .map((s) => {
      const pts = s.vals.map(
        (v, k) => `${x(k).toFixed(2)},${(100 - y(v)).toFixed(2)}`,
      );
      const solid = pts.slice(0, CURRENT + 1).join(" ");
      const last = pts.slice(CURRENT, CURRENT + 2).join(" ");
      return `<polyline points="${solid}" fill="none" stroke="${s.color}" stroke-width="2.5" stroke-dasharray="${s.dash}" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>${
        pts.length > CURRENT + 1
          ? `<polyline points="${last}" fill="none" stroke="${s.color}" stroke-width="2.5" stroke-dasharray="1 5" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`
          : ""
      }`;
    })
    .join("");
  const dots = o.series
    .map((s) =>
      s.vals
        .map(
          (v, k) =>
            `<i class="cm-dot ${s.marker}${k === CURRENT ? " open" : ""}" style="left:${x(k)}%;bottom:${y(v)}%;--c:${s.color}"></i>`,
        )
        .join(""),
    )
    .join("");
  const band = `<div class="cm-band" style="left:${(o.selected / n) * 100}%;width:${100 / n}%"></div>`;
  const months = MONTHS.map(
    (_, k) =>
      `<li><a href="#bang" data-open-table="bang" aria-label="${esc(o.namesOf(k))}"${k === o.selected ? ' aria-current="true"' : ""}><span class="full">${monthBare(k).startsWith("T") ? monthBare(k) : esc(monthShort(k))}</span><span class="short">${monthBare(k)}</span></a></li>`,
  ).join("");
  const legend = o.series
    .map(
      (s) =>
        `<span class="cm-lg"><svg viewBox="0 0 28 10" width="28" height="10" aria-hidden="true"><line x1="0" x2="28" y1="5" y2="5" stroke="${s.color}" stroke-width="2.5" stroke-dasharray="${s.dash}"/><${s.marker === "circle" ? 'circle cx="14" cy="5" r="3.5"' : 'rect x="10.5" y="1.5" width="7" height="7"'} fill="${s.color}"/></svg>${esc(s.name)}</span>`,
    )
    .join("");
  return `<section class="pp-panel cm-panel" aria-labelledby="${o.id}-t"><header><h2 id="${o.id}-t">${esc(o.title)}</h2><a class="small" href="#bang" data-open-table="bang">${esc(COPY.viewTable)}</a></header>
<p class="pp-help">${esc(o.sub)}</p>
<div class="cm-legend">${legend}</div>
<div class="cm-chart"><div class="cm-plot">${band}<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${grid}${lines}</svg>${labels}${dots}</div>
<ol class="cm-months" aria-label="${esc(o.title)}">${months}</ol></div>
<p class="pp-help">${esc(fmt(COPY.monthOpenCaption, { m: "12", y: "2026" }))}</p></section>`;
}

function helpBox(title: string, body: string): string {
  return `<details class="cm-how"><summary>${ICONS.info}<span>${esc(title)}</span></summary><p>${esc(body)}</p></details>`;
}

// ---- breakdown panels

function branchPanel(w: View): string {
  const rows = ([1, 2] as BranchId[])
    .map((b) => {
      const l = lineOf([b], w.i, w.v);
      return {
        name: `Chi nhánh ${b}`,
        l,
        m: marginOf(l),
        prov: isProvisional(l, w.i),
      };
    })
    .sort((a, b) => b.m - a.m);
  const max = Math.max(...rows.map((r) => Math.abs(r.m)), 1);
  const li = rows
    .map((r) => {
      const aria = `${r.name}: lãi gộp giảng dạy ${full(r.m)}${r.m < 0 ? `, doanh thu ${full(r.l.rev)}` : `, ${pct(r.m, r.l.rev)}% doanh thu`}${r.m < 0 ? ", âm" : ""}${r.prov ? `. ${COPY.provisional}, ${fmt(COPY.notDeducted, { amount: full(pendingOf(r.l)) }).toLowerCase()}` : ""}.`;
      return `<li class="bl-row" role="img" aria-label="${esc(aria)}"><span class="bl-lbl">${esc(r.name)} ${r.prov ? provChip() : ""}${r.m < 0 ? negChip() : ""}</span><span class="bl-val">${esc(compact(r.m))} ${r.m < 0 ? "" : `<span class="pct">· ${esc(fmt(COPY.ofRevenue, { pct: spct(Math.round((r.m / r.l.rev) * 100)) }))}</span>`}</span>
<span class="bl-track" aria-hidden="true"><span class="bl-bar${r.m < 0 ? " neg" : ""}${r.prov ? " prov" : ""}" style="width:${Math.max(2, Math.round((Math.abs(r.m) / max) * 100))}%"></span></span>
${r.prov ? `<span class="bl-prov" aria-hidden="true"><i class="hatch"></i>${esc(fmt(COPY.notDeducted, { amount: compact(pendingOf(r.l)) }))}</span>` : ""}</li>`;
    })
    .join("");
  return `<section class="pp-panel" aria-labelledby="br-t"><header><h2 id="br-t">${esc(COPY.byBranch)}</h2></header><p class="pp-help">${esc(COPY.byBranchSub)}</p><ul class="bl">${li}</ul></section>`;
}

function coursePanel(w: View): string {
  const { rows, none } = coursesOf(w.bs, w.i, w.v);
  const cur = lineOf(w.bs, w.i, w.v);
  const prov = isProvisional(cur, w.i);
  const sorted = [...rows].sort((a, b) => b.margin - a.margin);
  const max = Math.max(
    ...sorted.map((r) => Math.abs(r.margin)),
    Math.abs(none.margin),
    1,
  );
  const bar = (v: number, cls = "") =>
    `<span class="bl-track" aria-hidden="true"><span class="bl-bar${v < 0 ? " neg" : ""}${prov ? " prov" : ""} ${cls}" style="width:${Math.max(2, Math.round((Math.abs(v) / max) * 100))}%"></span></span>`;
  const li = sorted
    .map((r) => {
      const aria = `${r.name}: lãi gộp giảng dạy ${full(r.margin)}${r.margin < 0 ? `, doanh thu ${full(r.rev)}` : `, ${pct(r.margin, r.rev)}% doanh thu ${full(r.rev)}`}${r.margin < 0 ? ", âm" : ""}.`;
      return `<li class="bl-row" role="img" aria-label="${esc(aria)}"><span class="bl-lbl">${esc(r.name)} ${r.margin < 0 ? negChip() : ""}</span><span class="bl-val">${esc(compact(r.margin))} ${r.margin < 0 ? "" : `<span class="pct">· ${esc(fmt(COPY.ofRevenue, { pct: spct(Math.round((r.margin / r.rev) * 100)) }))}</span>`}</span>${bar(r.margin)}</li>`;
    })
    .join("");
  const noneRow = `<li class="bl-row bl-rest" role="img" aria-label="${esc(`${COPY.notSplit}: ${full(none.margin)}. ${COPY.notSplitOnly}.`)}"><span class="bl-lbl">${esc(COPY.notSplit)} <span class="cm-only">${esc(COPY.notSplitOnly)}</span></span><span class="bl-val">${esc(compact(none.margin))}</span>${bar(none.margin, "none")}</li>`;
  const total = rows.reduce((a, r) => a + r.margin, 0) + none.margin;
  const sumText = fmt(total < 0 ? COPY.courseSumNegative : COPY.courseSum, {
    scope: w.scope.toLowerCase(),
    amount: compact(Math.abs(total)).replace(MINUS, ""),
  });
  return `<section class="pp-panel wide" aria-labelledby="co-t"><header><h2 id="co-t">${esc(COPY.byCourse)}</h2>${prov ? provChip() : ""}</header><p class="pp-help">${esc(COPY.byCourseSub)}</p>
<ul class="bl">${li}${noneRow}</ul>
${helpBox(COPY.notSplitHow, COPY.notSplitHelp)}<p class="pp-help cm-sum">${esc(sumText)}</p></section>`;
}

function referencePanel(
  w: View,
  o: { giftsNoValue: number; wide: boolean },
): string {
  const scale = w.bs.length === 2 ? 1 : w.bs[0] === 1 ? 0.6 : 0.4;
  const dv = Math.round((REF.discountsVnd * scale) / 1000) * 1000;
  const rv = Math.round((REF.rewardsVnd * scale) / 1000) * 1000;
  const dn = Math.round(REF.discountsN * scale);
  const rn = Math.max(1, Math.round(REF.rewardsN * scale));
  const row = (k: string, v: number, n: string, extra = "") =>
    `<li class="cm-ref"><div><strong>${esc(k)}</strong><span class="small muted">${esc(n)}</span>${extra}</div><span class="amt">${esc(compact(v))}</span></li>`;
  const gifts =
    o.giftsNoValue > 0
      ? `<span class="small cm-warn">${esc(fmt(COPY.noteGifts, { n: o.giftsNoValue }))}</span>`
      : "";
  return `<section class="pp-panel${o.wide ? " wide" : ""}" aria-labelledby="ref-t"><header><h2 id="ref-t">${esc(COPY.referenceTitle)}</h2></header><p class="pp-help">${esc(COPY.referenceSub)}</p>
<ul class="cm-refs">${row(COPY.discounts, dv, fmt(COPY.discountsNote, { n: dn }))}${row(COPY.rewards, rv, fmt(COPY.rewardsNote, { n: rn }), gifts)}</ul></section>`;
}

function notesPanel(o: {
  messages: number;
  gifts: number;
  noPrice: number;
}): string {
  const items = [
    o.messages > 0
      ? [fmt(COPY.noteMessages, { n: o.messages }), COPY.noteMessagesBody]
      : null,
    o.gifts > 0
      ? [fmt(COPY.noteGifts, { n: o.gifts }), COPY.noteGiftsBody]
      : null,
    o.noPrice > 0
      ? [fmt(COPY.noteNoPrice, { n: o.noPrice }), COPY.noteNoPriceBody]
      : null,
  ].filter((x): x is string[] => x !== null);
  if (items.length === 0) return "";
  const li = items
    .map(
      ([t, b]) =>
        `<li><span class="ic-wrap">${ICONS.info}</span><div><strong>${esc(t)}</strong><p class="small muted">${esc(b)}</p><a class="small" href="#">${esc(COPY.noteList)}</a></div></li>`,
    )
    .join("");
  return `<section class="pp-panel cm-notes" id="luu-y" aria-labelledby="notes-t"><header><h2 id="notes-t">${esc(COPY.notesTitle)}</h2><span class="cm-count">${esc(fmt(COPY.noteBadge, { n: items.length }))}</span></header><ul>${li}</ul></section>`;
}

function tableBlock(w: View, open: boolean): string {
  const C = COPY.cols;
  const monthRows = MONTHS.map((_, i) => ({ i, l: lineOf(w.bs, i, w.v) }));
  const t1 = `<div class="tbl-wrap"><table class="tbl"><caption>${esc(COPY.tableMonths)}</caption><thead><tr><th scope="col">${esc(C.month)}</th><th scope="col" class="num">${esc(C.revenue)}</th><th scope="col" class="num">${esc(C.pay)}</th><th scope="col" class="num">${esc(C.commission)}</th><th scope="col" class="num">${esc(C.messages)}</th><th scope="col" class="num">${esc(C.margin)}</th><th scope="col" class="num">${esc(C.pending)}</th></tr></thead><tbody>
${monthRows
  .map(({ i, l }) => {
    const prov = isProvisional(l, i);
    return `<tr${i === w.i ? ' class="sel"' : ""}><th scope="row" style="font-weight:${i === w.i ? 700 : 500};text-align:left">${esc(monthName(i))}${prov ? ` ${provChip()}` : ""}</th><td class="num">${esc(full(l.rev))}</td><td class="num">${esc(full(l.payA))}</td><td class="num">${esc(full(l.comA))}</td><td class="num">${esc(full(l.msg))}</td><td class="num"><strong>${esc(full(marginOf(l)))}</strong></td><td class="num">${pendingOf(l) > 0 ? esc(full(pendingOf(l))) : "–"}</td></tr>`;
  })
  .join("")}</tbody></table></div>`;
  const { rows, none } = coursesOf(w.bs, w.i, w.v);
  const tot = rows.reduce(
    (a, r) => ({
      rev: a.rev + r.rev,
      pay: a.pay + r.pay,
      com: a.com + r.com,
      msg: a.msg + r.msg,
      margin: a.margin + r.margin,
    }),
    { rev: 0, pay: 0, com: 0, msg: 0, margin: 0 },
  );
  const t2 = `<div class="tbl-wrap"><table class="tbl"><caption>${esc(fmt(COPY.tableCourses, { month: monthName(w.i) }))} · ${esc(w.scope)}</caption><thead><tr><th scope="col">${esc(C.course)}</th><th scope="col" class="num">${esc(C.revenue)}</th><th scope="col" class="num">${esc(C.pay)}</th><th scope="col" class="num">${esc(C.commission)}</th><th scope="col" class="num">${esc(C.messages)}</th><th scope="col" class="num">${esc(C.margin)}</th></tr></thead><tbody>
${rows.map((r) => `<tr><th scope="row" style="font-weight:500;text-align:left">${esc(r.name)}</th><td class="num">${esc(full(r.rev))}</td><td class="num">${esc(full(r.pay))}</td><td class="num">${esc(full(r.com))}</td><td class="num">${esc(full(r.msg))}</td><td class="num"><strong>${esc(full(r.margin))}</strong></td></tr>`).join("")}
<tr><th scope="row" style="font-weight:500;text-align:left">${esc(COPY.notSplit)}</th><td class="num">–</td><td class="num">${esc(full(none.pay))}</td><td class="num">${esc(full(none.com))}</td><td class="num">${esc(full(none.msg))}</td><td class="num"><strong>${esc(full(none.margin))}</strong></td></tr>
<tr><th scope="row" style="text-align:left">${esc(COPY.total)}</th><td class="num">${esc(full(tot.rev))}</td><td class="num">${esc(full(tot.pay + none.pay))}</td><td class="num">${esc(full(tot.com + none.com))}</td><td class="num">${esc(full(tot.msg + none.msg))}</td><td class="num"><strong>${esc(full(tot.margin + none.margin))}</strong></td></tr></tbody></table></div>`;
  return `<details class="pp-table" id="bang"${open ? " open" : ""}><summary>${esc(COPY.viewTable)}</summary><div class="body">${t1}${t2}</div></details>`;
}

// ---------------------------------------------------------------- pages

type Opts = {
  role?: Role;
  i?: number;
  v?: Variant;
  branch?: "all" | BranchId;
  notes?: { messages: number; gifts: number; noPrice: number };
  openTable?: boolean;
};

function costsPage(ctx: Ctx, o: Opts): string {
  const role = o.role ?? "owner";
  const i = o.i ?? NOV;
  const v = o.v ?? "normal";
  const branch = role === "manager" ? 1 : (o.branch ?? "all");
  const bs: BranchId[] = branch === "all" ? [1, 2] : [branch];
  const scope = branch === "all" ? COPY.allBranches : `Chi nhánh ${branch}`;
  const notes = o.notes ?? { messages: 0, gifts: 0, noPrice: 0 };
  const w: View = { bs, i, v, scope, messagesNoCost: notes.messages };

  const rev = MONTHS.map((_, k) => lineOf(bs, k, v));
  const names = (k: number) => {
    const l = rev[k];
    const tail = isProvisional(l, k)
      ? `, ${COPY.provisional.toLowerCase()}`
      : "";
    return `${monthName(k)}: doanh thu đã ghi nhận ${full(l.rev)}, lãi gộp giảng dạy ${full(marginOf(l))}${tail}`;
  };
  const namesCost = (k: number) =>
    `${monthName(k)}: lương giáo viên ${full(rev[k].payA)}, hoa hồng ${full(rev[k].comA)}${isProvisional(rev[k], k) ? `, ${COPY.provisional.toLowerCase()}` : ""}`;
  const main = trendPanel({
    id: "tr",
    title: COPY.trendTitle,
    sub: COPY.trendSub,
    selected: i,
    v,
    namesOf: names,
    series: [
      {
        name: COPY.legendRevenue,
        vals: rev.map((l) => l.rev),
        color: "#1d4ed8",
        dash: "0",
        marker: "circle",
      },
      {
        name: COPY.legendMargin,
        vals: rev.map(marginOf),
        color: "#0f766e",
        dash: "7 4",
        marker: "square",
      },
    ],
  });
  const costs = trendPanel({
    id: "cs",
    title: COPY.costsTitle,
    sub: COPY.costsSub,
    selected: i,
    v,
    namesOf: namesCost,
    series: [
      {
        name: COPY.legendPay,
        vals: rev.map((l) => l.payA),
        color: "#1d4ed8",
        dash: "0",
        marker: "circle",
      },
      {
        name: COPY.legendCommission,
        vals: rev.map((l) => l.comA),
        color: "#b45309",
        dash: "7 4",
        marker: "square",
      },
    ],
  });
  const showBranches = role === "owner" && branch === "all";
  const body = `${sectionTabs(ctx, { costs: true, compare: role === "owner" })}
${header(role === "manager" ? fmt(COPY.scopeManager, { branch: "Chi nhánh 1" }) : scope)}
${filterBar({ month: i, branch: role === "manager" ? null : branch })}
${tiles(w)}${provNotice(w)}
${main}${helpBox(COPY.howTitle, COPY.howBody)}
<div class="pp-grid">${costs}${showBranches ? branchPanel(w) : ""}${coursePanel(w)}${referencePanel(w, { giftsNoValue: notes.gifts, wide: !(notes.messages || notes.gifts || notes.noPrice) })}${notesPanel(notes)}</div>
${tableBlock(w, o.openTable ?? false)}`;
  return shell(ctx, role, COPY.title, body, "Hiệu quả kinh doanh");
}

function emptyPage(ctx: Ctx): string {
  const body = `${sectionTabs(ctx, { costs: true, compare: true })}
${header(COPY.allBranches)}
${filterBar({ month: CURRENT, branch: "all" })}
<div class="cm-empty" role="status">${ICONS.chart}<h2>${esc(COPY.emptyTitle)}</h2><p class="small muted">${esc(COPY.emptyBody)}</p><a class="btn" href="${ctx.href("owner")}">${esc(fmt(COPY.emptyAction, { month: monthName(NOV).toLowerCase() }))}</a></div>`;
  return shell(ctx, "owner", COPY.title, body, "Hiệu quả kinh doanh");
}

function refusedPage(ctx: Ctx): string {
  // The costs tab is not rendered for this role (setting off); the address typed by hand shows the shared forbidden state.
  const body = `${sectionTabs(ctx, { costs: false, compare: false })}
<div class="cm-empty" role="alert">${ICONS.lock}<h2>${esc(COPY.forbiddenTitle)}</h2><a class="btn" href="${ctx.href("refused")}">${esc(COPY.forbiddenBack)}</a></div>`;
  return shell(
    ctx,
    "accountant",
    COPY.forbiddenTitle,
    body,
    "Hiệu quả kinh doanh",
  );
}

function settingsPage(ctx: Ctx): string {
  const rows = COPY.settingsRows
    .map((r, k) => {
      const id = `rule-${k}`;
      return `<div class="cm-rule"><div class="txt"><strong id="${id}-l">${esc(r.label)}</strong><p class="small muted" id="${id}-h">${esc(r.help)}</p></div>
<fieldset class="cm-opts" aria-describedby="${id}-h"><legend class="cm-sr">${esc(r.label)}</legend>${r.options
        .map((o) => {
          const [name, on] = o as unknown as [string, boolean];
          return `<label><input type="checkbox"${on ? " checked" : ""}>${esc(name)}</label>`;
        })
        .join("")}</fieldset></div>`;
    })
    .join("");
  const body = `<div class="stack-sm"><h1>${esc(COPY.settingsTitle)}</h1><p class="small muted">${esc(COPY.settingsIntro)}</p></div>
<section class="card" aria-labelledby="g-title"><div class="card-h"><h2 id="g-title">${esc(COPY.settingsGroup)}</h2></div><div class="oa-group">${rows}</div>
<div class="oa-save"><a class="btn" href="${ctx.href("settings")}">${esc(COPY.reset)}</a><a class="btn btn-primary" href="${ctx.href("settings")}">${esc(COPY.save)}</a></div></section>`;
  return shell(ctx, "owner", COPY.settingsTitle, body, "Cài đặt", true);
}

export const PAGES: PageDef[] = [
  {
    id: "owner",
    label:
      "Chủ trung tâm, tất cả chi nhánh, tháng đã kết thúc (bảng số liệu mở)",
    html: (c) => costsPage(c, { openTable: true }),
  },
  {
    id: "provisional",
    label: "Tháng chưa kết thúc: Tạm tính và số chưa trừ",
    html: (c) => costsPage(c, { i: CURRENT }),
  },
  {
    id: "branch",
    label: "Một chi nhánh được chọn (Chi nhánh 1)",
    html: (c) => costsPage(c, { branch: 1 }),
  },
  {
    id: "negative",
    label: "Lãi gộp âm (tháng 08/2026)",
    html: (c) => costsPage(c, { v: "negative", i: AUG }),
  },
  {
    id: "notes",
    label: "Lưu ý: tin nhắn chưa có chi phí, quà tặng chưa ghi giá trị",
    html: (c) =>
      costsPage(c, { notes: { messages: 186, gifts: 3, noPrice: 2 } }),
  },
  { id: "empty", label: "Chưa có dữ liệu", html: emptyPage },
  {
    id: "manager",
    label: "Quản lý chi nhánh 1 (cài đặt đã bật)",
    html: (c) => costsPage(c, { role: "manager" }),
  },
  {
    id: "refused",
    label: "Vai trò chưa được bật (kế toán): trang bị từ chối",
    html: refusedPage,
  },
  {
    id: "settings",
    label: "Cài đặt: Quy định của trung tâm, Ai xem chi phí và lãi gộp",
    html: settingsPage,
  },
];

/** Pages as { relative file path: html }. `base` is the demo's base path ("" or "/repo"). */
export function costsMarginDemoPages(base: string): Record<string, string> {
  const root = `${base}/${COSTS_MARGIN_DEMO_DIR}`;
  const out: Record<string, string> = {};
  for (const p of PAGES)
    out[`${COSTS_MARGIN_DEMO_DIR}/${p.id}.html`] = p.html({
      base,
      href: (id) => `${root}/${id}`,
      current: p.id,
    });
  return out;
}

/** Writes the pages and their stylesheets into the demo site folder. */
export function writeCostsMarginDemo(outDir: string, base: string) {
  for (const [rel, html] of Object.entries(costsMarginDemoPages(base))) {
    const file = path.join(outDir, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, html);
  }
  const demo = path.join(import.meta.dirname, "demo");
  cpSync(path.join(demo, "consent.css"), path.join(outDir, "consent-demo.css"));
  cpSync(
    path.join(demo, "alerts-shell.css"),
    path.join(outDir, "alerts-shell-demo.css"),
  );
  cpSync(
    path.join(demo, "owner-alerts.css"),
    path.join(outDir, "owner-alerts-demo.css"),
  );
  cpSync(
    path.join(demo, "pay-people.css"),
    path.join(outDir, "pay-people-demo.css"),
  );
  cpSync(
    path.join(demo, "pay-people.js"),
    path.join(outDir, "pay-people-demo.js"),
  );
  cpSync(
    path.join(demo, "costs-margin.css"),
    path.join(outDir, "costs-margin-demo.css"),
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const arg = (n: string) =>
    process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const out = path.resolve(arg("out") ?? "costs-margin-demo-preview");
  writeCostsMarginDemo(out, (arg("base") ?? "").replace(/\/+$/, ""));
  console.log(
    `Wrote ${PAGES.length} pages to ${out}/${COSTS_MARGIN_DEMO_DIR}/`,
  );
}

// Exposed for the test: the model.
export const MODEL = {
  MONTHS,
  NOV,
  AUG,
  CURRENT,
  lineOf,
  coursesOf,
  branchLine,
  isProvisional,
};
