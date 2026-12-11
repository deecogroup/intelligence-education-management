import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { PauseItem, PauseScreen } from "@/features/pauses/service";
import { formatDate, formatDateRange, formatDateTime } from "@/lib/format/date";
import { PauseActions } from "./pause-actions";
import { PauseDialog } from "./pause-dialog";

// The pause card of an enrolment (issue #123): the pauses with their dates, reason and effect, where
// the student goes back to when each ends (AC3), and for the owner and branch managers the buttons
// to pause, change the end, end today and cancel. The accountant sees the same, read-only. Sales,
// HR and teachers never get this card (the screen is null for them).

export function PauseCard({ screen, courseName, enrolmentId }: { screen: PauseScreen; courseName: string; enrolmentId: string }) {
  const t = useTranslations("pauses");

  return (
    <Card data-testid="enrolment-pauses">
      <CardHeader>
        <CardTitle>
          <h2 className="text-base font-semibold">{t("title")}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">{!screen.canWrite ? t("introReadOnly") : screen.canPause ? t("intro") : t("introInactive")}</p>
        {screen.billingUnit === "months" && screen.end.plannedEnd ? (
          <p className="text-sm tabular-nums" data-testid="pause-planned-end">
            {screen.end.pausedDays > 0
              ? t("plannedEndMoved", { end: formatDate(screen.end.plannedEnd), days: screen.end.pausedDays })
              : t("plannedEnd", { end: formatDate(screen.end.plannedEnd) })}
          </p>
        ) : null}
        {screen.pauses.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="pause-none">
            {t("none")}
          </p>
        ) : (
          <ul className="flex flex-col gap-3" data-testid="pause-list">
            {screen.pauses.map((p) => (
              <PauseRow key={p.id} item={p} screen={screen} />
            ))}
          </ul>
        )}
        {screen.canPause ? (
          <div className="flex flex-col gap-2">
            <div>
              <PauseDialog
                enrolmentId={enrolmentId}
                courseName={courseName}
                today={screen.today}
                isOwner={screen.isOwner}
                maxDays={screen.maxDays}
                billingUnit={screen.billingUnit}
                extendMonthCourses={screen.end.extendMonthCourses}
                plannedEnd={screen.end.plannedEnd}
                sessionsLeft={screen.sessionsLeft}
              />
            </div>
            <p className="text-xs text-muted-foreground">{t("limitNote", { maxDays: screen.maxDays })}</p>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

const PHASE_VARIANT = { upcoming: "secondary", current: "warning", ended: "outline", cancelled: "outline" } as const;

function PauseRow({ item: p, screen }: { item: PauseItem; screen: PauseScreen }) {
  const t = useTranslations("pauses");
  const tr = useTranslations("pauses.return");
  return (
    <li className="flex min-w-0 flex-col gap-1.5 rounded-md border p-3 text-sm" data-testid="pause-item" data-phase={p.phase}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium tabular-nums">{formatDateRange(p.startsOn, p.endsOn)}</span>
        <Badge variant={PHASE_VARIANT[p.phase]}>{t(`phase.${p.phase}`)}</Badge>
        <span className="text-muted-foreground tabular-nums">{t("days", { count: p.days })}</span>
      </div>
      <p className="break-words">{t("reason", { reason: p.reason })}</p>
      {p.sessionsFrozen !== null ? <p className="text-muted-foreground tabular-nums">{t("frozen", { count: p.sessionsFrozen })}</p> : null}
      <p className="text-xs text-muted-foreground">
        {p.status === "cancelled" ? t("cancelledBy", { name: p.cancelledByName ?? t("unknownUser") }) : p.createdByName ? t("createdBy", { name: p.createdByName }) : null}
      </p>
      {p.ret ? (
        <p
          className={p.ret.state === "returns" ? "text-muted-foreground" : "rounded-md bg-warning p-2 text-warning-foreground"}
          role={p.ret.state === "returns" ? undefined : "status"}
          data-testid="pause-return"
          data-state={p.ret.state}
        >
          {p.ret.state === "returns"
            ? tr("returns", { date: formatDate(p.ret.returnOn), className: p.ret.className ?? "", session: p.ret.nextSessionAt ? formatDateTime(p.ret.nextSessionAt, screen.timeZone) : "" })
            : tr(p.ret.state, { date: formatDate(p.ret.returnOn) })}
        </p>
      ) : null}
      {p.canChange && (p.phase === "upcoming" || p.phase === "current") ? (
        <PauseActions pauseId={p.id} version={p.version} startsOn={p.startsOn} endsOn={p.endsOn} phase={p.phase} isOwner={screen.isOwner} maxDays={screen.maxDays} today={screen.today} />
      ) : null}
    </li>
  );
}
