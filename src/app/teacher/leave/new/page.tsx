import { UserXIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { LeaveForm } from "@/components/leave/leave-form";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { teacher, withTenant } from "@/db";
import { leaveRequestsEnabled } from "@/features/leave/flag";
import { sql } from "drizzle-orm";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess } from "@/lib/permissions";
import { tenantToday } from "@/lib/tenancy/today";

// The teacher's leave form (issue #104 AC1, AC7): days (whole or part), reason, a preview of the
// sessions it covers by branch, then send. Phone-first. Behind FEATURE_LEAVE_REQUESTS. Only the
// teacher may write (other roles are refused, 403 audited).
export default function TeacherLeaveNewPage() {
  return (
    <Suspense>
      <TeacherLeaveNew />
    </Suspense>
  );
}

async function TeacherLeaveNew() {
  const session = await requireStaff();
  if (!leaveRequestsEnabled()) notFound();
  const t = await getTranslations("leave");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("newTitle")}</h1>;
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
  const data = await withTenant(session.ctx, async (tx) => {
    const [own] = await tx.select({ id: teacher.id }).from(teacher).where(sql`${teacher.id} = app_current_teacher_id() and ${teacher.isActive}`);
    if (!own) return null;
    return tenantToday({ tx }, session.tenantId);
  });
  if (!data) {
    return (
      <div className="flex flex-col gap-4">
        {heading}
        <EmptyState icon={<UserXIcon aria-hidden />} title={t("noProfile.title")} description={t("noProfile.body")} />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      {heading}
      <p className="text-sm text-muted-foreground">{t("intro")}</p>
      <LeaveForm today={data.today} timeZone={data.timeZone} />
    </div>
  );
}
