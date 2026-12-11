import { getTranslations } from "next-intl/server";
import { Badge } from "@/components/ui/badge";
import type { MakeupCreditRow, MakeupCreditsView } from "@/features/makeup-credits/types";
import type { StaffRole } from "@/db/schema";
import { toLocal } from "@/features/classes/plan";
import { formatDate } from "@/lib/format/date";
import { GrantMakeupForm } from "./grant-makeup-form";
import { MakeupCreditActions } from "./makeup-credit-actions";

// Student profile → Make-up credits (issue #125 AC2, AC4, AC5): the credits with status and expiry,
// why an excused absence got none, the held count and sessions left per enrolment, and for the
// owner and branch managers the exception form. Cards on phone and desktop. Teachers and HR
// never reach it (403 on the data); the exception reason arrives only for managers.
const STATUS_VARIANT: Record<MakeupCreditRow["status"], "success" | "secondary" | "outline" | "warning"> = {
  available: "success",
  scheduled: "secondary",
  used: "outline",
  expired: "warning",
  cancelled: "outline",
};

/** Scheduling controls (issue #126): present only for a user who may schedule at the student's branch, flag on. */
export type MakeupSchedulingControls = { studentName: string; role: StaffRole; consentGranted: boolean };

export async function MakeupCreditsSection({
  view,
  scheduling = null,
  timeZone = "Asia/Ho_Chi_Minh",
}: {
  view: MakeupCreditsView;
  scheduling?: MakeupSchedulingControls | null;
  timeZone?: string;
}) {
  const t = await getTranslations("makeupCredits");
  const ts = await getTranslations("makeupScheduling");
  const left = new Map(view.sessionsLeft.map((s) => [s.enrolmentId, s.sessionsLeft]));
  const detail = (c: MakeupCreditRow): string[] => {
    const lines: string[] = [];
    if ((c.status === "scheduled" || c.status === "used") && c.scheduled) {
      const start = toLocal(new Date(c.scheduled.startsAt), timeZone);
      const values = {
        date: formatDate(start.date),
        time: `${start.time}–${toLocal(new Date(c.scheduled.endsAt), timeZone).time}`,
        class: c.scheduled.classLabel ?? "",
        room: c.scheduled.roomName ?? "",
      };
      const key = c.scheduled.kind === "separate" ? "separate" : "session";
      lines.push(ts(`booked.${c.status}.${key}${c.scheduled.roomName ? "Room" : ""}`, values));
    } else if (c.status === "scheduled" && c.scheduledOn) lines.push(t("scheduledOn", { date: formatDate(c.scheduledOn) }));
    else if (c.status === "used" && c.scheduledOn) lines.push(t("usedOn", { date: formatDate(c.scheduledOn) }));
    if (c.status === "cancelled" && c.cancelledOn) lines.push(t("cancelledOn", { date: formatDate(c.cancelledOn) }));
    if (c.kind === "exception") {
      if (c.grantedByName) lines.push(t("grantedBy", { name: c.grantedByName }));
      if (c.exceptionReason) lines.push(t("exceptionReason", { reason: c.exceptionReason }));
    }
    return lines;
  };
  return (
    <div className="flex flex-col gap-4" data-testid="makeup-credits">
      {view.held.length > 0 ? (
        <ul className="flex flex-col gap-1 text-sm" data-testid="makeup-held">
          {view.held.map((h) => {
            const sessionsLeft = left.get(h.enrolmentId);
            return (
              <li key={h.enrolmentId} className="tabular-nums">
                {h.maxHeld !== null ? t("heldMax", { course: h.courseName, unused: h.unused, max: h.maxHeld }) : t("held", { course: h.courseName, unused: h.unused })}
                {sessionsLeft !== null && sessionsLeft !== undefined ? <span className="text-muted-foreground"> · {t("sessionsLeft", { left: sessionsLeft })}</span> : null}
              </li>
            );
          })}
        </ul>
      ) : null}

      {view.credits.length === 0 ? (
        <p className="text-sm text-muted-foreground" data-testid="makeup-empty">
          {t("empty")}
        </p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">{t("intro")}</p>
          <ul className="flex flex-col gap-3" data-testid="makeup-list">
            {view.credits.map((c) => (
              <li key={c.id} className="flex flex-col gap-1 rounded-md border p-3" data-testid="makeup-credit" data-status={c.status}>
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{c.courseName}</span>
                  <Badge variant={STATUS_VARIANT[c.status]} data-testid="makeup-status">
                    {t(`status.${c.status}`)}
                  </Badge>
                  <Badge variant="outline">{t(`kind.${c.kind}`)}</Badge>
                </span>
                <span className="text-sm text-muted-foreground tabular-nums">{t("missedOn", { date: formatDate(c.missedOn), className: c.className })}</span>
                {c.status === "available" || c.status === "scheduled" ? (
                  <span className="text-sm tabular-nums" data-testid="makeup-expiry">
                    {c.validUntil ? t("validUntil", { date: formatDate(c.validUntil) }) : t("noExpiry")}
                  </span>
                ) : c.status === "expired" ? (
                  <span className="text-sm tabular-nums" data-testid="makeup-expiry">
                    {c.validUntil ? t("expiredOn", { date: formatDate(c.validUntil) }) : t("status.expired")}
                  </span>
                ) : null}
                {c.status === "expired" && c.kind === "excused" ? <span className="text-xs text-muted-foreground">{t("expiredCounts")}</span> : null}
                {detail(c).map((line) => (
                  <span key={line} className="text-sm break-words" data-testid="makeup-detail">
                    {line}
                  </span>
                ))}
                {scheduling && (c.status === "available" || c.status === "scheduled") ? (
                  <MakeupCreditActions
                    creditId={c.id}
                    version={c.version}
                    status={c.status}
                    upcoming={c.scheduled?.upcoming ?? false}
                    studentName={scheduling.studentName}
                    role={scheduling.role}
                    consentGranted={scheduling.consentGranted}
                    timeZone={timeZone}
                  />
                ) : null}
              </li>
            ))}
          </ul>
        </>
      )}

      {view.withheld.length > 0 ? (
        <div className="flex flex-col gap-2" data-testid="makeup-withheld">
          <h3 className="text-sm font-semibold">{t("withheldTitle")}</h3>
          <ul className="flex flex-col gap-2">
            {view.withheld.map((w) => (
              <li key={`${w.enrolmentId}-${w.missedOn}-${w.className}`} className="flex flex-col gap-0.5 rounded-md border p-3" data-testid="makeup-withheld-row">
                <span className="text-sm tabular-nums">{t("withheldRow", { course: w.courseName, date: formatDate(w.missedOn), className: w.className })}</span>
                <span className="text-sm text-muted-foreground">
                  {w.reason === "limit_reached" ? t("withheld.limit_reached", { max: w.maxHeld ?? 0 }) : t("withheld.disabled")}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {view.canGrant ? (
        <div className="flex flex-col gap-2 border-t pt-4" data-testid="makeup-grant">
          <h3 className="text-sm font-semibold">{t("grant.title")}</h3>
          <GrantMakeupForm marks={view.grantable} />
        </div>
      ) : null}
    </div>
  );
}
