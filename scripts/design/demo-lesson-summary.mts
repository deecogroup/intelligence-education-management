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
const draftBox = (text: string, notice = "", hint = NEW_HINT) =>
  `<section class="draft" aria-label="${esc(s.draftLabel)}"><h2>${esc(s.draftLabel)}</h2><p class="muted small">${esc(hint)}</p>${notice ? `<p class="note warn" role="status">${esc(notice)}</p>` : ""}<textarea rows="8" aria-label="${esc(s.draftLabel)}">${esc(text)}</textarea><div class="actions"><button type="button" class="btn primary">${esc(s.accept)}</button><button type="button" class="btn">${esc(s.discard)}</button></div></section>`;

const report = (
  inner: string,
) => `<header class="bar"><span class="back" aria-hidden="true">‹</span><div><h1>${esc(lr.title)}</h1><p class="muted small">${esc(LESSON)}</p></div></header>
<div class="field"><label for="topic">${esc(lr.topic)}</label><input id="topic" value="${esc(TOPIC)}"></div>
${inner}
<button type="button" class="btn primary save">${esc(lr.save)}</button>`;

// #699 follow-up: how a parent sees a note written with AI help, and the teacher phone fixes. Words of the label are
// demo copy (two options for the owner), kept here until the owner picks one; then they move to messages/vi.json.
const LABEL_A = "Tóm tắt có sự hỗ trợ của AI, giáo viên đã duyệt";
const LABEL_B = "Giáo viên đã đọc và duyệt bản tóm tắt này. Máy hỗ trợ soạn.";
// #704 PROPOSED wording (inline here; the real messages/vi.json is unchanged until the owner approves).
const CONFIRM_TITLE = "Thay bản tóm tắt hiện tại?";
const CONFIRM_BODY =
  "Bản tóm tắt bạn đã sửa sẽ mất khi viết bản mới. Bạn có thể giữ bản hiện tại.";
const OLD_CONFIRM_TITLE = s.replaceTitle;
const OLD_CONFIRM_BODY = s.replaceBody;
const NEW_HINT =
  "Bản này do AI viết từ nội dung bạn đã nhập. Vui lòng đọc và sửa trước khi dùng.";
const OLD_HINT = s.hint;
const NEW_OFF_SAVE =
  "Tính năng viết tóm tắt đang tắt nên chưa lưu được nhận xét này. Vui lòng xóa nhận xét ở ô trên, tự gõ lại rồi lưu.";
const OLD_OFF_SAVE = s.offOnSave;
const NEW_OFF_API = "Tính năng viết tóm tắt đang tắt. Vui lòng tự viết nhận xét.";
const OLD_OFF_API = e.off;
/** Before/after note shown on the pages that carry a #704 wording change. */
const ba = (rows: [string, string, string][]) =>
  `<section class="ba" aria-label="Đề xuất đổi chữ (#704)"><h2>Đề xuất đổi chữ (#704): chờ chủ trung tâm duyệt</h2>${rows
    .map(
      ([what, before, after]) =>
        `<div class="ba-row"><p class="small"><b>${esc(what)}</b></p><p class="small old"><span class="tag">Hiện tại</span> ${esc(before)}</p><p class="small new"><span class="tag">Đề xuất</span> ${esc(after)}</p></div>`,
    )
    .join("")}</section>`;
const BA_HINT: [string, string, string] = ["Gợi ý trên bản tóm tắt", OLD_HINT, NEW_HINT];
const BA_REPLACE: [string, string, string][] = [
  ["Tiêu đề hộp thoại thay bản", OLD_CONFIRM_TITLE, CONFIRM_TITLE],
  ["Nội dung hộp thoại thay bản", OLD_CONFIRM_BODY, CONFIRM_BODY],
];
const BA_OFF: [string, string, string][] = [
  ["Khi lưu mà tính năng đang tắt", OLD_OFF_SAVE, NEW_OFF_SAVE],
  ["Lỗi từ máy chủ (API)", OLD_OFF_API, NEW_OFF_API],
];
const CONFIRM_YES = "Thay bằng bản mới";
const CONFIRM_NO = "Giữ bản hiện tại";
const FAKE_CLASS = "Lớp Tiếng Anh Thiếu nhi A1 (Mẫu)";
const FAKE_CHILD = "Bé Nguyễn Văn Mẫu";
const pt = messages.portalLessons.detail as Record<string, string>;
const tp = messages.lessonReport.part as Record<string, string>;

const labelChip = (text: string) =>
  `<p class="ai-label"><svg class="ico sm" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z" fill="currentColor"/></svg><span>${esc(text)}</span></p>`;
const parentLesson = (label: string) => `<div class="portal">
<div class="child"><span class="muted small">${esc(messages.portalHome.summary.switcherLabel)}</span><span class="pill">${esc(FAKE_CHILD)} ▾</span></div>
<article class="stack">
<div class="stack tight"><span class="back-link muted small">← ${esc(pt.back)}</span>
<h1 class="big">${esc(TOPIC)}</h1>
<p class="muted small">${esc(LESSON)}</p>
<p class="small"><b>05/01/2027</b> · 18:00 · ${esc(FAKE_CLASS)}</p>
<p class="small"><span class="muted">${esc(pt.attendance)}:</span> <span class="badge ok">${esc(messages.attendance.status.present)}</span></p></div>
<section class="stack tight"><h2>${esc(pt.covered)}</h2><dl class="small"><dt class="muted">${esc(tp.vocabulary)}</dt><dd>đồ ăn, thức uống: bread, milk, rice, juice</dd><dt class="muted">${esc(tp.grammar)}</dt><dd>Câu hỏi “Bạn thích ăn gì?”</dd></dl></section>
<section class="stack tight"><h2>${esc(pt.teacherNote)}</h2><p class="small" data-testid="portal-lesson-note">${esc(DRAFT)}</p>${label}</section>
<section class="stack tight"><h2>${esc(pt.exercises)}</h2><div class="card small"><b>Ôn từ vựng trang 24</b><b>${esc(pt.due.replace("{date}", "08/01/2027"))}</b></div></section>
</article>
<div class="bottom" role="navigation" aria-label="Điều hướng"><span>Trang chủ</span><span>Lịch học</span><span class="on">Học tập</span><span>Tôi</span></div></div>`;

const teacherPhone = (inner: string, over = "") =>
  `<div class="phone"><div class="scrolled">${inner}</div>${over}<div class="savebar"><button type="button" class="btn primary save">${esc(lr.save)}</button></div></div>`;

export const PAGES: {
  id: string;
  label: string;
  note: string;
  body: string;
  /** Pages added for #699: `parent` pages have no teacher button; `wide` ones use the wider column. */
  kind?: "parent" | "teacher699";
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
    body: report(noteField(TEACHER_NOTE, writeBtn()) + draftBox(DRAFT)) + ba([BA_HINT]),
  },
  {
    id: "names-removed",
    label: "4. Đã thay tên học viên",
    note: "Thông báo hiện cùng bản gợi ý khi tên học viên bị thay bằng “học viên”. “Dùng bản này” thay toàn bộ nhận xét ở ô phía trên.",
    body: report(
      noteField(TEACHER_NOTE, writeBtn()) + draftBox(DRAFT_NAMES, s.namesRemoved),
    ) + ba([BA_HINT]),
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
    label: "7. Tính năng đang tắt",
    note:
      "Không có nút, màn hình như hiện nay. Nếu tính năng tắt đúng lúc lưu, hoặc API vẫn nhận lệnh, lỗi hiện như bên dưới. Đề xuất #704: chữ trung tính, không nói trung tâm là người tắt (tính năng tắt từ nền tảng).",
    body:
      report(
        noteField(TEACHER_NOTE) +
          `<p class="note err" role="alert">${esc(NEW_OFF_SAVE)}</p>`,
      ) + ba(BA_OFF),
  },
  {
    id: "parent-ai",
    kind: "parent",
    label: "8. Phụ huynh xem (có nhãn AI)",
    note: "Phụ huynh (và học viên) xem bài học như màn hình thật /portal/learning/…: nhãn nhỏ, màu nhạt, nằm ngay dưới nhận xét của giáo viên, không có nút bấm, không chiếm chỗ. Chữ nhãn: phương án A. Màn hình thật nay đã có nhãn này (#699), ở trang bài học và danh sách điểm danh của cổng phụ huynh.",
    body: parentLesson(labelChip(LABEL_A)),
  },
  {
    id: "parent-manual",
    kind: "parent",
    label: "9. Phụ huynh xem (nhận xét tự gõ)",
    note: "Giáo viên tự gõ nhận xét, không dùng “Viết tóm tắt”: không có nhãn, màn hình giống hiện nay.",
    body: parentLesson("").replace(esc(DRAFT), esc(TEACHER_NOTE)),
  },
  {
    id: "parent-wording",
    kind: "parent",
    label: "10. Hai cách ghi nhãn",
    note: "Phương án A dùng “AI” như đề nghị ban đầu, ngắn gọn. Phương án B dùng “máy” như chữ trên màn hình giáo viên (“Bản này do máy viết…”, đề xuất #704 đổi thành “AI”, trang 16), dễ hiểu với phụ huynh chưa quen từ “AI”, nhưng dài hơn. Chọn một.",
    body: `<div class="portal"><article class="stack"><h2>${esc(pt.teacherNote)}</h2>
<p class="muted small">Phương án A</p><section class="stack tight card"><p class="small">${esc(DRAFT)}</p>${labelChip(LABEL_A)}</section>
<p class="muted small">Phương án B</p><section class="stack tight card"><p class="small">${esc(DRAFT)}</p>${labelChip(LABEL_B)}</section></article></div>`,
  },
  {
    id: "scroll-draft",
    kind: "teacher699",
    label: "11. Điện thoại: bản nháp luôn thấy được",
    note: "Mục 1 của #699. Sau khi viết xong, trang tự cuộn để cả bản nháp hiện phía trên thanh “Lưu báo cáo” (thanh cố định ở đáy màn hình). Màn hình thật nay làm như vậy (#699). Nút “Dùng bản này” và “Bỏ bản này” nằm trên thanh, không bị che.",
    body: teacherPhone(
      noteField(TEACHER_NOTE) + draftBox(DRAFT),
    ),
  },
  {
    id: "scroll-error",
    kind: "teacher699",
    label: "12. Điện thoại: lỗi luôn thấy được",
    note: "Mục 1 của #699. Khi không viết được, trang cuộn để dòng lỗi hiện phía trên thanh “Lưu báo cáo”, người đọc thấy ngay mà không phải kéo. Màn hình thật nay làm như vậy (#699).",
    body: teacherPhone(
      noteField(TEACHER_NOTE, writeBtn()) +
        `<p class="note err" role="alert">${esc(e.unavailable)}</p>`,
    ),
  },
  {
    id: "focus-after",
    kind: "teacher699",
    label: "13. Sau “Dùng bản này” / “Bỏ bản này”",
    note: "Mục 2 của #699, mô tả trạng thái. Bản nháp đóng lại và con trỏ về ô nhận xét (viền nổi, người dùng bàn phím và đọc màn hình gõ tiếp được ngay). Màn hình thật nay làm như vậy (#699); trước đó con trỏ mất vì nút vừa bấm biến mất. Sau “Dùng bản này” ô chứa bản vừa nhận; sau “Bỏ bản này” ô giữ nhận xét cũ.",
    body: report(
      noteField(DRAFT, writeBtn()).replace("<textarea", '<textarea class="focus" autofocus'),
    ),
  },
  {
    id: "replace-confirm",
    kind: "teacher699",
    label: "14. Bấm “Viết tóm tắt” khi đang có bản tóm tắt",
    note: "Mục 3 của #699. Màn hình thật nay làm như vậy (#699), trước đó bản nháp (kể cả phần đã sửa) bị thay ngay, không hỏi: nếu giáo viên đã sửa bản tóm tắt thì hỏi “Thay bản tóm tắt hiện tại?” (chữ đề xuất #704, xem trang 16; màn hình thật còn chữ cũ “bản nháp”); nếu chưa sửa thì thay luôn, không hỏi. Chọn “Giữ bản hiện tại” thì không gọi máy viết; bản nháp cũ cũng được giữ nếu lần viết mới không thành công. Lưu báo cáo khi bản nháp còn mở thì hỏi: xem trang 15.",
    body:
      teacherPhone(noteField(TEACHER_NOTE, writeBtn()) + draftBox(DRAFT + " (đã sửa)"),
        `<div class="scrim"></div><div class="sheet" role="alertdialog" aria-modal="true" aria-labelledby="ct"><h2 id="ct">${esc(CONFIRM_TITLE)}</h2><p class="small">${esc(CONFIRM_BODY)}</p><div class="actions"><button type="button" class="btn primary">${esc(CONFIRM_YES)}</button><button type="button" class="btn">${esc(CONFIRM_NO)}</button></div></div>`) + ba([...BA_REPLACE, BA_HINT]),
  },
  {
    id: "save-confirm",
    kind: "teacher699",
    label: "15. Lưu báo cáo khi còn bản tóm tắt chưa dùng",
    note: "Mục 3 của #699. Giáo viên bấm “Lưu báo cáo” khi bản tóm tắt gợi ý vẫn mở (chưa bấm “Dùng bản này” hay “Bỏ bản này”): hỏi lại trước khi lưu, vì bản gợi ý sẽ không được lưu cùng báo cáo. “Quay lại xem bản tóm tắt” là nút chính, đưa về bản gợi ý; “Lưu không kèm bản tóm tắt” lưu báo cáo như đang có ở ô nhận xét. Màn hình thật nay làm như vậy (#699).",
    body: teacherPhone(
      noteField(TEACHER_NOTE) + draftBox(DRAFT),
      `<div class="scrim"></div><div class="sheet" role="alertdialog" aria-modal="true" aria-labelledby="ct"><h2 id="ct">${esc(s.saveTitle)}</h2><p class="small">${esc(s.saveBody)}</p><div class="actions"><button type="button" class="btn primary">${esc(s.saveBack)}</button><button type="button" class="btn">${esc(s.saveWithout)}</button></div></div>`,
    ),
  },
  {
    id: "wording-704",
    kind: "teacher699",
    label: "16. Đề xuất đổi chữ (#704)",
    note: "ĐỀ XUẤT, chờ chủ trung tâm duyệt; chữ trên màn hình thật (messages/vi.json) chưa đổi. Ba chỗ: (1) thông báo khi tính năng viết tóm tắt đang tắt, không nói trung tâm là người tắt; (2) hộp thoại thay bản, dùng “bản tóm tắt” thay “bản nháp” cho khớp ô “Bản tóm tắt gợi ý” và hộp thoại lưu; (3) gợi ý dùng “AI” đúng từ trong bảng thuật ngữ thay cho “máy”.",
    body: `<section class="stack tight"><h2>1. Tính năng đang tắt</h2>
<p class="small old"><span class="tag">Hiện tại, lúc lưu</span> ${esc(OLD_OFF_SAVE)}</p><p class="small new"><span class="tag">Đề xuất, lúc lưu</span> ${esc(NEW_OFF_SAVE)}</p>
<p class="small old"><span class="tag">Hiện tại, API</span> ${esc(OLD_OFF_API)}</p><p class="small new"><span class="tag">Đề xuất, API</span> ${esc(NEW_OFF_API)}</p></section>
<section class="stack tight"><h2>2. Hộp thoại thay bản</h2>
<div class="card small old"><span class="tag">Hiện tại</span><b>${esc(OLD_CONFIRM_TITLE)}</b>${esc(OLD_CONFIRM_BODY)}</div>
<div class="card small new"><span class="tag">Đề xuất</span><b>${esc(CONFIRM_TITLE)}</b>${esc(CONFIRM_BODY)}</div>
<p class="muted small">Nút giữ nguyên: “${esc(CONFIRM_YES)}” và “${esc(CONFIRM_NO)}”.</p></section>
<section class="stack tight"><h2>3. Gợi ý dưới “${esc(s.draftLabel)}”</h2>
<p class="small old"><span class="tag">Hiện tại</span> ${esc(OLD_HINT)}</p><p class="small new"><span class="tag">Đề xuất</span> ${esc(NEW_HINT)}</p></section>`,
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
.portal{display:flex;flex-direction:column;gap:1rem}.stack{display:flex;flex-direction:column;gap:1.25rem}.stack.tight{gap:.5rem}
.child{display:flex;flex-direction:column;gap:.25rem}.pill{align-self:flex-start;min-height:2.75rem;display:inline-flex;align-items:center;padding:0 .875rem;border:1px solid #94a3b8;border-radius:999px;background:#fff}
.big{font-size:1.25rem}dd{margin:0 0 .5rem}dl{margin:0}.card{border:1px solid #cbd5e1;border-radius:.5rem;background:#fff;padding:.75rem;display:flex;flex-direction:column;gap:.25rem}
.badge{display:inline-block;padding:.125rem .5rem;border-radius:999px;font-size:.8125rem}.badge.ok{background:#dcfce7;color:#14532d}
.ai-label{display:flex;gap:.375rem;align-items:flex-start;font-size:.8125rem;line-height:1.35;color:#475569}.ico.sm{width:.875rem;height:.875rem;flex:none;margin-top:.125rem;color:#6366f1}
.bottom{display:flex;justify-content:space-around;border-top:1px solid #cbd5e1;padding-top:.5rem;font-size:.8125rem;color:#475569}.bottom span{min-height:2.75rem;display:flex;align-items:center}.bottom .on{color:#1d4ed8;font-weight:600}
.phone{position:relative;height:38rem;overflow:hidden;border:1px solid #94a3b8;border-radius:.75rem;background:#f8fafc;display:flex;flex-direction:column}
.scrolled{flex:1;overflow:hidden;padding:1rem;display:flex;flex-direction:column;gap:1rem;justify-content:flex-end}
.savebar{border-top:1px solid #cbd5e1;background:#f8fafcf2;padding:.75rem 1rem}.scrim{position:absolute;inset:0;background:#0f172a73}
.sheet{position:absolute;left:0;right:0;bottom:0;background:#fff;border-radius:.75rem .75rem 0 0;padding:1rem;display:flex;flex-direction:column;gap:.75rem}
textarea.focus{outline:3px solid #1d4ed8;outline-offset:1px;border-color:#1d4ed8}
.ba{border:1px dashed #b45309;background:#fffbeb;border-radius:.5rem;padding:.75rem;display:flex;flex-direction:column;gap:.5rem}.ba-row{display:flex;flex-direction:column;gap:.25rem}
.tag{display:inline-block;margin-right:.375rem;padding:0 .375rem;border-radius:.25rem;font-size:.75rem;font-weight:600}.old .tag{background:#fee2e2;color:#7f1d1d}.new .tag{background:#dcfce7;color:#14532d}
.card.old,.card.new{gap:.375rem}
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
<body><nav>Tóm tắt buổi học bằng AI (#138, #699): màn hình giáo viên và phụ huynh. Bản thiết kế, dữ liệu mẫu, không lưu.<br>${menu}<a href="${base}/">Về trang chọn vai trò</a><p class="what">${esc(p.note)}</p></nav>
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
