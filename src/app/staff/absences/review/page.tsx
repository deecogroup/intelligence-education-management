import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { withTenant } from "@/db";
import { itemHref } from "@/features/absence-review/content";
import { listReviewItems } from "@/features/absence-review/service";
import type { ReviewCursor, ReviewListRow } from "@/features/absence-review/types";
import { beginPageView } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { formatDateTime } from "@/lib/format/date";
import { absenceMessagesEnabled } from "@/lib/messaging/absence-messages-flag";
import { checkPageAccess } from "@/lib/permissions";
import { tenantToday } from "@/lib/tenancy/today";
import { messageText } from "./message-text";

// The review queue of parents' absence messages (issue #134): conversations the system could not finish and
// messages waiting for staff, oldest first. Owner, branch managers and sales (their branches); accountant, HR
// and teachers: 403, audited. Cards on phones, a table from md up.
export default function AbsenceReviewPage({ searchParams }: PageProps<"/staff/absences/review">) {
  return (
    <Suspense>
      <Queue searchParams={searchParams} />
    </Suspense>
  );
}

const AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** `?after=<time>_<id>`; anything else starts at the first page. */
function parseCursor(raw: string | string[] | undefined): ReviewCursor | null {
  const [at = "", id = ""] = typeof raw === "string" ? raw.split("_") : [];
  return AT.test(at) && !Number.isNaN(Date.parse(at)) && UUID.test(id) ? { at, id } : null;
}

async function Queue({ searchParams }: Pick<PageProps<"/staff/absences/review">, "searchParams">) {
  const session = await requireStaff();
  if (!absenceMessagesEnabled()) notFound();
  const t = await getTranslations("absenceReview");
  const tr = await getTranslations("portalAbsence.reasons");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  if (!(await checkPageAccess(session, "read", "absence_reviews"))) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const cursor = parseCursor((await searchParams).after);
  const request = await beginPageView();
  const data = await withTenant(session.ctx, async (tx) => {
    const { timeZone } = await tenantToday({ tx }, session.ctx.tenantId);
    return { timeZone, page: await listReviewItems(session, cursor, { tx, request }) };
  });
  const { page, timeZone } = data;

  const view = (r: ReviewListRow) => ({
    href: itemHref(r.ref),
    why: r.reviewReason ? t(`reviewReason.${r.reviewReason}`) : t("ordinary"),
    text: messageText(r.latest.content, (k, v) => t(k as never, v as never), (k) => tr(k as never)),
    since: formatDateTime(r.waitingSince, timeZone),
    key: r.ref.kind === "conversation" ? r.ref.id : r.ref.guardianId,
  });

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      {heading}
      <p className="text-sm text-muted-foreground">{t("intro")}</p>
      {page.rows.length === 0 ? (
        <EmptyState title={t("empty.title")} description={t("empty.description")} />
      ) : (
        <>
          <div className="hidden md:block">
            <Table className="table-fixed">
              <TableCaption className="sr-only">{t("title")}</TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("columns.parent")}</TableHead>
                  <TableHead>{t("columns.child")}</TableHead>
                  <TableHead>{t("columns.why")}</TableHead>
                  <TableHead className="w-1/3">{t("columns.latest")}</TableHead>
                  <TableHead>{t("columns.since")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {page.rows.map((r) => {
                  const v = view(r);
                  return (
                    <TableRow key={v.key} data-testid="review-row">
                      <TableCell className="break-words whitespace-normal">
                        <Link href={v.href} className="font-medium underline underline-offset-4">
                          {r.guardianName}
                        </Link>
                      </TableCell>
                      <TableCell className="break-words whitespace-normal">{r.studentName ?? <span className="text-muted-foreground">{t("unknownChild")}</span>}</TableCell>
                      <TableCell className="break-words whitespace-normal">{v.why}</TableCell>
                      <TableCell className="whitespace-normal">
                        <span className="line-clamp-1 break-words">{v.text}</span>
                        <span className="text-xs text-muted-foreground">{t("count", { count: r.messageCount })}</span>
                      </TableCell>
                      <TableCell className="tabular-nums">{v.since}</TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
          <ul className="flex flex-col gap-3 md:hidden">
            {page.rows.map((r) => {
              const v = view(r);
              return (
                <li key={v.key} data-testid="review-card">
                  <Link href={v.href} className="flex flex-col gap-1 rounded-lg border bg-card p-3 text-sm hover:bg-accent">
                    <span className="font-medium break-words">{r.guardianName}</span>
                    <span className="break-words">
                      {t("columns.child")}: {r.studentName ?? t("unknownChild")}
                    </span>
                    <span className="font-medium break-words">{v.why}</span>
                    <span className="line-clamp-1 break-words text-muted-foreground">{v.text}</span>
                    <span className="text-muted-foreground tabular-nums">
                      {t("columns.since")} {v.since} · {t("count", { count: r.messageCount })}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {cursor || page.nextCursor ? (
        <nav className="flex flex-wrap gap-2" aria-label={t("title")}>
          {cursor ? (
            <Button asChild variant="outline" className="h-touch md:h-10">
              <Link href="/staff/absences/review">{t("firstPage")}</Link>
            </Button>
          ) : null}
          {page.nextCursor ? (
            <Button asChild variant="outline" className="h-touch md:h-10">
              <Link href={`/staff/absences/review?after=${encodeURIComponent(`${page.nextCursor.at}_${page.nextCursor.id}`)}`}>{t("nextPage")}</Link>
            </Button>
          ) : null}
        </nav>
      ) : null}
    </div>
  );
}
