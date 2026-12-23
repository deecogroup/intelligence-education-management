import type { ClassNoticePreview, SessionGuest } from "@/features/classes/session-guests-types";

/** The class form's preview answer, kept with the question it answers (#399). */
export type ClassFormAnswer<R> = {
  key: string;
  report: R | null;
  notice?: ClassNoticePreview | null;
  guests?: SessionGuest[];
  /** The server refused the question itself (field errors such as overlapping slots): shown on the fields, no retry. */
  refusal?: { code: string; fields?: Record<string, string> } | null;
  /** The slots the refusal's slot errors index into. */
  slots?: { weekday: number; startTime: string; endTime: string }[];
};

type PreviewResult<R extends ClassNoticePreview | object> =
  | { ok: true; data: R & { notice?: ClassNoticePreview | null; guests?: SessionGuest[] } }
  | { ok: false; error: { code: string; fields?: Record<string, string> } };

/**
 * Turns a preview result into an answer. A refusal that is not "internal" is the server's verdict on the
 * input (shown on its fields, fixed by editing); only a thrown or "internal" error is "no answer" (retry).
 */
export function answerFromPreview<R extends object>(key: string, slots: ClassFormAnswer<R>["slots"], result: PreviewResult<R> | null): ClassFormAnswer<R> {
  if (result?.ok) return { key, report: result.data, notice: result.data.notice ?? null, guests: result.data.guests ?? [] };
  if (result && result.error.code !== "internal") return { key, report: null, refusal: result.error, slots };
  return { key, report: null };
}

/** The preview gave no answer at all (thrown or internal): the retry box applies. */
export const previewNoAnswer = <R>(a: ClassFormAnswer<R> | null): boolean => !!a && a.report === null && !a.refusal;

/**
 * After a save refused for clashes: the new clash report replaces the old one, but the notice box and the
 * guests of the same question stay, so a second save (with an override reason) sends the box's real state.
 */
export function afterClashRefusal<R>(prev: ClassFormAnswer<R> | null, key: string, report: R): ClassFormAnswer<R> {
  const same = prev?.key === key;
  return { key, report, notice: same ? (prev.notice ?? null) : null, guests: same ? (prev.guests ?? []) : [] };
}

/**
 * True while the families box is not known for an edit that changes teacher, room, timetable or start
 * date (the preview is running or failed): Save waits, so "not shown" is never sent as "do not tell".
 */
export function noticeUnknown(c: { edit: boolean; changed: boolean; hasQuestion: boolean; checking: boolean; failed: boolean }): boolean {
  return c.edit && c.changed && c.hasQuestion && (c.checking || c.failed);
}
