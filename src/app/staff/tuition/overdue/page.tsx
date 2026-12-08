import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Label } from "@/components/ui/label";
import { withTenant } from "@/db";
import { OVERDUE_AGE_BUCKETS } from "@/modules/records/overdue-params";
import { overdueQuery, parseOverdueParams } from "@/features/follow-ups/params";
import { ledgerBranchIds } from "@/features/tuition-ledger/service";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess, getBranchScope, listAllowedBranches } from "@/lib/permissions";
import { listOverdue } from "@/modules/records";
import { OverdueList } from "./overdue-list";

// Overdue list (issue #118): active enrolments with an unpaid instalment past its due date plus
// the grace period (defaults row 4), oldest first, with amount, days overdue, salesperson and the
// last contact note; filters for branch and age (0-7, 8-30, more than 30 days). Office staff
// screen, desktop-first (a table), cards below lg. Owner, branch managers and accountants see
// their branches; sales see only the students with a follow-up task assigned to them (defaults
// row 118). HR and teachers see a refusal (403, audited) before anything is looked up. Filters
// live in the URL (a plain GET form, so it works before JavaScript loads).
export default function OverduePage({ searchParams }: PageProps<"/staff/tuition/overdue">) {
  return (
    <Suspense>
      <OverdueContent searchParams={searchParams} />
    </Suspense>
  );
}

const nativeSelect =
  "flex h-touch w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none md:h-10 md:text-sm";

async function OverdueContent({ searchParams }: Pick<PageProps<"/staff/tuition/overdue">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("overdueList");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  const params = parseOverdueParams(await searchParams);
  // Before any lookup: HR and teachers, and a branch named in the URL that is not the user's, are
  // refused and audited (issue #6, AC7).
  if (!(await checkPageAccess(session, "read", "tuition", params.branchId))) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const scope = await getBranchScope();
  const branchIds = ledgerBranchIds(session, params.branchId, scope.branchIds);
  const [branches, page] = await Promise.all([
    listAllowedBranches(session),
    withTenant(session.ctx, (tx) => listOverdue(tx, { branchIds, bucket: params.bucket }, params.cursor)),
  ]);
  const showBranch = session.branchIds.length > 1;
  const query = { branchId: params.branchId, bucket: params.bucket };
  const filtered = params.branchId !== null || params.bucket !== null;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      {heading}
      <p className="text-sm text-muted-foreground">{session.role === "sales" ? t("introSales") : t("intro")}</p>
      <form
        method="get"
        action="/staff/tuition/overdue"
        role="search"
        aria-label={t("filters.label")}
        className="grid grid-cols-2 gap-3 lg:grid-cols-4"
        data-testid="overdue-filters"
      >
        {showBranch ? (
          <div className="col-span-2 flex flex-col gap-1.5 lg:col-span-1">
            <Label htmlFor="overdue-branch">{t("filters.branch")}</Label>
            <select id="overdue-branch" name="branch" defaultValue={params.branchId ?? ""} className={nativeSelect}>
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
          <Label htmlFor="overdue-age">{t("filters.age")}</Label>
          <select id="overdue-age" name="age" defaultValue={params.bucket ?? ""} className={nativeSelect}>
            <option value="">{t("filters.ageAny")}</option>
            {OVERDUE_AGE_BUCKETS.map((b) => (
              <option key={b} value={b}>
                {t(`buckets.${b}`)}
              </option>
            ))}
          </select>
        </div>
        <div className="col-span-2 flex items-end gap-2 lg:col-span-1">
          <Button type="submit">{t("filters.apply")}</Button>
          {filtered ? (
            <Button asChild variant="outline">
              <Link href="/staff/tuition/overdue">{t("filters.clear")}</Link>
            </Button>
          ) : null}
        </div>
      </form>
      {params.branchProblem ? (
        <p role="alert" className="text-sm text-destructive" data-testid="overdue-branch-problem">
          {t("filters.branchProblem")}
        </p>
      ) : null}

      {page.items.length === 0 ? (
        filtered || params.cursor ? (
          <EmptyState title={t("noResults.title")} description={t("noResults.description")} />
        ) : (
          <EmptyState title={t("empty.title")} description={t("empty.description")} />
        )
      ) : (
        <OverdueList rows={page.items} showBranch={showBranch} />
      )}

      {page.nextCursor || params.cursor ? (
        <nav className="flex flex-wrap gap-2" aria-label={t("title")}>
          {params.cursor ? (
            <Button asChild variant="outline">
              <Link href={`/staff/tuition/overdue${overdueQuery(query)}`}>{t("firstPage")}</Link>
            </Button>
          ) : null}
          {page.nextCursor ? (
            <Button asChild variant="outline">
              <Link href={`/staff/tuition/overdue${overdueQuery({ ...query, after: page.nextCursor })}`} data-testid="overdue-next">
                {t("nextPage")}
              </Link>
            </Button>
          ) : null}
        </nav>
      ) : null}
    </div>
  );
}
