// Design-only pages for #642 (trend chart that draws negative values below zero) and #643 (overview section tabs: the active tab is
// visible at 375 px and the strip shows it can scroll) in the clickable demo (ADR 0015). Per the owner's rule the design goes to the demo
// first; the real components (src/components/charts/trend-line.tsx, src/app/staff/overview/overview-tabs.tsx) are NOT changed yet.
// Static pages written under /design/642/ and /design/643/ by build-demo.mts: no app code, no database, only generated, obviously fake
// figures (no center name, no price list). Every page shows the situation BEFORE (what the real component draws today) next to AFTER
// (the proposal), so the owner can compare them. Look at every page at 375 px and at 1280 px.
//
// The Vietnamese text is in COPY; it moves to messages/vi.json only if the real screen needs a new word (the proposal adds none).
//
//   tsx scripts/design/demo-trend-tabs.mts --out=<dir> [--base=/repo-name]
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const TREND_DEMO_DIR = "design/642";
export const TABS_DEMO_DIR = "design/643";

const MINUS = "\u2212";

const COPY = {
  strip:
    "Bản thiết kế đề xuất (#642, #643), chưa có trong ứng dụng. Dữ liệu mẫu, không lưu.",
  stripMenu: "Xem các màn hình khác",
  stripBack: "Về trang chọn vai trò",
  before: "Hiện tại",
  after: "Đề xuất",
  unit: "Đơn vị: triệu đồng",
  trendTitle: "Lãi gộp giảng dạy theo tháng",
  seriesMargin: "Lãi gộp",
  seriesRevenue: "Doanh thu",
  monthLabel: "Tháng {m}/2026",
  valueLine: "{series} {v}",
  negativeTitle: "Có một tháng lãi gộp âm",
  negativeBeforeNote:
    "Trục bắt đầu từ 0, nên tháng âm bị vẽ ngay trên đường 0. Âm 8 triệu trông giống âm 1 triệu.",
  negativeAfterNote:
    "Trục có số tròn dưới 0, đường 0 rõ nét, điểm và đường vẽ đúng giá trị, vùng tô màu nhạt kéo đến đường 0.",
  positiveTitle: "Mọi tháng đều từ 0 trở lên",
  positiveBeforeNote: "Trục từ 0 như mọi biểu đồ hiện có.",
  positiveAfterNote: "Giống hệt hiện tại, không đổi gì.",
  tabsTitle: "Hiệu quả kinh doanh",
  tabsSubtitle: "Các phần của hiệu quả kinh doanh",
  sections: [
    "Tiền và doanh thu",
    "Học viên và tăng trưởng",
    "Giảng dạy và phụ huynh",
    "So sánh chi nhánh",
    "Chi phí và lãi gộp",
  ],
  tabsBeforeNote:
    "Thanh mở ở đầu, phần đang xem (Chi phí và lãi gộp) nằm ngoài màn hình.",
  tabsAfterNote:
    "Thanh tự cuộn để phần đang xem nằm trong màn hình, tab bên cạnh lấp ló ở mép và có bóng mờ ở phía còn tab. Không dựa vào màu.",
  tabsFirstNote:
    "Đang xem phần đầu: không có bóng ở mép trái, tab sau bị cắt ở mép phải.",
  tabsWideNote: "Màn hình rộng (từ 1024 px): các tab nằm đủ, không có bóng mờ.",
  bodyHint: "Nội dung của phần này nằm bên dưới.",
};

const esc = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const fmt = (s: string, v: Record<string, string>) =>
  s.replace(/\{(\w+)\}/g, (_, k) => v[k] ?? "");

// ---------------------------------------------------------------- scale (the proposal for #642)

/** Today's scale: 0 to a round maximum in five steps (src/components/charts/scale.ts, niceMax). */
export function niceMax(max: number): number {
  if (!(max > 0)) return 1;
  const pow = 10 ** Math.floor(Math.log10(max));
  const f = max / pow;
  const step = f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10;
  return step * pow;
}

export type Scale = { lo: number; hi: number; ticks: number[] };

/** Axis today: 0 .. niceMax in five equal steps; a value below zero is clamped to zero. */
export function scaleBefore(values: readonly number[]): Scale {
  const hi = niceMax(Math.max(0, ...values));
  return {
    lo: 0,
    hi,
    ticks: Array.from({ length: 6 }, (_, i) => (hi * i) / 5),
  };
}

/**
 * Axis proposed: with no value below zero it is exactly today's axis (every existing chart renders as before). With a negative value
 * the axis keeps a round step (1, 2, 2.5, 5 or 10 times a power of ten), runs below zero by whole steps, and zero is always a tick.
 */
export function scaleAfter(values: readonly number[]): Scale {
  const min = Math.min(0, ...values);
  if (min >= 0) return scaleBefore(values);
  const max = Math.max(0, ...values);
  const raw = (max - min) / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step =
    [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? 10 * pow;
  const lo = Math.floor(min / step) * step;
  const hi = Math.ceil(max / step) * step;
  const ticks: number[] = [];
  for (let t = lo; t <= hi + step / 2; t += step)
    ticks.push(Math.round(t * 1e6) / 1e6);
  return { lo, hi: ticks[ticks.length - 1], ticks };
}

// ---------------------------------------------------------------- fake data (million VND, generated)

const MONTHS = [5, 6, 7, 8, 9, 10, 11, 12];
const CURRENT = 7;
const MARGIN_NEG = [11, 14, 16, 10, -8, 7, 13, 18];
const REVENUE = [36, 40, 43, 39, 34, 41, 45, 48];
const MARGIN_POS = [11, 14, 16, 10, 6, 7, 13, 18];

type Series = {
  name: string;
  vals: number[];
  color: string;
  dash: string;
  marker: "circle" | "square";
  area?: boolean;
};
const seriesOf = (margin: number[]): Series[] => [
  {
    name: COPY.seriesMargin,
    vals: margin,
    color: "#1d4ed8",
    dash: "none",
    marker: "circle",
    area: true,
  },
  {
    name: COPY.seriesRevenue,
    vals: REVENUE,
    color: "#a16207",
    dash: "6 4",
    marker: "square",
  },
];
const tick = (t: number) =>
  `${t < 0 ? MINUS : ""}${Math.abs(t).toString().replace(".", ",")}`;

/** One chart. `after` false = today's drawing (clamped at zero), true = the proposal. */
export function chart(series: Series[], after: boolean): string {
  const all = series.flatMap((s) => s.vals);
  const sc = after ? scaleAfter(all) : scaleBefore(all);
  const n = MONTHS.length;
  const clampV = (v: number) => (after ? v : Math.max(v, 0));
  const yPct = (v: number) => ((clampV(v) - sc.lo) / (sc.hi - sc.lo)) * 100; // from the bottom
  const yTop = (v: number) => 100 - yPct(v);
  const x = (k: number) => ((k + 0.5) / n) * 100;
  const zeroTop = yTop(0);
  const grid = sc.ticks
    .map((t) => {
      const top = 100 - ((t - sc.lo) / (sc.hi - sc.lo)) * 100;
      return `<line x1="0" x2="100" y1="${top}" y2="${top}" class="${after && sc.lo < 0 && t === 0 ? "zero" : "g"}" vector-effect="non-scaling-stroke"/>`;
    })
    .join("");
  const labels = sc.ticks
    .map(
      (t) =>
        `<span class="tt-y${after && t === 0 && sc.lo < 0 ? " zero" : ""}" style="bottom:${((t - sc.lo) / (sc.hi - sc.lo)) * 100}%">${tick(t)}</span>`,
    )
    .join("");
  const lines = series
    .map((s) => {
      const pts = s.vals.map(
        (v, k) => `${x(k).toFixed(2)},${yTop(v).toFixed(2)}`,
      );
      const first = pts[0].split(",")[0];
      const last = pts[pts.length - 1].split(",")[0];
      const baseTop = after ? zeroTop : 100; // area: to the zero line (today the zero line is the bottom of the plot)
      const area = s.area
        ? `<polygon points="${first},${baseTop} ${pts.join(" ")} ${last},${baseTop}" fill="${s.color}" opacity="0.08"/>`
        : "";
      return `${area}<polyline points="${pts.join(" ")}" fill="none" stroke="${s.color}" stroke-width="2.25" stroke-dasharray="${s.dash}" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>`;
    })
    .join("");
  const dots = series
    .map((s) =>
      s.vals
        .map((v, k) => {
          const neg = after && v < 0 ? " neg" : "";
          return `<i class="tt-dot ${s.marker}${neg}" style="left:${x(k)}%;bottom:${yPct(v)}%;--c:${s.color}"></i>`;
        })
        .join(""),
    )
    .join("");
  const band = `<div class="tt-band" style="left:${(CURRENT / n) * 100}%;width:${100 / n}%"></div>`;
  const label = (k: number) =>
    `${fmt(COPY.monthLabel, { m: String(MONTHS[k]) })}: ${series.map((s) => `${s.name} ${s.vals[k] < 0 ? MINUS : ""}${Math.abs(s.vals[k])} triệu`).join("; ")}`;
  const months = MONTHS.map(
    (m, k) =>
      `<li><span role="img" aria-label="${esc(label(k))}"${k === CURRENT ? ' class="cur"' : ""}><span class="full">T${m}</span><span class="short">${m}</span></span></li>`,
  ).join("");
  const legend = series
    .map(
      (s) =>
        `<span class="tt-lg"><svg viewBox="0 0 28 10" width="28" height="10" aria-hidden="true"><line x1="0" x2="28" y1="5" y2="5" stroke="${s.color}" stroke-width="2.25" stroke-dasharray="${s.dash === "none" ? "0" : s.dash}"/>${
          s.marker === "circle"
            ? `<circle cx="14" cy="5" r="3.5" fill="${s.color}"/>`
            : `<rect x="10.5" y="1.5" width="7" height="7" fill="${s.color}"/>`
        }</svg>${esc(s.name)}</span>`,
    )
    .join("");
  return `<div class="tt-legend">${legend}</div>
<div class="tt-chart" data-scale="${after ? "after" : "before"}" data-ticks="${sc.ticks.join(",")}"><div class="tt-plot">${band}<svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${grid}${lines}</svg>${labels}${dots}</div>
<ol class="tt-months">${months}</ol></div>`;
}

// ---------------------------------------------------------------- page pieces

type Ctx = { base: string; href: (p: PageDef) => string; current: string };
type PageDef = {
  id: string;
  dir: string;
  label: string;
  html: (ctx: Ctx) => string;
};

const head = (ctx: Ctx, title: string) => `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)}</title>
<link rel="stylesheet" href="${ctx.base}/consent-demo.css">
<link rel="stylesheet" href="${ctx.base}/trend-tabs-demo.css">
</head>
<body class="cd">`;

function strip(ctx: Ctx): string {
  const li = (p: PageDef) =>
    `<li${p.id === ctx.current ? ' aria-current="page"' : ""}><a href="${ctx.href(p)}">${esc(p.label)}</a></li>`;
  return `<div class="cd-strip"><details><summary>${esc(COPY.strip)} ${esc(COPY.stripMenu)}</summary><ul>
${PAGES.map(li).join("")}<li class="grp"><a href="${ctx.base}/">${esc(COPY.stripBack)}</a></li></ul></details></div>`;
}

const page = (ctx: Ctx, title: string, body: string, script = "") =>
  `${head(ctx, title)}${strip(ctx)}<main class="tt-main" id="main"><h1>${esc(title)}</h1>${body}</main>${script}\n</body>\n</html>\n`;

function frame(tag: string, note: string, inner: string, id?: string): string {
  return `<section class="tt-frame" data-frame="${id ?? tag}"><header><span class="tt-tag ${tag === COPY.after ? "after" : "before"}">${esc(tag)}</span><p class="small muted">${esc(note)}</p></header>${inner}</section>`;
}

const panel = (series: Series[], after: boolean) =>
  `<div class="tt-panel"><h2>${esc(COPY.trendTitle)}</h2><p class="small muted">${esc(COPY.unit)}</p>${chart(series, after)}</div>`;

function trendPage(
  title: string,
  margin: number[],
  beforeNote: string,
  afterNote: string,
) {
  return (ctx: Ctx) =>
    page(
      ctx,
      title,
      `<div class="tt-pair">${frame(COPY.before, beforeNote, panel(seriesOf(margin), false), "before")}${frame(COPY.after, afterNote, panel(seriesOf(margin), true), "after")}</div>`,
    );
}

function tabs(active: number, scrolled: boolean): string {
  const items = COPY.sections
    .map(
      (s, i) =>
        `<a href="#main" class="tt-tab"${i === active ? ' aria-current="page"' : ""}>${esc(s)}</a>`,
    )
    .join("");
  return `<nav class="tt-tabs" aria-label="${esc(COPY.tabsSubtitle)}"${scrolled ? ' data-scroll-active="true"' : ""}>${items}</nav>`;
}

function tabsFrame(
  tag: string,
  note: string,
  active: number,
  scrolled: boolean,
  id: string,
): string {
  return frame(
    tag,
    note,
    `<div class="tt-phone"><h2 class="tt-h">${esc(COPY.tabsTitle)}</h2>${tabs(active, scrolled)}<p class="small muted tt-body">${esc(COPY.bodyHint)}</p></div>`,
    id,
  );
}

const SCRIPT = (base: string) =>
  `<script src="${base}/trend-tabs-demo.js"></script>`;

export const PAGES: PageDef[] = [
  {
    id: "negative",
    dir: TREND_DEMO_DIR,
    label: "#642 Một tháng lãi gộp âm: hiện tại và đề xuất",
    html: trendPage(
      COPY.negativeTitle,
      MARGIN_NEG,
      COPY.negativeBeforeNote,
      COPY.negativeAfterNote,
    ),
  },
  {
    id: "positive",
    dir: TREND_DEMO_DIR,
    label: "#642 Mọi tháng từ 0 trở lên: không đổi",
    html: trendPage(
      COPY.positiveTitle,
      MARGIN_POS,
      COPY.positiveBeforeNote,
      COPY.positiveAfterNote,
    ),
  },
  {
    id: "last",
    dir: TABS_DEMO_DIR,
    label: "#643 Tab cuối đang xem: hiện tại và đề xuất",
    html: (ctx) =>
      page(
        ctx,
        COPY.tabsTitle,
        `<div class="tt-pair one">${tabsFrame(COPY.before, COPY.tabsBeforeNote, 4, false, "before")}${tabsFrame(COPY.after, COPY.tabsAfterNote, 4, true, "after")}</div>`,
        SCRIPT(ctx.base),
      ),
  },
  {
    id: "first",
    dir: TABS_DEMO_DIR,
    label: "#643 Tab đầu đang xem",
    html: (ctx) =>
      page(
        ctx,
        COPY.tabsTitle,
        `<div class="tt-pair one">${tabsFrame(COPY.after, COPY.tabsFirstNote + " " + COPY.tabsWideNote, 0, true, "after")}</div>`,
        SCRIPT(ctx.base),
      ),
  },
];

/** Pages as { relative file path: html }. `base` is the demo's base path ("" or "/repo"). */
export function trendTabsDemoPages(base: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const p of PAGES)
    out[`${p.dir}/${p.id}.html`] = p.html({
      base,
      href: (q) => `${base}/${q.dir}/${q.id}`,
      current: p.id,
    });
  return out;
}

export function writeTrendTabsDemo(outDir: string, base: string) {
  for (const [rel, html] of Object.entries(trendTabsDemoPages(base))) {
    const file = path.join(outDir, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, html);
  }
  const demo = path.join(import.meta.dirname, "demo");
  cpSync(path.join(demo, "consent.css"), path.join(outDir, "consent-demo.css"));
  cpSync(
    path.join(demo, "trend-tabs.css"),
    path.join(outDir, "trend-tabs-demo.css"),
  );
  cpSync(
    path.join(demo, "trend-tabs.js"),
    path.join(outDir, "trend-tabs-demo.js"),
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const arg = (n: string) =>
    process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const out = path.resolve(arg("out") ?? "trend-tabs-demo-preview");
  writeTrendTabsDemo(out, (arg("base") ?? "").replace(/\/+$/, ""));
  console.log(`Wrote ${PAGES.length} pages to ${out}`);
}
