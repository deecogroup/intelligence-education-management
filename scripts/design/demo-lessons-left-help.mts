// Design-only pages for #653: the help text of the Center rules field "Ưu đãi gia hạn sớm cho khóa học theo buổi"
// (`promotions.early_renewal_sessions_left`, messages/vi.json key `early_renewal_sessions_left.help`).
//
// Why: the old text says "(và còn ít nhất 1 buổi)", which is wrong since early renewal also stays open through the whole day the last lesson
// is marked (0 lessons left that day); nothing applies the day after. DEMO ONLY: messages/vi.json and the real app are not touched.
// Reuses the #638 pages (demo-lessons-left.mts) with only the help text changed; written under /design/653/ by build-demo.mts.
//
//   tsx scripts/design/demo-lessons-left-help.mts --out=<dir> [--base=/repo-name]
import path from "node:path";
import { pathToFileURL } from "node:url";
import { COPY, LESSONS_LEFT_DEMO_DIR, page, writeLessonsLeftDemo, type Ctx, type PageDef } from "./demo-lessons-left.mts";

export const LESSONS_LEFT_HELP_DIR = "design/653";

/** Proposed help text (the owner's rules: 1 to N lessons left, plus the whole day of the last marked lesson, nothing the day after). */
export const HELP_NEW =
  "Ví dụ 3: học viên còn 3 buổi hoặc ít hơn được ưu đãi gia hạn sớm. Ưu đãi vẫn áp dụng suốt ngày buổi học cuối được điểm danh (lúc đó còn 0 buổi) và hết từ ngày hôm sau. Để trống thì khóa học theo buổi không có ưu đãi gia hạn sớm theo số buổi còn lại. Thay đổi chỉ ảnh hưởng đến giá tính sau đó.";
export const HELP_OLD = COPY.lessonsLeft.help;

const STRIP = "Bản thiết kế đề xuất (#653): chỉ đổi lời hướng dẫn của ô, chưa có trong ứng dụng. Dữ liệu mẫu, không lưu.";

export const PAGES_653: (PageDef & { help: string })[] = [
  { id: "before", label: "Trước: lời hướng dẫn hiện tại (chủ trung tâm)", help: HELP_OLD, v: { owner: true, field: true, value: "3" } },
  { id: "after", label: "Sau: lời hướng dẫn mới (chủ trung tâm)", help: HELP_NEW, v: { owner: true, field: true, value: "3" } },
  { id: "after-manager", label: "Sau: quản lý chi nhánh chỉ xem (điện thoại)", help: HELP_NEW, v: { owner: false, field: true, value: "3" } },
];

export function lessonsLeftHelpPages(base: string): Record<string, string> {
  const root = `${base}/${LESSONS_LEFT_HELP_DIR}`;
  const out: Record<string, string> = {};
  for (const p of PAGES_653) {
    const ctx: Ctx = { base, href: (id) => `${root}/${id}`, current: p.id, pages: PAGES_653, strip: STRIP, help: p.help };
    out[`${LESSONS_LEFT_HELP_DIR}/${p.id}.html`] = page(ctx, p.v);
  }
  return out;
}

/** Writes the #638 pages and the #653 pages (same stylesheets). */
export function writeLessonsLeftHelpDemo(outDir: string, base: string) {
  writeLessonsLeftDemo(outDir, base, lessonsLeftHelpPages(base));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const arg = (n: string) => process.argv.find((a) => a.startsWith(`--${n}=`))?.slice(n.length + 3);
  const out = path.resolve(arg("out") ?? "lessons-left-help-preview");
  writeLessonsLeftHelpDemo(out, (arg("base") ?? "").replace(/\/+$/, ""));
  console.log(`Wrote ${PAGES_653.length} pages to ${out}/${LESSONS_LEFT_HELP_DIR}/ (and the #638 pages under ${LESSONS_LEFT_DEMO_DIR}/)`);
}
