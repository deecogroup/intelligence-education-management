import Link from "next/link";
import { headers } from "next/headers";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Label } from "@/components/ui/label";
import { withTenant } from "@/db";
import { MESSAGE_STATUSES, MESSAGE_TYPES } from "@/db/schema";
import { offeredMessageTypes } from "@/lib/messaging/absence-messages-flag";
import { branchParam, messageLogQuery, parseMessageLogParams } from "@/features/message-log/params";
import { listMessages } from "@/features/message-log/service";
import { tenantToday } from "@/lib/tenancy/today";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { env } from "@/lib/env";
import { formatVnd } from "@/lib/format/money";
import { checkPageAccess, listAllowedBranches } from "@/lib/permissions";
import { MessageCards, MessageTable } from "./message-list";
import { DateInput } from "@/components/ui/date-input";
import { nativeSelect } from "@/components/ui/native-select";

// Message log (issue #131). Office staff screen, desktop-first (a table), cards at phone width.
// Owner (all branches) and branch managers (their branches); accountants, HR, sales and teachers see
// a refusal (403, audited). Filters live in the URL (a plain GET form, so it works before JavaScript
// loads); the list pages by keyset (`?before=`). The text of a message is not on this page.
export default function MessagesPage({ searchParams }: PageProps<"/staff/messages">) {
  return (
    <Suspense>
      <MessagesPageContent searchParams={searchParams} />
    </Suspense>
  );
}

const checkbox = "size-5 accent-primary md:size-4";

async function MessagesPageContent({ searchParams }: Pick<PageProps<"/staff/messages">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("messageLog");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  const raw = await searchParams;
  // A branch named in the URL must be one of the user's (403 and audited otherwise, issue #6).
  if (!(await checkPageAccess(session, "read", "message_log", branchParam(raw)))) {
    return (
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const request = auditRequestFromHeaders(await headers());
  const [branches, data] = await Promise.all([
    listAllowedBranches(session),
    withTenant(session.ctx, async (tx) => {
      const { today, timeZone } = await tenantToday({ tx }, session.ctx.tenantId);
      const params = parseMessageLogParams(raw, today);
      const result = await listMessages(session, params.filters, params.cursor, undefined, { tx, request });
      return { today, timeZone, params, result };
    }),
  ]);
  const { params, result, today, timeZone } = data;
  const f = params.filters;
  const showBranch = session.branchIds.length > 1;
  const view = { timeZone, showBranch, showStudent: true, fromStudent: false };

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
      {heading}
      <p className="text-sm text-muted-foreground">{t("intro")}</p>

      <form method="get" action="/staff/messages" role="search" aria-label={t("filters.label")} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[repeat(auto-fit,minmax(11rem,1fr))] lg:items-end" data-testid="message-filters">
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="message-from">{t("filters.from")}</Label>
          <DateInput id="message-from" name="from" defaultValue={f.from} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="message-to">{t("filters.to")}</Label>
          <DateInput id="message-to" name="to" defaultValue={f.to} />
        </div>
        {showBranch ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="message-branch">{t("filters.branch")}</Label>
            <select id="message-branch" name="branch" defaultValue={f.branchId ?? ""} className={nativeSelect}>
              <option value="">{t("filters.branchAny")}</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        <details className="rounded-md border px-3 py-2 sm:col-span-1" open={f.types.length > 0}>
          <summary className="flex min-h-touch cursor-pointer items-center text-sm font-medium md:min-h-8">{t("filters.type")}</summary>
          <fieldset className="flex flex-col gap-2 pt-2" data-testid="message-filter-types">
            <legend className="sr-only">{t("filters.type")}</legend>
            {offeredMessageTypes(MESSAGE_TYPES).filter((ty) => ty !== "zalo_follow_invite" || env().FEATURE_ZALO_LINKING === "on").map((ty) => (
              <label key={ty} className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="type" value={ty} defaultChecked={f.types.includes(ty)} className={checkbox} />
                {t(`type.${ty}`)}
              </label>
            ))}
          </fieldset>
        </details>
        <details className="rounded-md border px-3 py-2 sm:col-span-1" open={f.statuses.length > 0}>
          <summary className="flex min-h-touch cursor-pointer items-center text-sm font-medium md:min-h-8">{t("filters.status")}</summary>
          <fieldset className="flex flex-col gap-2 pt-2" data-testid="message-filter-statuses">
            <legend className="sr-only">{t("filters.status")}</legend>
            {MESSAGE_STATUSES.map((st) => (
              <label key={st} className="flex items-center gap-2 text-sm">
                <input type="checkbox" name="status" value={st} defaultChecked={f.statuses.includes(st)} className={checkbox} />
                {t(`status.${st}`)}
              </label>
            ))}
            <p className="text-xs text-muted-foreground">{t("filters.statusHint")}</p>
          </fieldset>
        </details>
        {f.studentId ? <input type="hidden" name="student" value={f.studentId} /> : null}
        <div className="flex gap-2">
          <Button type="submit" className="h-touch md:h-10">
            {t("filters.apply")}
          </Button>
          {params.filtered || params.cursor ? (
            <Button asChild variant="outline" className="h-touch md:h-10">
              <Link href="/staff/messages">{t("filters.clear")}</Link>
            </Button>
          ) : null}
        </div>
      </form>
      {f.studentId ? <p className="text-sm text-muted-foreground" data-testid="message-student-filter">{t("filters.studentChip")}</p> : null}
      {params.branchProblem ? (
        <p role="alert" className="text-sm text-destructive" data-testid="message-branch-problem">
          {t("filters.branchProblem")}
        </p>
      ) : null}

      <p className="text-base font-medium tabular-nums" aria-label={t("totalsLabel")} data-testid="message-totals" data-count={result.totals.count} data-cost={result.totals.costVnd}>
        {t("totals", { count: result.totals.count, cost: formatVnd(result.totals.costVnd) })}
      </p>

      {result.rows.length === 0 ? (
        params.filtered || params.cursor ? (
          <EmptyState title={t("noResults.title")} description={t("noResults.description")} />
        ) : (
          <EmptyState title={t("empty.title")} description={t("empty.description")} />
        )
      ) : (
        <>
          <MessageTable rows={result.rows} view={view} />
          <MessageCards rows={result.rows} view={view} />
        </>
      )}

      {result.nextCursor || params.cursor ? (
        <nav className="flex flex-wrap gap-2" aria-label={t("title")}>
          {params.cursor ? (
            <Button asChild variant="outline" className="h-touch md:h-10">
              <Link href={`/staff/messages${messageLogQuery(f, today)}`}>{t("page.first")}</Link>
            </Button>
          ) : null}
          {result.nextCursor ? (
            <Button asChild variant="outline" className="h-touch md:h-10">
              <Link href={`/staff/messages${messageLogQuery(f, today, result.nextCursor)}`} data-testid="message-next">
                {t("page.next")}
              </Link>
            </Button>
          ) : null}
        </nav>
      ) : null}
    </div>
  );
}
