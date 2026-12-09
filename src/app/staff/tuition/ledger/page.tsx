import { DownloadIcon } from "lucide-react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ENROLMENT_STATUSES, LEDGER_STATUS_FILTERS } from "@/db/schema";
import { withTenant } from "@/db";
import {
  ENROLMENT_FILTER_ALL,
  enrolmentFilterValue,
  ledgerFilter,
  ledgerQuery,
  parseLedgerParams,
} from "@/features/tuition-ledger/params";
import { ledgerBranchIds, listLedgerFilterOptions } from "@/features/tuition-ledger/service";
import { requireStaff } from "@/lib/auth";
import { formatDate } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { checkPageAccess, getBranchScope, listAllowedBranches } from "@/lib/permissions";
import { listTuitionLedger, tuitionLedgerTotals } from "@/modules/records/ledger";
import { getTuitionOverdue } from "@/modules/records/overdue";
import { LedgerList } from "./ledger-list";

// Tuition ledger (issue #89): every enrolment with agreed price, paid, balance, status and next
// instalment, filterable, with totals of the filtered set and an Excel export. Office staff
// screen, desktop-first (a table), cards below lg. Owner, branch managers, accountants and sales
// of their branches; HR and teachers see a refusal (403, audited) before anything is looked up.
// Filters live in the URL (a plain GET form, so it works before JavaScript loads).
export default function TuitionLedgerPage({ searchParams }: PageProps<"/staff/tuition/ledger">) {
  return (
    <Suspense>
      <TuitionLedgerContent searchParams={searchParams} />
    </Suspense>
  );
}

const nativeSelect =
  "flex h-touch w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none md:h-10 md:text-sm";

async function TuitionLedgerContent({ searchParams }: Pick<PageProps<"/staff/tuition/ledger">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("tuitionLedger");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  const params = parseLedgerParams(await searchParams);
  // Before any lookup: HR and teachers, and a branch named in the URL that is not the user's, are
  // refused and audited (issue #6, AC6).
  if (!(await checkPageAccess(session, "read", "tuition", params.branchId))) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  // Without a branch in the URL, the switcher's choice applies; "all branches" = only the user's.
  const scope = await getBranchScope();
  const filter = ledgerFilter(params, ledgerBranchIds(session, params.branchId, scope.branchIds));
  const [branches, { page, totals, options, overdue }] = await Promise.all([
    listAllowedBranches(session),
    withTenant(session.ctx, async (tx) => {
      const page = await listTuitionLedger(tx, filter, params.cursor);
      return {
        page,
        totals: await tuitionLedgerTotals(tx, filter),
        options: await listLedgerFilterOptions(tx),
        // Overdue (issue #118 AC1): shown on the rows of this page, from the same rule as the overdue list.
        overdue: await getTuitionOverdue(tx, page.items.map((r) => r.enrolmentId)),
      };
    }),
  ]);
  const showBranch = session.branchIds.length > 1;
  const query = { ...params, dateProblem: undefined, branchProblem: undefined, cursor: undefined };
  const exportHref = `/api/tuition/ledger/export${ledgerQuery(query)}`;
  const filtered =
    params.branchId !== null ||
    params.status !== null ||
    enrolmentFilterValue(params) !== "" ||
    params.courseId !== null ||
    params.salespersonId !== null ||
    params.dueFrom !== null ||
    params.dueTo !== null;
  const totalItems: { key: string; label: string; value: string }[] = [
    { key: "rows", label: t("totals.rows"), value: String(totals.rowCount) },
    { key: "agreed", label: t("totals.agreedPrice"), value: formatVnd(totals.agreedPriceVnd) },
    { key: "paid", label: t("totals.paid"), value: formatVnd(totals.paidVnd) },
    { key: "outstanding", label: t("totals.outstanding"), value: formatVnd(totals.outstandingVnd) },
    { key: "credit", label: t("totals.credit"), value: formatVnd(totals.creditVnd) },
    { key: "balance", label: t("totals.balance"), value: formatVnd(totals.balanceVnd) },
  ];

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {heading}
        <Button asChild variant="outline">
          <a href={exportHref} data-testid="ledger-export">
            <DownloadIcon aria-hidden />
            {t("exportButton")}
          </a>
        </Button>
      </div>
      <p className="text-sm text-muted-foreground">{t("intro")}</p>
      <form
        method="get"
        action="/staff/tuition/ledger"
        role="search"
        aria-label={t("filters.label")}
        className="grid grid-cols-2 gap-3 lg:grid-cols-4"
        data-testid="ledger-filters"
      >
        {showBranch ? (
          <div className="col-span-2 flex flex-col gap-1.5 lg:col-span-1">
            <Label htmlFor="ledger-branch">{t("filters.branch")}</Label>
            <select id="ledger-branch" name="branch" defaultValue={params.branchId ?? ""} className={nativeSelect}>
              <option value="">{t("filters.branchAny")}</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        <div className="col-span-2 flex flex-col gap-1.5 lg:col-span-1">
          <Label htmlFor="ledger-status">{t("filters.status")}</Label>
          <select id="ledger-status" name="status" defaultValue={params.status ?? ""} className={nativeSelect}>
            <option value="">{t("filters.any")}</option>
            {LEDGER_STATUS_FILTERS.map((s) => (
              <option key={s} value={s}>
                {t(`tuitionStatus.${s}`)}
              </option>
            ))}
          </select>
        </div>
        <div className="col-span-2 flex flex-col gap-1.5 lg:col-span-1">
          <Label htmlFor="ledger-enrolment">{t("filters.enrolmentStatus")}</Label>
          <select id="ledger-enrolment" name="enrolment" defaultValue={enrolmentFilterValue(params)} className={nativeSelect}>
            {/* The empty value is the default set (DEFAULT_LEDGER_ENROLMENT_STATUSES). */}
            <option value="">{t("enrolmentStatus.active")}</option>
            {ENROLMENT_STATUSES.filter((s) => s !== "active").map((s) => (
              <option key={s} value={s}>
                {t(`enrolmentStatus.${s}`)}
              </option>
            ))}
            <option value={ENROLMENT_FILTER_ALL}>{t("filters.enrolmentAll")}</option>
          </select>
        </div>
        <div className="col-span-2 flex flex-col gap-1.5 lg:col-span-1">
          <Label htmlFor="ledger-course">{t("filters.course")}</Label>
          <select id="ledger-course" name="course" defaultValue={params.courseId ?? ""} className={nativeSelect}>
            <option value="">{t("filters.any")}</option>
            {options.courses.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        <div className="col-span-2 flex flex-col gap-1.5 lg:col-span-1">
          <Label htmlFor="ledger-salesperson">{t("filters.salesperson")}</Label>
          <select id="ledger-salesperson" name="salesperson" defaultValue={params.salespersonId ?? ""} className={nativeSelect}>
            <option value="">{t("filters.any")}</option>
            {options.salespeople.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="ledger-from">{t("filters.dueFrom")}</Label>
          <Input id="ledger-from" name="from" inputMode="numeric" placeholder={t("filters.datePlaceholder")} defaultValue={params.dueFrom ? formatDate(params.dueFrom) : ""} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="ledger-to">{t("filters.dueTo")}</Label>
          <Input id="ledger-to" name="to" inputMode="numeric" placeholder={t("filters.datePlaceholder")} defaultValue={params.dueTo ? formatDate(params.dueTo) : ""} />
        </div>
        <div className="col-span-2 flex items-end gap-2 lg:col-span-1">
          <Button type="submit">{t("filters.apply")}</Button>
          {filtered ? (
            <Button asChild variant="outline">
              <Link href="/staff/tuition/ledger">{t("filters.clear")}</Link>
            </Button>
          ) : null}
        </div>
      </form>
      {params.branchProblem ? (
        <p role="alert" className="text-sm text-destructive" data-testid="ledger-branch-problem">
          {t("filters.branchProblem")}
        </p>
      ) : null}
      {params.dateProblem ? (
        <p role="alert" className="text-sm text-destructive" data-testid="ledger-date-problem">
          {t("filters.dateProblem")}
        </p>
      ) : null}

      <section aria-label={t("totals.label")} data-testid="ledger-totals">
        <dl className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
          {totalItems.map((i) => (
            <div key={i.key} className="min-w-0 rounded-lg border p-3">
              <dt className="text-xs text-muted-foreground">{i.label}</dt>
              <dd className="text-base font-semibold break-words tabular-nums" data-testid={`ledger-total-${i.key}`}>
                {i.value}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      {page.items.length === 0 ? (
        filtered || params.cursor ? (
          <EmptyState title={t("noResults.title")} description={t("noResults.description")} />
        ) : (
          <EmptyState title={t("empty.title")} description={t("empty.description")} />
        )
      ) : (
        <LedgerList rows={page.items} showBranch={showBranch} overdue={Object.fromEntries([...overdue].map(([id, o]) => [id, { daysOverdue: o.daysOverdue, overdueVnd: o.overdueVnd }]))} />
      )}

      {page.nextCursor || params.cursor ? (
        <nav className="flex flex-wrap gap-2" aria-label={t("title")}>
          {params.cursor ? (
            <Button asChild variant="outline">
              <Link href={`/staff/tuition/ledger${ledgerQuery(query)}`}>{t("firstPage")}</Link>
            </Button>
          ) : null}
          {page.nextCursor ? (
            <Button asChild variant="outline">
              <Link href={`/staff/tuition/ledger${ledgerQuery({ ...query, after: page.nextCursor })}`} data-testid="ledger-next">
                {t("nextPage")}
              </Link>
            </Button>
          ) : null}
        </nav>
      ) : null}
    </div>
  );
}
