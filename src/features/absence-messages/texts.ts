// The Vietnamese words of absence answers and reports, from messages/vi.json. The worker runs outside Next, so the
// file is read directly (as the one-time code template does).
import vi from "../../../messages/vi.json";
import type { ReasonText } from "@/features/portal-absence/schema";
import type { AbsenceField } from "@/lib/ai/absence/types";

/** The labels the portal form stores as the reason. */
export const reasonText: ReasonText = {
  label: (choice) => vi.portalAbsence.reasons[choice],
  withNote: (reason, note) => vi.portalAbsence.reasonWithNote.replace("{reason}", reason).replace("{note}", note),
};

/** `{thong_tin_thieu}` of the question: "học viên, ngày nghỉ và lý do". */
export function missingFieldsText(fields: readonly AbsenceField[]): string {
  return new Intl.ListFormat("vi", { type: "conjunction" }).format(fields.map((f) => vi.absenceReply.missing[f]));
}
