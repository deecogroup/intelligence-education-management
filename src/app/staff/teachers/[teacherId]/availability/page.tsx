import { ArrowLeftIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { headers } from "next/headers";
import { Suspense } from "react";
import { z } from "zod";
import { AvailabilityEditor } from "@/components/availability/availability-editor";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { withTenant } from "@/db";
import { teacherAvailabilityEnabled } from "@/features/availability/flag";
import { getAvailabilityScreen } from "@/features/availability/service";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { auditForbidden, can, checkPageAccess, isForbiddenError } from "@/lib/permissions";

// Teacher profile → Availability (issue #103 AC3, AC5). The owner, branch managers and HR edit the
// availability of a teacher at their branches; accountants and sales read it (no form); a teacher
// opens their own (another teacher's is refused, 403 audited). A teacher not at the user's branches
// is a 404. Desktop-first office screen, usable at 375 px. Behind FEATURE_TEACHER_AVAILABILITY.
export default function StaffTeacherAvailabilityPage({ params }: PageProps<"/staff/teachers/[teacherId]/availability">) {
  return (
    <Suspense>
      <StaffTeacherAvailability params={params} />
    </Suspense>
  );
}

async function StaffTeacherAvailability({ params }: Pick<PageProps<"/staff/teachers/[teacherId]/availability">, "params">) {
  const session = await requireStaff();
  if (!teacherAvailabilityEnabled()) notFound();
  const t = await getTranslations("availability");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("titleTeacher")}</h1>;
  const forbidden = (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      {heading}
      <ForbiddenState />
    </div>
  );
  if (!(await checkPageAccess(session, "read", "teacher_availability", undefined, { ownRows: true }))) return forbidden;
  const id = z.uuid().safeParse((await params).teacherId);
  if (!id.success) notFound();
  let result;
  try {
    result = await withTenant(session.ctx, (tx) => getAvailabilityScreen({ tx }, session, { teacherId: id.data.toLowerCase() }));
  } catch (e) {
    if (!isForbiddenError(e)) throw e;
    await auditForbidden(e, auditRequestFromHeaders(await headers()));
    return forbidden;
  }
  if (!result.ok) notFound();
  const screen = result.data;
  const canWrite = screen.branches.some((b) => b.writable);
  // A teacher login has no grid (403); everyone else goes back to it.
  const backToGrid = can(session, "read", "teacher_availability") && session.role !== "teacher";
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        {backToGrid && (
          <Link href="/staff/teachers/availability" className="inline-flex min-h-touch items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground md:min-h-0">
            <ArrowLeftIcon aria-hidden className="size-4" />
            {t("back")}
          </Link>
        )}
        {heading}
        <p className="font-medium" data-testid="availability-teacher">
          {t("teacher", { name: screen.teacher.fullName })}
        </p>
        <p className="text-sm text-muted-foreground">{canWrite ? (session.role === "teacher" ? t("introOwn") : t("introManage")) : t("introReadOnly")}</p>
      </div>
      <AvailabilityEditor
        branches={screen.branches}
        timeZone={screen.timeZone}
        branchNames={Object.fromEntries(screen.branches.map((b) => [b.branchId, b.branchName]))}
      />
    </div>
  );
}
