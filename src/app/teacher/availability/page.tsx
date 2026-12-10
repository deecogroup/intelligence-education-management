import { UserXIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { AvailabilityEditor } from "@/components/availability/availability-editor";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { withTenant } from "@/db";
import { teacherAvailabilityEnabled } from "@/features/availability/flag";
import { getAvailabilityScreen, ownTeacherId } from "@/features/availability/service";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess } from "@/lib/permissions";

// A teacher's own weekly availability (issue #103 AC1, AC2, AC4): per branch taught at, the hours
// available on each weekday and whole days off, from a day. Phone-first. Behind
// FEATURE_TEACHER_AVAILABILITY. Other roles are pointed to the grid of their branches; the
// owner's, managers' and HR's way to edit a teacher is the grid.
export default function TeacherAvailabilityPage() {
  return (
    <Suspense>
      <TeacherAvailability />
    </Suspense>
  );
}

async function TeacherAvailability() {
  const session = await requireStaff();
  if (!teacherAvailabilityEnabled()) notFound();
  const t = await getTranslations("availability");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("titleOwn")}</h1>;
  if (!(await checkPageAccess(session, "read", "teacher_availability", undefined, { ownRows: true }))) {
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
              <Link href="/staff/teachers/availability">{t("notTeacher.link")}</Link>
            </Button>
          }
        />
      </div>
    );
  }
  const data = await withTenant(session.ctx, async (tx) => {
    const id = await ownTeacherId(tx);
    if (!id) return null;
    const result = await getAvailabilityScreen({ tx }, session, { teacherId: id });
    return result.ok ? result.data : null;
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
      <p className="text-sm text-muted-foreground">{t("introOwn")}</p>
      <AvailabilityEditor
        branches={data.branches}
        timeZone={data.timeZone}
        branchNames={Object.fromEntries(data.branches.map((b) => [b.branchId, b.branchName]))}
      />
    </div>
  );
}
