import { afterEach, describe, expect, it, vi } from "vitest";
import { createFakeLessonSummaryAi, fakeSummary } from "./fake";
import { removeNames } from "./names";
import { createLessonSummaryAi } from "./provider";
import {
  LESSON_SUMMARY_MAX_LENGTH,
  LESSON_SUMMARY_TIMEOUT_MS,
  type LessonSummaryInput,
  type LessonSummaryProvider,
} from "./types";
import { writeLessonSummary } from "./write";

// Names and numbers below are made up.
const input = (over: Partial<LessonSummaryInput> = {}): LessonSummaryInput => ({
  topic: "Present simple",
  vocabulary: "cat, dog",
  grammar: "He plays",
  skills: null,
  coverage: "full",
  note: "Cả lớp làm bài tốt.",
  ...over,
});
const provider = (summarize: LessonSummaryProvider["summarize"]): LessonSummaryProvider => ({ name: "fake", summarize });

afterEach(() => vi.useRealTimers());

describe("createLessonSummaryAi", () => {
  it("gives the fake outside production and nothing in production or unconfigured", () => {
    expect(createLessonSummaryAi({ AI_PROVIDER: "fake", DEPLOY_ENV: "staging" })?.name).toBe("fake");
    expect(createLessonSummaryAi({ AI_PROVIDER: "fake", DEPLOY_ENV: "development" })?.name).toBe("fake");
    expect(createLessonSummaryAi({ AI_PROVIDER: null, DEPLOY_ENV: "production" })).toBeNull();
    expect(createLessonSummaryAi({ AI_PROVIDER: "fake", DEPLOY_ENV: "production" })).toBeNull();
    expect(createLessonSummaryAi({ AI_PROVIDER: null, DEPLOY_ENV: "staging" })).toBeNull();
  });
});

describe("the fake's sentences", () => {
  it("builds fixed sentences from the input", () => {
    const text = fakeSummary(input());
    expect(text).toContain("Present simple");
    expect(text).toContain("Từ vựng: cat, dog");
    expect(text).toContain("Ngữ pháp: He plays");
    expect(text).not.toContain("Kỹ năng");
    expect(text).toContain("Lớp đã học hết nội dung của bài này.");
    expect(text).toContain("Giáo viên nhắn thêm: Cả lớp làm bài tốt.");
  });

  it("says what is left for a partial lesson", () => {
    expect(fakeSummary(input({ coverage: "partial" }))).toContain("phần còn lại sẽ được học ở buổi sau");
  });

  it("never passes 1000 characters, whatever the input", async () => {
    const long = "từ ".repeat(1000);
    const text = fakeSummary(input({ topic: long.slice(0, 200), vocabulary: long, grammar: long, skills: long, note: long }));
    expect(text.length).toBeLessThanOrEqual(LESSON_SUMMARY_MAX_LENGTH);
    const out = await writeLessonSummary(createFakeLessonSummaryAi(), input({ vocabulary: long, grammar: long, skills: long, note: long }));
    expect(out.ok).toBe(true);
  });
});

describe("removeNames", () => {
  const names = ["Trần Thị Mai", "Lê Văn An", "Nguyễn Khánh Linh Chi", "Cô Ngọc Lan"];
  const run = (text: string, list: readonly string[] = names) => removeNames(text, list);

  it("takes out a full name in any case, with or without accents", () => {
    expect(run("Hôm nay Trần Thị Mai làm tốt")).toEqual({ text: "Hôm nay học viên làm tốt", removed: true });
    expect(run("hôm nay TRẦN THỊ MAI làm tốt").text).toBe("hôm nay học viên làm tốt");
    expect(run("hom nay tran thi mai lam tot").text).toBe("hom nay học viên lam tot");
    expect(run("Lê  Văn   An đến sớm").text).toBe("học viên đến sớm");
  });

  it("takes out the last two words of a longer name, and the full one first", () => {
    expect(run("Linh Chi đọc to").text).toBe("học viên đọc to");
    expect(run("Nguyễn Khánh Linh Chi đọc to").text).toBe("học viên đọc to");
  });

  it("takes out a given name with a capital letter, as a whole word", () => {
    expect(run("Mai nhớ làm bài").text).toBe("học viên nhớ làm bài");
    expect(run("Chi làm tốt, còn An thì đến muộn").text).toBe("học viên làm tốt, còn học viên thì đến muộn");
  });

  it("takes out a given name in any case after bé, bạn, em or cháu", () => {
    expect(run("bé mai làm tốt").text).toBe("học viên làm tốt");
    expect(run("Bạn AN đến sớm").text).toBe("học viên đến sớm");
    expect(run("khen em chi nhé").text).toBe("khen học viên nhé");
    expect(run("cháu Mai").text).toBe("học viên");
  });

  it("keeps the words it must keep", () => {
    for (const keep of [
      "các em mai nhớ làm bài",
      "Các em mai nhớ làm bài",
      "những em mai nhớ làm bài",
      "hẹn ngày mai",
      "bài học về an toàn",
      "Một chiếc bánh",
      "Anna và Maia",
      "Present simple",
    ]) {
      expect(run(keep), keep).toEqual({ text: keep, removed: false });
    }
  });

  it("is documented to remove too much: a student called An turns An apple into học viên apple", () => {
    expect(run("An apple").text).toBe("học viên apple");
  });

  it("does not take a one-word name out in lower case", () => {
    expect(run("an toàn", ["An"])).toEqual({ text: "an toàn", removed: false });
  });

  it("ignores a suffix on a stored name: brackets, or a separator and what follows", () => {
    for (const stored of ["Trần Thị Mai (Mẫu)", "Trần Thị Mai - 3A", "Trần Thị Mai, lớp 3A", "Trần Thị Mai / 3A", "Trần Thị Mai 3", "Trần Thị Mai 3A", "Trần Thị Mai-3A", "Trần Thị Mai -3A", "3A - Trần Thị Mai"]) {
      const r = run("Hôm nay Trần Thị Mai và Thị Mai làm tốt, Mai nhớ", [stored]);
      expect(r.text, stored).toBe("Hôm nay học viên và học viên làm tốt, học viên nhớ");
    }
    expect(run("Mẫu làm tốt", ["Trần Thị Mai (Mẫu)"]).removed).toBe(false);
    expect(run("Trần Thị Mai (Mẫu)", ["Trần Thị Mai (Mẫu)"]).text).toBe("học viên (Mẫu)");
  });

  it("treats a bracketed name as a name of its own", () => {
    const stored = ["Nguyễn Văn Minh (Tommy)"];
    expect(run("Tommy đọc to", stored).text).toBe("học viên đọc to");
    expect(run("Nguyễn Văn Minh đọc to", stored).text).toBe("học viên đọc to");
    expect(run("bé Minh đọc to", stored).text).toBe("học viên đọc to");
    expect(run("Anna (Mẫu)", ["Anna (Mẫu)"]).text).toBe("học viên (Mẫu)");
  });

  it("takes out a one-letter given name after bé, bạn, em or cháu, but not on its own", () => {
    const stored = ["Lê Thị Ý"];
    expect(run("bé Ý làm tốt", stored).text).toBe("học viên làm tốt");
    expect(run("khen em ý nhé", stored).text).toBe("khen học viên nhé");
    expect(run("Cháu Y đến sớm", stored).text).toBe("học viên đến sớm");
    expect(run("Bạn Ý", ["Ý"]).text).toBe("học viên");
    expect(run("các em ý kiến", stored).removed).toBe(false);
    expect(run("Ý kiến hay, ý tưởng hay", stored)).toEqual({ text: "Ý kiến hay, ý tưởng hay", removed: false });
    // Known over-removal (ADR 0031 §3): "em ý kiến" reads as "em Ý" followed by a word.
    expect(run("em ý kiến", stored).text).toBe("học viên kiến");
  });

  it("takes out the teacher's display name and given name", () => {
    expect(run("Cô Ngọc Lan dặn").text).toBe("học viên dặn");
    expect(run("Lan dặn").text).toBe("học viên dặn");
  });

  it.each([
    "Trần Thị Mai lớp 3A",
    "Trần Thị Mai Lớp: 3A",
    "Tran Thi Mai lop 3A",
    "Trần Thị Mai lớp Mầm",
    "Trần Thị Mai class 3A",
    "Lớp 3A - Trần Thị Mai",
    "Lớp 3A Trần Thị Mai",
    "Lớp 3A: Trần Thị Mai",
    "Lớp: 3A - Trần Thị Mai",
    "Lớp Mầm - Trần Thị Mai",
    "Lớp Tiếng Anh 1 - Trần Thị Mai",
    "Trần Thị Mai-A3",
    "Trần Thị Mai -A3",
    "Trần Thị Mai – KET3",
    "3A-Trần Thị Mai",
    "A3-Trần Thị Mai",
    "A3 - Trần Thị Mai",
    "Lớp 3A-Trần Thị Mai",
    "KET 3A - Trần Thị Mai",
    "Lớp 3 A - Trần Thị Mai",
    "Trần Thị Mai lớp 3A (Mẫu)",
    "LỚP 3A - TRẦN THỊ MAI",
    "Trần Thị Mai-lớp 3A",
    "Trần Thị Mai -lớp 3A",
    "Trần Thị Mai- lớp 3A",
    "Trần Thị Mai-Lớp Mầm",
    "Trần Thị Mai- 3A",
  ])("takes the name out of the stored form %s, and leaves 'Lớp học Tiếng Anh' alone", (stored) => {
    const text = "Hôm nay Trần Thị Mai và Thị Mai làm tốt, Mai nhớ. Lớp học Tiếng Anh";
    expect(removeNames(text, [stored]).text).toBe("Hôm nay học viên và học viên làm tốt, học viên nhớ. Lớp học Tiếng Anh");
  });

  it("treats the accented 'Lợp' as a given name, not a class word, in 'Nguyễn Văn Lợp 3A'", () => {
    expect(removeNames("Lợp nhớ", ["Nguyễn Văn Lợp 3A"]).text).toBe("học viên nhớ");
  });

  it("removes an unaccented name that ends in 'Lop' when no code follows", () => {
    expect(removeNames("Lop nho", ["Nguyen Van Lop"]).text).toBe("học viên nho");
  });

  it("keeps a hyphenated given name as one name", () => {
    expect(removeNames("Anne-Marie nhớ", ["Anne-Marie"]).text).toBe("học viên nhớ");
  });

  it("takes both names out of 'Lớp 3A Trần Thị Mai - Lan'", () => {
    expect(removeNames("Mai nhớ, Lan nhớ", ["Lớp 3A Trần Thị Mai - Lan"]).text).toBe("học viên nhớ, học viên nhớ");
  });

  it("removes nothing for a stored name that is only a class", () => {
    expect(removeNames("Lớp nhớ", ["Lớp 3A"]).removed).toBe(false);
    expect(removeNames("Lớp nhớ", ["Lớp"]).text).toBe("học viên nhớ");
  });

  it("copes with no names and with blank names", () => {
    expect(run("Mai nhớ", [])).toEqual({ text: "Mai nhớ", removed: false });
    expect(run("Mai nhớ", ["", "  "])).toEqual({ text: "Mai nhớ", removed: false });
  });

  it("does not take special characters of a name as a pattern", () => {
    expect(run("axb hello", ["a.b c+"]).removed).toBe(false);
    expect(run("hello a.b c+", ["a.b c+"]).text).toBe("hello học viên");
  });
});

describe("writeLessonSummary", () => {
  it("answers the fake's text", async () => {
    const out = await writeLessonSummary(createFakeLessonSummaryAi(), input());
    expect(out).toMatchObject({ ok: true });
    expect(out.ok && out.summary).toContain("Present simple");
  });

  it("filters the answer again: no phone number, address or email gets through", async () => {
    const out = await writeLessonSummary(
      provider(async () => ({ summary: "Gọi 0912 345 678 hoặc vào https://example.test/x hay mail a.b@example.test nhé" })),
      input(),
    );
    expect(out).toEqual({ ok: true, summary: "Gọi hoặc vào hay mail nhé" });
  });

  it.each([
    ["not an object", "text"],
    ["a different key", { text: "x" }],
    ["an extra key", { summary: "x", extra: 1 }],
    ["an empty summary", { summary: "" }],
    ["a blank summary", { summary: "   " }],
    ["only a number", { summary: "0912 345 678" }],
    ["a number", { summary: 5 }],
    ["more than 1000 characters", { summary: "a".repeat(LESSON_SUMMARY_MAX_LENGTH + 1) }],
    ["null", null],
  ])("gives ai_error for %s", async (_name, raw) => {
    expect(await writeLessonSummary(provider(async () => raw), input())).toEqual({ ok: false, error: "ai_error" });
  });

  it("takes exactly 1000 characters, never cuts", async () => {
    const out = await writeLessonSummary(provider(async () => ({ summary: "a".repeat(LESSON_SUMMARY_MAX_LENGTH) })), input());
    expect(out).toEqual({ ok: true, summary: "a".repeat(LESSON_SUMMARY_MAX_LENGTH) });
  });

  it("turns a throwing provider into ai_error without keeping its message", async () => {
    const out = await writeLessonSummary(provider((i) => Promise.reject(new Error(i.topic))), input());
    expect(out).toEqual({ ok: false, error: "ai_error" });
    expect(JSON.stringify(out)).not.toContain("Present");
  });

  it.each([
    ["ignores the signal", () => new Promise<unknown>(() => {})],
    ["rejects when aborted", (_i: unknown, signal: AbortSignal) => new Promise<unknown>((_r, reject) => signal.addEventListener("abort", () => reject(new Error("aborted"))))],
  ])("gives up after 9 seconds and aborts a provider that %s", async (_name, summarize) => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    let done: unknown;
    void writeLessonSummary(provider((i, s) => ((signal = s), summarize(i, s))), input()).then((r) => (done = r));
    await vi.advanceTimersByTimeAsync(LESSON_SUMMARY_TIMEOUT_MS - 1);
    expect(done).toBeUndefined();
    expect(signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toEqual({ ok: false, error: "ai_timeout" });
    expect(signal?.aborted).toBe(true);
    expect(LESSON_SUMMARY_TIMEOUT_MS).toBe(9_000);
  });

  it("stops at once when the caller gives up, and makes no call when it already has", async () => {
    const caller = new AbortController();
    let signal: AbortSignal | undefined;
    let done: unknown;
    void writeLessonSummary(provider((_i, s) => ((signal = s), new Promise(() => {}))), input(), caller.signal).then((r) => (done = r));
    await Promise.resolve();
    caller.abort();
    await vi.waitFor(() => expect(done).toBeDefined());
    expect(signal?.aborted).toBe(true);
    const summarize = vi.fn(async () => ({ summary: "x" }));
    expect(await writeLessonSummary(provider(summarize), input(), caller.signal)).toMatchObject({ ok: false });
    expect(summarize).not.toHaveBeenCalled();
  });
});
