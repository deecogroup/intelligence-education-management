import { and, asc, eq, inArray } from "drizzle-orm";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { branch, withTenant } from "@/db";
import { listLinkableUsers, listTeachers } from "@/features/teachers/service";
import { requireStaff } from "@/lib/auth";
import { allowedBranchIdsFor, can, checkPageAccess, getBranchScope } from "@/lib/permissions";
import { ImportLinkButton } from "../students/import/import-link-button";
import { TeachersView } from "./teachers-view";

// Teacher profiles (issue #36). Office staff screen, desktop-first, usable at 375 px. The
// owner, HR and branch managers see the teachers of the branches in the switcher's scope; the
// owner, HR and the home branch's managers edit them. No pay figures on this screen (AC7); the pay rates sit one click away (issue #141).
export default function TeachersPage() {
  return (
    <Suspense>
      <TeachersPageContent />
    </Suspense>
  );
}

async function TeachersPageContent() {
  const session = await requireStaff();
  const t = await getTranslations("teachers");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  if (!(await checkPageAccess(session, "read", "teachers"))) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const scope = await getBranchScope();
  const writable = new Set(allowedBranchIdsFor(session, "write", "teachers"));
  const canWrite = can(session, "write", "teachers") && writable.size > 0;
  const { teachers, branches, users } = await withTenant(session.ctx, async (tx) => ({
    teachers: await listTeachers(tx, session, scope.branchIds),
    // Names of the user's own branches only (owners: all); other branches are counted.
    branches: session.branchIds.length
      ? await tx
          .select({ id: branch.id, name: branch.name, status: branch.status })
          .from(branch)
          .where(and(eq(branch.tenantId, session.ctx.tenantId), inArray(branch.id, [...session.branchIds])))
          .orderBy(asc(branch.code))
      : [],
    users: canWrite ? await listLinkableUsers(tx, session) : [],
  }));
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {heading}
        <ImportLinkButton session={session} kind="teachers" />
      </div>
      <p className="text-sm text-muted-foreground">{t("intro")}</p>
      <TeachersView
        teachers={teachers}
        // Only branches where this user manages teachers can be chosen (teacher_branch policies).
        branches={branches.map((b) => ({ id: b.id, name: b.name, writable: writable.has(b.id) && b.status === "active" }))}
        linkableUsers={users}
        canCreate={canWrite && branches.some((b) => writable.has(b.id) && b.status === "active")}
        canViewTimetable={can(session, "read", "teacher_timetable")}
      />
    </div>
  );
}
