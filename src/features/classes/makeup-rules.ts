// Make-up session options (issue #126): the wire type and the pure rules shared by the server
// (./makeup-places.ts) and the schedule dialog. No server code here, so client components may import it.

/** Most sessions the list returns. */
export const MAX_MAKEUP_SESSIONS = 100;

export type MakeupSessionOption = {
  classSessionId: string;
  classId: string;
  classCode: string;
  className: string;
  /** ISO UTC. */
  startsAt: string;
  endsAt: string;
  /** Local date (tenant zone). */
  day: string;
  roomName: string | null;
  /** The effective teacher (the substitute first). */
  teacherName: string | null;
  lessonNo: number | null;
  lessonTitle: string | null;
  /** The session's syllabus lesson is the missed session's. */
  sameLesson: boolean;
  /** Places that day (every tag) and the limit: the smaller of the class maximum and the room's capacity. */
  count: number;
  limit: number;
};

/** AC1 order: the same lesson first, then by start, class code and session id. */
export function sortMakeupOptions<T extends Pick<MakeupSessionOption, "sameLesson" | "startsAt" | "classCode" | "classSessionId">>(items: readonly T[]): T[] {
  return [...items].sort(
    (a, b) =>
      Number(b.sameLesson) - Number(a.sameLesson) ||
      a.startsAt.localeCompare(b.startsAt) ||
      a.classCode.localeCompare(b.classCode) ||
      a.classSessionId.localeCompare(b.classSessionId),
  );
}

/** Seats left in an option (never negative). */
export const seatsLeft = (o: Pick<MakeupSessionOption, "count" | "limit">): number => Math.max(0, o.limit - o.count);

/** The options of one local day, in the order given, for the dialog's day headings. */
export function groupOptionsByDay<T extends Pick<MakeupSessionOption, "day">>(items: readonly T[]): { day: string; items: T[] }[] {
  const out: { day: string; items: T[] }[] = [];
  for (const i of items) {
    const last = out[out.length - 1];
    if (last && last.day === i.day) last.items.push(i);
    else out.push({ day: i.day, items: [i] });
  }
  return out;
}
