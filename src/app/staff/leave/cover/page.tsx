import { UserRoundPlusIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { withTenant } from "@/db";
import { listNeedsSubstitute } from "@/features/leave/decisions";
import { leaveRequestsEnabled } from "@/features/leave/flag";
import { sessionWhen } from "@/features/leave/format";
import { substitutesEnabled } from "@/features/substitutes/flag";
import { DEFAULT_COVER_DAYS } from "@/features/leave/types";
import { requireStaff } from "@/lib/auth";
import { Label } from "@/components/ui/label";
import { checkPageAccess, listAllowedBranches } from "@/lib/permissions";
import { tenantToday } from "@/lib/tenancy/today";

// The branch's to-do list "Buổi cần dạy thay" (issue #105 AC2): sessions of teachers whose leave was
// approved and that have no substitute yet, for the next 28 days, by start. Derived by the database
// (nothing is stored on the session), so assigning a substitute (#106: each row opens the picker, behind FEATURE_SUBSTITUTES) or
// withdrawing the request takes a session off the list. Owner and branch managers; read-only here.
// Desktop-first, one card per session at 375 px. Behind FEATURE_LEAVE_REQUESTS.
export default function LeaveCoverPage({ searchParams }: PageProps<"/staff/leave/cover">) {
  return (
    <Suspense>
      <LeaveCover searchParams={searchParams} />
    </Suspense>
  );
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const nativeSelect =
  "flex h-touch w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none md:h-10 md:text-sm";

async function LeaveCover({ searchParams }: Pick<PageProps<"/staff/leave/cover">, "searchParams">) {
  const session = await requireStaff();
  if (!leaveRequestsEnabled()) notFound();
  const t = await getTranslations("leave.cover");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  if (!(await checkPageAccess(session, "read", "leave_decisions"))) {
    return (
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  // #359 item 3: `?branch=` narrows the list to one of the caller's branches (a branch they do not hold is
  // refused and audited, issue #6); the 92-day service limit of #106 and the 28-day window are unchanged.
  const rawBranch = (await searchParams).branch;
  const branchParam = Array.isArray(rawBranch) ? rawBranch[0] : rawBranch;
  const branchId = typeof branchParam === "string" && UUID.test(branchParam) ? branchParam.toLowerCase() : undefined;
  if (branchId && !(await checkPageAccess(session, "read", "leave_decisions", branchId))) {
    return (
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const branches = session.branchIds.length > 1 ? await listAllowedBranches(session) : [];
  const data = await withTenant(session.ctx, async (tx) => {
    const result = await listNeedsSubstitute(tx, session, { branchId });
    const { timeZone } = await tenantToday({ tx }, session.tenantId);
    return { items: result.ok ? result.data.items : [], timeZone };
  });
  const pick = substitutesEnabled();
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
      {heading}
      <p className="text-sm text-muted-foreground">{t("intro", { days: DEFAULT_COVER_DAYS })}</p>
      {branches.length > 1 ? (
        <form method="get" className="flex flex-wrap items-end gap-3" data-testid="cover-filters">
          <div className="flex min-w-0 flex-1 flex-col gap-1.5 md:max-w-xs">
            <Label htmlFor="cover-branch">{t("filters.branch")}</Label>
            <select id="cover-branch" name="branch" defaultValue={branchId ?? ""} className={nativeSelect} data-testid="cover-branch">
              <option value="">{t("filters.branchAny")}</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
          <Button type="submit">{t("filters.apply")}</Button>
          {branchId ? (
            <Button asChild variant="outline">
              <Link href="/staff/leave/cover">{t("filters.clear")}</Link>
            </Button>
          ) : null}
        </form>
      ) : null}
      {data.items.length === 0 ? (
        <EmptyState icon={<UserRoundPlusIcon aria-hidden />} title={t("emptyTitle")} description={t("emptyBody")} />
      ) : (
        <ul className="flex flex-col gap-2" data-testid="cover-list">
          {data.items.map((i) => {
            const w = sessionWhen(i.startsAt, i.endsAt, data.timeZone);
            return (
              <li key={i.classSessionId}>
                <Card data-testid="cover-item" data-session-id={i.classSessionId}>
                  <CardContent className="flex flex-col gap-2 p-3 md:flex-row md:items-center md:justify-between md:p-4">
                    <div className="flex min-w-0 flex-col gap-1">
                      <p className="text-sm font-semibold" data-testid="cover-when">
                        {t("item", { date: w.date, start: w.start, end: w.end })}
                      </p>
                      <p className="min-w-0 break-words text-sm" data-testid="cover-class">
                        {i.classCode} · {i.className}
                      </p>
                      <p className="min-w-0 break-words text-sm text-muted-foreground" data-testid="cover-teacher">
                        {t("teacher", { name: i.teacherName })} · {i.branchName}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="warning">{t("needsLabel")}</Badge>
                      {pick && (
                        <Button asChild size="sm">
                          <Link href={`/staff/leave/cover/${i.classSessionId}`} data-testid="cover-pick">
                            {t("pickSubstitute")}
                          </Link>
                        </Button>
                      )}
                      <Button asChild variant="outline" size="sm">
                        <Link href={`/staff/leave/parts/${i.leaveRequestPartId}`} data-testid="cover-open">
                          {t("openRequest")}
                        </Link>
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              </li>
            );
          })}
        </ul>
      )}
      <Button asChild variant="outline" size="lg" className="self-start">
        <Link href="/staff/leave">{t("back")}</Link>
      </Button>
    </div>
  );
}
