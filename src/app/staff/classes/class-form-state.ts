import type { ClassNoticePreview, SessionGuest } from "@/features/classes/session-guests-types";

/** The class form's preview answer, kept with the question it answers (#399). */
export type ClassFormAnswer<R> = { key: string; report: R | null; notice?: ClassNoticePreview | null; guests?: SessionGuest[] };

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
