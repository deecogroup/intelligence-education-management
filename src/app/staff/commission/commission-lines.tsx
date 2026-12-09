import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { CommissionLineItem } from "@/features/commission/service";
import { formatDate } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";

// The commission lines of a month (issue #152): one card per line below lg (phone first), a table from
// lg up. The rate and fixed amount columns appear only when the service returned them (sales: only
// when the center shows them the commission rules, defaults row 160).
const kindVariant = { payment: "success", payment_void: "destructive", refund: "warning" } as const;

export function CommissionLines({ lines }: { lines: CommissionLineItem[] }) {
  const t = useTranslations("commission");
  const showRules = lines.some((l) => l.percentBp !== null || l.fixedVnd !== null);
  const rate = (l: CommissionLineItem) => (l.percentBp === null ? t("none") : t("rate", { percent: String(l.percentBp / 100).replace(".", ",") }));
  const fixed = (l: CommissionLineItem) => (l.fixedVnd === null ? t("none") : formatVnd(l.fixedVnd));
  return (
    <>
      <div className="hidden text-sm lg:block" data-testid="commission-lines-table">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("columns.date")}</TableHead>
              <TableHead>{t("columns.student")}</TableHead>
              <TableHead>{t("columns.kind")}</TableHead>
              <TableHead>{t("columns.receipt")}</TableHead>
              <TableHead className="text-right">{t("columns.base")}</TableHead>
              {showRules ? <TableHead className="text-right">{t("columns.rate")}</TableHead> : null}
              {showRules ? <TableHead className="text-right">{t("columns.fixed")}</TableHead> : null}
              <TableHead className="text-right">{t("columns.amount")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {lines.map((l) => (
              <TableRow key={l.id} data-testid="commission-line">
                <TableCell className="whitespace-nowrap">{formatDate(l.earnedOn)}</TableCell>
                <TableCell>
                  <div className="font-medium">{l.studentName || t("studentMovedAway")}</div>
                  <div className="text-xs text-muted-foreground">
                    {l.courseName} · {t(`enrolmentKinds.${l.enrolmentKind}`)}
                  </div>
                </TableCell>
                <TableCell>
                  <Badge variant={kindVariant[l.kind]}>{t(`kinds.${l.kind}`)}</Badge>
                </TableCell>
                <TableCell className="whitespace-nowrap">{l.receiptNumber ?? t("none")}</TableCell>
                <TableCell className="text-right whitespace-nowrap tabular-nums">{formatVnd(l.baseVnd)}</TableCell>
                {showRules ? <TableCell className="text-right whitespace-nowrap tabular-nums">{rate(l)}</TableCell> : null}
                {showRules ? <TableCell className="text-right whitespace-nowrap tabular-nums">{fixed(l)}</TableCell> : null}
                <TableCell className="text-right font-medium whitespace-nowrap tabular-nums" data-testid="commission-line-amount">
                  {formatVnd(l.amountVnd)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <ul className="flex flex-col gap-3 lg:hidden" data-testid="commission-lines-cards">
        {lines.map((l) => (
          <li key={l.id} className="min-w-0 rounded-lg border p-3" data-testid="commission-line-card">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="font-medium break-words">{l.studentName || t("studentMovedAway")}</div>
                <div className="text-xs break-words text-muted-foreground">
                  {l.courseName} · {t(`enrolmentKinds.${l.enrolmentKind}`)}
                </div>
              </div>
              <Badge variant={kindVariant[l.kind]}>{t(`kinds.${l.kind}`)}</Badge>
            </div>
            <dl className="mt-2 grid grid-cols-1 gap-1 text-sm">
              <Row label={t("columns.date")} value={formatDate(l.earnedOn)} />
              {l.receiptNumber ? <Row label={t("columns.receipt")} value={l.receiptNumber} /> : null}
              <Row label={t("columns.base")} value={formatVnd(l.baseVnd)} />
              {showRules ? <Row label={t("columns.rate")} value={rate(l)} /> : null}
              {showRules ? <Row label={t("columns.fixed")} value={fixed(l)} /> : null}
              <Row label={t("columns.amount")} value={formatVnd(l.amountVnd)} strong />
            </dl>
          </li>
        ))}
      </ul>
    </>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={strong ? "text-right font-semibold tabular-nums" : "text-right tabular-nums"}>{value}</dd>
    </div>
  );
}
