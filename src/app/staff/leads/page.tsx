import Link from "next/link";
import { useTranslations } from "next-intl";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { withTenant } from "@/db";
import { FOLLOW_UP_FILTERS, LEAD_LIST_PAGE_SIZE } from "@/features/leads/types";
import { hasLeadFilters, leadListQuery, parseLeadListParams, type LeadListParams } from "@/features/leads/form";
import { getLeadBoard, getLeadFormOptions, leadAssignKind, listLeads } from "@/features/leads/service";
import { tenantToday } from "@/lib/tenancy/today";
import { LEAD_STAGES } from "@/db/schema";
import { requireStaff } from "@/lib/auth";
import { auditPageView, beginPageView } from "@/lib/audit";
import { formatDate } from "@/lib/format/date";
import { can, checkPageAccess, getBranchScope, listAllowedBranches } from "@/lib/permissions";
import { formatVnPhone } from "@/lib/phone";
import { AssignControl, isOverdue, LeadCard, useSourceLabel, type LeadViewContext } from "./lead-card";
import { LeadBoardView } from "./lead-board";
import { MoveLeadDialog } from "./move-lead-dialog";

// Lead pipeline (issue #108). Office staff screen: the board (a column per stage; a stage tab
// strip at phone width) or `?view=list`. Owner, branch managers and sales in their branches (the
// accountant read-only, no add or move controls); HR and teachers see a refusal (403, audited).
// Filters live in the URL (a plain GET form, so it works before JavaScript loads).
export default function LeadsPage({ searchParams }: PageProps<"/staff/leads">) {
  return (
    <Suspense>
      <LeadsPageContent searchParams={searchParams} />
    </Suspense>
  );
}

const nativeSelect =
  "flex h-touch w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none md:h-10 md:text-sm";

type T = Awaited<ReturnType<typeof getTranslations<"leads">>>;

async function LeadsPageContent({ searchParams }: Pick<PageProps<"/staff/leads">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("leads");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  const params = parseLeadListParams(await searchParams);
  // A branch named in the URL must be one of the user's (403 and audited otherwise, issue #6);
  // without one, the branch switcher's choice applies.
  if (!(await checkPageAccess(session, "read", "leads", params.branchId))) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const scope = await getBranchScope();
  const branchIds = params.branchId ? [params.branchId] : scope.branchIds;
  const request = await beginPageView();
  const [branches, data] = await Promise.all([
    listAllowedBranches(session),
    withTenant(session.ctx, async (tx) => {
      const filters = { branchIds, assigned: params.assigned, sourceId: params.sourceId, createdMonth: params.created, followUp: params.followUp };
      const options = await getLeadFormOptions(tx, session);
      const { today } = await tenantToday({ tx }, session.ctx.tenantId);
      const board = params.view === "board" ? await getLeadBoard(tx, session, filters) : null;
      const list = params.view === "list" ? await listLeads(tx, session, { ...filters, stage: params.stage, page: params.page }) : null;
      const rows = board ? board.columns.reduce((n, c) => n + c.items.length, 0) : (list?.items.length ?? 0);
      // One entry per page load (ADR 0007 step 5): names and phones of minors' families.
      await auditPageView(tx, request, {
        action: "lead.list_viewed",
        entityType: branchIds.length === 1 ? "branch" : "tenant",
        entityId: branchIds.length === 1 ? branchIds[0] : session.ctx.tenantId,
        branchId: branchIds.length === 1 ? branchIds[0] : null,
        metadata: { rows, view: params.view, filtered: hasLeadFilters(params) },
      });
      return { options, today, board, list };
    }),
  ]);
  const showBranch = session.branchIds.length > 1;
  const view: LeadViewContext = {
    canWrite: can(session, "write", "leads"),
    stages: data.options.stages,
    today: data.today,
    branchNames: showBranch ? Object.fromEntries(branches.map((b) => [b.id, b.name])) : null,
    assign: leadAssignKind(session)
      ? { kind: leadAssignKind(session)!, mode: data.options.assignmentMode, salespeople: data.options.salespeople, userId: session.userId }
      : null,
  };
  const isEmpty = data.board ? data.board.columns.every((c) => c.count === 0) : (data.list?.items.length ?? 0) === 0;
  const filtered = hasLeadFilters(params);

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {heading}
        {view.canWrite ? (
          <Button asChild>
            <Link href="/staff/leads/new" data-testid="add-lead">
              {t("add")}
            </Link>
          </Button>
        ) : null}
      </div>

      <nav aria-label={t("views.label")} className="flex gap-2" data-testid="lead-views">
        {(["board", "list"] as const).map((v) => (
          <Button key={v} asChild variant={params.view === v ? "default" : "outline"} size="sm" className="h-touch md:h-9">
            <Link href={`/staff/leads${leadListQuery({ ...params, view: v, page: 1, stage: v === "list" ? params.stage : null })}`} aria-current={params.view === v ? "page" : undefined}>
              {t(`views.${v}`)}
            </Link>
          </Button>
        ))}
      </nav>

      <form method="get" action="/staff/leads" role="search" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-[repeat(auto-fit,minmax(13rem,1fr))] lg:items-end" data-testid="lead-filters">
        {params.view === "list" ? <input type="hidden" name="view" value="list" /> : null}
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="lead-assigned">{t("filters.assigned")}</Label>
          <select id="lead-assigned" name="assigned" defaultValue={params.assigned ?? ""} className={nativeSelect}>
            <option value="">{t("filters.any")}</option>
            <option value="me">{t("filters.assignedMe")}</option>
            <option value="unassigned">{t("filters.assignedUnassigned")}</option>
            {data.options.salespeople
              .filter((p) => p.id !== session.userId)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.fullName}
                </option>
              ))}
          </select>
          <p className="text-xs text-muted-foreground">{t("filters.assignedUnassignedHint")}</p>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="lead-source">{t("filters.source")}</Label>
          <select id="lead-source" name="source" defaultValue={params.sourceId ?? ""} className={nativeSelect}>
            <option value="">{t("filters.any")}</option>
            {data.options.sources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name ?? (s.systemKey ? t(`sources.${s.systemKey}`) : "")}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1.5">
          <Label htmlFor="lead-follow-up">{t("filters.followUp")}</Label>
          <select id="lead-follow-up" name="followUp" defaultValue={params.followUp ?? ""} className={nativeSelect}>
            <option value="">{t("filters.any")}</option>
            {FOLLOW_UP_FILTERS.map((f) => (
              <option key={f} value={f}>
                {t(`filters.followUpOptions.${f}`)}
              </option>
            ))}
          </select>
        </div>
        {params.view === "list" ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="lead-stage">{t("filters.stage")}</Label>
            <select id="lead-stage" name="stage" defaultValue={params.stage ?? ""} className={nativeSelect}>
              <option value="">{t("filters.any")}</option>
              {LEAD_STAGES.map((s) => (
                <option key={s} value={s}>
                  {t(`stages.${s}`)}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        {showBranch ? <BranchFilter branches={branches} value={params.branchId} t={t} /> : null}
        {params.created ? <input type="hidden" name="created" value={params.created} /> : null}
        <div className="flex gap-2">
          <Button type="submit">{t("filters.apply")}</Button>
          {filtered ? (
            <Button asChild variant="outline">
              <Link href={`/staff/leads${leadListQuery({ view: params.view })}`}>{t("filters.clear")}</Link>
            </Button>
          ) : null}
        </div>
      </form>

      {isEmpty ? (
        filtered ? (
          <EmptyState title={t("noResults.title")} description={t("noResults.description")} />
        ) : (
          <EmptyState
            title={t("empty.title")}
            description={t("empty.description")}
            action={
              view.canWrite ? (
                <Button asChild>
                  <Link href="/staff/leads/new">{t("add")}</Link>
                </Button>
              ) : undefined
            }
          />
        )
      ) : data.board ? (
        <LeadBoardView columns={data.board.columns} view={view} params={params} />
      ) : data.list ? (
        <>
          <LeadTable items={data.list.items} view={view} />
          <ul className="flex flex-col gap-3 lg:hidden" data-testid="lead-cards">
            {data.list.items.map((row) => (
              <LeadCard key={row.studentId} row={row} view={view} showStage />
            ))}
          </ul>
          <ListPager params={params} total={data.list.total} t={t} />
        </>
      ) : null}
    </div>
  );
}

function BranchFilter({ branches, value, t }: { branches: { id: string; name: string }[]; value: string | null; t: T }) {
  return (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor="lead-branch">{t("filters.branch")}</Label>
      <select id="lead-branch" name="branch" defaultValue={value ?? ""} className={nativeSelect}>
        <option value="">{t("filters.any")}</option>
        {branches.map((b) => (
          <option key={b.id} value={b.id}>
            {b.name}
          </option>
        ))}
      </select>
    </div>
  );
}

function ListPager({ params, total, t }: { params: LeadListParams; total: number; t: T }) {
  const pages = Math.max(1, Math.ceil(total / LEAD_LIST_PAGE_SIZE));
  if (pages <= 1 && params.page <= 1) return null;
  return (
    <nav className="flex flex-wrap items-center gap-2" aria-label={t("title")}>
      {params.page > 1 ? (
        <Button asChild variant="outline">
          <Link href={`/staff/leads${leadListQuery({ ...params, page: params.page - 1 })}`}>{t("page.previous")}</Link>
        </Button>
      ) : null}
      <span className="text-sm text-muted-foreground tabular-nums">{t("page.summary", { page: params.page, total })}</span>
      {params.page < pages ? (
        <Button asChild variant="outline">
          <Link href={`/staff/leads${leadListQuery({ ...params, page: params.page + 1 })}`}>{t("page.next")}</Link>
        </Button>
      ) : null}
    </nav>
  );
}

function LeadTable({ items, view }: { items: Awaited<ReturnType<typeof listLeads>>["items"]; view: LeadViewContext }) {
  const t = useTranslations("leads");
  const sourceLabel = useSourceLabel();
  return (
    <div className="hidden lg:block" data-testid="lead-table">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t("list.columns.name")}</TableHead>
            <TableHead>{t("list.columns.parent")}</TableHead>
            <TableHead>{t("list.columns.stage")}</TableHead>
            <TableHead>{t("list.columns.source")}</TableHead>
            <TableHead>{t("list.columns.assignee")}</TableHead>
            <TableHead>{t("list.columns.followUp")}</TableHead>
            <TableHead>{t("list.columns.note")}</TableHead>
            {view.branchNames ? <TableHead>{t("list.columns.branch")}</TableHead> : null}
            {view.canWrite ? <TableHead>{t("list.columns.actions")}</TableHead> : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((row) => (
            <TableRow key={row.studentId} data-testid="lead-row" data-own={row.isOwn ? "true" : undefined} className={row.isOwn ? "bg-primary/5" : undefined}>
              <TableCell>
                <Link href={`/staff/students/${row.studentId}`} className="font-medium text-primary-text underline-offset-4 hover:underline">
                  {row.studentFullName}
                </Link>
                <span className="block text-xs text-muted-foreground tabular-nums">{row.studentCode}</span>
                {row.isOwn ? <Badge variant="default">{t("card.own")}</Badge> : null}
              </TableCell>
              <TableCell>
                {row.guardianFullName}
                {row.guardianPhone ? <span className="block text-xs text-muted-foreground tabular-nums">{formatVnPhone(row.guardianPhone)}</span> : null}
              </TableCell>
              <TableCell>
                <Badge variant="secondary">{t(`stages.${row.stage}`)}</Badge>
                {row.stage === "lost" && row.lostReason ? <span className="block text-xs text-muted-foreground">{t(`lostReasons.${row.lostReason}`)}</span> : null}
              </TableCell>
              <TableCell>{sourceLabel(row.source)}</TableCell>
              <TableCell>
                {row.assignedUser?.fullName ?? <span className="text-muted-foreground">{t("card.unassigned")}</span>}
                {row.assigneeInactive ? (
                  <Badge variant="warning" className="ml-1" data-testid="assignee-left">
                    {t("card.assigneeLeft")}
                  </Badge>
                ) : null}
              </TableCell>
              <TableCell className="tabular-nums whitespace-nowrap">
                {row.nextFollowUpDate ? formatDate(row.nextFollowUpDate) : ""}
                {isOverdue(row, view.today) ? <Badge variant="destructive" className="ml-1">{t("card.overdue")}</Badge> : null}
              </TableCell>
              <TableCell className="max-w-64" data-testid="lead-row-note">
                {row.note ? <span className="line-clamp-2 text-sm break-words whitespace-pre-line">{row.note}</span> : null}
              </TableCell>
              {view.branchNames ? <TableCell>{view.branchNames[row.branchId]}</TableCell> : null}
              {view.canWrite ? (
                <TableCell className="flex gap-2">
                  <MoveLeadDialog
                    studentId={row.studentId}
                    studentName={row.studentFullName}
                    version={row.version}
                    stage={row.stage}
                    stages={view.stages}
                    nextFollowUpDate={row.nextFollowUpDate}
                    today={view.today}
                  />
                  <AssignControl row={row} view={view} />
                </TableCell>
              ) : null}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}
