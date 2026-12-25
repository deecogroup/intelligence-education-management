import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { z } from "zod";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Label } from "@/components/ui/label";
import { withTenant } from "@/db";
import { RETURNS_DAYS_AHEAD, RETURNS_DAYS_BACK } from "@/features/pauses/form";
import { listPauseReturns } from "@/features/pauses/service";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess, listAllowedBranches } from "@/lib/permissions";
import { PauseReturnList } from "./pause-return-list";

// Students returning from a pause (issue #123 AC3, defaults row 139): pauses ending from 7 days ago
// to 14 days ahead, by end date, with where each student goes back to: their class and its next
// session, or an alert when the class has no session left or there is no class. Nothing is sent and
// no task is created: the branch manager places the student. Owner, branch managers and
// accountants of their branches; sales, HR and teachers see a refusal (403, audited) before anything
// is looked up. The branch filter lives in the URL (a plain GET form).
export default function PauseReturnsPage({ searchParams }: PageProps<"/staff/tuition/pause-returns">) {
  return (
    <Suspense>
      <PauseReturnsContent searchParams={searchParams} />
    </Suspense>
  );
}

const nativeSelect =
  "flex h-touch w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none md:h-10 md:text-sm";

async function PauseReturnsContent({ searchParams }: Pick<PageProps<"/staff/tuition/pause-returns">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("pauseReturns");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  const raw = await searchParams;
  const typed = (Array.isArray(raw.branch) ? raw.branch[0] : raw.branch)?.trim() ?? "";
  const parsedBranch = z.uuid().safeParse(typed);
  const branchId = parsedBranch.success ? parsedBranch.data.toLowerCase() : null;
  // Before any lookup: sales, HR and teachers, and a branch named in the URL that is not the user's, are refused and audited.
  if (!(await checkPageAccess(session, "read", "pauses", branchId))) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const [branches, result] = await Promise.all([
    listAllowedBranches(session),
    withTenant(session.ctx, (tx) => listPauseReturns({ tx }, session, branchId ? { branchId } : {})),
  ]);
  if (!result.ok) return <ForbiddenState />;
  const { items, timeZone } = result.data;
  const showBranch = session.branchIds.length > 1;
  const alerts = items.filter((i) => i.alert).length;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      {heading}
      <details className="group text-sm text-muted-foreground" data-testid="pause-returns-help">
        <summary className="inline-flex min-h-touch cursor-pointer items-center gap-1 rounded-md text-primary-text underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-8">
          <span aria-hidden className="inline-flex size-4 items-center justify-center rounded-full border border-current text-[10px] leading-none font-semibold">
            i
          </span>
          {t("help")}
        </summary>
        <p className="pt-1">{t("intro", { back: RETURNS_DAYS_BACK, ahead: RETURNS_DAYS_AHEAD })}</p>
      </details>
      {showBranch ? (
        <form method="get" action="/staff/tuition/pause-returns" role="search" aria-label={t("filters.label")} className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="pause-returns-filters">
          <div className="col-span-2 flex flex-col gap-1.5 lg:col-span-1">
            <Label htmlFor="pause-returns-branch">{t("filters.branch")}</Label>
            <select id="pause-returns-branch" name="branch" defaultValue={branchId ?? ""} className={nativeSelect}>
              <option value="">{t("filters.branchAny")}</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
          <div className="col-span-2 flex items-end gap-2 lg:col-span-1">
            <Button type="submit">{t("filters.apply")}</Button>
            {branchId ? (
              <Button asChild variant="outline">
                <Link href="/staff/tuition/pause-returns">{t("filters.clear")}</Link>
              </Button>
            ) : null}
          </div>
        </form>
      ) : null}
      {typed !== "" && branchId === null ? (
        <p role="alert" className="text-sm text-destructive" data-testid="pause-returns-branch-problem">
          {t("filters.branchProblem")}
        </p>
      ) : null}
      {alerts > 0 ? (
        <p role="status" className="rounded-md bg-warning p-3 text-sm text-warning-foreground" data-testid="pause-returns-alerts">
          {t("alerts", { count: alerts })}
        </p>
      ) : null}
      {items.length === 0 ? <EmptyState title={t("empty.title")} description={t("empty.description")} /> : <PauseReturnList rows={items} showBranch={showBranch} timeZone={timeZone} />}
    </div>
  );
}
