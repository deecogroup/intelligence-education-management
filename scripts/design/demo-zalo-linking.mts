// Design pages for #137 (linking families to Zalo, ADR 0029): the states that need a save or a second person,
// which the static demo cannot reach on the real screens: the QR dialog (waiting, linked, already linked,
// expired, could not check), the confirmation of "Gỡ liên kết" and the parent's states. The real card, badge
// and page /zalo are crawled. Text from messages/vi.json, so the words cannot drift; a fake code and address.
// Look at every page at 375 px and 1280 px.
//
//   node scripts/design/demo-zalo-linking.mts --out=<dir> [--base=/repo-name]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { encode } from "uqr";

export const ZALO_LINKING_DEMO_DIR = "design/137";
/** Obviously fake; the alphabet of a real code. */
export const DEMO_LINK_CODE = "LK-DEMA-DEMA-DEMA";
const DEMO_LINK = `https://mau-a.example/zalo#${DEMO_LINK_CODE}`;
const PARENT = "Phụ huynh Mẫu (Mẫu)";

const messages = JSON.parse(readFileSync(path.join(import.meta.dirname, "../../messages/vi.json"), "utf8"));
const d = messages.zaloLinking.dialog as Record<string, string>;
const r = messages.zaloLinking.remove as Record<string, string>;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

function qrSvg(): string {
  const { size, data } = encode(DEMO_LINK, { ecc: "M", border: 4 });
  const path = data.flatMap((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : ""))).join("");
  return `<svg class="qr" viewBox="0 0 ${size} ${size}" role="img" aria-label="${esc(d.qrAlt)}" shape-rendering="crispEdges"><path d="${path}" fill="#000"/></svg>`;
}

const title = esc(d.title.replace("{name}", PARENT));
const head = `<h1>${title}</h1><p class="muted">${esc(d.description)}</p>`;
const button = (text: string, primary = false) => `<button type="button" class="btn${primary ? " primary" : ""}">${esc(text)}</button>`;
const code = (status: string, extra = "") => `${head}${qrSvg()}
<p class="center"><span class="muted">${esc(d.codeLabel)}</span><br><strong class="code">${DEMO_LINK_CODE}</strong><br><span class="muted small">${esc(d.validUntil.replace("{time}", "31/12/2026 10:00"))}</span></p>
<label>${esc(d.link)}<input readonly value="${esc(DEMO_LINK)}"></label>${button(d.copyLink)}
<p class="muted" role="status">${esc(status)}</p><div class="actions">${extra}${button(d.close)}</div>`;
const outcome = (tone: string, text: string, extra = "") => `${head}<p class="note ${tone}" role="status">${esc(text)}</p><div class="actions">${button(d.close)}${extra}</div>`;

export const PAGES: { id: string; label: string; body: string }[] = [
  { id: "waiting", label: "Mã QR: đang chờ phụ huynh", body: code(d.waiting) },
  { id: "linked", label: "Đã liên kết", body: outcome("ok", d.linked) },
  { id: "already-linked", label: "Zalo đã liên kết với phụ huynh khác", body: outcome("warn", d.alreadyLinked) },
  { id: "expired", label: "Mã hết hạn", body: outcome("warn", d.expired, button(d.newCode, true)) },
  { id: "check-failed", label: "Chưa kiểm tra được", body: code(d.checkFailed) },
  { id: "stopped", label: "Ngừng tự kiểm tra", body: code(d.stopped, button(d.checkAgain, true)) },
  {
    id: "remove",
    label: "Xác nhận gỡ liên kết",
    body: `<h1>${esc(r.title)}</h1><p>${esc(r.body.replace("{name}", PARENT))}</p><div class="actions">${button(r.cancel)}${button(r.confirm, true)}</div>`,
  },
  {
    id: "other-branch",
    label: "Phụ huynh có con ở chi nhánh khác",
    body: `${head}<p class="note warn" role="alert">${esc(messages.errors.zalo_links.guardian_shared_other_branch)}</p><div class="actions">${button(d.close)}</div>`,
  },
];

const CSS = `body{margin:0;font-family:system-ui,sans-serif;background:#475569;color:#0f172a}
nav{background:#fef3c7;padding:.5rem 1rem;font-size:.875rem}nav a{display:inline-block;margin:.25rem .75rem .25rem 0;min-height:1.5rem}
main{box-sizing:border-box;width:calc(100% - 2rem);max-width:32rem;margin:1.5rem auto;background:#fff;border-radius:.5rem;padding:1.5rem;display:flex;flex-direction:column;gap:.75rem}
h1{font-size:1.125rem;margin:0}p{margin:0}.muted{color:#64748b}.small{font-size:.75rem}.center{text-align:center}
.qr{width:100%;max-width:14rem;margin:0 auto;border:1px solid #e2e8f0;border-radius:.375rem;background:#fff}
.code{font-family:ui-monospace,monospace;font-size:1.125rem}label{display:flex;flex-direction:column;gap:.375rem;font-size:.875rem}
input{min-height:2.75rem;padding:0 .75rem;border:1px solid #cbd5e1;border-radius:.375rem;font-size:1rem}
.btn{min-height:2.75rem;padding:0 1rem;border:1px solid #cbd5e1;border-radius:.375rem;background:#fff;font-size:.875rem}
.btn.primary{background:#1d4ed8;border-color:#1d4ed8;color:#fff}.actions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:.5rem}
.note{border:1px solid;border-radius:.375rem;padding:.5rem .75rem;font-size:.875rem}.ok{border-color:#86efac;background:#f0fdf4}.warn{border-color:#fcd34d;background:#fffbeb}`;

/** Pages as { relative file path: html }. `base` is the demo's base path ("" or "/repo"). */
export function zaloLinkingDemoPages(base: string): Record<string, string> {
  const root = `${base}/${ZALO_LINKING_DEMO_DIR}`;
  const out: Record<string, string> = {};
  for (const p of PAGES) {
    const menu = PAGES.map((x) => (x.id === p.id ? `<strong>${esc(x.label)}</strong> ` : `<a href="${root}/${x.id}">${esc(x.label)}</a>`)).join("");
    out[`${ZALO_LINKING_DEMO_DIR}/${p.id}.html`] = `<!doctype html>
<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>${title}</title><link rel="stylesheet" href="${base}/zalo-linking-demo.css"></head>
<body><nav>Các trạng thái của hộp thoại liên kết Zalo (#137). Dữ liệu mẫu, không lưu.<br>${menu}<a href="${base}/zalo#${DEMO_LINK_CODE}">Trang phụ huynh mở (/zalo)</a><a href="${base}/">Về trang chọn vai trò</a></nav>
<main>${p.body}</main></body></html>
`;
  }
  return out;
}

export function writeZaloLinkingDemo(outDir: string, base: string) {
  for (const [rel, html] of Object.entries(zaloLinkingDemoPages(base))) {
    const file = path.join(outDir, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, html);
  }
  writeFileSync(path.join(outDir, "zalo-linking-demo.css"), CSS);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const out = path.resolve(arg("out") ?? "zalo-linking-demo-preview");
  writeZaloLinkingDemo(out, (arg("base") ?? "").replace(/\/+$/, ""));
  console.log(`Wrote ${PAGES.length} pages to ${out}/${ZALO_LINKING_DEMO_DIR}/`);
}
