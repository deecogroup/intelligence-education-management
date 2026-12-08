// Portal lessons (issue #95): pure helpers shared by the service and the pages, unit-tested.
import { linkUrl } from "@/features/syllabus/schema";

export type PortalLessonsCursor = { startsAt: string; sessionId: string };

// A plain ISO instant (what cursorParam writes) in a sane year range; anything else, such as
// "+275760-09-13", would make Postgres fail instead of starting at the newest lesson.
const ISO_INSTANT =
  /^(\d{4})-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:\d{2})$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `?before=<iso>_<session id>` from the "older lessons" link; anything else starts at the newest. */
export function parseCursor(
  v: string | string[] | undefined,
): PortalLessonsCursor | null {
  if (typeof v !== "string") return null;
  const [startsAt, sessionId] = v.split("_");
  if (
    !startsAt ||
    !sessionId ||
    !UUID.test(sessionId)
  )
    return null;
  const iso = ISO_INSTANT.exec(startsAt);
  const year = iso ? Number(iso[1]) : 0;
  if (year < 2000 || year > 2100 || Number.isNaN(Date.parse(startsAt)))
    return null;
  return {
    startsAt: new Date(startsAt).toISOString(),
    sessionId: sessionId.toLowerCase(),
  };
}
export const cursorParam = (c: PortalLessonsCursor) =>
  `${c.startsAt}_${c.sessionId}`;

export type PortalExercise = {
  title: string;
  instructions: string | null;
  link: string | null;
  dueDate: string;
};

/** Exercises from app_portal_student_lesson().exercises, read leniently; links http(s) only. */
export function readPortalExercises(v: unknown): PortalExercise[] {
  if (!Array.isArray(v)) return [];
  return v.flatMap((e) => {
    if (!e || typeof e !== "object") return [];
    const x = e as Record<string, unknown>;
    if (typeof x.title !== "string" || typeof x.due_date !== "string")
      return [];
    const link =
      typeof x.link === "string" && linkUrl.safeParse(x.link).success
        ? x.link
        : null;
    return [
      {
        title: x.title,
        instructions:
          typeof x.instructions === "string" && x.instructions
            ? x.instructions
            : null,
        link,
        dueDate: x.due_date.slice(0, 10),
      },
    ];
  });
}
