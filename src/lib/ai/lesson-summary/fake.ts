// The fake AI (ADR 0031 §1): fixed Vietnamese sentences built from the input, no network. It stands in for a provider
// in development, tests and staging; passing tests say nothing about how good a real summary is.
import type { LessonSummaryInput, LessonSummaryProvider } from "./types";

/** Keeps the whole answer under the limit of 1000 characters, whatever the teacher typed. */
const clip = (text: string, max: number) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
};

export function fakeSummary(input: LessonSummaryInput): string {
  const lines = [`Hôm nay lớp đã học bài: ${clip(input.topic, 200)}.`];
  if (input.vocabulary) lines.push(`Từ vựng: ${clip(input.vocabulary, 150)}.`);
  if (input.grammar) lines.push(`Ngữ pháp: ${clip(input.grammar, 150)}.`);
  if (input.skills) lines.push(`Kỹ năng: ${clip(input.skills, 150)}.`);
  lines.push(
    input.coverage === "full"
      ? "Lớp đã học hết nội dung của bài này."
      : "Lớp chưa học hết bài này, phần còn lại sẽ được học ở buổi sau.",
  );
  if (input.note) lines.push(`Giáo viên nhắn thêm: ${clip(input.note, 200)}.`);
  return lines.join(" ").replace(/\.{2,}/g, ".").replace(/…\./g, "…");
}

export function createFakeLessonSummaryAi(): LessonSummaryProvider {
  return {
    name: "fake",
    async summarize(input) {
      return { summary: fakeSummary(input) };
    },
  };
}
