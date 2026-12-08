import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDate } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";

// Instalments of an enrolment's payment schedule (issue #83 AC5): due date, amount, paid and
// status. A table on desktop, a list of cards on phones. Used on the enrolment's schedule page
// and on the student profile; callers render it only for users who may see tuition.

export type InstalmentRow = {
  id: string;
  sequence: number;
  dueDate: string;
  amountVnd: number;
  paidVnd: number;
  paid: "paid" | "partly_paid" | "unpaid";
};

const PAID_BADGE = { paid: "success", partly_paid: "warning", unpaid: "outline" } as const;

export function InstalmentTable({ instalments, testId }: { instalments: InstalmentRow[]; testId?: string }) {
  const t = useTranslations("paymentSchedule");
  const count = instalments.length;
  return (
    <div data-testid={testId}>
      <div className="hidden lg:block">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("columns.instalment")}</TableHead>
              <TableHead>{t("columns.dueDate")}</TableHead>
              <TableHead className="text-right">{t("columns.amount")}</TableHead>
              <TableHead className="text-right">{t("columns.paid")}</TableHead>
              <TableHead>{t("columns.status")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {instalments.map((i) => (
              <TableRow key={i.id} data-testid="instalment-row">
                <TableCell className="font-medium">{t("instalmentOf", { n: i.sequence, count })}</TableCell>
                <TableCell className="tabular-nums">{formatDate(i.dueDate)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatVnd(i.amountVnd)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatVnd(i.paidVnd)}</TableCell>
                <TableCell>
                  <Badge variant={PAID_BADGE[i.paid]}>{t(`paidStatus.${i.paid}`)}</Badge>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <ul className="flex flex-col gap-3 lg:hidden">
        {instalments.map((i) => (
          <li key={i.id} className="flex flex-col gap-1 rounded-md border p-3" data-testid="instalment-card">
            <span className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">{t("instalmentOf", { n: i.sequence, count })}</span>
              <Badge variant={PAID_BADGE[i.paid]}>{t(`paidStatus.${i.paid}`)}</Badge>
            </span>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
              <dt className="text-muted-foreground">{t("columns.dueDate")}</dt>
              <dd className="text-right tabular-nums">{formatDate(i.dueDate)}</dd>
              <dt className="text-muted-foreground">{t("columns.amount")}</dt>
              <dd className="text-right tabular-nums">{formatVnd(i.amountVnd)}</dd>
              <dt className="text-muted-foreground">{t("columns.paid")}</dt>
              <dd className="text-right tabular-nums">{formatVnd(i.paidVnd)}</dd>
            </dl>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** AC4: the schedule no longer adds up to the agreed price. */
export function ScheduleMismatchWarning({ agreedPriceVnd, scheduledVnd }: { agreedPriceVnd: number | null; scheduledVnd: number }) {
  const t = useTranslations("paymentSchedule");
  return (
    <div className="flex flex-col gap-1 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm" role="alert" data-testid="schedule-mismatch">
      <p className="font-semibold">{t("mismatchTitle")}</p>
      <p>{t("mismatchBody", { agreed: formatVnd(agreedPriceVnd), scheduled: formatVnd(scheduledVnd) })}</p>
    </div>
  );
}
