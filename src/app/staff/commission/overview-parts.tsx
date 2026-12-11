import Link from "next/link";
import { useTranslations } from "next-intl";
import { changeText, compactVnd, type PeriodChange } from "@/components/charts/figures";
import { cn } from "@/lib/utils";

// Shared pieces of the commission overview (issue #325, docs/specs/reports.md): figure cards with the change against
// the previous month, the compact money form and the folded tables. Server components, no client state.
const number = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 1 });

/** Money for charts and change lines: compact (`12,5 triệu`); the full amount always goes in the accessible name or the table. */
export function useShortVnd(): (n: number) => string {
  const t = useTranslations("commission.charts");
  return (n) => {
    const c = compactVnd(n);
    const text = t(`compact.${c.unit}`, { value: number.format(Math.abs(c.value)) });
    return n < 0 ? `−${text}` : text;
  };
}

/** The change against the previous month: a sign with words and numbers; "Kỳ trước: 0" without a percentage when the previous figure is 0. */
export function ChangeLine({ change, short, full, testId }: { change: PeriodChange; short: (n: number) => string; full: (n: number) => string; testId: string }) {
  const t = useTranslations("commission.charts");
  const c = changeText(change);
  let line: React.ReactNode;
  if (c.kind === "previousZero") line = t("previousZero");
  else if (c.kind === "none") line = t("changeNone");
  else {
    const msg = (v: string) => t(c.kind === "up" ? "changeUp" : "changeDown", { change: v, percent: c.percent });
    line = (
      <>
        <span aria-hidden="true">
          {c.kind === "up" ? "▲ " : "▼ "}
          {msg(short(c.change))}
        </span>
        <span className="sr-only">{msg(full(c.change))}</span>
      </>
    );
  }
  return (
    <div className="text-xs text-muted-foreground" data-testid={testId}>
      {line}
    </div>
  );
}

/** One figure: title, the amount, the change, optional detail lines. `href` makes the title a link to the rows behind it (null: plain text). */
export function FigureCard({
  title,
  value,
  valueTestId,
  change,
  changeShort,
  changeFull,
  details,
  href,
  testId,
  large = false,
}: {
  title: string;
  value: string;
  valueTestId?: string;
  change?: PeriodChange;
  changeShort?: (n: number) => string;
  changeFull?: (n: number) => string;
  details?: React.ReactNode;
  href?: string | null;
  testId: string;
  large?: boolean;
}) {
  const heading = href ? (
    <Link href={href} className="inline-flex min-h-touch items-center text-sm text-muted-foreground underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-0" data-testid={`${testId}-link`}>
      {title}
    </Link>
  ) : (
    <div className="text-sm text-muted-foreground">{title}</div>
  );
  return (
    <div className="flex min-w-0 flex-col gap-1.5 rounded-lg border bg-card p-3 lg:p-4" data-testid={testId}>
      {heading}
      <div className={cn("font-semibold break-words tabular-nums", large ? "text-2xl" : "text-lg")} data-testid={valueTestId}>
        {value}
      </div>
      {change && changeShort && changeFull ? <ChangeLine change={change} short={changeShort} full={changeFull} testId={`${testId}-change`} /> : null}
      {details}
    </div>
  );
}

const CELL = "px-3 py-2 text-left align-top tabular-nums";

export function DataTable({ caption, head, children, testId }: { caption: string; head: string[]; children: React.ReactNode; testId: string }) {
  return (
    <div className="overflow-x-auto rounded-lg border" data-testid={testId}>
      <table className="w-full text-sm">
        <caption className="px-3 py-2 text-left font-semibold">{caption}</caption>
        <thead className="bg-muted/50 text-xs text-muted-foreground">
          <tr>
            {head.map((h) => (
              <th key={h} scope="col" className={`${CELL} font-medium`}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y">{children}</tbody>
      </table>
    </div>
  );
}
export const TABLE_CELL = CELL;

/** The folded tables: in the page (not loaded on demand), closed, keyboard reachable. */
export function Folded({ id, testId, children }: { id: string; testId: string; children: React.ReactNode }) {
  const t = useTranslations("commission.charts");
  return (
    <details id={id} className="group scroll-mt-4" data-testid={testId}>
      <summary className="inline-flex min-h-touch cursor-pointer items-center rounded-md border px-4 text-sm font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-10">
        {t("showTable")}
      </summary>
      <div className="mt-4 flex flex-col gap-6">{children}</div>
    </details>
  );
}
