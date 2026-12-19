import Link from "next/link";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DISCOUNT_TYPES, type PromotionFigures, type PromotionRow, type PromotionUse } from "@/features/promotion-reports/model";
import type { DiscountDetail, ReferralDetail } from "@/features/promotion-reports/service";
import { formatDate } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";

// Reports > Promotions, the folded tables (issue #166) and the lists behind the charts. Each table is a real table from
// lg up and one card per row below, so nothing scrolls sideways at 375 px. Exact amounts live here; the charts show compact ones.
type Col<R> = { key: string; label: string; cell: (r: R) => ReactNode; className?: string };

function Rows<R extends { id: string }>({ rows, cols, name, testId, total }: { rows: R[]; cols: Col<R>[]; name: (r: R) => ReactNode; testId: string; total?: { label: string; row: R } }) {
  const t = useTranslations("promotionReport");
  const all = total ? [...rows, total.row] : rows;
  return (
    <>
      <div className="hidden text-sm lg:block [&_td]:px-1.5 [&_th]:px-1.5" data-testid={`${testId}-table`}>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{cols[0].label}</TableHead>
              {cols.slice(1).map((c) => (
                <TableHead key={c.key} className={`${c.className ?? ""} whitespace-normal`}>
                  {c.label}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {all.map((r) => {
              const isTotal = total !== undefined && r === total.row;
              return (
                <TableRow key={r.id} data-testid={isTotal ? `${testId}-total-row` : `${testId}-row`} className={isTotal ? "font-semibold" : undefined}>
                  <TableCell className="min-w-28">{isTotal ? total.label : name(r)}</TableCell>
                  {cols.slice(1).map((c) => (
                    <TableCell key={c.key} className={c.className ?? "whitespace-nowrap tabular-nums"} data-testid={isTotal ? `${testId}-total-${c.key}` : undefined}>
                      {c.cell(r)}
                    </TableCell>
                  ))}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      <ul className="flex flex-col gap-3 lg:hidden" data-testid={`${testId}-cards`}>
        {all.map((r) => {
          const isTotal = total !== undefined && r === total.row;
          return (
            <li key={r.id} className="min-w-0 rounded-lg border p-3" data-testid={`${testId}-card`}>
              <div className="font-medium break-words">{isTotal ? total.label : name(r)}</div>
              <dl className="mt-2 grid grid-cols-1 gap-1 text-sm">
                {cols.slice(1).map((c) => (
                  <div key={c.key} className="flex justify-between gap-3">
                    <dt className="text-muted-foreground">{c.label}</dt>
                    <dd className="text-right tabular-nums">{c.cell(r)}</dd>
                  </div>
                ))}
              </dl>
            </li>
          );
        })}
      </ul>
      {rows.length === 0 ? <p className="text-sm text-muted-foreground">{t("tables.none")}</p> : null}
    </>
  );
}

const rowId = (r: PromotionRow) => `${r.month}-${r.branchId ?? "all"}`;
type WithId<R> = R & { id: string };
const withId = (rows: PromotionRow[]): WithId<PromotionRow>[] => rows.map((r) => ({ ...r, id: rowId(r) }));

function Section({ id, title, intro, children }: { id: string; title: string; intro?: string; children: ReactNode }) {
  return (
    <section aria-labelledby={`promo-${id}-title`} className="flex flex-col gap-3" data-testid={`promo-section-${id}`}>
      <h2 id={`promo-${id}-title`} className="text-lg font-semibold">
        {title}
      </h2>
      {intro ? <p className="text-sm text-muted-foreground">{intro}</p> : null}
      {children}
    </section>
  );
}

export function PromotionTables({ rows, total, promotions, currentMonth }: { rows: PromotionRow[]; total: PromotionFigures; promotions: PromotionUse[]; currentMonth: string }) {
  const t = useTranslations("promotionReport");
  const monthText = (m: string) => t("monthLabel", { month: Number(m.slice(5)), year: m.slice(0, 4) });
  const name = (r: PromotionRow) => (
    <>
      <div className="font-medium">{monthText(r.month)}</div>
      <div className="text-xs text-muted-foreground">{r.branchId === null ? t("allBranches") : r.branchName}</div>
      {r.month === currentMonth ? <div className="text-xs text-muted-foreground">{t("monthOpenNote")}</div> : null}
    </>
  );
  const totalRow = { ...total, id: "total", month: "", branchId: null, branchName: "" } as WithId<PromotionRow>;
  const money = (n: number) => formatVnd(n);
  const right = "text-right whitespace-nowrap tabular-nums";
  const discountCols: Col<PromotionFigures>[] = [
    { key: "month", label: t("columns.month"), cell: () => null },
    ...DISCOUNT_TYPES.map((ty): Col<PromotionFigures> => ({ key: ty, label: t(`types.${ty}`), cell: (f) => money(f.byTypeVnd[ty]), className: right })),
    { key: "discountVnd", label: t("columns.discountVnd"), cell: (f) => money(f.discountVnd), className: right },
    { key: "discountCount", label: t("columns.discountCount"), cell: (f) => String(f.discountCount), className: right },
  ];
  const referralCols: Col<PromotionFigures>[] = [
    { key: "month", label: t("columns.month"), cell: () => null },
    { key: "recorded", label: t("columns.recorded"), cell: (f) => String(f.recorded), className: right },
    { key: "enrolled", label: t("columns.enrolled"), cell: (f) => String(f.enrolled), className: right },
    { key: "rewarded", label: t("columns.rewarded"), cell: (f) => String(f.rewarded), className: right },
    { key: "rewardValue", label: t("columns.rewardValue"), cell: (f) => money(f.rewardValueVnd), className: right },
  ];
  const promoRows = [...promotions].sort((a, b) => b.timesUsed - a.timesUsed || (a.name ?? "").localeCompare(b.name ?? "", "vi") || ((a.promotionId ?? "") < (b.promotionId ?? "") ? -1 : 1)).map((p) => ({ ...p, id: p.promotionId ?? "unknown" }));
  const promoTotal = { id: "total", promotionId: null, name: null, kind: "promotion" as const, timesUsed: promoRows.reduce((n, p) => n + p.timesUsed, 0), amountVnd: promoRows.reduce((n, p) => n + p.amountVnd, 0) };
  const promoCols: Col<(typeof promoRows)[number]>[] = [
    { key: "promotion", label: t("columns.promotion"), cell: () => null },
    { key: "type", label: t("columns.type"), cell: (p) => t(`types.${p.kind}`), className: "whitespace-nowrap" },
    { key: "timesUsed", label: t("columns.timesUsed"), cell: (p) => String(p.timesUsed), className: right },
    { key: "totalDiscount", label: t("columns.totalDiscount"), cell: (p) => money(p.amountVnd), className: right },
  ];
  return (
    <>
      <Section id="discounts" title={t("tables.discountsTitle")}>
        <Rows rows={withId(rows)} cols={discountCols as Col<WithId<PromotionRow>>[]} name={name} testId="promo-discounts" total={{ label: t("tables.totalRow"), row: totalRow }} />
      </Section>
      <Section id="referrals" title={t("tables.referralsTitle")} intro={t("tables.referralsIntro")}>
        <Rows rows={withId(rows)} cols={referralCols as Col<WithId<PromotionRow>>[]} name={name} testId="promo-referrals" total={{ label: t("tables.totalRow"), row: totalRow }} />
      </Section>
      <Section id="promotions" title={t("tables.promotionsTitle")} intro={t("tables.promotionsIntro")}>
        <Rows rows={promoRows} cols={promoCols} name={(p) => <span className="font-medium">{p.name ?? t("promotionUnknown")}</span>} testId="promo-uses" total={promoRows.length ? { label: t("tables.totalRow"), row: promoTotal } : undefined} />
      </Section>
    </>
  );
}

type StudentCell = { studentId: string | null; studentName: string; studentCode: string; branchName: string };

function Student({ r, showBranch }: { r: StudentCell; showBranch: boolean }) {
  const t = useTranslations("promotionReport");
  const code = showBranch ? t("details.codeBranch", { code: r.studentCode, branch: r.branchName }) : r.studentCode;
  return (
    <>
      {r.studentId && r.studentName ? (
        <Link href={`/staff/students/${r.studentId}`} aria-label={t("details.openStudent", { name: r.studentName })} className="font-medium underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none">
          {r.studentName}
        </Link>
      ) : (
        <span className="font-medium">{r.studentName || "–"}</span>
      )}
      <div className="text-xs text-muted-foreground">{code}</div>
    </>
  );
}

function Detail<R extends { id: string }>({ id, title, rows, truncated, cols, student, exportHref }: { id: string; title: string; rows: R[]; truncated: boolean; cols: Col<R>[]; student: (r: R) => ReactNode; exportHref: string }) {
  const t = useTranslations("promotionReport");
  return (
    <section id={`promo-detail-${id}`} aria-labelledby={`promo-detail-${id}-title`} className="flex scroll-mt-4 flex-col gap-3" data-testid={`promo-detail-${id}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={`promo-detail-${id}-title`} className="text-lg font-semibold">
          {title}
        </h2>
        <a href={exportHref} className="inline-flex min-h-touch items-center text-sm font-medium text-primary-text underline-offset-2 hover:underline lg:min-h-8" data-testid={`promo-export-${id}`}>
          {t("details.exportThis")}
        </a>
      </div>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("details.none")}</p>
      ) : (
        <>
          <div className="hidden lg:block [&_td]:px-2 [&_th]:px-2">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("columns.studentName")}</TableHead>
                  {cols.map((c) => (
                    <TableHead key={c.key}>{c.label}</TableHead>
                  ))}
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.id} data-testid={`promo-detail-row-${id}`}>
                    <TableCell>{student(r)}</TableCell>
                    {cols.map((c) => (
                      <TableCell key={c.key} className="whitespace-nowrap tabular-nums">
                        {c.cell(r)}
                      </TableCell>
                    ))}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <ul className="flex flex-col gap-3 lg:hidden">
            {rows.map((r) => (
              <li key={r.id} className="min-w-0 rounded-lg border p-3" data-testid={`promo-detail-card-${id}`}>
                <div className="break-words">{student(r)}</div>
                <dl className="mt-2 grid grid-cols-1 gap-1 text-sm">
                  {cols.map((c) => (
                    <div key={c.key} className="flex justify-between gap-3">
                      <dt className="text-muted-foreground">{c.label}</dt>
                      <dd className="text-right tabular-nums">{c.cell(r)}</dd>
                    </div>
                  ))}
                </dl>
              </li>
            ))}
          </ul>
        </>
      )}
      {truncated ? <p className="text-sm text-muted-foreground">{t("details.truncated", { count: rows.length })}</p> : null}
    </section>
  );
}

export function PromotionDetails({ discounts, referrals, truncated, showBranch, exportHrefs }: { discounts: DiscountDetail[] | null; referrals: ReferralDetail[] | null; truncated: { discounts: boolean; referrals: boolean }; showBranch: boolean; exportHrefs: { discounts: string; referrals: string } }) {
  const t = useTranslations("promotionReport");
  return (
    <>
      {discounts ? (
        <Detail
          id="discounts"
          title={t("details.discountsTitle")}
          rows={discounts}
          truncated={truncated.discounts}
          exportHref={exportHrefs.discounts}
          student={(r) => <Student r={r} showBranch={showBranch} />}
          cols={[
            { key: "date", label: t("columns.date"), cell: (r) => formatDate(r.savedOn) },
            { key: "course", label: t("columns.course"), cell: (r) => r.courseName, className: "" },
            { key: "type", label: t("columns.type"), cell: (r) => t(`types.${r.type}`), className: "" },
            { key: "source", label: t("columns.source"), cell: (r) => r.sourceName ?? "–", className: "" },
            { key: "amount", label: t("columns.amount"), cell: (r) => formatVnd(r.amountVnd) },
          ]}
        />
      ) : null}
      {referrals ? (
        <Detail
          id="referrals"
          title={t("details.referralsTitle")}
          rows={referrals}
          truncated={truncated.referrals}
          exportHref={exportHrefs.referrals}
          student={(r) => <Student r={r} showBranch={showBranch} />}
          cols={[
            { key: "date", label: t("columns.date"), cell: (r) => formatDate(r.recordedOn) },
            { key: "enrolled", label: t("columns.enrolled"), cell: (r) => (r.enrolled ? t("details.yes") : t("details.no")) },
            { key: "rewarded", label: t("columns.rewarded"), cell: (r) => (r.rewarded ? t("details.yes") : t("details.no")) },
            { key: "reward", label: t("columns.reward"), cell: (r) => (r.rewardKind ? `${t(`rewardKind.${r.rewardKind}`)}${r.rewardValueVnd ? ` · ${formatVnd(r.rewardValueVnd)}` : ""}` : "–"), className: "" },
          ]}
        />
      ) : null}
    </>
  );
}
