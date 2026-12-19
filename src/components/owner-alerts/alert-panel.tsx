import { AlertTriangleIcon, ChevronRightIcon } from "lucide-react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import type { OwnerAlertItem, OwnerAlertSettings } from "@/features/owner-alerts/types";
import { formatDate } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";

/** The text of one alert with its threshold from the settings (a rule, never a figure of the center). */
export function alertTitleValues(kind: OwnerAlertItem["kind"], s: OwnerAlertSettings): Record<string, string | number> {
  switch (kind) {
    case "behind_target":
      return { percent: s["alerts.behind_target.pace_percent"] };
    case "renewals_drop":
      return { points: s["alerts.renewals_drop.points"] };
    case "overdue_high":
      return { amount: formatVnd(s["alerts.overdue_high.amount_vnd"]) };
    case "class_under_minimum":
      return { days: s["alerts.class_under_minimum.days_before_start"] };
    case "leavers_spike":
      return { percent: s["alerts.leavers_spike.rise_percent"] };
    case "approvals_waiting":
      return { hours: s["alerts.approvals_waiting.wait_hours"] };
  }
}

// The alert panel at the top of each overview page (issue #161, behind FEATURE_OWNER_ALERTS): one line per open alert
// with its threshold, the branch ("Toàn trung tâm" for the center-wide one), since when, and a link to the page that
// shows the figure. No figure of its own: the linked page shows it under the reader's permissions.
export async function OwnerAlertPanel({ items, settings }: { items: OwnerAlertItem[]; settings: OwnerAlertSettings }) {
  const t = await getTranslations("ownerAlerts");
  return (
    <Card className="border-warning/40 bg-warning/5" data-testid="owner-alert-panel" aria-labelledby="owner-alert-panel-title">
      <div className="flex flex-col gap-3 p-3 md:p-4">
        <div className="flex items-center gap-2">
          <AlertTriangleIcon aria-hidden className="size-5 shrink-0 text-warning" />
          <h2 id="owner-alert-panel-title" className="text-base font-semibold">
            {t("panel.title")}
          </h2>
          <Badge variant="warning" data-testid="owner-alert-count">
            {t("panel.count", { count: items.length })}
          </Badge>
        </div>
        <ul className="flex flex-col gap-2">
          {items.map((a) => {
            const title = t(`kind.${a.kind}`, alertTitleValues(a.kind, settings));
            const branch = a.branchName ?? t("panel.allCenter");
            return (
              <li key={a.id}>
                <Link
                  href={a.href}
                  aria-label={t("panel.openLabel", { title, branch })}
                  data-testid="owner-alert"
                  data-kind={a.kind}
                  className="flex min-h-touch items-center gap-3 rounded-md border bg-background p-3 text-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none md:min-h-0"
                >
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <span className="break-words font-medium">{title}</span>
                    <span className="text-xs text-muted-foreground">
                      {branch} · {t("panel.since", { date: formatDate(a.openedOn) })}
                    </span>
                  </span>
                  <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                </Link>
              </li>
            );
          })}
        </ul>
      </div>
    </Card>
  );
}
