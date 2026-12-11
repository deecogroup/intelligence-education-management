import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Label } from "@/components/ui/label";
import { withTenant } from "@/db";
import { auditLogQuery, parseAuditLogParams } from "@/features/audit-log/params";
import { listAuditLog, listAuditUsers } from "@/features/audit-log/service";
import { AUDIT_ACTIONS } from "@/lib/audit/actions";
import { beginPageView } from "@/lib/audit/page-view";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess, listAllowedBranches } from "@/lib/permissions";
import { tenantToday } from "@/lib/tenancy/today";
import { AuditCards, AuditTable } from "./audit-list";

// Settings → Audit log (issue #180). Owner only: every other role gets the refusal (403, audited)
// before anything is read. Filters live in the URL (a plain GET form, so it works before
// JavaScript loads); the list pages by keyset (`?before=`). Opening the page writes
// `audit_log.viewed` with the filters used. Desktop-first (a table), cards at phone width.
export default function AuditLogPage({ searchParams }: PageProps<"/staff/settings/audit-log">) {
  return (
    <Suspense>
      <AuditLogPageContent searchParams={searchParams} />
    </Suspense>
  );
}

const nativeSelect =
  "flex h-touch w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none md:h-10 md:text-sm";

async function AuditLogPageContent({ searchParams }: Pick<PageProps<"/staff/settings/audit-log">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("auditLog");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  if (!(await checkPageAccess(session, "read", "settings"))) {
    return (
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const raw = await searchParams;
  const request = await beginPageView();
  const [branches, data] = await Promise.all([
    listAllowedBranches(session),
    withTenant(session.ctx, async (tx) => {
      const { today, timeZone } = await tenantToday({ tx }, session.ctx.tenantId);
      const params = parseAuditLogParams(raw, today);
      const users = await listAuditUsers(session, { tx });
      const result = await listAuditLog(session, params.filters, params.cursor, undefined, { tx, request });
      return { today, timeZone, params, users, result };
    }),
  ]);
  const { params, result, today, timeZone, users } = data;
  const f = params.filters;
  // Every action, sorted by its Vietnamese label.
  const actions = AUDIT_ACTIONS.map((a) => ({ value: a, label: t(`action.${a.replace(/\./g, "_")}`) })).sort((x, y) => x.label.localeCompare(y.label, "vi"));

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
      {heading}
      <p className="text-sm text-muted-foreground">{t("intro")}</p>

      <form method="get" action="/staff/settings/audit-log" role="search" aria-label={t("filters.label")} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-12 lg:items-end" data-testid="audit-filters">
        <div className="flex flex-col gap-1.5 lg:col-span-3">
          <Label htmlFor="audit-from">{t("filters.from")}</Label>
          <input id="audit-from" type="date" name="from" defaultValue={f.from} className={nativeSelect} />
        </div>
        <div className="flex flex-col gap-1.5 lg:col-span-3">
          <Label htmlFor="audit-to">{t("filters.to")}</Label>
          <input id="audit-to" type="date" name="to" defaultValue={f.to} className={nativeSelect} />
        </div>
        <div className="flex flex-col gap-1.5 lg:col-span-3">
          <Label htmlFor="audit-user">{t("filters.user")}</Label>
          <select id="audit-user" name="user" defaultValue={f.userId ?? ""} className={nativeSelect}>
            <option value="">{t("filters.userAny")}</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1.5 lg:col-span-3">
          <Label htmlFor="audit-action">{t("filters.action")}</Label>
          <select id="audit-action" name="action" defaultValue={f.action ?? ""} className={nativeSelect}>
            <option value="">{t("filters.actionAny")}</option>
            {actions.map((a) => (
              <option key={a.value} value={a.value}>
                {a.label}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1.5 lg:col-span-4">
          <Label htmlFor="audit-branch">{t("filters.branch")}</Label>
          <select id="audit-branch" name="branch" defaultValue={f.branchId ?? ""} className={nativeSelect}>
            <option value="">{t("filters.branchAny")}</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </div>
        <div className="flex gap-2 lg:col-span-8">
          <Button type="submit" className="h-touch md:h-10">
            {t("filters.apply")}
          </Button>
          {params.filtered || params.cursor ? (
            <Button asChild variant="outline" className="h-touch md:h-10">
              <Link href="/staff/settings/audit-log">{t("filters.clear")}</Link>
            </Button>
          ) : null}
        </div>
      </form>
      {params.branchProblem || params.userProblem ? (
        <p role="alert" className="text-sm text-destructive" data-testid="audit-filter-problem">
          {t("filters.problem")}
        </p>
      ) : null}

      {result.rows.length === 0 ? (
        params.filtered || params.cursor ? (
          <EmptyState title={t("noResults.title")} description={t("noResults.description")} />
        ) : (
          <EmptyState title={t("empty.title")} description={t("empty.description")} />
        )
      ) : (
        <>
          <AuditTable rows={result.rows} view={{ timeZone }} />
          <AuditCards rows={result.rows} view={{ timeZone }} />
        </>
      )}

      {result.nextCursor || params.cursor ? (
        <nav className="flex flex-wrap gap-2" aria-label={t("title")}>
          {params.cursor ? (
            <Button asChild variant="outline" className="h-touch md:h-10">
              <Link href={`/staff/settings/audit-log${auditLogQuery(f, today)}`}>{t("page.first")}</Link>
            </Button>
          ) : null}
          {result.nextCursor ? (
            <Button asChild variant="outline" className="h-touch md:h-10">
              <Link href={`/staff/settings/audit-log${auditLogQuery(f, today, result.nextCursor)}`} data-testid="audit-next">
                {t("page.next")}
              </Link>
            </Button>
          ) : null}
        </nav>
      ) : null}
    </div>
  );
}
