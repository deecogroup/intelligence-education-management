// The Vietnamese words of absence answers and reports, from messages/vi.json. The worker runs outside Next, so the
// file is read directly (as the one-time code template does).
import vi from "../../../messages/vi.json";
import type { ReasonText } from "@/features/portal-absence/schema";
import type { AbsenceField } from "@/lib/ai/absence/types";
import { formatDayMonth } from "@/lib/format/date";

/** The labels the portal form stores as the reason. */
export const reasonText: ReasonText = {
  label: (choice) => vi.portalAbsence.reasons[choice],
  withNote: (reason, note) => vi.portalAbsence.reasonWithNote.replace("{reason}", reason).replace("{note}", note),
};

/** `{thong_tin_thieu}` of the question: "học viên, ngày vắng và lý do". */
export function missingFieldsText(fields: readonly AbsenceField[]): string {
  return new Intl.ListFormat("vi", { type: "conjunction" }).format(fields.map((f) => vi.absenceReply.missing[f]));
}

/** A button that picks one class day (`YYYY-MM-DD`): "Nghỉ T5 07/01" (glossary, short date with weekday). */
export function dateButtonTitle(day: string): string {
  // getUTCDay: Sunday = 0; the i18n keys are 1 (Monday) to 7 (Sunday).
  const weekday = String(new Date(`${day}T00:00:00Z`).getUTCDay() || 7) as keyof typeof vi.classes.weekdayShort;
  return vi.absenceReply.buttons.date.replace("{date}", `${vi.classes.weekdayShort[weekday]} ${formatDayMonth(day)}`);
}

export const formButtonTitle = (): string => vi.absenceReply.buttons.form;
