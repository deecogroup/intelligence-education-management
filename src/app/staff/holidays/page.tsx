import { and, asc, eq, inArray } from "drizzle-orm";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { branch, tenant, withTenant } from "@/db";
import { closureReplanEnabled } from "@/features/holidays/flag";
import { centerClosuresOf, listHolidays, yearSchema } from "@/features/holidays/service";
import { isCovered, publicHolidaySuggestions } from "@/features/holidays/suggestions";
import { defaultTimeZone } from "@/i18n/config";
import { requireStaff } from "@/lib/auth";
import { todayIn } from "@/lib/format/date";
import { allowedBranchIdsFor, can, checkPageAccess, getBranchScope } from "@/lib/permissions";
import { HolidaysView } from "./holidays-view";

// Holiday calendar (issue #35, defaults row 20). Office staff screen, desktop-first, usable at
// 375 px. A list by year (`?year=`, default: this year in the center's time zone) of the
// center-wide closures and those of the branches in the switcher's scope. The owner manages
// every closure and adds suggested public holidays; a branch manager manages their branches'
// closures; everyone else reads.
export default function HolidaysPage({ searchParams }: PageProps<"/staff/holidays">) {
  return (
    <Suspense>
      <HolidaysPageContent searchParams={searchParams} />
    </Suspense>
  );
}

async function HolidaysPageContent({ searchParams }: Pick<PageProps<"/staff/holidays">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("holidays");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  if (!(await checkPageAccess(session, "read", "holidays"))) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const scope = await getBranchScope();
  const requested = yearSchema.safeParse((await searchParams).year);
  const data = await withTenant(session.ctx, async (tx) => {
    const [center] = await tx.select({ timeZone: tenant.timeZone }).from(tenant).where(eq(tenant.id, session.ctx.tenantId));
    const today = todayIn(center?.timeZone ?? defaultTimeZone);
    const year = requested.success ? requested.data : Number(today.slice(0, 4));
    const canSuggest = can(session, "write", "center_holidays");
    return {
      year,
      today,
      holidays: await listHolidays(tx, session, { year, branchIds: scope.branchIds }),
      // Which suggestions a center-wide closure already covers (owner only: the dialog).
      covered: canSuggest ? await centerClosuresOf(tx, session, year) : [],
      canSuggest,
      // Names of the user's own branches only (owners: all).
      branches: session.branchIds.length
        ? await tx
            .select({ id: branch.id, name: branch.name, status: branch.status })
            .from(branch)
            .where(and(eq(branch.tenantId, session.ctx.tenantId), inArray(branch.id, [...session.branchIds])))
            .orderBy(asc(branch.code))
        : [],
    };
  });
  const writable = new Set(allowedBranchIdsFor(session, "write", "holidays"));
  const suggestions = data.canSuggest
    ? publicHolidaySuggestions(data.year).map((s) => ({ ...s, added: isCovered(s, data.covered) }))
    : [];
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      {heading}
      <p className="text-sm text-muted-foreground">{t("intro")}</p>
      <HolidaysView
        year={data.year}
        today={data.today}
        holidays={data.holidays}
        branches={data.branches.map((b) => ({ id: b.id, name: b.name }))}
        // Branches a new closure may be added to: the user's active branches in the current scope.
        addBranches={data.branches
          .filter((b) => scope.branchIds.includes(b.id) && writable.has(b.id) && b.status === "active")
          .map((b) => ({ id: b.id, name: b.name }))}
        canWriteCenter={can(session, "write", "center_holidays")}
        suggestions={suggestions}
        replanEnabled={closureReplanEnabled()}
      />
    </div>
  );
}
