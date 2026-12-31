import type { ReviewMessageContent } from "@/features/absence-review/types";
import { formatDate } from "@/lib/format/date";

type T = (key: string, values?: Record<string, string>) => string;

/** What staff read of one message, as one line or the parent's own lines. `t`: absenceReview, `tr`: portalAbsence.reasons. */
export function messageText(content: ReviewMessageContent, t: T, tr: T): string {
  if (content.kind === "text") return content.text;
  if (content.kind === "unsupported") return content.caption ? `${t("message.unsupported")}: ${content.caption}` : t("message.unsupported");
  const { fromDate, toDate, reason } = content;
  const dates = !fromDate
    ? null
    : toDate && toDate !== fromDate
      ? t("message.range", { from: formatDate(fromDate), to: formatDate(toDate) })
      : t("message.oneDay", { date: formatDate(fromDate) });
  const parts = [dates, reason ? tr(reason) : null].filter(Boolean).join(", ");
  return parts ? t("message.button", { parts }) : t("message.buttonEmpty");
}
