import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { withTenant } from "@/db";
import { listWaitingMessages } from "@/features/message-approval/service";
import type { WaitingMessage } from "@/features/message-approval/types";
import { branchParam, decodeMessageLogCursor, encodeMessageLogCursor } from "@/features/message-log/params";
import { requireStaff } from "@/lib/auth";
import { formatDateTime } from "@/lib/format/date";
import { can, checkPageAccess, listAllowedBranches } from "@/lib/permissions";
import { tenantToday } from "@/lib/tenancy/today";
import { DecisionButton } from "../decision-button";

// Messages → Chờ duyệt (issue #130 AC4): the messages of the types set to staff approval, oldest first,
// for the owner (all branches) and branch managers (their branches). Everyone else: 403 (audited). No
// message text here (it carries minors' data): "Xem nội dung" opens the message, which audits the view.
// "Duyệt tất cả" and "Bỏ tất cả" act on the ids shown on this page, never on everything.
export default function ApprovalPage({ searchParams }: PageProps<"/staff/messages/approval">) {
  return (
    <Suspense>
      <ApprovalPageContent searchParams={searchParams} />
    </Suspense>
  );
}

const nativeSelect =
  "flex h-touch w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none md:h-10 md:text-sm";

async function ApprovalPageContent({ searchParams }: Pick<PageProps<"/staff/messages/approval">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("messageApproval");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  const raw = await searchParams;
  const branchId = branchParam(raw);
  if (!(await checkPageAccess(session, "read", "message_approval", branchId))) {
    return (
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const cursor = decodeMessageLogCursor(typeof raw.after === "string" ? raw.after : undefined);
  const [branches, data] = await Promise.all([
    listAllowedBranches(session),
    withTenant(session.ctx, async (tx) => {
      const { timeZone } = await tenantToday({ tx }, session.ctx.tenantId);
      const page = await listWaitingMessages(session, { branchId, cursor }, { tx });
      return { timeZone, page };
    }),
  ]);
  const { timeZone, page } = data;
  const canDecide = can(session, "write", "message_approval");
  const showBranch = session.branchIds.length > 1;
  const ids = page.rows.map((r) => r.id);
  const at = (d: Date) => formatDateTime(d, timeZone);
  const recipient = (r: WaitingMessage) => (r.recipientKind === "student" ? t("recipientStudent") : t("recipientGuardian"));
  const rowButtons = (r: WaitingMessage) =>
    canDecide ? (
      <div className="flex flex-wrap gap-2">
        <DecisionButton ids={[r.id]} decision="approve" />
        <DecisionButton ids={[r.id]} decision="discard" />
      </div>
    ) : null;
  const open = (r: WaitingMessage) => (
    <Link href={`/staff/messages/${r.id}`} className="text-primary-text underline-offset-4 hover:underline" aria-label={t("openLabel", { student: r.studentName })} data-testid="approval-open">
      {t("open")}
    </Link>
  );

  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
      {heading}
      <p className="text-sm text-muted-foreground">{t("intro")}</p>

      {showBranch ? (
        <form method="get" action="/staff/messages/approval" role="search" aria-label={t("filterLabel")} className="flex flex-wrap items-end gap-3">
          <div className="flex min-w-48 flex-col gap-1.5">
            <Label htmlFor="approval-branch">{t("branch")}</Label>
            <select id="approval-branch" name="branch" defaultValue={branchId ?? ""} className={nativeSelect}>
              <option value="">{t("branchAny")}</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
          <Button type="submit" className="h-touch md:h-10">
            {t("filter")}
          </Button>
        </form>
      ) : null}

      {page.rows.length === 0 ? (
        <EmptyState title={t("empty.title")} description={t("empty.description")} />
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-base font-medium tabular-nums" data-testid="approval-count" data-count={page.rows.length}>
              {t("count", { count: page.rows.length })}
            </p>
            {canDecide ? (
              <div className="flex flex-wrap gap-2">
                <DecisionButton ids={ids} decision="approve" all />
                <DecisionButton ids={ids} decision="discard" all />
              </div>
            ) : null}
          </div>

          <div className="hidden lg:block" data-testid="approval-table">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="whitespace-normal">{t("columns.createdAt")}</TableHead>
                  {showBranch ? <TableHead className="whitespace-normal">{t("columns.branch")}</TableHead> : null}
                  <TableHead className="whitespace-normal">{t("columns.student")}</TableHead>
                  <TableHead className="whitespace-normal">{t("columns.recipient")}</TableHead>
                  <TableHead className="whitespace-normal">{t("columns.type")}</TableHead>
                  <TableHead className="whitespace-normal">{t("columns.requestedBy")}</TableHead>
                  <TableHead className="whitespace-normal">{t("columns.actions")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {page.rows.map((r) => (
                  <TableRow key={r.id} data-testid="approval-row" data-message-id={r.id}>
                    <TableCell className="tabular-nums">{at(r.createdAt)}</TableCell>
                    {showBranch ? <TableCell className="whitespace-normal">{r.branchName}</TableCell> : null}
                    <TableCell className="whitespace-normal">
                      {r.studentName}
                      <span className="block text-xs">{open(r)}</span>
                    </TableCell>
                    <TableCell className="whitespace-normal">{recipient(r)}</TableCell>
                    <TableCell className="whitespace-normal">
                      <Badge variant="warning">{t(`type.${r.messageType}`)}</Badge>
                    </TableCell>
                    <TableCell className="whitespace-normal">{r.requestedByName ?? t("requestedBySystem")}</TableCell>
                    <TableCell className="whitespace-normal">{rowButtons(r)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>

          <ul className="flex flex-col gap-3 lg:hidden" data-testid="approval-cards">
            {page.rows.map((r) => (
              <li key={r.id} className="flex flex-col gap-3 rounded-lg border p-4" data-testid="approval-card" data-message-id={r.id}>
                <header className="flex flex-col gap-1">
                  <span className="font-medium break-words">{t(`type.${r.messageType}`)}</span>
                  <span className="text-sm text-muted-foreground tabular-nums">{at(r.createdAt)}</span>
                </header>
                <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
                  <dt className="text-muted-foreground">{t("columns.student")}</dt>
                  <dd className="break-words">
                    {r.studentName}
                    <span className="mt-1 block">{open(r)}</span>
                  </dd>
                  <dt className="text-muted-foreground">{t("columns.recipient")}</dt>
                  <dd>{recipient(r)}</dd>
                  {showBranch ? (
                    <>
                      <dt className="text-muted-foreground">{t("columns.branch")}</dt>
                      <dd className="break-words">{r.branchName}</dd>
                    </>
                  ) : null}
                  <dt className="text-muted-foreground">{t("columns.requestedBy")}</dt>
                  <dd className="break-words">{r.requestedByName ?? t("requestedBySystem")}</dd>
                </dl>
                {rowButtons(r)}
              </li>
            ))}
          </ul>
        </>
      )}

      {page.nextCursor || cursor ? (
        <nav className="flex flex-wrap gap-2" aria-label={t("title")}>
          {cursor ? (
            <Button asChild variant="outline" className="h-touch md:h-10">
              <Link href={`/staff/messages/approval${branchId ? `?branch=${branchId}` : ""}`}>{t("page.first")}</Link>
            </Button>
          ) : null}
          {page.nextCursor ? (
            <Button asChild variant="outline" className="h-touch md:h-10">
              <Link
                href={`/staff/messages/approval?${new URLSearchParams({ ...(branchId ? { branch: branchId } : {}), after: encodeMessageLogCursor(page.nextCursor) }).toString()}`}
                data-testid="approval-next"
              >
                {t("page.next")}
              </Link>
            </Button>
          ) : null}
        </nav>
      ) : null}
    </div>
  );
}
