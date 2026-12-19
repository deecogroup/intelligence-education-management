import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Label } from "@/components/ui/label";
import { withTenant } from "@/db";
import { hasRenewalFilters, parseRenewalListParams, renewalListQuery } from "@/features/renewals/params";
import { renewalReminderNeedsApproval } from "@/features/renewals/reminder-preview";
import { listRenewalCourses, listRenewalSalespeople, listRenewals } from "@/features/renewals/service";
import { RENEWAL_STATUS_FILTERS } from "@/features/renewals/types";
import { tenantToday } from "@/lib/tenancy/today";
import { beginPageView } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { can, checkPageAccess, getBranchScope, listAllowedBranches } from "@/lib/permissions";
import { RenewalCards, RenewalTable, type RenewalView } from "./renewal-list";
import { DateInput } from "@/components/ui/date-input";

// Renewal list (issue #127). Office staff screen, desktop-first (a table), cards at phone width.
// Owner, branch managers and sales of their branches act (record a contact, mark lost, link a
// later enrolment, change the next course); only the owner and branch managers reopen and change
// the credited salesperson; the accountant reads only. HR and teachers see a refusal (403,
// audited). Sales start on their own renewals (`salesperson=me`), changeable. Filters live in the
// URL (a plain GET form, so it works before JavaScript loads); the list pages by keyset.
export default function RenewalsPage({ searchParams }: PageProps<"/staff/renewals">) {
  return (
    <Suspense>
      <RenewalsPageContent searchParams={searchParams} />
    </Suspense>
  );
}

const nativeSelect =
  "flex h-touch w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none md:h-10 md:text-sm";

async function RenewalsPageContent({ searchParams }: Pick<PageProps<"/staff/renewals">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("renewals");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  const raw = parseRenewalListParams(await searchParams);
  // A branch named in the URL must be one of the user's (403 and audited otherwise, issue #6);
  // without one, the branch switcher's choice applies.
  if (!(await checkPageAccess(session, "read", "renewals", raw.branchId))) {
    return (
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  // Sales see every renewal of their branches; their starting view is their own.
  const params = { ...raw, salesperson: raw.salesperson ?? (session.role === "sales" ? "me" : null) };
  const scope = await getBranchScope();
  const request = await beginPageView();
  const [branches, data] = await Promise.all([
    listAllowedBranches(session),
    withTenant(session.ctx, async (tx) => {
      const list = await listRenewals(
        tx,
        session,
        {
          branchId: params.branchId,
          branchIds: scope.branchIds,
          status: params.status,
          salesperson: params.salesperson === "any" ? null : params.salesperson,
          courseId: params.courseId,
          dueFrom: params.dueFrom,
          dueTo: params.dueTo,
          ended: params.ended,
          after: raw.cursor ? `${raw.cursor.dueOn}_${raw.cursor.id}` : null,
        },
        request,
      );
      const rowBranches = [...new Set(list.items.map((i) => i.branchId))];
      const filterBranches = params.branchId ? [params.branchId] : scope.branchIds;
      const [courses, salespeople, tz] = await Promise.all([
        listRenewalCourses(tx, session, filterBranches),
        listRenewalSalespeople(tx, session, [...new Set([...rowBranches, ...filterBranches])]),
        tenantToday({ tx }, session.ctx.tenantId),
      ]);
      // The preview (#128 AC3) exists only while the reminder waits for staff approval.
      const needsApproval = can(session, "write", "renewals") ? await renewalReminderNeedsApproval(tx) : false;
      return { list, courses, salespeople, timeZone: tz.timeZone, needsApproval };
    }),
  ]);
  const showBranch = session.branchIds.length > 1;
  const group = <T extends { branchId: string }>(rows: T[], pick: (r: T) => { id: string; name: string }) => {
    const out: Record<string, { id: string; name: string }[]> = {};
    for (const r of rows) (out[r.branchId] ??= []).push(pick(r));
    return out;
  };
  const coursesByBranch: Record<string, { id: string; name: string }[]> = {};
  for (const c of data.courses) for (const b of c.branchIds) (coursesByBranch[b] ??= []).push({ id: c.id, name: c.name });
  const view: RenewalView = {
    timeZone: data.timeZone,
    branchNames: showBranch ? Object.fromEntries(branches.map((b) => [b.id, b.name])) : null,
    canWrite: can(session, "write", "renewals"),
    canManage: can(session, "write", "renewal_management"),
    canPreview: data.needsApproval,
    coursesByBranch,
    salespeopleByBranch: group(data.salespeople, (s) => ({ id: s.userId, name: s.name })),
  };
  const filtered = hasRenewalFilters(raw);
  const query = { branchId: params.branchId, status: params.status, salesperson: params.salesperson, courseId: params.courseId, dueFrom: params.dueFrom, dueTo: params.dueTo, ended: params.ended };
  const salesFilterPeople = [...new Map(data.salespeople.map((s) => [s.userId, s])).values()].filter((s) => s.userId !== session.userId);

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
      {heading}
      <p className="text-sm text-muted-foreground">{t("intro")}</p>
      {!view.canWrite ? (
        <p className="text-sm text-muted-foreground" data-testid="renewal-read-only">
          {t("readOnly")}
        </p>
      ) : null}

      <form method="get" action="/staff/renewals" role="search" aria-label={t("filters.label")} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[repeat(auto-fit,minmax(11rem,1fr))] lg:items-end" data-testid="renewal-filters">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="renewal-status">{t("filters.status")}</Label>
          <select id="renewal-status" name="status" defaultValue={params.status} className={nativeSelect}>
            {RENEWAL_STATUS_FILTERS.map((s) => (
              <option key={s} value={s}>
                {t(`status.${s}`)}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="renewal-salesperson">{t("filters.salesperson")}</Label>
          <select id="renewal-salesperson" name="salesperson" defaultValue={params.salesperson ?? "any"} className={nativeSelect}>
            <option value="any">{t("filters.salespersonAny")}</option>
            <option value="me">{t("filters.salespersonMe")}</option>
            <option value="none">{t("filters.salespersonNone")}</option>
            {salesFilterPeople.map((p) => (
              <option key={p.userId} value={p.userId}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="renewal-course">{t("filters.course")}</Label>
          <select id="renewal-course" name="course" defaultValue={params.courseId ?? ""} className={nativeSelect}>
            <option value="">{t("filters.courseAny")}</option>
            {data.courses.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="renewal-due-from">{t("filters.dueFrom")}</Label>
          <DateInput id="renewal-due-from" name="dueFrom" defaultValue={params.dueFrom ?? ""} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="renewal-due-to">{t("filters.dueTo")}</Label>
          <DateInput id="renewal-due-to" name="dueTo" defaultValue={params.dueTo ?? ""} />
        </div>
        {showBranch ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="renewal-branch">{t("filters.branch")}</Label>
            <select id="renewal-branch" name="branch" defaultValue={params.branchId ?? ""} className={nativeSelect}>
              <option value="">{t("filters.branchAny")}</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        {params.ended ? <input type="hidden" name="ended" value={params.ended} /> : null}
        <div className="flex gap-2">
          <Button type="submit">{t("filters.apply")}</Button>
          {filtered || raw.cursor ? (
            <Button asChild variant="outline">
              <Link href="/staff/renewals">{t("filters.clear")}</Link>
            </Button>
          ) : null}
        </div>
      </form>
      {raw.branchProblem ? (
        <p role="alert" className="text-sm text-destructive" data-testid="renewal-branch-problem">
          {t("filters.branchProblem")}
        </p>
      ) : null}

      {data.list.items.length === 0 ? (
        filtered || raw.cursor || params.salesperson !== null ? (
          <EmptyState title={t("noResults.title")} description={t("noResults.description")} />
        ) : (
          <EmptyState title={t("empty.title")} description={t("empty.description")} />
        )
      ) : (
        <>
          <RenewalTable items={data.list.items} view={view} />
          <RenewalCards items={data.list.items} view={view} />
        </>
      )}

      {data.list.nextCursor || raw.cursor ? (
        <nav className="flex flex-wrap gap-2" aria-label={t("title")}>
          {raw.cursor ? (
            <Button asChild variant="outline">
              <Link href={`/staff/renewals${renewalListQuery(query)}`}>{t("page.first")}</Link>
            </Button>
          ) : null}
          {data.list.nextCursor ? (
            <Button asChild variant="outline">
              <Link href={`/staff/renewals${renewalListQuery({ ...query, after: data.list.nextCursor })}`} data-testid="renewal-next">
                {t("page.next")}
              </Link>
            </Button>
          ) : null}
        </nav>
      ) : null}
    </div>
  );
}
