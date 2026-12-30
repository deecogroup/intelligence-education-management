// Design pages for #138 (AI lesson summary on the teacher's phone lesson report, ADR 0031): the states of the
// button "Viết tóm tắt" next to the teacher note. Design only: the real teacher screen is not changed until the
// owner approves. Text from messages/vi.json, so the words cannot drift; fake lesson and names, no form, no script.
// Look at every page at 375 px and 1280 px.
//
//   node scripts/design/demo-lesson-summary.mts --out=<dir> [--base=/repo-name]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const LESSON_SUMMARY_DEMO_DIR = "design/138";

const messages = JSON.parse(
  readFileSync(
    path.join(import.meta.dirname, "../../messages/vi.json"),
    "utf8",
  ),
);
const lr = messages.lessonReport as Record<string, string>;
const s = messages.lessonReport.summary as Record<string, string>;
const e = messages.errors.lesson_summary as Record<string, string>;

const esc = (x: string) =>
  x
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const LESSON = lr.lesson
  .replace("{number}", "5")
  .replace("{title}", "Đồ ăn và thức uống (Mẫu)");
const TOPIC = "Từ vựng đồ ăn, thức uống và câu hỏi “Bạn thích ăn gì?”";
const TEACHER_NOTE =
  "Cả lớp học tốt phần từ vựng đồ ăn, thức uống. Luyện hỏi đáp theo cặp, nhóm làm việc tích cực. Bài về nhà: ôn từ vựng trang 24.";
const DRAFT =
  "Hôm nay cả lớp học từ vựng về đồ ăn và thức uống, rồi luyện hỏi đáp theo cặp với câu “Bạn thích ăn gì?”. Cả lớp làm việc nhóm tích cực và đọc to rõ ràng. Về nhà, các em ôn lại từ vựng trang 24.";
const DRAFT_NAMES =
  "Hôm nay cả lớp học từ vựng về đồ ăn và thức uống. Học viên luyện hỏi đáp theo cặp và đọc to rõ ràng. Về nhà, các em ôn lại từ vựng trang 24.";

const sparkle = `<svg class="ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" fill="currentColor"/></svg>`;
const writeBtn = (opts: { busy?: boolean; disabled?: boolean } = {}) =>
  `<button type="button" class="btn write"${opts.busy ? ' aria-busy="true"' : ""}${opts.busy || opts.disabled ? " disabled" : ""}>${opts.busy ? '<span class="spin" aria-hidden="true"></span>' : sparkle}${esc(opts.busy ? s.writing : s.write)}</button>`;
const noteField = (value: string, extra = "") =>
  `<div class="field"><div class="row"><label for="note">${esc(lr.teacherNote)}</label>${extra}</div><textarea id="note" rows="4">${esc(value)}</textarea><p class="muted small">${esc(lr.teacherNoteHint)}</p></div>`;
const draftBox = (text: string, notice = "") =>
  `<section class="draft" aria-label="${esc(s.draftLabel)}"><h2>${esc(s.draftLabel)}</h2><p class="muted small">${esc(s.hint)}</p>${notice ? `<p class="note warn" role="status">${esc(notice)}</p>` : ""}<textarea rows="8" aria-label="${esc(s.draftLabel)}">${esc(text)}</textarea><div class="actions"><button type="button" class="btn primary">${esc(s.accept)}</button><button type="button" class="btn">${esc(s.discard)}</button></div></section>`;

const report = (
  inner: string,
) => `<header class="bar"><span class="back" aria-hidden="true">‹</span><div><h1>${esc(lr.title)}</h1><p class="muted small">${esc(LESSON)}</p></div></header>
<div class="field"><label for="topic">${esc(lr.topic)}</label><input id="topic" value="${esc(TOPIC)}"></div>
${inner}
<button type="button" class="btn primary save">${esc(lr.save)}</button>`;

export const PAGES: {
  id: string;
  label: string;
  note: string;
  body: string;
}[] = [
  {
    id: "button",
    label: "1. Nút “Viết tóm tắt”",
    note: "Nút nằm cạnh ô nhận xét, ô đã có nhận xét của giáo viên (chữ mẫu). Chưa viết gì, chưa lưu gì.",
    body: report(noteField(TEACHER_NOTE, writeBtn())),
  },
  {
    id: "writing",
    label: "2. Đang viết",
    note: "Nút tạm khóa để không bấm hai lần. Giáo viên vẫn gõ nhận xét và lưu báo cáo được.",
    body: report(
      noteField(TEACHER_NOTE, writeBtn({ busy: true })) +
        `<p class="muted small" role="status">${esc(s.writing)}</p>`,
    ),
  },
  {
    id: "draft",
    label: "3. Bản gợi ý",
    note: "“Dùng bản này” thay toàn bộ nhận xét giáo viên đã nhập ở ô phía trên bằng bản gợi ý (nhận xét cũ không còn); chưa lưu cho đến khi giáo viên bấm “Lưu báo cáo”. “Bỏ bản này” xóa bản gợi ý. Giáo viên sửa được ngay trong khung.",
    body: report(noteField(TEACHER_NOTE, writeBtn()) + draftBox(DRAFT)),
  },
  {
    id: "names-removed",
    label: "4. Đã thay tên học viên",
    note: "Thông báo hiện cùng bản gợi ý khi tên học viên bị thay bằng “học viên”. “Dùng bản này” thay toàn bộ nhận xét ở ô phía trên.",
    body: report(
      noteField(TEACHER_NOTE, writeBtn()) + draftBox(DRAFT_NAMES, s.namesRemoved),
    ),
  },
  {
    id: "error",
    label: "5. Không viết được",
    note: "Lỗi nằm ngay dưới nút; báo cáo vẫn lưu được.",
    body: report(
      noteField(TEACHER_NOTE, writeBtn()) +
        `<p class="note err" role="alert">${esc(e.unavailable)}</p>`,
    ),
  },
  {
    id: "topic-required",
    label: "6. Chưa nhập chủ đề",
    note: "Chủ đề để trống thì chưa viết tóm tắt.",
    body: report(
      noteField(TEACHER_NOTE, writeBtn()) +
        `<p class="note err" role="alert">${esc(s.topicRequired)}</p>`,
    ).replace(`value="${esc(TOPIC)}"`, 'value=""'),
  },
  {
    id: "off",
    label: "7. Trung tâm tắt tính năng",
    note:
      "Không có nút, màn hình như hiện nay. (Nếu vẫn gọi được, lỗi hiện: “" +
      e.off +
      "”.)",
    body: report(noteField(TEACHER_NOTE)),
  },
];

const CSS = `body{margin:0;font-family:system-ui,sans-serif;background:#475569;color:#0f172a}
nav{background:#fef3c7;padding:.5rem 1rem;font-size:.875rem}nav a{display:inline-block;margin:.25rem .75rem .25rem 0;min-height:1.5rem}
.what{margin:.5rem 0 0}
main{box-sizing:border-box;width:calc(100% - 2rem);max-width:26rem;margin:1.5rem auto;background:#f8fafc;border-radius:.5rem;padding:1rem;display:flex;flex-direction:column;gap:1rem}
h1{font-size:1.125rem;margin:0}h2{font-size:1rem;margin:0}p{margin:0}.muted{color:#475569}.small{font-size:.8125rem}
.bar{display:flex;gap:.75rem;align-items:center}.back{font-size:1.75rem;line-height:1;color:#475569}
.field{display:flex;flex-direction:column;gap:.375rem}.row{display:flex;flex-wrap:wrap;gap:.5rem;align-items:center;justify-content:space-between}
label{font-size:.875rem;font-weight:600}
input,textarea{box-sizing:border-box;width:100%;padding:.625rem .75rem;border:1px solid #94a3b8;border-radius:.375rem;font:inherit;font-size:1rem;background:#fff}input{min-height:2.75rem}
.btn{min-height:2.75rem;padding:0 1rem;border:1px solid #94a3b8;border-radius:.375rem;background:#fff;font:inherit;font-size:.9375rem;display:inline-flex;align-items:center;justify-content:center;gap:.5rem;color:#0f172a}
.btn.primary{background:#1d4ed8;border-color:#1d4ed8;color:#fff}.btn.write{color:#1d4ed8;border-color:#1d4ed8}.btn:disabled{opacity:.6}
.btn.save{width:100%;min-height:3rem}.ico{width:1.125rem;height:1.125rem}
.spin{width:1rem;height:1rem;border:2px solid #93c5fd;border-top-color:#1d4ed8;border-radius:50%;animation:s 1s linear infinite}@keyframes s{to{transform:rotate(360deg)}}
.draft{display:flex;flex-direction:column;gap:.625rem;background:#eff6ff;border:1px solid #93c5fd;border-radius:.5rem;padding:.75rem}
.actions{display:flex;flex-wrap:wrap;gap:.5rem}.actions .btn{flex:1 1 9rem}
.note{border:1px solid;border-radius:.375rem;padding:.5rem .75rem;font-size:.875rem}.warn{border-color:#d97706;background:#fffbeb}.err{border-color:#dc2626;background:#fef2f2;color:#7f1d1d}`;

/** Pages as { relative file path: html }. `base` is the demo's base path ("" or "/repo"). */
export function lessonSummaryDemoPages(base: string): Record<string, string> {
  const root = `${base}/${LESSON_SUMMARY_DEMO_DIR}`;
  const out: Record<string, string> = {};
  for (const p of PAGES) {
    const menu = PAGES.map((x) =>
      x.id === p.id
        ? `<strong>${esc(x.label)}</strong> `
        : `<a href="${root}/${x.id}">${esc(x.label)}</a>`,
    ).join("");
    out[`${LESSON_SUMMARY_DEMO_DIR}/${p.id}.html`] = `<!doctype html>
<html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>${esc(lr.title)} – ${esc(s.write)}</title><link rel="stylesheet" href="${base}/lesson-summary-demo.css"></head>
<body><nav>Tóm tắt buổi học bằng máy (#138), báo cáo buổi học trên điện thoại giáo viên. Bản thiết kế, dữ liệu mẫu, không lưu.<br>${menu}<a href="${base}/">Về trang chọn vai trò</a><p class="what">${esc(p.note)}</p></nav>
<main>${p.body}</main></body></html>
`;
  }
  return out;
}

export function writeLessonSummaryDemo(outDir: string, base: string) {
  for (const [rel, html] of Object.entries(lessonSummaryDemoPages(base))) {
    const file = path.join(outDir, rel);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, html);
  }
  writeFileSync(path.join(outDir, "lesson-summary-demo.css"), CSS);
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const arg = (n: string) =>
    process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const out = path.resolve(arg("out") ?? "lesson-summary-demo-preview");
  writeLessonSummaryDemo(out, (arg("base") ?? "").replace(/\/+$/, ""));
  console.log(
    `Wrote ${PAGES.length} pages to ${out}/${LESSON_SUMMARY_DEMO_DIR}/`,
  );
}
