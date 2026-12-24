import Link from "next/link";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import type { LeaveOverallStatus, LeavePartView, LeavePartViewStatus } from "@/features/leave/types";
import { formatDate } from "@/lib/format/date";

// Status badges and the per-branch parts of a leave request (issue #104). Status is always text,
// never colour alone.
const VARIANT = {
  pending: "warning",
  approved: "success",
  partly_approved: "secondary",
  declined: "destructive",
  withdrawn: "outline",
} as const satisfies Record<LeaveOverallStatus | LeavePartViewStatus, "warning" | "success" | "secondary" | "destructive" | "outline">;

export function LeaveStatusBadge({ status, testId }: { status: LeaveOverallStatus | LeavePartViewStatus; testId?: string }) {
  const t = useTranslations("leave.status");
  return (
    <Badge variant={VARIANT[status]} data-testid={testId} data-status={status}>
      {t(status)}
    </Badge>
  );
}

/** One line per affected branch: its name and its decision (the manager's note and date when there are some). */
export function LeaveParts({ parts, timeZoneDate, partHref }: { parts: LeavePartView[]; timeZoneDate?: (iso: string) => string; partHref?: (p: LeavePartView) => { href: string; decide: boolean } | null }) {
  const t = useTranslations("leave.list");
  const tp = useTranslations("leave.detail");
  return (
    <ul className="flex flex-col gap-2" data-testid="leave-parts">
      {parts.map((p) => (
        <li key={p.id} className="flex flex-col gap-1 rounded-md border bg-background p-2" data-testid="leave-part" data-branch-id={p.branchId}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 break-words text-sm font-medium" data-testid="leave-part-branch">
              {p.branchName}
            </span>
            <LeaveStatusBadge status={p.status} testId="leave-part-status" />
          </div>
          {p.decidedAt && <span className="text-sm sm:text-xs text-muted-foreground">{t("decidedAt", { date: timeZoneDate ? timeZoneDate(p.decidedAt) : formatDate(p.decidedAt.slice(0, 10)) })}</span>}
          {p.note && <span className="break-words text-sm">{t("note", { note: p.note })}</span>}
          {partHref?.(p) && (
            <Link href={partHref(p)!.href} className="inline-flex min-h-touch items-center self-start text-sm font-medium text-primary underline-offset-4 hover:underline md:min-h-0" data-testid="leave-part-open">
              {partHref(p)!.decide ? tp("openPart") : tp("viewPart")}
            </Link>
          )}
        </li>
      ))}
    </ul>
  );
}
