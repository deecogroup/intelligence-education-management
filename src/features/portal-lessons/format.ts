// Portal lessons (issue #95): pure helpers shared by the service and the pages, unit-tested.
import { linkUrl } from "@/features/syllabus/schema";

export type PortalLessonsCursor = { startsAt: string; sessionId: string };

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
    !UUID.test(sessionId) ||
    Number.isNaN(Date.parse(startsAt))
  )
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
