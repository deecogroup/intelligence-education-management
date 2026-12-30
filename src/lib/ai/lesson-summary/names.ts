// Takes the names of the session's students and of the teacher out of a text before it goes to an AI provider
// (ADR 0031 §3). A filter, not a guarantee: it misses nicknames, a given name in lower case, parents, children who are
// no longer on the roster and any description of a child; and it removes too much ("An apple" becomes "học viên apple"
// when a student is called An). Pure: no I/O, no "server-only".

export const NAME_PLACEHOLDER = "học viên";

/** Words that may stand before a child's given name ("bé Mai"). */
const ADDRESS = "bé|bạn|em|cháu";
/** "các em mai nhớ": a group, so `mai` is the word for tomorrow, not a child. Tested on the folded text. */
const GROUP_BEFORE = /(?<![\p{L}\p{N}])(?:cac|nhung)\s+$/u;

/** One letter without its accent or case; one UTF-16 unit in, one out, so positions in both texts agree. */
function foldChar(ch: string): string {
  if (ch.length !== 1) return ch;
  const base = ch.normalize("NFD")[0] ?? ch;
  const lower = base.toLowerCase();
  return lower === "đ" ? "d" : lower.length === 1 ? lower : ch;
}

/** `text` lower-cased and without accents, same length. */
function fold(text: string): string {
  let out = "";
  for (const ch of text) out += ch.length === 1 ? foldChar(ch) : ch;
  return out;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const BEFORE = String.raw`(?<![\p{L}\p{N}])`;
const AFTER = String.raw`(?![\p{L}\p{N}])`;

type Span = { start: number; end: number };

/** Words of a name, trimmed, in the text's NFC form. */
const wordsOf = (name: string) => name.normalize("NFC").split(/\s+/).filter(Boolean);

function replaceSpans(text: string, spans: Span[]): string {
  let out = text;
  for (const { start, end } of [...spans].sort((a, b) => b.start - a.start)) out = out.slice(0, start) + NAME_PLACEHOLDER + out.slice(end);
  return out;
}

/** Spans of `pattern` in the folded text that do not overlap a span already found. */
function find(folded: string, pattern: RegExp, keep: (m: RegExpExecArray) => Span | null): Span[] {
  const spans: Span[] = [];
  for (const m of folded.matchAll(pattern)) {
    const span = keep(m as RegExpExecArray);
    if (span) spans.push(span);
  }
  return spans;
}

/** The text with every name replaced by "học viên", and whether anything was. */
export function removeNames(text: string, names: readonly string[]): { text: string; removed: boolean } {
  const all = names.map(wordsOf).filter((w) => w.length > 0);
  // Full names and their last two words (any case, accents or none), longest first so a long name wins.
  const fulls = new Set<string>();
  for (const w of all) {
    if (w.length >= 2) fulls.add(fold(w.join(" ")));
    if (w.length >= 3) fulls.add(fold(w.slice(-2).join(" ")));
  }
  const givens = new Map<string, string>();
  for (const w of all) {
    const given = w[w.length - 1]!;
    if (given.length >= 2) givens.set(fold(given), given);
  }

  let current = text.normalize("NFC");
  let removed = false;
  const apply = (spans: Span[]) => {
    if (spans.length === 0) return;
    removed = true;
    current = replaceSpans(current, spans);
  };

  for (const full of [...fulls].sort((a, b) => b.length - a.length)) {
    const pattern = new RegExp(`${BEFORE}${full.split(" ").map(escape).join(String.raw`\s+`)}${AFTER}`, "gu");
    apply(find(fold(current), pattern, (m) => ({ start: m.index, end: m.index + m[0].length })));
  }

  for (const given of givens.keys()) {
    const word = escape(given);
    // After "bé", "bạn", "em" or "cháu", in any case, unless "các" or "những" comes before ("các em mai nhớ").
    const folded = fold(current);
    const addressed = new RegExp(`${BEFORE}(?:${fold(ADDRESS)})\\s+${word}${AFTER}`, "gu");
    apply(
      find(folded, addressed, (m) => (GROUP_BEFORE.test(folded.slice(0, m.index)) ? null : { start: m.index, end: m.index + m[0].length })),
    );
    // On its own, only with a capital letter ("Mai nhớ làm bài"; not "ngày mai").
    const alone = new RegExp(`${BEFORE}${word}${AFTER}`, "gu");
    const now = current;
    apply(
      find(fold(now), alone, (m) => {
        const first = now[m.index]!;
        return first !== first.toLowerCase() ? { start: m.index, end: m.index + m[0].length } : null;
      }),
    );
  }
  return { text: current, removed };
}
