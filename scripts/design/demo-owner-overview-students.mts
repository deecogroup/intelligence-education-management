// Design-only pages for #157 "Hiệu quả kinh doanh: học viên và tăng trưởng" (owner overview, section 2) in the clickable demo (ADR 0015).
//
// These screens are NOT in the app yet: the owner approves the design in the demo first. They are plain static pages
// (no app code, no database), written into the demo site by build-demo.mts under /design/157/, with only generated,
// obviously fake sample data. All Vietnamese text is in the COPY table below: when the screens are built, it moves
// to messages/vi.json (namespaces ownerOverview.students and ownerOverview.growth) key by key.
// Styles: demo/consent.css (shared tokens) + demo/approvals.css (shell) + demo/overview.css.
//
//   tsx scripts/design/demo-owner-overview-students.mts --out=<dir> [--base=/repo-name]   (writes the pages, for a quick look)
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const OVERVIEW_DEMO_DIR = "design/157";

// ---------------------------------------------------------------- copy (Vietnamese; glossary terms)

const COPY = {
  strip: "Bản thiết kế đề xuất (#157), chưa có trong ứng dụng. Dữ liệu mẫu, không lưu.",
  stripMenu: "Xem các màn hình khác",
  stripBack: "Về trang chọn vai trò",
  groupPages: "Màn hình",
  groupStates: "Trạng thái khác",
  center: "Trung tâm Mẫu A",
  owner: "Chủ trung tâm (Mẫu)",
  manager: "Quản lý chi nhánh (Mẫu)",
  menu: "Mở menu",
  navLabel: "Điều hướng chính",
  nav: ["Tổng quan", "Hiệu quả kinh doanh", "Học viên tiềm năng", "Học viên", "Ghi danh", "Gia hạn", "Lớp học", "Học phí", "Báo cáo"],
  title: "Hiệu quả kinh doanh",
  subtitle: "Học viên và tăng trưởng theo tháng, so với tháng trước và cùng kỳ năm trước",
  sectionsLabel: "Các phần của hiệu quả kinh doanh",
  tabMoney: "Tiền và doanh thu",
  tabStudents: "Học viên và tăng trưởng",
  month: "Tháng",
  monthOption: "Tháng {month}/{year}",
  branch: "Chi nhánh",
  allBranches: "Tất cả chi nhánh",
  apply: "Áp dụng",
  scope: "Chi nhánh bạn quản lý: {branch}",
  provisional: "Tạm tính",
  currentOpen: "Tháng hiện tại chưa kết thúc",
  noData: "—",
  help: "Giải thích",
  studentsH: "Học viên",
  growthH: "Tăng trưởng",
  seeList: "Xem danh sách",
  // tiles
  kpi: {
    active: "Học viên đang học",
    new: "Ghi danh mới",
    renewal: "Gia hạn",
    left: "Ngừng học",
    renewalRate: "Tỷ lệ gia hạn",
    avgStay: "Thời gian học",
    revenuePerActive: "Doanh thu / học viên",
    leads: "Học viên tiềm năng",
    conversion: "Tỷ lệ chuyển đổi",
    salesProgress: "Tiến độ chỉ tiêu",
  },
  vsLast: "so với tháng trước",
  yoy: "Cùng kỳ: {v}",
  prevZero: "Kỳ trước: 0",
  yoyZero: "Cùng kỳ: 0",
  srUp: "Tăng {amount} ({percent}%) so với tháng trước",
  srDown: "Giảm {amount} ({percent}%) so với tháng trước",
  srFlat: "Không đổi so với tháng trước",
  srUpPp: "Tăng {amount} điểm phần trăm so với tháng trước",
  srDownPp: "Giảm {amount} điểm phần trăm so với tháng trước",
  srYoy: "Cùng kỳ năm trước: {v}",
  points: "điểm",
  monthsUnit: "tháng",
  sparkline: "{count} tháng gần nhất, từ {from} đến {to}",
  salesProgressSub: "Doanh số {revenue} / chỉ tiêu {target}",
  salesNone: "Chưa có chi nhánh nào đặt chỉ tiêu",
  // panels
  trend: {
    title: "Diễn biến theo tháng",
    subtitle: "Ghi danh mới, gia hạn và ngừng học, 12 tháng gần nhất",
    table: "Xem bảng số liệu",
    series: { new: "Ghi danh mới", renewal: "Gia hạn", left: "Ngừng học" },
    caption: "Ghi danh mới, gia hạn và ngừng học theo tháng, từ {from} đến {to}",
    monthTiny: "T{month}",
  },
  reasons: { title: "Ngừng học theo lý do", subtitle: "Tháng {month}/{year}", none: "Chưa ghi lý do", empty: "Không có học viên ngừng học trong tháng này." },
  reasonNames: { moved: "Chuyển nơi ở", price: "Học phí", schedule: "Lịch học không phù hợp", unhappy: "Không hài lòng", finished: "Học xong" },
  branchCmp: { title: "So sánh chi nhánh", subtitle: "Tháng {month}/{year}" },
  leadsBySource: { title: "Học viên tiềm năng theo nguồn", subtitle: "Tạo trong tháng {month}/{year}" },
  conversion: { title: "Chuyển đổi theo nguồn", subtitle: "Đã ghi danh / số học viên tiềm năng, tháng {month}/{year}" },
  sales: { title: "Doanh số so với chỉ tiêu", subtitle: "Theo chi nhánh, tháng {month}/{year}", none: "Chưa đặt chỉ tiêu", reached: "Đạt chỉ tiêu", revenue: "Doanh số {amount}", target: "Chỉ tiêu {amount}" },
  sources: { walk_in: "Đến trực tiếp", referral: "Giới thiệu", facebook: "Facebook", zalo: "Zalo", website: "Website", none: "Chưa có nguồn" },
  table: {
    summary: "Xem bảng số liệu",
    center: "Toàn trung tâm",
    month: "Tháng",
    cols: ["Đang học", "Ghi danh mới", "Gia hạn", "Quay lại học", "Ngừng học", "Tỷ lệ gia hạn", "Đang chờ gia hạn", "Thời gian học (tháng)", "Doanh thu / học viên", "Học viên tiềm năng", "Chuyển đổi"],
    note: "Số hiện trong bảng là số đầy đủ. Học viên học ở hai chi nhánh chỉ tính một lần trong toàn trung tâm, nên tổng các chi nhánh có thể lớn hơn.",
  },
  // help (definitions)
  helpTiles: [
    ["Học viên đang học", "Học viên có ghi danh trong tháng và chưa ngừng học trước đầu tháng. Học viên đang bảo lưu vẫn được tính. Học viên học ở hai chi nhánh chỉ tính một lần trong toàn trung tâm, nên tổng các chi nhánh có thể lớn hơn số chung."],
    ["Ghi danh mới, Gia hạn", "Tính vào tháng khóa học bắt đầu. Học viên quay lại học chỉ hiện trong bảng số liệu."],
    ["Ngừng học", "Học viên chuyển sang trạng thái “Đã nghỉ” trong tháng, mỗi học viên tính một lần ở mỗi chi nhánh."],
    ["Tỷ lệ gia hạn", "Số học viên đã gia hạn chia cho số học viên có khóa học kết thúc trong tháng. Ngày kết thúc là ngày kết thúc của ghi danh, hoặc ngày bắt đầu nhắc gia hạn nếu ghi danh không có ngày kết thúc. Chỉ tính khóa học nằm trong danh sách gia hạn; trường hợp đã đóng không tính. Học viên chưa trả lời được ghi riêng là “Đang chờ gia hạn” trong bảng."],
    ["Thời gian học", "Với học viên ngừng học trong tháng: số tháng từ ngày bắt đầu khóa học đầu tiên ở chi nhánh (kể từ lần quay lại gần nhất) đến ngày ngừng học, lấy một chữ số thập phân. Không có học viên ngừng học thì hiện “—”."],
    ["Doanh thu / học viên", "Doanh thu ghi nhận của tháng chia cho số học viên đang học, làm tròn đến đồng. Cùng số liệu với tab “Tiền và doanh thu”."],
    ["Tỷ lệ và số trung bình", "Luôn tính từ các số cộng lại, không lấy trung bình tỷ lệ của từng chi nhánh. Khi số chia bằng 0, hiện “—”."],
  ] as [string, string][],
  helpTrend: [
    ["Cách đọc biểu đồ", "Ba đường khác nhau về kiểu nét và hình điểm: ghi danh mới (nét liền, điểm tròn), gia hạn (nét chấm, điểm thoi), ngừng học (nét đứt, điểm vuông). Tháng hiện tại chưa kết thúc nên số liệu còn thay đổi."],
  ] as [string, string][],
  helpReasons: [["Lý do ngừng học", "Lý do do nhân viên ghi khi cho học viên ngừng học. Học viên chưa có lý do được ghi là “Chưa ghi lý do”."]] as [string, string][],
  helpGrowth: [
    ["Học viên tiềm năng và nguồn", "Số học viên tiềm năng tạo trong tháng, chia theo nguồn. Cùng số liệu với Tổng quan bán hàng. Học viên tiềm năng chưa chọn nguồn nằm ở dòng “Chưa có nguồn”."],
    ["Tỷ lệ chuyển đổi", "Số học viên tiềm năng của tháng đã ghi danh, chia cho số học viên tiềm năng tạo trong tháng."],
    ["Tiến độ chỉ tiêu", "Doanh số chia cho chỉ tiêu doanh số, chỉ tính chi nhánh đã đặt chỉ tiêu. Doanh số là số tiền tính hoa hồng. Trang này không hiện tiền hoa hồng."],
  ] as [string, string][],
  // states
  empty: { title: "Chưa có số liệu học viên", text: "Khi có ghi danh, học viên ngừng học hoặc học viên tiềm năng, số liệu sẽ hiện ở đây. Bạn có thể chọn tháng khác ở bộ lọc.", action: "Xem danh sách học viên" },
  // list
  list: {
    title: "Học viên đang học trong tháng {month}/{year}",
    back: "Hiệu quả kinh doanh",
    summary: "{branch} · Tháng {month}/{year} · {count} học viên",
    code: "Mã",
    student: "Học viên",
    branch: "Chi nhánh",
    course: "Khóa học",
    status: "Trạng thái",
    studying: "Đang học",
    paused: "Bảo lưu",
    showing: "Hiện 10 trong {count} học viên",
    next: "Trang sau",
    pausedNote: "Học viên đang bảo lưu vẫn được tính là đang học.",
  },
};

const fmt = (s: string, vars: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ""));

// ---------------------------------------------------------------- sample data (generated, fake)
// 14 months: index 0 is 11/2025, index 12 is 11/2026 (last complete month), index 13 is 12/2026 (current, provisional).

const N = 14;
const monthOf = (i: number) => ({ m: ((10 + i) % 12) + 1, y: 2025 + Math.floor((10 + i) / 12) });
const CUR = 13;
const LAST = 12;

type Branch = "b1" | "b2";
const D = {
  active: { b1: [176, 182, 188, 192, 196, 205, 210, 214, 226, 244, 252, 258, 262, 266], b2: [93, 96, 99, 101, 105, 109, 112, 116, 122, 132, 138, 142, 146, 148] },
  overlap: 4, // students at both branches, counted once in the center total
  new: { b1: [13, 14, 11, 9, 12, 15, 13, 16, 22, 28, 18, 15, 17, 9], b2: [7, 8, 7, 6, 8, 9, 9, 10, 14, 17, 11, 9, 10, 5] },
  renewal: { b1: [9, 10, 12, 9, 11, 12, 13, 12, 14, 13, 15, 16, 14, 6], b2: [5, 6, 7, 5, 7, 8, 8, 7, 9, 8, 10, 9, 9, 4] },
  returning: { b1: [1, 2, 1, 0, 1, 1, 2, 1, 2, 3, 2, 1, 2, 0], b2: [0, 1, 0, 1, 0, 1, 1, 0, 1, 2, 1, 1, 1, 0] },
  left: { b1: [5, 4, 5, 3, 4, 5, 4, 6, 5, 4, 6, 5, 7, 2], b2: [3, 3, 2, 3, 2, 4, 3, 4, 3, 3, 4, 3, 4, 1] },
  ended: { b1: [20, 22, 26, 19, 21, 24, 25, 23, 27, 26, 29, 31, 24, 12], b2: [12, 13, 15, 11, 13, 14, 14, 13, 16, 15, 17, 18, 15, 8] },
  renewed: { b1: [14, 15, 18, 13, 14, 17, 17, 15, 19, 17, 20, 21, 16, 5], b2: [8, 8, 10, 7, 8, 10, 9, 8, 11, 9, 11, 12, 9, 3] },
  open: { b1: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 5], b2: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 4] },
  stay: { b1: [9.0, 8.7, 9.4, 9.1, 8.9, 9.6, 9.3, 9.8, 9.5, 10.1, 9.0, 8.8, 9.2, 9.0], b2: [7.2, 7.6, 7.0, 7.9, 7.4, 7.1, 7.8, 7.5, 7.3, 7.7, 7.0, 7.6, 7.5, 7.1] },
  rpa: { b1: [2.04, 2.05, 2.06, 2.07, 2.08, 2.08, 2.1, 2.09, 2.11, 2.13, 2.12, 2.11, 2.1, 2.09], b2: [1.9, 1.91, 1.92, 1.93, 1.94, 1.94, 1.95, 1.95, 1.96, 1.98, 1.97, 1.95, 1.94, 1.93] }, // million VND earned per active student
  leads: { b1: [52, 50, 45, 55, 61, 58, 63, 67, 71, 79, 85, 82, 75, 42], b2: [36, 34, 31, 37, 40, 39, 42, 45, 47, 52, 57, 54, 49, 29] },
  enrolled: { b1: [14, 14, 12, 15, 17, 16, 18, 20, 20, 22, 25, 25, 25, 10], b2: [10, 10, 8, 10, 11, 11, 12, 13, 13, 14, 17, 16, 12, 6] },
  // sales (commission base) in million VND and target (null: none set), per month
  sales: { b1: [330, 345, 360, 340, 372, 380, 395, 388, 401, 420, 430, 409, 412.5, 118], b2: [190, 196, 200, 188, 205, 214, 220, 216, 226, 231, 236, 229, 238, 61] },
  target: { b1: [330, 330, 360, 360, 360, 380, 380, 400, 400, 420, 420, 450, 450, 450] as (number | null)[], b2: [190, 190, 200, 200, 200, 210, 210, 220, 220, 220, 220, 220, 220, null] as (number | null)[] },
};

// Month-specific breakdowns: [label key, b1, b2]
const REASONS: Record<number, [string, number, number][]> = {
  [LAST]: [["moved", 2, 1], ["price", 1, 1], ["schedule", 1, 1], ["unhappy", 2, 0], ["finished", 1, 0], ["none", 0, 1]],
  [CUR]: [["moved", 1, 0], ["schedule", 1, 0], ["none", 0, 1]],
};
// Lead sources: [key, leads b1, enrolled b1, leads b2, enrolled b2]
const SOURCES: Record<number, [string, number, number, number, number][]> = {
  [LAST]: [["facebook", 25, 6, 16, 3], ["walk_in", 15, 6, 9, 3], ["zalo", 13, 4, 9, 2], ["referral", 11, 7, 7, 3], ["website", 9, 2, 6, 1], ["none", 2, 0, 2, 0]],
  [CUR]: [["facebook", 14, 3, 9, 2], ["walk_in", 9, 3, 6, 2], ["zalo", 8, 2, 5, 1], ["referral", 6, 2, 5, 1], ["website", 4, 0, 3, 0], ["none", 1, 0, 1, 0]],
};

// ---------------------------------------------------------------- figures

type Scope = "all" | Branch;
const sum = (a: number[]) => a.reduce((x, y) => x + y, 0);
const bs = (scope: Scope): Branch[] => (scope === "all" ? ["b1", "b2"] : [scope]);
const at = (arr: Record<Branch, number[]>, scope: Scope, i: number) => sum(bs(scope).map((b) => arr[b][i]));

function fig(scope: Scope, i: number) {
  const active = at(D.active, scope, i) - (scope === "all" ? D.overlap : 0);
  const left = at(D.left, scope, i);
  const ended = at(D.ended, scope, i);
  const renewed = at(D.renewed, scope, i);
  const earned = sum(bs(scope).map((b) => Math.round(D.active[b][i] * D.rpa[b][i] * 1_000_000)));
  const leads = at(D.leads, scope, i);
  const enrolled = at(D.enrolled, scope, i);
  const withTarget = bs(scope).filter((b) => D.target[b][i] !== null);
  const tSales = sum(withTarget.map((b) => D.sales[b][i]));
  const tTarget = sum(withTarget.map((b) => D.target[b][i] as number));
  return {
    active, new: at(D.new, scope, i), renewal: at(D.renewal, scope, i), returning: at(D.returning, scope, i), left,
    ended, renewed, open: at(D.open, scope, i),
    renewalRate: ended ? (renewed / ended) * 100 : null,
    avgStay: left ? sum(bs(scope).map((b) => D.stay[b][i] * D.left[b][i])) / left : null,
    rpa: active ? Math.round(earned / active) : null,
    leads, enrolled, conversion: leads ? (enrolled / leads) * 100 : null,
    progress: tTarget ? (tSales / tTarget) * 100 : null,
  };
}
type Fig = ReturnType<typeof fig>;

// ---------------------------------------------------------------- formatting

const nf = (n: number, d = 0) => n.toLocaleString("vi-VN", { minimumFractionDigits: d, maximumFractionDigits: d });
const vnd = (n: number) => `${nf(n)} ₫`;
const compact = (n: number) => (n >= 1e9 ? `${nf(n / 1e9, 2)} tỷ` : n >= 1e6 ? `${nf(n / 1e6, n % 1e5 === 0 && n % 1e6 !== 0 ? 1 : n % 1e6 === 0 ? 0 : 2)} triệu` : n >= 1e3 ? `${nf(n / 1e3)} nghìn` : nf(n));
const compactM = (million: number) => compact(Math.round(million * 1e6));
const pct1 = (n: number | null) => (n === null ? COPY.noData : `${nf(n, 1)}%`);
const stay1 = (n: number | null) => (n === null ? COPY.noData : `${nf(n, 1)} ${COPY.monthsUnit}`);
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// ---------------------------------------------------------------- small svg pieces

const svg = (d: string) => `<svg class="ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICONS = {
  chevron: svg('<path d="m9 6 6 6-6 6"/>'),
  back: svg('<path d="m15 6-6 6 6 6"/>'),
  menu: svg('<path d="M4 6h16M4 12h16M4 18h16"/>'),
  info: svg('<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>'),
  chart: svg('<path d="M4 19V5M4 19h16M8 15l4-5 3 3 5-6"/>'),
};

const C = { new: "#1d4ed8", renewal: "#0f766e", left: "#b45309" };
type SeriesKey = "new" | "renewal" | "left";
const STYLE: Record<SeriesKey, { dash: string; marker: "circle" | "diamond" | "square" }> = {
  new: { dash: "", marker: "circle" },
  renewal: { dash: "2 5", marker: "diamond" },
  left: { dash: "7 5", marker: "square" },
};

function marker(kind: "circle" | "diamond" | "square", x: number, y: number, color: string, hollow = false): string {
  const fill = hollow ? "#fff" : color;
  const stroke = `stroke="${color}" stroke-width="2"${hollow ? ' stroke-dasharray="2 2"' : ""}`;
  if (kind === "circle") return `<circle cx="${x}" cy="${y}" r="4" fill="${fill}" ${stroke}/>`;
  if (kind === "square") return `<rect x="${x - 3.5}" y="${y - 3.5}" width="7" height="7" fill="${fill}" ${stroke}/>`;
  return `<polygon points="${x},${y - 5} ${x + 5},${y} ${x},${y + 5} ${x - 5},${y}" fill="${fill}" ${stroke}/>`;
}

function sparkline(values: number[], provisionalLast: boolean, label: string): string {
  const w = 72, h = 24, pad = 3;
  const min = Math.min(...values), max = Math.max(...values);
  const x = (i: number) => pad + (i * (w - 2 * pad)) / (values.length - 1);
  const y = (v: number) => (max === min ? h / 2 : h - pad - ((v - min) / (max - min)) * (h - 2 * pad));
  const pts = values.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
  const lx = x(values.length - 1), ly = y(values[values.length - 1]);
  const dot = provisionalLast ? `<circle cx="${lx}" cy="${ly}" r="2.5" fill="#fff" stroke="currentColor" stroke-width="1.5" stroke-dasharray="2 1.5"/>` : `<circle cx="${lx}" cy="${ly}" r="2.5" fill="currentColor"/>`;
  return `<svg class="ov-spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}"><polyline points="${pts}" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linejoin="round" stroke-linecap="round"/>${dot}</svg>`;
}

const niceMax = (v: number) => {
  const steps = [4, 8, 12, 16, 20, 24, 32, 40, 48, 60, 80, 100, 200, 400];
  return steps.find((s) => s >= v) ?? Math.ceil(v / 100) * 100;
};

/** Line chart of new / renewals / leavers. Two sizes (phone and desktop) are drawn; css shows one. */
function lineChart(o: { size: "p" | "d"; months: number[]; sel: number; scope: Scope; provisional: boolean; label: string }): string {
  const w = o.size === "d" ? 760 : 343, h = o.size === "d" ? 280 : 250;
  const pl = o.size === "d" ? 40 : 34, pr = 10, pt = 14, pb = 30;
  const pw = w - pl - pr, ph = h - pt - pb;
  const keys: SeriesKey[] = ["new", "renewal", "left"];
  const data = Object.fromEntries(keys.map((k) => [k, o.months.map((i) => fig(o.scope, i)[k])])) as Record<SeriesKey, number[]>;
  const ymax = niceMax(Math.max(...keys.flatMap((k) => data[k])));
  const n = o.months.length;
  const x = (j: number) => pl + ((j + 0.5) * pw) / n;
  const y = (v: number) => pt + ph - (v / ymax) * ph;
  let g = "";
  for (let t = 0; t <= 4; t++) {
    const v = (ymax * t) / 4, yy = y(v);
    g += `<line x1="${pl}" x2="${w - pr}" y1="${yy}" y2="${yy}" stroke="#e2e8f0"/><text x="${pl - 6}" y="${yy + 4}" text-anchor="end" font-size="11">${nf(v)}</text>`;
  }
  if (o.provisional) {
    const bx = x(n - 1) - pw / n / 2;
    g = `<rect x="${bx}" y="${pt}" width="${pw / n}" height="${ph}" fill="#e8edfb"/>` + g;
  }
  o.months.forEach((mi, j) => {
    const { m } = monthOf(mi);
    const strong = j === n - 1;
    g += `<text x="${x(j)}" y="${h - 9}" text-anchor="middle" font-size="11"${strong ? ' font-weight="700"' : ""}>${fmt(COPY.trend.monthTiny, { month: m })}</text>`;
  });
  for (const k of keys) {
    const pts = data[k].map((v, j) => `${x(j).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
    const s = STYLE[k];
    g += `<polyline points="${pts}" fill="none" stroke="${C[k]}" stroke-width="2.25" stroke-linecap="round" stroke-linejoin="round"${s.dash ? ` stroke-dasharray="${s.dash}"` : ""}/>`;
    data[k].forEach((v, j) => {
      const last = j === n - 1;
      g += marker(s.marker, +x(j).toFixed(1), +y(v).toFixed(1), C[k], o.provisional && last);
    });
  }
  if (o.provisional) {
    for (const k of keys) {
      const v = data[k][n - 1];
      g += `<text x="${x(n - 1) - 8}" y="${y(v) - 8}" text-anchor="end" font-size="11" font-weight="700">${v}</text>`;
    }
  }
  return `<svg class="ov-chart ${o.size}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(o.label)}">${g}</svg>`;
}

function legendItem(k: SeriesKey): string {
  const s = STYLE[k];
  return `<li><svg width="40" height="14" viewBox="0 0 40 14" aria-hidden="true"><line x1="2" x2="38" y1="7" y2="7" stroke="${C[k]}" stroke-width="2.25" stroke-linecap="round"${s.dash ? ` stroke-dasharray="${s.dash}"` : ""}/>${marker(s.marker, 20, 7, C[k])}</svg>${esc(COPY.trend.series[k])}</li>`;
}

const PATTERNS = `<defs><pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="6" height="6" fill="#0f766e"/><line x1="0" y1="0" x2="0" y2="6" stroke="#fff" stroke-width="2.2"/></pattern><pattern id="dots" width="6" height="6" patternUnits="userSpaceOnUse"><rect width="6" height="6" fill="#b45309"/><circle cx="3" cy="3" r="1.3" fill="#fff"/></pattern></defs>`;
const FILL: Record<SeriesKey, string> = { new: C.new, renewal: "url(#hatch)", left: "url(#dots)" };

function groupedBars(branches: Branch[], i: number, names: Record<Branch, string>): string {
  const w = 343, h = 230, pl = 30, pt = 18, pb = 34, pr = 6;
  const keys: SeriesKey[] = ["new", "renewal", "left"];
  const vals = branches.map((b) => keys.map((k) => fig(b, i)[k]));
  const ymax = niceMax(Math.max(...vals.flat()));
  const pw = w - pl - pr, ph = h - pt - pb;
  const gw = pw / branches.length, bw = Math.min(30, (gw - 24) / 3);
  const y = (v: number) => pt + ph - (v / ymax) * ph;
  let g = PATTERNS;
  for (let t = 0; t <= 4; t++) {
    const v = (ymax * t) / 4;
    g += `<line x1="${pl}" x2="${w - pr}" y1="${y(v)}" y2="${y(v)}" stroke="#e2e8f0"/><text x="${pl - 5}" y="${y(v) + 4}" text-anchor="end" font-size="11">${nf(v)}</text>`;
  }
  branches.forEach((b, gi) => {
    const x0 = pl + gi * gw + (gw - bw * 3 - 8) / 2;
    keys.forEach((k, ki) => {
      const v = vals[gi][ki], bx = x0 + ki * (bw + 4);
      g += `<rect x="${bx}" y="${y(v)}" width="${bw}" height="${y(0) - y(v)}" rx="3" fill="${FILL[k]}"/><text x="${bx + bw / 2}" y="${y(v) - 4}" text-anchor="middle" font-size="11" font-weight="700">${v}</text>`;
    });
    g += `<text x="${pl + gi * gw + gw / 2}" y="${h - 10}" text-anchor="middle" font-size="12">${esc(names[b])}</text>`;
  });
  const label = branches.map((b, gi) => `${names[b]}: ${keys.map((k, ki) => `${COPY.trend.series[k]} ${vals[gi][ki]}`).join(", ")}`).join("; ");
  return `<svg class="ov-chart" style="max-width:34rem;margin:0 auto" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}">${g}</svg>`;
}

function swatch(k: SeriesKey): string {
  return `<li><svg width="16" height="14" viewBox="0 0 16 14" aria-hidden="true">${PATTERNS}<rect x="0" y="1" width="16" height="12" rx="3" fill="${FILL[k]}"/></svg>${esc(COPY.trend.series[k])}</li>`;
}

// ---------------------------------------------------------------- page chrome

type Ctx = { base: string; href: (id: string) => string; current: string };
type PageDef = { id: string; group: "pages" | "states"; label: string; html: (ctx: Ctx) => string };

const head = (ctx: Ctx, title: string) => `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)}</title>
<link rel="stylesheet" href="${ctx.base}/consent-demo.css">
<link rel="stylesheet" href="${ctx.base}/approvals-demo.css">
<link rel="stylesheet" href="${ctx.base}/overview-demo.css">
</head>
<body class="cd">`;

function strip(ctx: Ctx): string {
  const li = (p: PageDef) => `<li${p.id === ctx.current ? ' aria-current="page"' : ""}><a href="${ctx.href(p.id)}">${esc(p.label)}</a></li>`;
  const group = (g: PageDef["group"], name: string) => `<li class="grp">${esc(name)}</li>${PAGES.filter((p) => p.group === g).map(li).join("")}`;
  return `<div class="cd-strip"><details><summary>${esc(COPY.strip)} ${esc(COPY.stripMenu)}</summary><ul>
${group("pages", COPY.groupPages)}${group("states", COPY.groupStates)}
<li class="grp"><a href="${ctx.base}/">${esc(COPY.stripBack)}</a></li></ul></details></div>`;
}

function shell(ctx: Ctx, title: string, body: string, who: string): string {
  const nav = COPY.nav.map((n) => `<a href="${ctx.href("owner")}"${n === COPY.title ? ' aria-current="page"' : ""}>${esc(n)}</a>`).join("");
  return `${head(ctx, title)}${strip(ctx)}
<div class="ap-wrap"><aside class="s-side"><div class="s-brand"><span class="p-logo" aria-hidden="true">A</span>${esc(COPY.center)}</div>
<nav class="s-nav" aria-label="${esc(COPY.navLabel)}">${nav}</nav></aside>
<div><header class="ap-top"><a class="ap-menu" href="${ctx.href("owner")}" aria-label="${esc(COPY.menu)}">${ICONS.menu}</a><div class="grow"><strong>${esc(COPY.center)}</strong><span class="small muted">${esc(who)}</span></div></header>
<div class="ap-top-d"><span></span><span class="small muted">${esc(who)}</span></div>
<main class="ap-main ov-main" id="main">${body}</main></div></div></body>
</html>
`;
}

function header(ctx: Ctx, o: { manager: boolean }): string {
  return `<div class="ov-head stack-sm"><h1>${esc(COPY.title)}</h1><p class="sub">${esc(COPY.subtitle)}</p></div>
<nav class="ov-tabs" aria-label="${esc(COPY.sectionsLabel)}"><a href="${ctx.base}/staff/overview/money">${esc(COPY.tabMoney)}</a><a href="${ctx.href(o.manager ? "manager" : "owner")}" aria-current="page">${esc(COPY.tabStudents)}</a></nav>`;
}

function filterBar(selMonth: number, o: { manager: boolean }): string {
  const opt = (i: number) => {
    const { m, y } = monthOf(i);
    return `<option${i === selMonth ? " selected" : ""}>${esc(fmt(COPY.monthOption, { month: m, year: y }))}</option>`;
  };
  return `<form class="ov-filter" onsubmit="return false" aria-label="${esc(COPY.month)}"><label class="sr" for="month">${esc(COPY.month)}</label><select class="select" id="month">${opt(CUR)}${opt(LAST)}</select>
${o.manager ? `<span class="scope">${esc(fmt(COPY.scope, { branch: "Chi nhánh 1" }))}</span>` : `<label class="sr" for="branch">${esc(COPY.branch)}</label><select class="select" id="branch"><option>${esc(COPY.allBranches)}</option><option>Chi nhánh 1</option><option>Chi nhánh 2</option></select>`}
<button type="button" class="btn">${esc(COPY.apply)}</button></form>`;
}

function help(items: [string, string][], open: boolean): string {
  return `<details class="ov-help"${open ? " open" : ""}><summary>${ICONS.info}${esc(COPY.help)}</summary><dl>${items.map(([t, d]) => `<div><dt>${esc(t)}</dt><dd>${esc(d)}</dd></div>`).join("")}</dl></details>`;
}

// ---------------------------------------------------------------- tiles

type Kind = "pct" | "pp" | "months";
function chips(cur: number | null, prev: number | null, yoy: number | null, o: { kind: Kind; goodUp: boolean; neutral?: boolean }): string {
  if (cur === null) return "";
  const first = (() => {
    if (prev === null || prev === 0) return `<span class="ov-chip">${esc(COPY.prevZero)}</span>`;
    const diff = cur - prev;
    const percent = Math.round((Math.abs(diff) / prev) * 100);
    if (o.kind === "pct" && percent === 0) return `<span class="ov-chip">${esc(COPY.srFlat)}</span>`;
    if (o.kind !== "pct" && Math.abs(diff) < 0.05) return `<span class="ov-chip">${esc(COPY.srFlat)}</span>`;
    const up = diff > 0;
    const good = o.neutral ? null : up === o.goodUp;
    const tone = good === null ? "" : good ? "up" : "down";
    const sign = up ? "+" : "−";
    const txt = o.kind === "pct" ? `${sign}${percent}%` : o.kind === "pp" ? `${sign}${nf(Math.abs(diff), 1)} ${COPY.points}` : `${sign}${nf(Math.abs(diff), 1)} ${COPY.monthsUnit}`;
    const sr = o.kind === "pct" ? fmt(up ? COPY.srUp : COPY.srDown, { amount: nf(Math.abs(diff)), percent }) : o.kind === "pp" ? fmt(up ? COPY.srUpPp : COPY.srDownPp, { amount: nf(Math.abs(diff), 1) }) : fmt(up ? COPY.srUp : COPY.srDown, { amount: `${nf(Math.abs(diff), 1)} ${COPY.monthsUnit}`, percent: Math.round((Math.abs(diff) / prev) * 100) });
    return `<span class="ov-chip ${tone}"><span aria-hidden="true">${up ? "▲" : "▼"} ${esc(txt)}</span><span class="sr">${esc(sr)}</span></span>`;
  })();
  const second = (() => {
    if (yoy === null || yoy === 0) return `<span class="ov-yoy">${esc(COPY.yoyZero)}</span>`;
    const diff = cur - yoy;
    let v: string;
    if (o.kind === "pct") {
      const p = Math.round((diff / yoy) * 100);
      v = p === 0 ? "không đổi" : `${p > 0 ? "+" : "−"}${Math.abs(p)}%`;
    } else v = `${diff >= 0 ? "+" : "−"}${nf(Math.abs(diff), 1)} ${o.kind === "pp" ? COPY.points : COPY.monthsUnit}`;
    return `<span class="ov-yoy">${esc(fmt(COPY.yoy, { v }))}</span>`;
  })();
  return `<div class="ov-chips">${first}${second}</div>`;
}

type Tile = { label: string; value: string; full?: string; chips: string; spark: string; link?: string; sub?: string; provisional: boolean };
function tile(t: Tile): string {
  const lbl = `<span class="lbl">${esc(t.label)}${t.provisional ? `<span class="ov-prov">${esc(COPY.provisional)}</span>` : ""}${t.link ? `<span class="go">${ICONS.chevron}</span>` : ""}</span>`;
  const inner = `${lbl}<span class="val">${esc(t.value)}${t.full ? `<span class="sr"> (${esc(t.full)})</span>` : ""}</span>${t.chips}${t.sub ? `<span class="sub">${esc(t.sub)}</span>` : ""}${t.spark}`;
  return t.link ? `<li><a class="ov-tile" href="${t.link}">${inner}</a></li>` : `<li><div class="ov-tile">${inner}</div></li>`;
}

function sparkLabel(values: string[], count: number): string {
  return fmt(COPY.sparkline, { count, from: values[0], to: values[values.length - 1] });
}

function studentTiles(ctx: Ctx, scope: Scope, sel: number, prov: boolean): string {
  const win = Array.from({ length: 12 }, (_, j) => sel - 11 + j);
  const f = (i: number) => fig(scope, i);
  const cur = f(sel), prev = f(sel - 1), yoy = f(sel - 12);
  const series = (k: (x: Fig) => number | null) => win.map((i) => k(f(i)) ?? 0);
  const sp = (k: (x: Fig) => number | null, show: (v: number) => string) => {
    const v = series(k);
    return sparkline(v, prov, sparkLabel([show(v[0]), show(v[v.length - 1])], 12));
  };
  const K = COPY.kpi;
  const tiles: Tile[] = [
    { label: K.active, value: nf(cur.active), chips: chips(cur.active, prev.active, yoy.active, { kind: "pct", goodUp: true }), spark: sp((x) => x.active, nf), link: ctx.href("list-active"), provisional: prov },
    { label: K.new, value: nf(cur.new), chips: chips(cur.new, prev.new, yoy.new, { kind: "pct", goodUp: true }), spark: sp((x) => x.new, nf), provisional: prov },
    { label: K.renewal, value: nf(cur.renewal), chips: chips(cur.renewal, prev.renewal, yoy.renewal, { kind: "pct", goodUp: true }), spark: sp((x) => x.renewal, nf), provisional: prov },
    { label: K.left, value: nf(cur.left), chips: chips(cur.left, prev.left, yoy.left, { kind: "pct", goodUp: false }), spark: sp((x) => x.left, nf), provisional: prov },
    { label: K.renewalRate, value: pct1(cur.renewalRate), chips: chips(cur.renewalRate, prev.renewalRate, yoy.renewalRate, { kind: "pp", goodUp: true }), spark: sp((x) => x.renewalRate, (v) => pct1(v)), provisional: prov },
    { label: K.avgStay, value: stay1(cur.avgStay), chips: chips(cur.avgStay, prev.avgStay, yoy.avgStay, { kind: "months", goodUp: true }), spark: sp((x) => x.avgStay, (v) => stay1(v)), provisional: prov },
    { label: K.revenuePerActive, value: cur.rpa === null ? COPY.noData : compact(cur.rpa), full: cur.rpa === null ? undefined : vnd(cur.rpa), chips: chips(cur.rpa, prev.rpa, yoy.rpa, { kind: "pct", goodUp: true }), spark: sp((x) => x.rpa, (v) => compact(v)), provisional: prov },
  ];
  return `<ul class="ov-tiles s7">${tiles.map(tile).join("")}</ul>`;
}

function growthTiles(scope: Scope, sel: number, prov: boolean): string {
  const win = Array.from({ length: 12 }, (_, j) => sel - 11 + j);
  const f = (i: number) => fig(scope, i);
  const cur = f(sel), prev = f(sel - 1), yoy = f(sel - 12);
  const sp = (k: (x: Fig) => number | null, show: (v: number) => string) => {
    const v = win.map((i) => k(f(i)) ?? 0);
    return sparkline(v, prov, sparkLabel([show(v[0]), show(v[v.length - 1])], 12));
  };
  const K = COPY.kpi;
  const withTarget = bs(scope).filter((b) => D.target[b][sel] !== null);
  const rev = sum(withTarget.map((b) => D.sales[b][sel])), tgt = sum(withTarget.map((b) => D.target[b][sel] as number));
  const tiles: Tile[] = [
    { label: K.leads, value: nf(cur.leads), chips: chips(cur.leads, prev.leads, yoy.leads, { kind: "pct", goodUp: true }), spark: sp((x) => x.leads, nf), provisional: prov },
    { label: K.conversion, value: pct1(cur.conversion), chips: chips(cur.conversion, prev.conversion, yoy.conversion, { kind: "pp", goodUp: true }), spark: sp((x) => x.conversion, (v) => pct1(v)), provisional: prov },
    {
      label: K.salesProgress, value: cur.progress === null ? COPY.noData : `${nf(cur.progress, 0)}%`,
      chips: chips(cur.progress, prev.progress, yoy.progress, { kind: "pp", goodUp: true }),
      sub: cur.progress === null ? COPY.salesNone : fmt(COPY.salesProgressSub, { revenue: compactM(rev), target: compactM(tgt) }),
      spark: sp((x) => x.progress, (v) => `${nf(v, 0)}%`), provisional: prov,
    },
  ];
  return `<ul class="ov-tiles s3">${tiles.map(tile).join("")}</ul>`;
}

// ---------------------------------------------------------------- panels

const card = (title: string, subtitle: string, inner: string, o: { extra?: string; provisional?: boolean } = {}) =>
  `<section class="ov-card"><div class="ph"><h2>${esc(title)}${o.provisional ? ` <span class="ov-prov">${esc(COPY.provisional)}</span>` : ""}</h2>${o.extra ?? ""}<p>${esc(subtitle)}</p></div>${inner}</section>`;

function barList(rows: { label: string; value: number; text: string; srText: string }[], max: number, prov: boolean): string {
  return `<ul class="ov-bars">${rows.map((r) => `<li><span>${esc(r.label)}</span><span class="track" aria-hidden="true"><span class="fill${prov ? " pv" : ""}" style="width:${max ? Math.max(r.value ? 2 : 0, (r.value / max) * 100).toFixed(1) : 0}%"></span></span><span class="val">${r.text}<span class="sr"> ${esc(r.srText)}</span></span></li>`).join("")}</ul>`;
}

function trendPanel(scope: Scope, sel: number, prov: boolean, open: boolean, ctx: Ctx): string {
  const months = Array.from({ length: 12 }, (_, j) => sel - 11 + j);
  const a = monthOf(months[0]), b = monthOf(months[11]);
  const label = fmt(COPY.trend.caption, { from: `${a.m}/${a.y}`, to: `${b.m}/${b.y}` });
  const keys: SeriesKey[] = ["new", "renewal", "left"];
  const inner = `<ul class="ov-legend">${keys.map(legendItem).join("")}</ul>
${lineChart({ size: "p", months, sel, scope, provisional: prov, label })}${lineChart({ size: "d", months, sel, scope, provisional: prov, label })}
${prov ? `<p class="ov-note">${esc(COPY.currentOpen)}</p>` : ""}${help(COPY.helpTrend, open)}`;
  return card(COPY.trend.title, COPY.trend.subtitle, inner, { extra: `<a href="#table">${esc(COPY.trend.table)}</a>` });
}

function reasonsPanel(scope: Scope, sel: number, prov: boolean, open: boolean): string {
  const { m, y } = monthOf(sel);
  const rows = (REASONS[sel] ?? []).map(([k, b1, b2]) => ({ k, n: sum(bs(scope).map((b) => (b === "b1" ? b1 : b2))) })).filter((r) => r.n > 0).sort((p, q) => q.n - p.n);
  const total = sum(rows.map((r) => r.n));
  const inner = rows.length
    ? barList(rows.map((r) => ({ label: r.k === "none" ? COPY.reasons.none : COPY.reasonNames[r.k as keyof typeof COPY.reasonNames], value: r.n, text: `${r.n}<span> · ${Math.round((r.n / total) * 100)}%</span>`, srText: `${r.n} học viên, ${Math.round((r.n / total) * 100)}%` })), rows[0].n, prov)
    : `<p class="muted">${esc(COPY.reasons.empty)}</p>`;
  return card(COPY.reasons.title, fmt(COPY.reasons.subtitle, { month: m, year: y }), inner + help(COPY.helpReasons, open), { provisional: prov });
}

const BRANCH_NAMES: Record<Branch, string> = { b1: "Chi nhánh 1", b2: "Chi nhánh 2" };

function branchPanel(sel: number, prov: boolean): string {
  const { m, y } = monthOf(sel);
  const keys: SeriesKey[] = ["new", "renewal", "left"];
  const inner = `<ul class="ov-legend">${keys.map(swatch).join("")}</ul>${groupedBars(["b1", "b2"], sel, BRANCH_NAMES)}`;
  return card(COPY.branchCmp.title, fmt(COPY.branchCmp.subtitle, { month: m, year: y }), inner, { provisional: prov });
}

function sourcePanels(scope: Scope, sel: number, prov: boolean, open: boolean): string {
  const { m, y } = monthOf(sel);
  const rows = (SOURCES[sel] ?? []).map(([k, l1, e1, l2, e2]) => ({ k, l: sum(bs(scope).map((b) => (b === "b1" ? l1 : l2))), e: sum(bs(scope).map((b) => (b === "b1" ? e1 : e2))) }));
  const totalLeads = sum(rows.map((r) => r.l));
  const byLeads = [...rows].sort((p, q) => q.l - p.l);
  const byConv = [...rows].filter((r) => r.l > 0).sort((p, q) => q.e / q.l - p.e / p.l);
  const name = (k: string) => COPY.sources[k as keyof typeof COPY.sources];
  const leadsList = barList(byLeads.map((r) => ({ label: name(r.k), value: r.l, text: `${r.l}<span> · ${Math.round((r.l / totalLeads) * 100)}%</span>`, srText: `${r.l} học viên tiềm năng, ${Math.round((r.l / totalLeads) * 100)}%` })), byLeads[0].l, prov);
  const convList = barList(byConv.map((r) => ({ label: name(r.k), value: r.e / r.l, text: `${r.e}/${r.l}<span> · ${nf((r.e / r.l) * 100, 0)}%</span>`, srText: `đã ghi danh ${r.e} trên ${r.l}` })), 1, prov);
  return `<div class="ov-grid two">${card(COPY.leadsBySource.title, fmt(COPY.leadsBySource.subtitle, { month: m, year: y }), leadsList + help(COPY.helpGrowth.slice(0, 1), open), { provisional: prov })}${card(COPY.conversion.title, fmt(COPY.conversion.subtitle, { month: m, year: y }), convList + help(COPY.helpGrowth.slice(1, 2), open), { provisional: prov })}</div>`;
}

function salesPanel(scope: Scope, sel: number, prov: boolean, open: boolean): string {
  const { m, y } = monthOf(sel);
  const items = bs(scope).map((b) => {
    const rev = D.sales[b][sel], tgt = D.target[b][sel];
    const name = BRANCH_NAMES[b];
    if (tgt === null) {
      return `<li><div class="top"><strong>${esc(name)}</strong><span>${esc(fmt(COPY.sales.revenue, { amount: compactM(rev) }))}</span></div><p class="none">${esc(COPY.sales.none)}</p></li>`;
    }
    const p = (rev / tgt) * 100;
    const aria = `${name}: ${fmt(COPY.sales.revenue, { amount: vnd(Math.round(rev * 1e6)) })}, ${fmt(COPY.sales.target, { amount: vnd(Math.round(tgt * 1e6)) })}, ${nf(p, 0)}%`;
    return `<li><div class="top"><strong>${esc(name)}</strong><span><b>${nf(p, 0)}%</b>${p >= 100 ? ` · <span class="done">${esc(COPY.sales.reached)}</span>` : ""}</span></div>
<div class="meter" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.min(100, Math.round(p))}" aria-label="${esc(aria)}"><span${prov ? ' class="pv"' : ""} style="width:${Math.min(100, p).toFixed(1)}%"></span></div>
<div class="top ov-note" style="margin-top:.25rem"><span>${esc(fmt(COPY.sales.revenue, { amount: compactM(rev) }))}</span><span>${esc(fmt(COPY.sales.target, { amount: compactM(tgt) }))}</span></div></li>`;
  });
  return card(COPY.sales.title, fmt(COPY.sales.subtitle, { month: m, year: y }), `<ul class="ov-prog">${items.join("")}</ul>${help(COPY.helpGrowth.slice(2), open)}`, { provisional: prov });
}

function figuresTable(scope: Scope, sel: number): string {
  const months = Array.from({ length: 13 }, (_, j) => sel - 12 + j);
  const table = (s: Scope, caption: string) => `<table class="ov-table"><caption>${esc(caption)}</caption><thead><tr><th scope="col">${esc(COPY.table.month)}</th>${COPY.table.cols.map((c) => `<th scope="col">${esc(c)}</th>`).join("")}</tr></thead><tbody>
${months.slice().reverse().map((i) => {
  const f = fig(s, i), { m, y } = monthOf(i);
  const prov = i === CUR;
  return `<tr${i === sel ? ' class="sel"' : ""}><th scope="row">${m}/${y}${prov ? ` (${esc(COPY.provisional)})` : ""}</th><td>${nf(f.active)}</td><td>${nf(f.new)}</td><td>${nf(f.renewal)}</td><td>${nf(f.returning)}</td><td>${nf(f.left)}</td><td>${pct1(f.renewalRate)}</td><td>${nf(f.open)}</td><td>${f.avgStay === null ? COPY.noData : nf(f.avgStay, 1)}</td><td>${f.rpa === null ? COPY.noData : nf(f.rpa)} ₫</td><td>${nf(f.leads)}</td><td>${pct1(f.conversion)}</td></tr>`;
}).join("")}</tbody></table>`;
  const tables = scope === "all" ? table("all", COPY.table.center) + table("b1", BRANCH_NAMES.b1) + table("b2", BRANCH_NAMES.b2) : table(scope, BRANCH_NAMES[scope]);
  return `<details class="ov-fold" id="table"><summary>${esc(COPY.table.summary)}</summary><div class="ov-scroll">${tables}${scope === "all" ? `<p class="ov-note">${esc(COPY.table.note)}</p>` : ""}</div></details>`;
}

// ---------------------------------------------------------------- pages

function overview(ctx: Ctx, o: { scope: Scope; sel: number; helpOpen?: boolean; title?: string }): string {
  const manager = o.scope !== "all";
  const prov = o.sel === CUR;
  const open = !!o.helpOpen;
  const body = `${header(ctx, { manager })}${filterBar(o.sel, { manager })}
<section class="ov-sec" aria-labelledby="h-students"><h2 id="h-students">${esc(COPY.studentsH)}</h2>
${studentTiles(ctx, o.scope, o.sel, prov)}
${open ? `<div class="ov-card">${help(COPY.helpTiles, true)}</div>` : `<div class="ov-card" style="padding-block:0">${help(COPY.helpTiles, false)}</div>`}
${trendPanel(o.scope, o.sel, prov, open, ctx)}
<div class="ov-grid${manager ? "" : " two"}">${reasonsPanel(o.scope, o.sel, prov, open)}${manager ? "" : branchPanel(o.sel, prov)}</div></section>
<section class="ov-sec" aria-labelledby="h-growth"><h2 id="h-growth">${esc(COPY.growthH)}</h2>
${growthTiles(o.scope, o.sel, prov)}
${sourcePanels(o.scope, o.sel, prov, open)}
${salesPanel(o.scope, o.sel, prov, open)}</section>
${figuresTable(o.scope, o.sel)}`;
  return shell(ctx, o.title ?? COPY.title, body, manager ? COPY.manager : COPY.owner);
}

const empty = (ctx: Ctx) =>
  shell(ctx, COPY.title, `${header(ctx, { manager: false })}${filterBar(LAST, { manager: false })}
<div class="ov-empty"><span class="ap-icon nil" aria-hidden="true">${ICONS.chart}</span><h2>${esc(COPY.empty.title)}</h2><p class="muted" style="max-width:32rem">${esc(COPY.empty.text)}</p>
<a class="btn" href="${ctx.href("list-active")}">${esc(COPY.empty.action)}</a></div>`, COPY.owner);

const NAMES = ["An", "Bình", "Chi", "Dũng", "Giang", "Hà", "Khoa", "Lan", "Minh", "Nga"];
const COURSES = ["Tiếng Anh Mẫu A1", "Tiếng Anh Mẫu A2", "Tiếng Anh Mẫu B1", "Tiếng Anh Mẫu A1", "Tiếng Anh Mẫu B2", "Tiếng Anh Mẫu A2", "Tiếng Anh Mẫu B1", "Tiếng Anh Mẫu A1", "Tiếng Anh Mẫu A2", "Tiếng Anh Mẫu B1"];

function list(ctx: Ctx): string {
  const { m, y } = monthOf(LAST);
  const count = fig("all", LAST).active;
  const rows = NAMES.map((n, i) => `<tr><td data-label="${esc(COPY.list.code)}">HV${String(1001 + i * 7).padStart(5, "0")}</td><td data-label="${esc(COPY.list.student)}"><strong>${n} (Mẫu)</strong></td><td data-label="${esc(COPY.list.branch)}">${i % 3 === 2 ? "Chi nhánh 2" : "Chi nhánh 1"}</td><td data-label="${esc(COPY.list.course)}">${COURSES[i]}</td><td data-label="${esc(COPY.list.status)}"><span class="ov-pill${i === 4 ? " pause" : ""}">${esc(i === 4 ? COPY.list.paused : COPY.list.studying)}</span></td></tr>`).join("");
  return shell(ctx, fmt(COPY.list.title, { month: m, year: y }), `<div class="stack-sm"><a class="ap-back" href="${ctx.href("owner")}">${ICONS.back}${esc(COPY.list.back)}</a>
<h1>${esc(fmt(COPY.list.title, { month: m, year: y }))}</h1><p class="small muted">${esc(fmt(COPY.list.summary, { branch: COPY.allBranches, month: m, year: y, count: nf(count) }))}</p></div>
<div class="ov-card"><table class="ov-list"><thead><tr><th>${esc(COPY.list.code)}</th><th>${esc(COPY.list.student)}</th><th>${esc(COPY.list.branch)}</th><th>${esc(COPY.list.course)}</th><th>${esc(COPY.list.status)}</th></tr></thead><tbody>${rows}</tbody></table>
<div class="ov-pager"><span class="small muted">${esc(fmt(COPY.list.showing, { count: nf(count) }))}</span><a class="btn" href="${ctx.href("list-active")}">${esc(COPY.list.next)}</a></div>
<p class="ov-note">${esc(COPY.list.pausedNote)}</p></div>`, COPY.owner);
}

// ---------------------------------------------------------------- page list

export const PAGES: PageDef[] = [
  { id: "owner", group: "pages", label: "Chủ trung tâm, hai chi nhánh (tháng 11/2026)", html: (c) => overview(c, { scope: "all", sel: LAST }) },
  { id: "manager", group: "pages", label: "Quản lý chi nhánh, một chi nhánh (không có so sánh)", html: (c) => overview(c, { scope: "b1", sel: LAST }) },
  { id: "current-month", group: "pages", label: "Tháng hiện tại (Tạm tính)", html: (c) => overview(c, { scope: "all", sel: CUR }) },
  { id: "help", group: "pages", label: "Phần “Giải thích” đang mở", html: (c) => overview(c, { scope: "all", sel: LAST, helpOpen: true }) },
  { id: "list-active", group: "pages", label: "Danh sách phía sau số “Học viên đang học”", html: list },
  { id: "empty", group: "states", label: "Chưa có số liệu", html: empty },
];

/** Pages as { relative file path: html }. `base` is the demo's base path ("" or "/repo"). */
export function overviewDemoPages(base: string): Record<string, string> {
  const root = `${base}/${OVERVIEW_DEMO_DIR}`;
  const out: Record<string, string> = {};
  for (const p of PAGES) {
    const ctx: Ctx = { base, href: (id) => `${root}/${id}`, current: p.id };
    out[`${OVERVIEW_DEMO_DIR}/${p.id}.html`] = p.html(ctx);
  }
  return out;
}

/** Writes the pages and their stylesheets into the demo site folder. */
export function writeOverviewDemo(outDir: string, base: string) {
  for (const [rel, html] of Object.entries(overviewDemoPages(base))) {
    const file = path.join(outDir, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, html);
  }
  const demo = path.join(import.meta.dirname, "demo");
  cpSync(path.join(demo, "consent.css"), path.join(outDir, "consent-demo.css"));
  cpSync(path.join(demo, "approvals.css"), path.join(outDir, "approvals-demo.css"));
  cpSync(path.join(demo, "overview.css"), path.join(outDir, "overview-demo.css"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const out = path.resolve(arg("out") ?? "overview-demo-preview");
  writeOverviewDemo(out, (arg("base") ?? "").replace(/\/+$/, ""));
  console.log(`Wrote ${PAGES.length} pages to ${out}/${OVERVIEW_DEMO_DIR}/`);
}
