import Link from "next/link";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import type { LeadStage } from "@/db/schema";
import { CLOSED_LEAD_STAGES, salespeopleAt, type LeadFormOptions, type LeadRow, type LeadSourceRef } from "@/features/leads/types";
import { formatDate } from "@/lib/format/date";
import { formatVnPhone } from "@/lib/phone";
import { cn } from "@/lib/utils";
import { AssignLeadControl, type LeadAssignView } from "./assign-lead-dialog";
import { MoveLeadDialog } from "./move-lead-dialog";

// A lead as a card (board columns and the list on phones). The card opens the student's profile;
// the move button is a sibling of the link, shown only to users who may move leads (AC5 own leads
// are highlighted).

export type LeadViewContext = {
  /** The user may move leads (not the accountant). */
  canWrite: boolean;
  /** The stages the center uses. */
  stages: LeadStage[];
  /** Today in the center's time zone. */
  today: string;
  /** Branch names, shown when the user works at several branches. */
  branchNames?: Record<string, string> | null;
  /** Who may change a lead's salesperson (#109): managers assign, sales only take; null = neither. */
  assign?: {
    kind: "manage" | "take";
    mode: LeadFormOptions["assignmentMode"];
    salespeople: LeadFormOptions["salespeople"];
    userId: string;
  } | null;
};

/** The salesperson control of one lead, or null when the viewer has none. */
export function assignViewFor(view: LeadViewContext, branchId: string): LeadAssignView | null {
  if (!view.assign) return null;
  const { kind, mode, salespeople, userId } = view.assign;
  return { kind, mode, userId, people: salespeopleAt(salespeople, branchId) };
}

export function useSourceLabel() {
  const t = useTranslations("leads");
  return (s: LeadSourceRef | null) => (s ? (s.name ?? (s.systemKey ? t(`sources.${s.systemKey}`) : "")) : "");
}

export function isOverdue(row: LeadRow, today: string) {
  return row.nextFollowUpDate !== null && row.nextFollowUpDate < today && !CLOSED_LEAD_STAGES.includes(row.stage);
}

export function LeadCard({ row, view, showStage = false }: { row: LeadRow; view: LeadViewContext; showStage?: boolean }) {
  const t = useTranslations("leads");
  const sourceLabel = useSourceLabel();
  const overdue = isOverdue(row, view.today);
  return (
    <li
      className={cn("flex flex-col gap-2 rounded-lg border bg-background p-3", row.isOwn && "border-primary bg-primary/5")}
      data-testid="lead-card"
      data-own={row.isOwn ? "true" : undefined}
      data-stage={row.stage}
    >
      <Link
        href={`/staff/students/${row.studentId}`}
        className="flex flex-col gap-1 rounded-md focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none"
        data-testid="lead-card-link"
      >
        <span className="flex items-start justify-between gap-2">
          <span className="font-medium text-primary-text">{row.studentFullName}</span>
          <span className="flex shrink-0 flex-wrap justify-end gap-1">
            {row.isOwn ? <Badge variant="default">{t("card.own")}</Badge> : null}
            {showStage ? <Badge variant="secondary">{t(`stages.${row.stage}`)}</Badge> : null}
          </span>
        </span>
        <span className="text-sm text-muted-foreground tabular-nums">{row.studentCode}</span>
        {row.guardianFullName ? (
          <span className="text-sm">
            {t("card.parent", { name: row.guardianFullName })}
            {row.guardianPhone ? <span className="tabular-nums"> · {formatVnPhone(row.guardianPhone)}</span> : null}
          </span>
        ) : null}
        <span className="text-sm text-muted-foreground">
          {[sourceLabel(row.source), row.assignedUser?.fullName ?? t("card.unassigned"), view.branchNames?.[row.branchId]].filter(Boolean).join(" · ")}
          {row.assigneeInactive ? (
            <Badge variant="warning" className="ml-1" data-testid="assignee-left">
              {t("card.assigneeLeft")}
            </Badge>
          ) : null}
        </span>
        {row.stage === "lost" && row.lostReason ? (
          <span className="text-sm text-muted-foreground">{t("card.lostReason", { reason: t(`lostReasons.${row.lostReason}`) })}</span>
        ) : null}
        {row.note ? (
          <span className="line-clamp-2 text-sm break-words whitespace-pre-line" data-testid="lead-card-note">
            {t("card.note", { note: row.note })}
          </span>
        ) : null}
        <span className={cn("flex flex-wrap items-center gap-2 text-sm tabular-nums", overdue ? "font-medium text-destructive" : "text-muted-foreground")}>
          {row.nextFollowUpDate ? t("card.followUp", { date: formatDate(row.nextFollowUpDate) }) : t("card.noFollowUp")}
          {overdue ? <Badge variant="destructive">{t("card.overdue")}</Badge> : null}
        </span>
      </Link>
      {view.canWrite ? (
        <div className="flex flex-wrap gap-2">
          <MoveLeadDialog
            studentId={row.studentId}
            studentName={row.studentFullName}
            version={row.version}
            stage={row.stage}
            stages={view.stages}
            nextFollowUpDate={row.nextFollowUpDate}
            today={view.today}
          />
          <AssignControl row={row} view={view} />
        </div>
      ) : null}
    </li>
  );
}

/** The salesperson button or dialog of a lead (cards, list rows). */
export function AssignControl({ row, view }: { row: LeadRow; view: LeadViewContext }) {
  const assign = assignViewFor(view, row.branchId);
  if (!assign) return null;
  return (
    <AssignLeadControl
      view={assign}
      studentId={row.studentId}
      studentName={row.studentFullName}
      version={row.version}
      assignedUser={row.assignedUser}
      assigneeInactive={row.assigneeInactive}
    />
  );
}
