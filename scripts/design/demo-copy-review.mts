// Round 2 (#616) is a separate section at the end of the page: reviewed by the owner and now applied (PR "Apply reviewed wording, batch 2"). Data: docs/design/copy-review-616.overrides.json and demo/copy-review-616.rows.json.
// Static page for #188 in the clickable demo: the copy review's before/after list, so the owner can read it from a plain link.
// Written to /design/188/ by build-demo.mts. It is generated from docs/design/copy-review-188.overrides.json (every key, before,
// after) plus scripts/design/demo/copy-review-188.rows.json (slice and reason per row). The approved changes are now in
// messages/vi.json (PR #609); the page keeps the list as a record. Questions 1 to 4 are answered (option A chosen) and recorded in the copy guidelines and glossary; only the 89 strings listed here are applied
// in the app. The app-wide pass (required-field asterisks, "Hãy" in blocking errors, other leftovers) is round 2 (#616), applied too.
// Question 5 is answered (the first student of the family to enrol pays full price) and its string (promotions.form.kindHints.sibling) is already reworded in the app; it is not in the table. Page chrome is Vietnamese and lives in COPY; the
// reasons are the reviewer's notes in English and are marked lang="en".
//
//   node scripts/design/demo-copy-review.mts --out=<dir> [--base=/repo-name]
import { cpSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const COPY_REVIEW_DEMO_DIR = "design/188";

export type Override = { key: string; before: string; after: string };
export type ReviewRow = { keys: string[]; reason: string };
export type ReviewGroup = { slice: string; rows: ReviewRow[] };

const ROOT = path.resolve(import.meta.dirname, "../..");
const OVERRIDES: Override[] = JSON.parse(readFileSync(path.join(ROOT, "docs/design/copy-review-188.overrides.json"), "utf8"));
const GROUPS: ReviewGroup[] = JSON.parse(readFileSync(path.join(import.meta.dirname, "demo/copy-review-188.rows.json"), "utf8"));

// Round 2 (#616): rows approved by the owner and applied in the app. Strings: docs/design/copy-review-616.overrides.json;
// groups, code notes and doc rows: scripts/design/demo/copy-review-616.rows.json.
export type P2Group = { title: string; rows: ReviewRow[] };
export type P2Code = { file: string; what: string; fix: string };
export type P2Doc = { file: string; where: string; before: string; after: string; reason: string };
const OVERRIDES_616: Override[] = JSON.parse(readFileSync(path.join(ROOT, "docs/design/copy-review-616.overrides.json"), "utf8"));
const P2: { groups: P2Group[]; codeChanges: P2Code[]; docRows: P2Doc[] } = JSON.parse(readFileSync(path.join(import.meta.dirname, "demo/copy-review-616.rows.json"), "utf8"));

const COPY = {
  title: "Rà soát cách dùng từ (#188): trước và sau",
  strip: "Các thay đổi này đã được duyệt và đã có trong ứng dụng. Câu hỏi 5 (gợi ý giảm giá anh chị em) cũng đã được trả lời và đã sửa trong ứng dụng.",
  back: "Về trang chọn vai trò",
  intro: "Các thay đổi chữ tiếng Việt dưới đây đã được duyệt và đã có trong ứng dụng. Trang này giữ lại danh sách trước và sau để tra cứu: khóa i18n, chữ cũ, chữ mới và lý do.",
  summary: (strings: number, rows: number) => `${strings} câu đã sửa, gộp thành ${rows} dòng (các dòng dùng chung một quy tắc được gộp lại và liệt kê đủ từng khóa).`,
  jump: "Nhảy tới nhóm",
  openJump: "Câu hỏi và trả lời",
  rowLabel: "Dòng",
  reason: "Lý do",
  cols: { key: "Khóa i18n", before: "Trước (chữ cũ)", after: "Sau (đã áp dụng)" },
  tableLabel: (id: string) => `Các câu trong dòng ${id}`,
  legendRemoved: "Phần bị bỏ",
  legendAdded: "Phần thêm vào",
  legend: "Cách đọc:",
  slices: ["Dùng chung: khung ứng dụng, đăng nhập, lỗi chung", "A. Hồ sơ và tiền", "B. Chăm sóc học viên và cổng thông tin", "C. Lịch học và giáo viên", "D. Tăng trưởng và chủ trung tâm"],
  sliceIds: ["Chung", "A", "B", "C", "D"],
  strings: "câu",
  openTitle: "Câu hỏi và trả lời",
  openIntro: "Câu hỏi 1 đến 4 đã được trả lời (chọn Lựa chọn A) và đã ghi vào hướng dẫn viết và bảng thuật ngữ. Chỉ các câu trong danh sách trên đã được sửa trong ứng dụng; các câu khác chưa được sửa hết theo lựa chọn này. Câu hỏi 5 đã được trả lời (chọn: học viên đăng ký đầu tiên của gia đình) và chữ trong ứng dụng đã đổi; câu này chỉ nằm ở đây, không có trong danh sách trước và sau.",
  openNoChange: "Đã trả lời: chọn: học viên đăng ký đầu tiên của gia đình. Chữ trong ứng dụng đã được sửa theo câu trả lời.",
  answered: "Đã trả lời: chọn Lựa chọn A, đã ghi vào hướng dẫn viết và bảng thuật ngữ. Các câu khác trong ứng dụng chưa được sửa hết theo lựa chọn này.",
  q5Current: "Chữ hiện tại trong ứng dụng (đã sửa):",
  open: [
    {
      q: "1. “Bạn” và “của tôi” trên màn hình giáo viên và màn hình tự phục vụ của nhân viên",
      body: "Hướng dẫn viết hiện nay nói nhân viên và giáo viên được gọi không dùng đại từ (chỉ lỗi quyền hạn dùng “bạn”). Ứng dụng đang dùng “bạn” ở 221 câu (186 câu ngoài cổng thông tin: đơn xin nghỉ, lịch rảnh, lương, thông báo, kiểm tra xếp lớp, lỗi) và “của tôi” ở 23 câu, chủ yếu là tên menu (“Lương của tôi”, “Lịch rảnh của tôi”).",
      options: ["Giữ “bạn” và “của tôi” trên màn hình giáo viên và dữ liệu của chính người dùng; màn hình văn phòng viết không đại từ; sửa hướng dẫn cho khớp.", "Viết lại tất cả không đại từ. Ví dụ: “Đã có đơn xin nghỉ đúng thời gian này. Vui lòng xem lại ở Đơn xin nghỉ.”"],
    },
    {
      q: "2. “Tài khoản” hay “Người dùng”",
      body: "Bảng thuật ngữ chỉ cho phép “Tài khoản” ở màn hình đăng nhập, nhưng từ này xuất hiện 37 lần: menu người dùng, “Tài khoản chưa có hồ sơ giáo viên” (giáo viên), “Tài khoản này chưa liên kết với học viên nào” (cổng thông tin), nhật ký hoạt động.",
      options: ["Cho phép “tài khoản” cho đăng nhập của chính mỗi người và tài khoản cổng thông tin; giữ “Người dùng” cho danh sách nhân viên; sửa bảng thuật ngữ.", "Đổi hết sang “Người dùng” (đọc cứng hơn, ví dụ “Người dùng của bạn”)."],
    },
    {
      q: "3. Cách đánh dấu ô bắt buộc và không bắt buộc",
      body: "Hướng dẫn viết đánh dấu ô bắt buộc bằng dấu *. Ứng dụng có 33 câu “(không bắt buộc)” (19 câu là nhãn ô), viết “Bắt buộc, tối đa 500 ký tự” trong gợi ý, và chỉ biểu mẫu giáo viên dùng dấu *. Phần lớn các ô là bắt buộc.",
      options: ["Đánh dấu ô không bắt buộc bằng “(không bắt buộc)” ở mọi nơi, bỏ dấu *; sửa hướng dẫn (biểu mẫu giáo viên sẽ đổi).", "Giữ hướng dẫn hiện tại: dấu * cho ô bắt buộc ở mọi nơi."],
    },
    {
      q: "4. “Hãy” (69 câu) hay “Vui lòng” (367 câu)",
      body: "Hướng dẫn viết nói dùng “Vui lòng” khi nhờ làm gì đó. Ứng dụng đang trộn hai cách.",
      options: ["Chỉ dùng “Hãy” cho gợi ý nhẹ trong dòng hướng dẫn (“Hãy thử từ khóa khác”); dùng “Vui lòng” khi người dùng bị chặn.", "Dùng “Vui lòng” ở mọi nơi.", "Giữ nguyên như hiện tại."],
    },
    {
      q: "5. Câu hỏi nghiệp vụ: giảm giá cho anh chị em",
      body: "Khóa i18n promotions.form.kindHints.sibling không nằm trong bảng. Câu cũ nói “Con đầu vẫn đóng học phí đầy đủ”; chữ “con” đã bỏ (hướng dẫn viết không dùng “con” cho học viên). Câu hỏi là người đóng đủ học phí là học viên đăng ký trước, hay là người anh/chị lớn nhất? Chủ trung tâm đã trả lời: học viên đăng ký đầu tiên của gia đình.",
      key: "promotions.form.kindHints.sibling",
      options: ["Học viên đăng ký đầu tiên của gia đình.", "Học viên lớn tuổi nhất của gia đình."],
    },
  ],
  optionLabel: "Lựa chọn",
  p2: {
    jump: "Đợt 2 (#616): đã áp dụng",
    strip: "Đợt 2 (#616) ở cuối trang: các thay đổi này đã được chủ trung tâm duyệt và đã có trong ứng dụng. Câu hỏi 5 (gợi ý giảm giá anh chị em) đã được trả lời và sửa riêng.",
    title: "Đợt 2 (#616): đã áp dụng",
    applied: "Các dòng dưới đây đã được chủ trung tâm duyệt và đã có trong ứng dụng (messages/vi.json). Câu hỏi 5 (gợi ý giảm giá anh chị em) đã được trả lời và sửa riêng, không nằm trong đợt này.",
    summary: (strings: number, rows: number, docs: number, code: number) => `${strings} câu đã sửa trong ứng dụng, gộp thành ${rows} dòng; ${code} chỗ đã sửa trong mã nguồn (không phải chữ); ${docs} dòng tài liệu và bản demo (không phải chữ hiển thị trong ứng dụng). Câu hỏi 5 (gợi ý giảm giá anh chị em) đã được trả lời và sửa riêng, không nằm trong đợt này.`,
    after: "Sau (đã áp dụng)",
    rowPrefix: "Đợt 2",
    codeTitle: "Đã sửa trong mã nguồn: dấu * do mã nguồn tạo ra",
    codeIntro: "Các chỗ này không phải dòng chữ trong messages/vi.json mà do thành phần giao diện tự thêm dấu *. Đã sửa mã nguồn, không phải sửa chữ. Khi bỏ dấu *, đã THÊM required hoặc aria-required cho các ô được nêu, để người dùng trình đọc màn hình vẫn biết ô nào bắt buộc. Các ô không bắt buộc của biểu mẫu báo vắng đã có “(không bắt buộc)”.",
    codeCols: { file: "Tệp", what: "Trước", fix: "Việc đã làm" },
    docsTitle: "Tài liệu và bản demo (không phải chữ hiển thị trong ứng dụng)",
    docsIntro: "Các dòng này đã sửa tài liệu và mã tạo bản demo cho khớp với chữ đã duyệt. Người dùng ứng dụng không nhìn thấy.",
    docCols: { file: "Tệp", where: "Vị trí", before: "Trước", after: "Sau (đã áp dụng)", reason: "Lý do" },
    docsLabel: "Dòng tài liệu",
    codeLabel: "Chỗ đã sửa trong mã nguồn",
    foot2: "Đợt 2 đã được áp dụng.",
  },
  foot: "Dữ liệu mẫu, không lưu. Chữ trong ứng dụng thật nằm ở messages/vi.json; các thay đổi đã duyệt đã có ở đó, kể cả câu hỏi 5.",
};

// `@` is written as an entity so a sample address in a string is not mistaken for a real one by the demo's safety scan.
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/@/g, "&#64;");

/** Word-level diff by common prefix and suffix: [common start, changed, common end] for each of before and after. */
export function diffWords(before: string, after: string): { b: [string, string, string]; a: [string, string, string] } {
  const bw = before.split(/(?<=\s)/);
  const aw = after.split(/(?<=\s)/);
  let i = 0;
  while (i < bw.length && i < aw.length && bw[i] === aw[i]) i++;
  let j = 0;
  while (j < bw.length - i && j < aw.length - i && bw[bw.length - 1 - j] === aw[aw.length - 1 - j]) j++;
  const cut = (w: string[]): [string, string, string] => [w.slice(0, i).join(""), w.slice(i, w.length - j).join(""), w.slice(w.length - j).join("")];
  return { b: cut(bw), a: cut(aw) };
}

const mark = (tag: "del" | "ins", [s, m, e]: [string, string, string]) => `${esc(s)}${m ? `<${tag}>${esc(m)}</${tag}>` : ""}${esc(e)}`;

const overrideOf = (key: string): Override => {
  const o = OVERRIDES.find((x) => x.key === key);
  if (!o) throw new Error(`copy review row names a key that is not in the overrides: ${key}`);
  return o;
};

const overrideOf616 = (key: string): Override => {
  const o = OVERRIDES_616.find((x) => x.key === key);
  if (!o) throw new Error(`round 2 row names a key that is not in copy-review-616.overrides.json: ${key}`);
  return o;
};

// Current app text for the open question 5 string, read from the real messages file (it is not in the overrides).
const APP_TEXT: Record<string, unknown> = JSON.parse(readFileSync(path.join(ROOT, "messages/vi.json"), "utf8"));
function overrideBefore(key: string): string {
  const v = key.split(".").reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], APP_TEXT);
  if (typeof v !== "string") throw new Error(`open question names a key that is not in messages/vi.json: ${key}`);
  return v;
}

function rowHtml(sliceId: string, n: number, row: ReviewRow, find: (key: string) => Override = overrideOf, afterLabel: string = COPY.cols.after): string {
  const id = `${sliceId} ${n}`;
  const body = row.keys
    .map((k) => {
      const o = find(k);
      const d = diffWords(o.before, o.after);
      return `<tr><td data-label="${esc(COPY.cols.key)}"><code>${esc(k)}</code></td><td data-label="${esc(COPY.cols.before)}">${mark("del", d.b)}</td><td data-label="${esc(afterLabel)}">${mark("ins", d.a)}</td></tr>`;
    })
    .join("");
  return `<article class="cr-row" id="r-${esc(id.replace(" ", "-"))}" aria-labelledby="h-${esc(id.replace(" ", "-"))}">
<h3 id="h-${esc(id.replace(" ", "-"))}">${esc(COPY.rowLabel)} ${esc(id)} <span class="cr-n">(${row.keys.length} ${esc(COPY.strings)})</span></h3>
<p class="cr-reason"><strong>${esc(COPY.reason)}:</strong> <span lang="en">${esc(row.reason)}</span></p>
<table class="cr-tbl" aria-label="${esc(COPY.tableLabel(id))}"><thead><tr><th scope="col">${esc(COPY.cols.key)}</th><th scope="col">${esc(COPY.cols.before)}</th><th scope="col">${esc(afterLabel)}</th></tr></thead><tbody>${body}</tbody></table>
</article>`;
}

function round2Html(): string {
  const c = COPY.p2;
  const strings = P2.groups.reduce((n, g) => n + g.rows.reduce((m, r) => m + r.keys.length, 0), 0);
  const rows = P2.groups.reduce((n, g) => n + g.rows.length, 0);
  const groups = P2.groups
    .map((g, gi) => {
      const count = g.rows.reduce((m, r) => m + r.keys.length, 0);
      return `<section class="cr-slice cr-p2g" aria-labelledby="p2-${gi}"><h3 id="p2-${gi}">${esc(g.title)} <span class="cr-n">(${count} ${esc(COPY.strings)})</span></h3>
${g.rows.map((r, i) => rowHtml(`P2-${gi + 1}`, i + 1, r, overrideOf616, c.after)).join("\n")}</section>`;
    })
    .join("\n");
  const code = P2.codeChanges
    .map((x) => `<tr><td data-label="${esc(c.codeCols.file)}"><code>${esc(x.file)}</code></td><td data-label="${esc(c.codeCols.what)}"><span lang="en">${esc(x.what)}</span></td><td data-label="${esc(c.codeCols.fix)}"><span lang="en">${esc(x.fix)}</span></td></tr>`)
    .join("");
  const docs = P2.docRows
    .map((x) => {
      const d = diffWords(x.before, x.after);
      return `<tr><td data-label="${esc(c.docCols.file)}"><code>${esc(x.file)}</code></td><td data-label="${esc(c.docCols.where)}">${esc(x.where)}</td><td data-label="${esc(c.docCols.before)}">${mark("del", d.b)}</td><td data-label="${esc(c.docCols.after)}">${mark("ins", d.a)}</td><td data-label="${esc(c.docCols.reason)}"><span lang="en">${esc(x.reason)}</span></td></tr>`;
    })
    .join("");
  return `<section class="cr-slice cr-p2" id="p2" aria-labelledby="p2-h"><h2 id="p2-h">${esc(c.title)}</h2>
<p class="cr-warn"><strong>${esc(c.applied)}</strong></p>
<p class="cr-sum">${esc(c.summary(strings, rows, P2.docRows.length, P2.codeChanges.length))}</p>
${groups}
<section class="cr-slice cr-p2g" aria-labelledby="p2-code"><h3 id="p2-code">${esc(c.codeTitle)} <span class="cr-n">(${P2.codeChanges.length})</span></h3><p>${esc(c.codeIntro)}</p>
<table class="cr-tbl cr-tbl3" aria-label="${esc(c.codeLabel)}"><thead><tr><th scope="col">${esc(c.codeCols.file)}</th><th scope="col">${esc(c.codeCols.what)}</th><th scope="col">${esc(c.codeCols.fix)}</th></tr></thead><tbody>${code}</tbody></table></section>
<section class="cr-slice cr-p2g" aria-labelledby="p2-docs"><h3 id="p2-docs">${esc(c.docsTitle)} <span class="cr-n">(${P2.docRows.length})</span></h3><p>${esc(c.docsIntro)}</p>
<table class="cr-tbl cr-tbl5" aria-label="${esc(c.docsLabel)}"><thead><tr><th scope="col">${esc(c.docCols.file)}</th><th scope="col">${esc(c.docCols.where)}</th><th scope="col">${esc(c.docCols.before)}</th><th scope="col">${esc(c.docCols.after)}</th><th scope="col">${esc(c.docCols.reason)}</th></tr></thead><tbody>${docs}</tbody></table></section>
</section>`;
}

export function copyReviewPage(base: string): string {
  const total = GROUPS.reduce((n, g) => n + g.rows.reduce((m, r) => m + r.keys.length, 0), 0);
  const rows = GROUPS.reduce((n, g) => n + g.rows.length, 0);
  const sections = GROUPS.map((g, gi) => {
    const count = g.rows.reduce((m, r) => m + r.keys.length, 0);
    return `<section class="cr-slice" aria-labelledby="s-${gi}"><h2 id="s-${gi}">${esc(COPY.slices[gi])} <span class="cr-n">(${count} ${esc(COPY.strings)})</span></h2>
${g.rows.map((r, i) => rowHtml(COPY.sliceIds[gi], i + 1, r)).join("\n")}</section>`;
  }).join("\n");
  const jump = GROUPS.map((g, gi) => `<li><a href="#s-${gi}">${esc(COPY.slices[gi])}</a></li>`).join("");
  const open = COPY.open
    .map(
      (o) => `<article class="cr-open"><h3>${esc(o.q)}</h3><p>${esc(o.body)}</p>
<ul class="cr-opts" aria-label="${esc(COPY.optionLabel)}">${o.options.map((t, i) => `<li><strong>${esc(COPY.optionLabel)} ${String.fromCharCode(65 + i)}.</strong> ${esc(t)}</li>`).join("")}</ul>
${"key" in o && o.key ? `<p class="cr-cur">${esc(COPY.q5Current)} ${esc(overrideBefore(o.key))}</p>\n<p class="cr-none">${esc(COPY.openNoChange)}</p>` : `<p class="cr-none cr-done">${esc(COPY.answered)}</p>`}</article>`,
    )
    .join("\n");
  return `<!doctype html>
<html lang="vi">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(COPY.title)}</title>
<link rel="stylesheet" href="${base}/copy-review-demo.css">
</head>
<body class="cr">
<div class="cr-strip">${esc(COPY.strip)} <a href="${base}/">${esc(COPY.back)}</a></div>
<div class="cr-strip cr-strip-p2">${esc(COPY.p2.strip)} <a href="#p2">${esc(COPY.p2.jump)}</a></div>
<main class="cr-main" id="main">
<h1>${esc(COPY.title)}</h1>
<p>${esc(COPY.intro)}</p>
<p class="cr-sum">${esc(COPY.summary(total, rows))}</p>
<p class="cr-legend">${esc(COPY.legend)} <del>${esc(COPY.legendRemoved)}</del> <ins>${esc(COPY.legendAdded)}</ins></p>
<nav aria-label="${esc(COPY.jump)}"><ul class="cr-jump">${jump}<li><a href="#open">${esc(COPY.openJump)}</a></li><li><a href="#p2">${esc(COPY.p2.jump)}</a></li></ul></nav>
${sections}
<section class="cr-slice cr-openbox" id="open" aria-labelledby="open-h"><h2 id="open-h">${esc(COPY.openTitle)}</h2><p>${esc(COPY.openIntro)}</p>
${open}</section>
${round2Html()}
<p class="cr-foot">${esc(COPY.foot)} ${esc(COPY.p2.foot2)}</p>
</main>
</body>
</html>
`;
}

export function copyReviewDemoPages(base: string): Record<string, string> {
  return { [`${COPY_REVIEW_DEMO_DIR}/index.html`]: copyReviewPage(base) };
}

export function writeCopyReviewDemo(outDir: string, base: string) {
  for (const [rel, html] of Object.entries(copyReviewDemoPages(base))) {
    const file = path.join(outDir, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, html);
  }
  cpSync(path.join(import.meta.dirname, "demo/copy-review.css"), path.join(outDir, "copy-review-demo.css"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const out = path.resolve(arg("out") ?? "copy-review-demo-preview");
  writeCopyReviewDemo(out, (arg("base") ?? "").replace(/\/+$/, ""));
  console.log(`Wrote ${COPY_REVIEW_DEMO_DIR}/index.html to ${out}`);
}
