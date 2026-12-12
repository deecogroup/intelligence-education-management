import Link from "next/link";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { RenewalStatus } from "@/db/schema";
import type { RenewalRow } from "@/features/renewals/types";
import { formatDate, formatDateTime } from "@/lib/format/date";
import { RenewalActions, type RenewalChoices } from "./renewal-actions";

// The renewal list (issue #127 AC3): a table from the lg breakpoint, cards below it (375 px).
// Student, course, sessions left or end date, next course, status, salesperson, last contact; the
// actions column exists only for roles that may act (the accountant reads only).
export type RenewalView = {
  timeZone: string;
  /** Branch names, only when the user works at more than one branch. */
  branchNames: Record<string, string> | null;
  canWrite: boolean;
  canManage: boolean;
  /** The renewal reminder waits for staff approval and the caller may write: show the preview (#128 AC3). */
  canPreview: boolean;
  /** Courses offered at each branch (the next course picker) and who may hold a renewal there. */
  coursesByBranch: Record<string, { id: string; name: string }[]>;
  salespeopleByBranch: Record<string, { id: string; name: string }[]>;
};

/** What one row's actions need (only its own branch's choices cross to the client). */
const choicesOf = (view: RenewalView, row: RenewalRow): RenewalChoices => ({
  canWrite: view.canWrite,
  canManage: view.canManage,
  canPreview: view.canPreview,
  timeZone: view.timeZone,
  courses: view.coursesByBranch[row.branchId] ?? [],
  salespeople: view.salespeopleByBranch[row.branchId] ?? [],
});

const STATUS_VARIANT: Record<RenewalStatus, "warning" | "secondary" | "success" | "destructive" | "outline"> = {
  due: "warning",
  reminded: "secondary",
  renewed: "success",
  lost: "destructive",
  closed: "outline",
};

function useParts(view: RenewalView) {
  const t = useTranslations("renewals");
  return {
    t,
    remaining: (r: RenewalRow) =>
      r.billingUnit === "sessions" && r.sessionsLeft !== null
        ? [
            r.sessionsPurchased !== null ? t("sessionsLeft", { left: r.sessionsLeft, bought: r.sessionsPurchased }) : t("sessionsLeftOnly", { left: r.sessionsLeft }),
            ...(r.endOn ? [t("endsOn", { date: formatDate(r.endOn) })] : []),
          ]
        : r.endOn
          ? [t("endsOn", { date: formatDate(r.endOn) })]
          : [t("noEnd")],
    lastContact: (r: RenewalRow) =>
      r.lastContactAt
        ? r.lastContactByName
          ? t("lastContactBy", { date: formatDateTime(new Date(r.lastContactAt), view.timeZone), name: r.lastContactByName })
          : formatDateTime(new Date(r.lastContactAt), view.timeZone)
        : null,
  };
}

function StatusCell({ row }: { row: RenewalRow }) {
  const t = useTranslations("renewals");
  return (
    <div className="flex flex-col items-start gap-1">
      <Badge variant={STATUS_VARIANT[row.status]}>{t(`status.${row.status}`)}</Badge>
      {row.status === "lost" && row.lostReason ? (
        <span className="text-xs text-muted-foreground">{t("lostWithReason", { reason: t(`lostReasons.${row.lostReason}`) })}</span>
      ) : null}
      {row.status === "lost" && row.lostNote ? <span className="text-xs break-words text-muted-foreground">{row.lostNote}</span> : null}
      {row.remindersSent > 0 && (row.status === "due" || row.status === "reminded") ? (
        <span className="text-xs text-muted-foreground">{t("reminders", { count: row.remindersSent })}</span>
      ) : null}
      <TaskLine row={row} />
    </div>
  );
}

/** The newest task the caller can see (sales: only their own, so none showing says nothing about others). */
function TaskLine({ row }: { row: RenewalRow }) {
  const t = useTranslations("renewals");
  const open = row.status === "due" || row.status === "reminded";
  if (!open) return null;
  if (!row.task) return null;
  if (row.task.status === "done") return <span className="text-xs text-muted-foreground">{t("taskDone")}</span>;
  if (row.task.status === "closed") return <span className="text-xs text-muted-foreground">{t("taskClosed")}</span>;
  return (
    <span className="text-xs text-muted-foreground">
      {row.task.assignedName ? t("taskAssigned", { name: row.task.assignedName }) : t("taskUnassigned")}
    </span>
  );
}

function SalespersonCell({ row }: { row: RenewalRow }) {
  const t = useTranslations("renewals");
  return (
    <>
      {row.salespersonName ?? <span className="text-muted-foreground">{t("unassigned")}</span>}
      {row.salespersonInactive && row.salespersonName ? (
        <Badge variant="warning" className="ml-1" data-testid="salesperson-left">
          {t("salespersonLeft")}
        </Badge>
      ) : null}
    </>
  );
}

export function RenewalTable({ items, view }: { items: RenewalRow[]; view: RenewalView }) {
  const { t, remaining, lastContact } = useParts(view);
  const showActions = view.canWrite || view.canManage;
  const colSpan = 7 + (view.branchNames ? 1 : 0);
  return (
    <div className="hidden lg:block" data-testid="renewal-table">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="whitespace-normal">{t("columns.student")}</TableHead>
            <TableHead className="whitespace-normal">{t("columns.course")}</TableHead>
            <TableHead className="whitespace-normal">{t("columns.remaining")}</TableHead>
            <TableHead className="whitespace-normal">{t("columns.nextCourse")}</TableHead>
            <TableHead className="whitespace-normal">{t("columns.status")}</TableHead>
            <TableHead className="whitespace-normal">{t("columns.salesperson")}</TableHead>
            <TableHead className="whitespace-normal">{t("columns.lastContact")}</TableHead>
            {view.branchNames ? <TableHead className="whitespace-normal">{t("columns.branch")}</TableHead> : null}
          </TableRow>
        </TableHeader>
        {items.map((row) => (
          // One body per renewal: its data row, then a row of its own for the actions (a table of eight
          // columns plus actions does not fit beside the menu at 1280 px).
          <TableBody key={row.id} data-testid="renewal-row" data-status={row.status} className="border-b last:border-b-0">
            <TableRow className={showActions ? "border-b-0" : undefined}>
              <TableCell className="whitespace-normal">
                <Link href={`/staff/students/${row.studentId}`} className="font-medium text-primary-text underline-offset-4 hover:underline">
                  {row.studentName}
                </Link>
                <span className="block text-xs text-muted-foreground tabular-nums">{row.studentCode}</span>
              </TableCell>
              <TableCell className="whitespace-normal">{row.courseName}</TableCell>
              <TableCell className="tabular-nums" data-testid="renewal-remaining">
                {remaining(row).map((line, i) => (
                  <span key={i} className={i === 0 ? "block" : "block text-xs text-muted-foreground"}>
                    {line}
                  </span>
                ))}
                <span className="block text-xs text-muted-foreground">{t("dueOn", { date: formatDate(row.dueOn) })}</span>
                {row.dueReason === "next_level" && (
                  <Badge variant="outline" className="mt-1" data-testid="renewal-next-level">
                    {t("dueReason.next_level")}
                  </Badge>
                )}
              </TableCell>
              <TableCell className="whitespace-normal">{row.nextCourseName ?? <span className="text-muted-foreground">{t("nextCourseNone")}</span>}</TableCell>
              <TableCell>
                <StatusCell row={row} />
              </TableCell>
              <TableCell className="whitespace-normal">
                <SalespersonCell row={row} />
              </TableCell>
              <TableCell className="max-w-56 min-w-28 whitespace-normal" data-testid="renewal-last-contact">
                {lastContact(row) ? (
                  <>
                    <span className="block text-sm">{lastContact(row)}</span>
                    {row.lastContactNote ? <span className="line-clamp-2 text-xs break-words text-muted-foreground">{row.lastContactNote}</span> : null}
                  </>
                ) : (
                  <span className="text-muted-foreground">{t("neverContacted")}</span>
                )}
              </TableCell>
              {view.branchNames ? <TableCell className="whitespace-normal">{view.branchNames[row.branchId]}</TableCell> : null}
            </TableRow>
            {showActions && (row.status === "due" || row.status === "reminded" || ((row.status === "renewed" || row.status === "lost") && view.canManage)) ? (
              <TableRow className="hover:bg-transparent">
                <TableCell colSpan={colSpan} className="pt-0 pb-3">
                  <RenewalActions row={row} choices={choicesOf(view, row)} />
                </TableCell>
              </TableRow>
            ) : null}
          </TableBody>
        ))}
      </Table>
    </div>
  );
}

export function RenewalCards({ items, view }: { items: RenewalRow[]; view: RenewalView }) {
  const { t, remaining, lastContact } = useParts(view);
  return (
    <ul className="flex flex-col gap-3 lg:hidden" data-testid="renewal-cards">
      {items.map((row) => (
        <li key={row.id} className="flex flex-col gap-3 rounded-lg border p-4" data-testid="renewal-card" data-status={row.status}>
          <header className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <Link href={`/staff/students/${row.studentId}`} className="font-medium break-words text-primary-text underline-offset-4 hover:underline">
                {row.studentName}
              </Link>
              <p className="text-sm break-words text-muted-foreground">
                {row.studentCode ? `${row.studentCode} · ` : ""}
                {row.courseName}
                {view.branchNames ? ` · ${view.branchNames[row.branchId] ?? ""}` : ""}
              </p>
            </div>
            <Badge variant={STATUS_VARIANT[row.status]}>{t(`status.${row.status}`)}</Badge>
          </header>
          <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
            <dt className="text-muted-foreground">{t("columns.remaining")}</dt>
            <dd className="text-right tabular-nums">{remaining(row).join(" · ")}</dd>
            <dt className="text-muted-foreground">{t("columns.dueOn")}</dt>
            <dd className="text-right tabular-nums">
              {formatDate(row.dueOn)}
              {row.dueReason === "next_level" && (
                <Badge variant="outline" className="ml-2" data-testid="renewal-next-level">
                  {t("dueReason.next_level")}
                </Badge>
              )}
            </dd>
            <dt className="text-muted-foreground">{t("columns.nextCourse")}</dt>
            <dd className="text-right break-words">{row.nextCourseName ?? t("nextCourseNone")}</dd>
            <dt className="text-muted-foreground">{t("columns.salesperson")}</dt>
            <dd className="text-right break-words">
              <SalespersonCell row={row} />
            </dd>
            <dt className="text-muted-foreground">{t("columns.lastContact")}</dt>
            <dd className="text-right break-words">{lastContact(row) ?? t("neverContacted")}</dd>
          </dl>
          {row.lastContactNote ? <p className="text-sm break-words text-muted-foreground">{row.lastContactNote}</p> : null}
          {row.status === "lost" && row.lostReason ? <p className="text-sm text-muted-foreground">{t("lostWithReason", { reason: t(`lostReasons.${row.lostReason}`) })}</p> : null}
          {row.status === "lost" && row.lostNote ? <p className="text-sm break-words text-muted-foreground">{row.lostNote}</p> : null}
          <TaskLine row={row} />
          <RenewalActions row={row} choices={choicesOf(view, row)} />
        </li>
      ))}
    </ul>
  );
}
