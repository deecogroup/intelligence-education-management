import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

// Period presets and branch picker of a report dashboard (docs/design/report-dashboards.md section 1): one compact
// bar under the title. The presets are plain links (so a preset is one tap and works without JavaScript); the
// branch picker is a native select in a GET form with a small apply button next to it; other URL parameters
// (hide=, month=) are carried through as hidden inputs and in every preset link. Server component.
export const PRESET_MONTHS = [1, 3, 6, 12] as const;
export type PresetMonths = (typeof PRESET_MONTHS)[number];
export type Preset = {
  key: string;
  label: string;
  href: string;
  active: boolean;
};

/** Builds `path?a=1&b=2` from the defined values; `undefined`, `null` and empty strings are dropped, so a link never carries an empty parameter. */
export function filterHref(path: string, params: Record<string, string | number | null | undefined>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
  const s = q.toString();
  return s ? `${path}?${s}` : path;
}

/** One preset per entry of `PRESET_MONTHS` (this month, 3, 6, 12 months); `labels` come from the i18n files. `active` is the current `months`. */
export function periodPresets(path: string, params: Record<string, string | number | null | undefined>, active: number | null, labels: Record<PresetMonths, string>, param = "months"): Preset[] {
  return PRESET_MONTHS.map((m) => ({
    key: String(m),
    label: labels[m],
    href: filterHref(path, { ...params, [param]: m }),
    active: active === m,
  }));
}

export type BranchOption = { id: string; name: string };
/** A single-period select (a report that works on one month end has no presets): a native select in the same GET form. */
export type PeriodSelect = {
  label: string;
  name: string;
  value: string;
  options: { value: string; label: string }[];
};

const SELECT_CLASS = "h-touch min-w-0 max-w-48 rounded-md border border-input bg-background px-2 text-sm focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none max-sm:min-w-36 max-sm:flex-1 lg:h-9 pointer-coarse:h-touch";

export function FilterBar({
  action,
  label,
  presets,
  presetsLabel,
  branch,
  month,
  period,
  extra,
  hidden,
  actions,
  applyLabel,
  testId,
}: {
  /** Path of the report (the form's GET target). */
  action: string;
  /** Accessible name of the whole bar. */
  label: string;
  /** Omitted by a report of one month end (earned and outstanding), which has the `month` select instead. */
  presets?: Preset[];
  presetsLabel?: string;
  /** Rendered only for users who may see more than one branch. */
  branch?: {
    label: string;
    allLabel: string;
    value: string | null;
    options: BranchOption[];
  };
  /** A month (or other single period) select next to the branch picker; `presets` may then be omitted or empty. */
  period?: PeriodSelect;
  /** Same select under the `f-month` id, for a report that works on one month end (reports.md section 1a). */
  month?: PeriodSelect;
  /** A second single-choice select after the period (the branch comparison's figure selector); `id` is `<testId>-extra`. */
  extra?: PeriodSelect;
  /** Parameters to keep when the form is submitted (hide=, months=). */
  hidden?: Record<string, string | number | null | undefined>;
  /** Right-aligned slot: the export button. */
  actions?: ReactNode;
  applyLabel: string;
  testId: string;
}) {
  const select = period ?? month;
  const selectId = `${testId}-${period ? "period" : "month"}`;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border bg-card p-2 shadow-sm lg:p-3" role="search" aria-label={label} data-testid={testId}>
      {presets && presets.length > 0 ? (
        <nav aria-label={presetsLabel} className="min-w-0 max-sm:w-full">
          <ul className="flex gap-1 rounded-lg bg-muted p-1">
            {presets.map((p) => (
              <li key={p.key} className="max-sm:flex-1">
                <Link
                  href={p.href}
                  aria-current={p.active ? "true" : undefined}
                  data-testid={`${testId}-preset-${p.key}`}
                  className={cn(
                    "inline-flex min-h-touch min-w-touch items-center justify-center rounded-md px-2 text-sm max-sm:w-full sm:px-3 font-medium whitespace-nowrap focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-8",
                    p.active ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {p.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      ) : null}
      {branch || select || extra ? (
        <form method="get" action={action} className="flex min-w-0 flex-wrap items-center gap-2 max-sm:w-full" data-testid={`${testId}-branch-form`}>
          {Object.entries(hidden ?? {}).map(([k, v]) => (v === undefined || v === null || v === "" ? null : <input key={k} type="hidden" name={k} value={String(v)} />))}
          {select ? (
            <>
              <label htmlFor={selectId} className="sr-only">
                {select.label}
              </label>
              <select id={selectId} name={select.name} defaultValue={select.value} className={SELECT_CLASS}>
                {select.options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </>
          ) : null}
          {extra ? (
            <>
              <label htmlFor={`${testId}-extra`} className="sr-only">
                {extra.label}
              </label>
              <select id={`${testId}-extra`} name={extra.name} defaultValue={extra.value} className={cn(SELECT_CLASS, "max-w-80 max-sm:max-w-full max-sm:basis-full")}>
                {extra.options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            </>
          ) : null}
          {branch ? (
            <>
              <label htmlFor={`${testId}-branch`} className="sr-only">
                {branch.label}
              </label>
              <select id={`${testId}-branch`} name="branch" defaultValue={branch.value ?? ""} className={SELECT_CLASS}>
                <option value="">{branch.allLabel}</option>
                {branch.options.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </>
          ) : null}
          <button type="submit" className="inline-flex h-touch items-center rounded-md border px-3 text-sm font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:h-9 pointer-coarse:h-touch">
            {applyLabel}
          </button>
        </form>
      ) : null}
      {actions ? <div className="ml-auto flex items-center gap-2">{actions}</div> : null}
    </div>
  );
}

/** Title block of a dashboard: h1, one short subtitle line, the as-of line (the only caption kept on the page). */
export function DashboardHeader({ title, subtitle, asOf, testId }: { title: string; subtitle?: string; asOf?: string; testId?: string }) {
  return (
    <header className="flex flex-col gap-0.5" data-testid={testId}>
      <h1 className="text-xl font-semibold lg:text-2xl">{title}</h1>
      {subtitle ? <p className="text-sm text-muted-foreground">{subtitle}</p> : null}
      {asOf ? <p className="text-xs text-muted-foreground">{asOf}</p> : null}
    </header>
  );
}
