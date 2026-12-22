// Parsing and formatting for the shared DateInput and TimeInput (issue #206). The value contract
// stays ISO `yyyy-MM-dd` and 24-hour `HH:mm`; the screen shows `dd/MM/yyyy` and `HH:mm`
// whatever the browser or OS locale is.

/** True only for a complete ISO day `yyyy-MM-dd` (the contract value of DateInput); partial typed text is false. */
export function isIsoDate(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

/** True only for a complete 24-hour `HH:mm` (the contract value of TimeInput); partial typed text such as `18:` is false. */
export function isHhMm(value: string): boolean {
  return /^\d{2}:\d{2}$/.test(value);
}

/**
 * What one keystroke becomes: the masked text to show and the value to emit (contract format when the
 * text is complete and valid, "" when empty, the raw text otherwise).
 */
export function interpretTyping(
  raw: string,
  previousText: string,
  cfg: { mask: (raw: string, deleting: boolean) => string; parse: (text: string) => string | null },
): { text: string; value: string } {
  const text = cfg.mask(raw, raw.length < previousText.length);
  const t = text.trim();
  const p = t === "" ? "" : cfg.parse(t);
  return { text, value: p ?? t };
}

/** Parse typed `dd/MM/yyyy` (also `d/M/yyyy`, `-`, `.` as separators or 8 digits) into ISO, or null when it is not a real date. */
export function parseDisplayDate(text: string): string | null {
  const s = text.trim();
  let m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s);
  if (!m && /^\d{8}$/.test(s)) m = [s, s.slice(0, 2), s.slice(2, 4), s.slice(4)] as unknown as RegExpExecArray;
  if (!m) return null;
  const day = Number(m[1]);
  const month = Number(m[2]);
  const year = Number(m[3]);
  if (year < 1000 || month < 1 || month > 12 || day < 1) return null;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  if (day > last) return null;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** ISO `yyyy-MM-dd` to `dd/MM/yyyy`. Anything that is not ISO is returned unchanged (so invalid typed text survives a round trip). */
export function formatDisplayDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso;
}

/** Parse typed `HH:mm` (also `H:mm`, `HHmm`, `Hmm`) into `HH:mm`, or null. */
export function parseDisplayTime(text: string): string | null {
  const s = text.trim();
  const m = /^(\d{1,2}):(\d{2})$/.exec(s) ?? /^(\d{1,2})(\d{2})$/.exec(s);
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return `${String(h).padStart(2, "0")}:${String(min).padStart(2, "0")}`;
}

/** A value from the server may carry seconds (`08:00:00`); the input works in `HH:mm`. */
export function normalizeTimeValue(value: string): string {
  const m = /^(\d{2}:\d{2}):\d{2}/.exec(value);
  return m ? m[1] : value;
}

/**
 * Helps typing on a numeric keypad (no `/` or `:` key): digits only get separators inserted.
 * `deleting` leaves the text alone so Backspace is never undone.
 */
export function maskDateTyping(raw: string, deleting: boolean): string {
  if (deleting) return raw;
  // A separator typed right after the automatic one ("17/" then "/") is the same separator, not a second one.
  raw = raw.replace(/([/.-])[/.-]+/g, "$1");
  // "dd/mm" followed by a digit: the second slash goes in.
  const mid = /^(\d{2})\/(\d{2})(\d{1,4})$/.exec(raw);
  if (mid) return `${mid[1]}/${mid[2]}/${mid[3]}`;
  if (!/^\d+$/.test(raw)) return raw;
  const d = raw.slice(0, 8);
  if (d.length < 2) return d;
  if (d.length === 2) return `${d}/`;
  if (d.length < 4) return `${d.slice(0, 2)}/${d.slice(2)}`;
  if (d.length === 4) return `${d.slice(0, 2)}/${d.slice(2)}/`;
  return `${d.slice(0, 2)}/${d.slice(2, 4)}/${d.slice(4)}`;
}

export function maskTimeTyping(raw: string, deleting: boolean): string {
  if (deleting || !/^\d+$/.test(raw)) return raw;
  if (raw.length === 2) return `${raw}:`;
  if (raw.length >= 4) return `${raw.slice(0, 2)}:${raw.slice(2, 4)}`;
  return raw;
}
