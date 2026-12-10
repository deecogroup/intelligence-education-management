import type { SheetView } from "./service";

/**
 * A key that changes when the stored sheet or any stored result does: the pages key the score
 * form with it, so a reload (after a stale save, an edit of the sheet) resets the form to what is stored.
 */
export const sheetSignature = (view: SheetView) =>
  `${view.sheet.version}|${view.rows.map((r) => `${r.studentId}:${r.assessmentId ?? ""}:${r.version ?? ""}`).join(",")}`;
