// Child selection on the portal home (issue #44). Pure, so the rules are unit-tested here.
//
// The selected child comes from the `?child=<student id>` query parameter and is always checked
// against the account's children as the database returns them for this request
// (app_portal_children): nothing from the browser is trusted. No parameter: the first child
// (the database orders them by name). A parameter that is not one of the account's children, in
// this center or any other, is `not_found` (AC4: 404, no hint whether the student exists).

export type PortalChild = { studentId: string; fullName: string };

export type ChildSelection =
  | { status: "ok"; child: PortalChild }
  /** The account sees no student right now (all links ended since sign-in). */
  | { status: "none" }
  | { status: "not_found" };

export const CHILD_PARAM = "child";

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function selectChild(children: readonly PortalChild[], requested: string | string[] | undefined): ChildSelection {
  if (requested === undefined) return children.length > 0 ? { status: "ok", child: children[0] } : { status: "none" };
  // Repeated or malformed parameters are never guessed at.
  if (Array.isArray(requested) || !UUID.test(requested)) return { status: "not_found" };
  const id = requested.toLowerCase();
  const child = children.find((c) => c.studentId.toLowerCase() === id);
  return child ? { status: "ok", child } : { status: "not_found" };
}

/** AC1, AC3: only a parent with two or more children gets the switcher; a student never does. */
export function showChildSwitcher(kind: "guardian" | "student", children: readonly PortalChild[]): boolean {
  return kind === "guardian" && children.length >= 2;
}

/** The portal home link for one child. */
export function childHref(basePath: string, studentId: string): string {
  return `${basePath}?${new URLSearchParams({ [CHILD_PARAM]: studentId }).toString()}`;
}
