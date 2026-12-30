import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { withTenant } from "@/db";
import { decodeMessageLogCursor, encodeMessageLogCursor } from "@/features/message-log/params";
import { listUnmatchedMessages } from "@/features/unmatched-messages/service";
import type { UnmatchedMessage } from "@/features/unmatched-messages/types";
import { beginPageView } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { formatDate, formatDateTime } from "@/lib/format/date";
import { checkPageAccess } from "@/lib/permissions";
import { formatVnPhone } from "@/lib/phone";
import { tenantToday } from "@/lib/tenancy/today";
import { DismissButton } from "./dismiss-button";

const PATH = "/staff/messages/unmatched";

// Messages → Tin nhắn chưa khớp phụ huynh (issue #135, ADR 0028 §9): the owner only; everyone else: 403
// (audited). Newest first, a page at a time (`?before=`). No sender id is shown or read; a shared phone number is
// shown, so that the owner can correct the parent's profile (ADR 0029 §3).
export default function UnmatchedMessagesPage({ searchParams }: PageProps<"/staff/messages/unmatched">) {
  return (
    <Suspense>
      <Content searchParams={searchParams} />
    </Suspense>
  );
}

async function Content({ searchParams }: Pick<PageProps<"/staff/messages/unmatched">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("unmatchedMessages");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  if (!(await checkPageAccess(session, "read", "unmatched_messages"))) {
    return (
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const before = (await searchParams).before;
  const cursor = decodeMessageLogCursor(typeof before === "string" ? before : undefined);
  const request = await beginPageView();
  const [tReasons, data] = await Promise.all([
    getTranslations("portalAbsence.reasons"),
    withTenant(session.ctx, async (tx) => {
      const { timeZone } = await tenantToday({ tx }, session.ctx.tenantId);
      const page = await listUnmatchedMessages(session.ctx, cursor, { tx, request });
      return { timeZone, page };
    }),
  ]);
  const { timeZone, page } = data;

  const content = ({ content: c }: UnmatchedMessage) => {
    if (c.kind === "text") return c.text;
    if (c.kind === "linkCode") return t(`linkCode.${c.outcome}`);
    if (c.kind === "contact") {
      return (
        <>
          {t(`contact.${c.outcome}`)}
          {c.phone ? <span className="block tabular-nums">{t("phone", { phone: formatVnPhone(c.phone) })}</span> : null}
        </>
      );
    }
    if (c.kind === "unsupported") {
      return (
        <>
          <span className="text-muted-foreground">{t("unsupported")}</span>
          {c.caption ? <span className="block">{c.caption}</span> : null}
        </>
      );
    }
    return [t("absence"), c.fromDate && formatDate(c.fromDate), c.toDate && formatDate(c.toDate), c.reason && tReasons(c.reason)].filter(Boolean).join(" · ");
  };
  const handled = (r: UnmatchedMessage) => r.status === "dismissed" || r.status === "processed";
  const status = (r: UnmatchedMessage) => (
    <Badge variant={handled(r) ? "outline" : "warning"}>{handled(r) ? t("status.handled") : t("status.open")}</Badge>
  );
  const at = (r: UnmatchedMessage) => formatDateTime(r.receivedAt, timeZone);
  const action = (r: UnmatchedMessage) => (handled(r) ? null : <DismissButton id={r.id} label={t("dismissLabel", { time: at(r) })} />);

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
      {heading}
      <p className="text-sm text-muted-foreground">{t("intro")}</p>

      {page.rows.length === 0 ? (
        <EmptyState title={t("empty.title")} description={t("empty.description")} />
      ) : (
        <>
          <div className="hidden lg:block" data-testid="unmatched-table">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("columns.receivedAt")}</TableHead>
                  <TableHead>{t("columns.message")}</TableHead>
                  <TableHead>{t("columns.status")}</TableHead>
                  <TableHead>{t("columns.actions")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {page.rows.map((r) => (
                  <TableRow key={r.id} data-testid="unmatched-row" data-status={r.status}>
                    <TableCell className="whitespace-nowrap tabular-nums">{at(r)}</TableCell>
                    <TableCell className="w-full max-w-md break-words whitespace-pre-line [overflow-wrap:anywhere]">{content(r)}</TableCell>
                    <TableCell>{status(r)}</TableCell>
                    <TableCell>{action(r)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          <ul className="flex flex-col gap-3 lg:hidden" data-testid="unmatched-cards">
            {page.rows.map((r) => (
              <li key={r.id} className="flex flex-col gap-3 rounded-lg border p-4" data-testid="unmatched-card" data-status={r.status}>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-sm text-muted-foreground tabular-nums">{at(r)}</span>
                  {status(r)}
                </div>
                <p className="break-words whitespace-pre-line [overflow-wrap:anywhere]">{content(r)}</p>
                {action(r)}
              </li>
            ))}
          </ul>
        </>
      )}

      {page.nextCursor || cursor ? (
        <nav className="flex flex-wrap gap-2" aria-label={t("title")}>
          {cursor ? (
            <Button asChild variant="outline" className="h-touch md:h-10">
              <Link href={PATH}>{t("page.first")}</Link>
            </Button>
          ) : null}
          {page.nextCursor ? (
            <Button asChild variant="outline" className="h-touch md:h-10">
              <Link href={`${PATH}?before=${encodeURIComponent(encodeMessageLogCursor(page.nextCursor))}`} data-testid="unmatched-next">
                {t("page.next")}
              </Link>
            </Button>
          ) : null}
        </nav>
      ) : null}
    </div>
  );
}
