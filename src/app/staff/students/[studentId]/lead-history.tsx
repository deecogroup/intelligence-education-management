import { useTranslations } from "next-intl";
import type { LeadHistoryEvent } from "@/features/leads/types";
import { formatDateTime } from "@/lib/format/date";

// A lead's pipeline history on the student profile (issue #108 AC4): creation, every stage move
// (the move to "enrolled" by an enrolment included) and every change of salesperson, newest first.

export function LeadHistory({ events, note, timeZone }: { events: LeadHistoryEvent[]; note: string | null; timeZone: string }) {
  const t = useTranslations("leads");
  const stage = (s: LeadHistoryEvent["toStage"]) => (s ? t(`stages.${s}`) : "");
  function summary(e: LeadHistoryEvent): string {
    if (e.kind === "created") return t("history.created", { stage: stage(e.toStage) });
    if (e.kind === "stage") {
      // The move to "enrolled" is made by the enrolment itself, not by a person's choice.
      return t(e.toStage === "enrolled" ? "history.movedAuto" : "history.moved", { from: stage(e.fromStage), to: stage(e.toStage) });
    }
    if (e.fromUser && e.toUser) return t("history.assignedFrom", { from: e.fromUser.fullName, to: e.toUser.fullName });
    if (e.toUser) return t("history.assigned", { user: e.toUser.fullName });
    return t("history.assignedNone");
  }
  return (
    <div className="flex flex-col gap-3">
      {note ? (
        <p className="text-sm break-words whitespace-pre-line" data-testid="lead-current-note">
          {t("history.currentNote", { note })}
        </p>
      ) : null}
      <ol className="flex flex-col gap-3" data-testid="lead-history">
        {events.map((e) => (
          <li key={e.id} className="flex flex-col gap-0.5 border-l-2 pl-3" data-testid="lead-history-event" data-kind={e.kind}>
            <span className="text-sm font-medium">{summary(e)}</span>
            {e.lostReason ? <span className="text-sm">{t("history.reason", { reason: t(`lostReasons.${e.lostReason}`) })}</span> : null}
            {e.note ? <span className="text-sm whitespace-pre-line">{t("history.note", { note: e.note })}</span> : null}
            <span className="text-xs text-muted-foreground tabular-nums">
              {formatDateTime(e.occurredAt, timeZone)} · {t("history.by", { name: e.byUser?.fullName ?? t("history.system") })}
            </span>
          </li>
        ))}
      </ol>
    </div>
  );
}
