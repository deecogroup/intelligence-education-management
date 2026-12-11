import { asc, eq } from "drizzle-orm";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { branch, withTenant } from "@/db";
import { listCourses } from "@/features/courses/service";
import { requireStaff } from "@/lib/auth";
import { allowedBranchIdsFor, can, checkPageAccess } from "@/lib/permissions";
import { CoursesView } from "./courses-view";

// Course catalogue (issue #29). Office staff screen, desktop-first, usable at 375 px. Every
// staff role sees course names; list prices only for roles that may read them (defaults
// row 36); the owner and branch managers (their own courses) add and edit.
export default function CoursesPage() {
  return (
    <Suspense>
      <CoursesPageContent />
    </Suspense>
  );
}

async function CoursesPageContent() {
  const session = await requireStaff();
  const t = await getTranslations("courses");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  if (!(await checkPageAccess(session, "read", "courses"))) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const { courses, branches } = await withTenant(session.ctx, async (tx) => ({
    courses: await listCourses(tx, session),
    branches: await tx
      .select({ id: branch.id, name: branch.name, status: branch.status })
      .from(branch)
      .where(eq(branch.tenantId, session.ctx.tenantId))
      .orderBy(asc(branch.name)),
  }));
  const writable = new Set(allowedBranchIdsFor(session, "write", "courses"));
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      {heading}
      <p className="text-sm text-muted-foreground">{t("intro")}</p>
      <CoursesView
        courses={courses}
        // Branch names only of the user's own branches (owners: all); other offers are counted.
        branches={branches
          .filter((b) => session.ctx.branchIds.includes(b.id))
          .map((b) => ({ id: b.id, name: b.name, writable: writable.has(b.id) && b.status === "active" }))}
        canCreate={can(session, "write", "courses") && writable.size > 0}
        showFees={can(session, "read", "course_fees")}
        canSetFee={can(session, "write", "course_fees")}
        showRenewalRules={can(session, "read", "renewal_rules")}
      />
    </div>
  );
}
