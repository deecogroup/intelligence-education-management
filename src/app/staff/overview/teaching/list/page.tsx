import { ArrowLeftIcon } from "lucide-react";
import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { EmptyState } from "@/components/ui/empty-state";
import { eq } from "drizzle-orm";
import { branch, withTenant } from "@/db";
import { CARE_LIST_PAGE_MAX, listMakeupCreditItems, recordMakeupCreditListView } from "@/features/attendance/care-months";
import { listRoomUsage, listTeachingSessions } from "@/features/classes/teaching-months";
import { listPortalSignIns, recordPortalSignInListView } from "@/features/portal-home/sign-in-months";
import { teachingListQuery } from "@/features/owner-overview/teaching-chart";
import { monthOf } from "@/features/finance-reports/params";
import { financeBranchIds } from "@/features/finance-reports/service";
import { overviewQuery, parseTeachingListParams, TEACHING_LIST_PAGE, TEACHING_PAGE } from "@/features/owner-overview/params";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { beginPageView } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { todayIn } from "@/lib/format/date";
import { checkPageAccess, getBranchScope } from "@/lib/permissions";
import { getTenantSetting } from "@/lib/settings/read";
import { CreditList, ListPager, RoomList, SessionList, SignInList } from "./teaching-list";

// Owner > Business performance > Teaching and parents > list (issue #158): the rows behind one figure (sessions, cancelled or
// substituted sessions, room usage, make-up credits) for the same month and branch as the tile or bar that opened it. Same roles as the
// overview (`finance_reports`): sales, HR and teachers are refused (403, audited) before anything is read. The session and room lists name
// no student and are not audited; the make-up credit list names students (minors), so every load writes one `student.list_viewed`
// entry (rows, searched: false, list: "makeup_credits"). At most 200 rows. The list behind the portal sign-ins (#514) names parents
// and students: one row per login, 50 a page, one `student.list_viewed` entry (list: "portal_sign_ins") per load; never a phone.
export default function TeachingListPage({ searchParams }: PageProps<"/staff/overview/teaching/list">) {
  return (
    <Suspense>
      <TeachingListContent searchParams={searchParams} />
    </Suspense>
  );
}

async function TeachingListContent({ searchParams }: Pick<PageProps<"/staff/overview/teaching/list">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("ownerOverview");
  const tl = await getTranslations("ownerOverview.teachingList");
  const raw = await searchParams;
  const zone = await withTenant(session.ctx, (tx) => tenantTimeZone(tx, session.ctx.tenantId));
  const currentMonth = monthOf(todayIn(zone));
  const params = parseTeachingListParams(raw, currentMonth);
  if (!(await checkPageAccess(session, "read", "finance_reports", params.branchId))) {
    return (
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
        <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>
        <ForbiddenState />
      </div>
    );
  }
  const back = (
    <Link href={`${TEACHING_PAGE}${overviewQuery({ branchId: params.branchId, month: params.month === currentMonth ? null : params.month })}`} className="inline-flex items-center gap-1 text-sm underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none" data-testid="teaching-list-back">
      <ArrowLeftIcon className="size-4" aria-hidden />
      {tl("back")}
    </Link>
  );
  if (params.kind === null || params.problem) {
    return (
      <div className="mx-auto flex w-full max-w-7xl flex-col gap-4">
        {back}
        <h1 className="text-xl font-semibold lg:text-2xl">{tl("title")}</h1>
        <p role="alert" className="text-sm text-destructive" data-testid="teaching-list-problem">
          {tl("problem")}
        </p>
      </div>
    );
  }
  const kind = params.kind;
  const scope = await getBranchScope();
  const branchIds = financeBranchIds(session, params.branchId, scope.branchIds);
  const showBranch = branchIds.length > 1;
  const audit = await beginPageView();
  const q = { branchIds, month: params.month };
  const titleKey = kind === "sessions" ? (params.report === "late" ? "late" : "sessions") : kind === "makeup" ? (params.status === "expired" ? "makeupExpired" : "makeupOutstanding") : kind;
  const mText = { month: Number(params.month.slice(5)), year: params.month.slice(0, 4) };

  let body: ReactNode;
  let count: string;
  let truncated = false;
  let note: string | null = null;
  let pager: ReactNode = null;
  if (kind === "signins") {
    // A writable transaction: the audit entry is written with the read.
    const r = await withTenant(session.ctx, async (tx) => {
      const out = await listPortalSignIns(tx, session.ctx, { ...q, page: params.page });
      await recordPortalSignInListView(tx, session.ctx, branchIds, out.items.length, audit);
      return out;
    });
    count = tl("countAccounts", { count: r.total });
    note = tl("signInsNote");
    body = r.items.length === 0 ? <EmptyState title={tl("none")} /> : <SignInList items={r.items} showBranch={showBranch} timeZone={zone} />;
    const href = (page: number) => `${TEACHING_LIST_PAGE}${teachingListQuery({ kind: "signins", month: params.month, branchId: params.branchId, page })}`;
    const pages = Math.ceil(r.total / r.pageSize);
    if (pages > 1) pager = <ListPager page={r.page} pages={pages} previous={r.page > 1 ? href(r.page - 1) : null} next={r.page < pages ? href(r.page + 1) : null} />;
  } else if (kind === "rooms") {
    const rows = await withTenant(session.ctx, async (tx) => listRoomUsage(tx, session.ctx, { ...q, openHoursPerWeek: await getTenantSetting(tx, "schedule.room_open_hours_per_week") }));
    count = tl("countRooms", { count: rows.items.length });
    note = tl("roomsNote");
    body = rows.items.length === 0 ? <EmptyState title={tl("none")} /> : <RoomList items={rows.items} showBranch={showBranch} />;
  } else if (kind === "makeup") {
    const status = params.status ?? "outstanding";
    const r = await withTenant(session.ctx, async (tx) => {
      const out = await listMakeupCreditItems(tx, session.ctx, { ...q, status });
      await recordMakeupCreditListView(tx, session.ctx, branchIds, out.items.length, audit);
      return out;
    });
    count = tl("countCredits", { count: r.items.length });
    truncated = r.truncated;
    note = status === "outstanding" ? tl("creditsNote") : null;
    body = r.items.length === 0 ? <EmptyState title={tl("none")} /> : <CreditList items={r.items} showBranch={showBranch} />;
  } else {
    const r = await withTenant(session.ctx, (tx) => listTeachingSessions(tx, session.ctx, { ...q, kind, report: params.report ?? undefined }));
    count = tl("countSessions", { count: r.items.length });
    truncated = r.truncated;
    body = r.items.length === 0 ? <EmptyState title={tl("none")} /> : <SessionList items={r.items} showBranch={showBranch} />;
  }
  const branchName = params.branchId ? (await withTenant(session.ctx, (tx) => tx.select({ name: branch.name }).from(branch).where(eq(branch.id, params.branchId!))))[0]?.name : null;
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-4">
      {back}
      <h1 className="text-xl font-semibold lg:text-2xl">{tl(`kinds.${titleKey}`)}</h1>
      <p className="text-sm text-muted-foreground" data-testid="teaching-list-scope">
        {[tl("scope", mText), branchName ? tl("scopeBranch", { branch: branchName }) : null, count].filter(Boolean).join(" · ")}
      </p>
      {body}
      {pager}
      {note ? <p className="text-sm text-muted-foreground">{note}</p> : null}
      {truncated ? <p className="text-sm text-muted-foreground">{tl("truncated", { count: CARE_LIST_PAGE_MAX })}</p> : null}
    </div>
  );
}
