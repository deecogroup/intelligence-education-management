import { PlusIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { MyLeaveList } from "@/components/leave/my-leave-list";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { withTenant } from "@/db";
import { leaveRequestsEnabled } from "@/features/leave/flag";
import { listMyLeaveRequests } from "@/features/leave/service";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess } from "@/lib/permissions";
import { tenantToday } from "@/lib/tenancy/today";

// "My leave" (issue #104 AC4): the teacher's requests with the decision of every branch, newest
// first, and cancel. Phone-first. Behind FEATURE_LEAVE_REQUESTS. Other roles are pointed to the
// notifications (they read requests from there).
export default function TeacherLeavePage({ searchParams }: PageProps<"/teacher/leave">) {
  return (
    <Suspense>
      <TeacherLeave searchParams={searchParams} />
    </Suspense>
  );
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

async function TeacherLeave({ searchParams }: Pick<PageProps<"/teacher/leave">, "searchParams">) {
  const session = await requireStaff();
  if (!leaveRequestsEnabled()) notFound();
  const t = await getTranslations("leave");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("myTitle")}</h1>;
  if (!(await checkPageAccess(session, "read", "leave_requests", undefined, { ownRows: true }))) {
    return (
      <div className="flex flex-col gap-4">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  if (session.role !== "teacher") {
    return (
      <div className="flex flex-col gap-4">
        {heading}
        <EmptyState
          title={t("notTeacher.title")}
          description={t("notTeacher.body")}
          action={
            <Button asChild variant="outline" size="lg">
              <Link href="/staff/notifications">{t("notTeacher.link")}</Link>
            </Button>
          }
        />
      </div>
    );
  }
  const raw = (await searchParams).before;
  const before = typeof raw === "string" && DATE.test(raw) ? raw : undefined;
  const data = await withTenant(session.ctx, async (tx) => {
    const result = await listMyLeaveRequests(tx, session, { before });
    const { timeZone } = await tenantToday({ tx }, session.tenantId);
    return result.ok ? { ...result.data, timeZone } : null;
  });
  const newButton = (
    <Button asChild size="lg" className="w-full sm:w-auto">
      <Link href="/teacher/leave/new" data-testid="leave-new-link">
        <PlusIcon aria-hidden />
        {t("newButton")}
      </Link>
    </Button>
  );
  return (
    <div className="flex flex-col gap-4">
      {heading}
      {newButton}
      {!data || data.items.length === 0 ? (
        <EmptyState title={t("list.emptyTitle")} description={t("list.emptyBody")} />
      ) : (
        <>
          <MyLeaveList items={data.items} timeZone={data.timeZone} />
          {data.nextBefore && (
            <Button asChild variant="outline" size="lg">
              <Link href={`/teacher/leave?before=${data.nextBefore}`}>{t("list.more")}</Link>
            </Button>
          )}
        </>
      )}
    </div>
  );
}
