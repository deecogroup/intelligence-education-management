import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Label } from "@/components/ui/label";
import { withTenant } from "@/db";
import { parseTaskParams, taskQuery } from "@/features/follow-ups/params";
import { canSyncOverdue } from "@/features/follow-ups/service";
import { referralsEnabled } from "@/features/referrals/flag";
import { ledgerBranchIds } from "@/features/tuition-ledger/service";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess, getBranchScope, listAllowedBranches } from "@/lib/permissions";
import { listAssignableUsers, listFollowUpTasks } from "@/modules/records";
import { TaskList } from "./task-list";

// My tasks (issue #118): the follow-up tasks assigned to the signed-in user, soonest due first. A
// salesperson records the contact outcome (with its date) and marks a task done. The owner,
// branch managers and accountants can also open every task of their branches and reassign a task
// to someone who works at its branch. Marking a task done never clears overdue: only payment
// does (AC4). HR and teachers see a refusal (403, audited) before anything is looked up.
export default function TuitionTasksPage({ searchParams }: PageProps<"/staff/tuition/tasks">) {
  return (
    <Suspense>
      <TasksContent searchParams={searchParams} />
    </Suspense>
  );
}

const nativeSelect =
  "flex h-touch w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none md:h-10 md:text-sm";

async function TasksContent({ searchParams }: Pick<PageProps<"/staff/tuition/tasks">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("followUpTasks");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  const params = parseTaskParams(await searchParams);
  if (!(await checkPageAccess(session, "read", "tuition", params.branchId))) {
    return (
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const isManager = canSyncOverdue(session);
  // Sales have no branch-wide view: the database shows them their own tasks whatever is asked.
  const scopeValue = isManager ? params.scope : "mine";
  const scope = await getBranchScope();
  const branchIds = ledgerBranchIds(session, params.branchId, scope.branchIds);
  const [branches, { page, assignable }] = await Promise.all([
    listAllowedBranches(session),
    withTenant(session.ctx, async (tx) => {
      const page = await listFollowUpTasks(tx, { branchIds, scope: scopeValue, status: params.status }, params.cursor);
      const assignable = isManager ? await listAssignableUsers(tx, [...new Set(page.items.map((i) => i.branchId))]) : [];
      return { page, assignable };
    }),
  ]);
  const showBranch = session.branchIds.length > 1;
  const query = { branchId: params.branchId, scope: scopeValue, status: params.status };
  const filtered = params.branchId !== null || scopeValue !== "mine" || params.status !== "open";

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
      {heading}
      <p className="text-sm text-muted-foreground">
        {t("intro")}
        {referralsEnabled() ? ` ${t("introReferral")}` : null}
      </p>
      <form method="get" action="/staff/tuition/tasks" role="search" aria-label={t("filters.label")} className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="task-filters">
        {isManager ? (
          <div className="col-span-2 flex flex-col gap-1.5 lg:col-span-1">
            <Label htmlFor="task-scope">{t("filters.scope")}</Label>
            <select id="task-scope" name="scope" defaultValue={scopeValue} className={nativeSelect}>
              <option value="mine">{t("scope.mine")}</option>
              <option value="branch">{t("scope.branch")}</option>
            </select>
          </div>
        ) : null}
        {showBranch ? (
          <div className="col-span-2 flex flex-col gap-1.5 lg:col-span-1">
            <Label htmlFor="task-branch">{t("filters.branch")}</Label>
            <select id="task-branch" name="branch" defaultValue={params.branchId ?? ""} className={nativeSelect}>
              <option value="">{t("filters.branchAny")}</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </div>
        ) : null}
        <div className="col-span-2 flex flex-col gap-1.5 lg:col-span-1">
          <Label htmlFor="task-status">{t("filters.status")}</Label>
          <select id="task-status" name="status" defaultValue={params.status} className={nativeSelect}>
            <option value="open">{t("status.open")}</option>
            <option value="done">{t("status.done")}</option>
          </select>
        </div>
        <div className="col-span-2 flex items-end gap-2 lg:col-span-1">
          <Button type="submit">{t("filters.apply")}</Button>
          {filtered ? (
            <Button asChild variant="outline">
              <Link href="/staff/tuition/tasks">{t("filters.clear")}</Link>
            </Button>
          ) : null}
        </div>
      </form>
      {params.branchProblem ? (
        <p role="alert" className="text-sm text-destructive" data-testid="task-branch-problem">
          {t("filters.branchProblem")}
        </p>
      ) : null}

      {page.items.length === 0 ? (
        filtered || params.cursor ? (
          <EmptyState title={t("noResults.title")} description={t("noResults.description")} />
        ) : (
          <EmptyState title={t("empty.title")} description={t("empty.description")} />
        )
      ) : (
        <TaskList tasks={page.items} assignable={assignable} canReassign={isManager} showBranch={showBranch} showAssignee={scopeValue === "branch"} />
      )}

      {page.nextCursor || params.cursor ? (
        <nav className="flex flex-wrap gap-2" aria-label={t("title")}>
          {params.cursor ? (
            <Button asChild variant="outline">
              <Link href={`/staff/tuition/tasks${taskQuery(query)}`}>{t("firstPage")}</Link>
            </Button>
          ) : null}
          {page.nextCursor ? (
            <Button asChild variant="outline">
              <Link href={`/staff/tuition/tasks${taskQuery({ ...query, after: page.nextCursor })}`} data-testid="task-next">
                {t("nextPage")}
              </Link>
            </Button>
          ) : null}
        </nav>
      ) : null}
    </div>
  );
}
