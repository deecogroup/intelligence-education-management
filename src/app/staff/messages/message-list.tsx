import Link from "next/link";
import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { MessageStatus } from "@/db/schema";
import type { MessageLogRow } from "@/features/message-log/types";
import { formatDateTime } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";

// The rows of the message log (issue #131 AC1) and of a student's Messages section (AC5): a table from
// the lg breakpoint, cards below it (375 px). Date, branch, student, recipient (name, relation, masked
// number), type, channel, status with the reason of a failure, cost. Never the text of a message.
export const STATUS_VARIANT: Record<MessageStatus, "success" | "secondary" | "outline" | "warning" | "destructive"> = {
  queued: "secondary",
  waiting_approval: "warning",
  held_quiet_hours: "warning",
  sending: "secondary",
  sent: "success",
  failed: "destructive",
  skipped_no_consent: "outline",
  skipped_disabled: "outline",
  forwarded: "outline",
  cancelled: "outline",
};

/** A discarded message is `cancelled` with a decision (#130): shown as discarded, never as a plain cancellation. */
export const statusLabelKey = (row: Pick<MessageLogRow, "status" | "approvalDecision">): string =>
  row.status === "cancelled" && row.approvalDecision === "discarded" ? "discarded" : row.status;

export type MessageListView = {
  timeZone: string;
  /** Branch column: only when the user works at more than one branch. */
  showBranch: boolean;
  /** Student column: not on a student's own list. */
  showStudent: boolean;
  /** `?from=student` on the detail link when listed on the student profile. */
  fromStudent: boolean;
};

const href = (row: MessageLogRow, view: MessageListView) => `/staff/messages/${row.id}${view.fromStudent ? "?from=student" : ""}`;

function useParts() {
  const t = useTranslations("messageLog");
  return {
    t,
    recipient: (r: MessageLogRow) =>
      r.recipientKind === "student"
        ? t("recipientStudent", { name: r.recipientName })
        : r.relationship
          ? t("recipientLine", { name: r.recipientName, relationship: t(`relationship.${r.relationship}`) })
          : r.recipientName,
  };
}

function StatusCell({ row }: { row: MessageLogRow }) {
  const t = useTranslations("messageLog");
  return (
    <div className="flex flex-col items-start gap-1">
      <Badge variant={STATUS_VARIANT[row.status]} data-testid="message-status">
        {t(`status.${statusLabelKey(row)}`)}
      </Badge>
      {row.errorCode ? <span className="text-xs break-words text-muted-foreground">{t(`error.${row.errorCode}`)}</span> : null}
      {row.retried ? <span className="text-xs text-muted-foreground">{t("retried")}</span> : null}
    </div>
  );
}

const Phone = ({ row }: { row: MessageLogRow }) =>
  row.recipientPhoneMasked ? <span className="block text-xs text-muted-foreground tabular-nums">{row.recipientPhoneMasked}</span> : null;

export function MessageTable({ rows, view }: { rows: MessageLogRow[]; view: MessageListView }) {
  const { t, recipient } = useParts();
  return (
    <div className="hidden lg:block" data-testid="message-table">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="whitespace-normal">{t("columns.date")}</TableHead>
            {view.showBranch ? <TableHead className="whitespace-normal">{t("columns.branch")}</TableHead> : null}
            {view.showStudent ? <TableHead className="whitespace-normal">{t("columns.student")}</TableHead> : null}
            <TableHead className="whitespace-normal">{t("columns.recipient")}</TableHead>
            <TableHead className="whitespace-normal">{t("columns.type")}</TableHead>
            <TableHead className="whitespace-normal">{t("columns.channel")}</TableHead>
            <TableHead className="whitespace-normal">{t("columns.status")}</TableHead>
            <TableHead className="text-right whitespace-normal">{t("columns.cost")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {rows.map((r) => (
            <TableRow key={r.id} data-testid="message-row" data-status={r.status} data-decision={r.approvalDecision ?? ""}>
              <TableCell className="tabular-nums">
                <Link href={href(r, view)} className="text-primary-text underline-offset-4 hover:underline" aria-label={t("openLabel", { student: r.studentName })} data-testid="message-open">
                  {formatDateTime(r.createdAt, view.timeZone)}
                </Link>
              </TableCell>
              {view.showBranch ? <TableCell className="whitespace-normal">{r.branchName}</TableCell> : null}
              {view.showStudent ? <TableCell className="whitespace-normal">{r.studentName}</TableCell> : null}
              <TableCell className="whitespace-normal">
                {recipient(r)}
                <Phone row={r} />
              </TableCell>
              <TableCell className="whitespace-normal">{t(`type.${r.messageType}`)}</TableCell>
              <TableCell>{r.channel ? t(`channel.${r.channel}`) : <span className="text-muted-foreground">{t("noChannel")}</span>}</TableCell>
              <TableCell className="whitespace-normal">
                <StatusCell row={r} />
              </TableCell>
              <TableCell className="text-right tabular-nums" data-testid="message-cost">
                {formatVnd(r.costVnd)}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

export function MessageCards({ rows, view }: { rows: MessageLogRow[]; view: MessageListView }) {
  const { t, recipient } = useParts();
  return (
    <ul className="flex flex-col gap-3 lg:hidden" data-testid="message-cards">
      {rows.map((r) => (
        <li key={r.id} className="flex flex-col gap-2 rounded-lg border p-4" data-testid="message-card" data-status={r.status}>
          <header className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <Link href={href(r, view)} className="font-medium break-words text-primary-text underline-offset-4 hover:underline" aria-label={t("openLabel", { student: r.studentName })}>
                {t(`type.${r.messageType}`)}
              </Link>
              <p className="text-sm text-muted-foreground tabular-nums">{formatDateTime(r.createdAt, view.timeZone)}</p>
            </div>
            <StatusCell row={r} />
          </header>
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
            {view.showStudent ? (
              <>
                <dt className="text-muted-foreground">{t("columns.student")}</dt>
                <dd className="break-words">{r.studentName}</dd>
              </>
            ) : null}
            <dt className="text-muted-foreground">{t("columns.recipient")}</dt>
            <dd className="break-words">
              {recipient(r)}
              <Phone row={r} />
            </dd>
            {view.showBranch ? (
              <>
                <dt className="text-muted-foreground">{t("columns.branch")}</dt>
                <dd className="break-words">{r.branchName}</dd>
              </>
            ) : null}
            <dt className="text-muted-foreground">{t("columns.channel")}</dt>
            <dd>{r.channel ? t(`channel.${r.channel}`) : t("noChannel")}</dd>
            <dt className="text-muted-foreground">{t("columns.cost")}</dt>
            <dd className="tabular-nums">{formatVnd(r.costVnd)}</dd>
          </dl>
        </li>
      ))}
    </ul>
  );
}
