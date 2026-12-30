import { and, asc, eq, inArray } from "drizzle-orm";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { branch, withTenant } from "@/db";
import { listClasses, listClassFormOptions } from "@/features/classes/service";
import { nextLevelEnabled } from "@/features/next-level/flag";
import { listNextLevelDue } from "@/features/next-level/service";
import { waitingListsEnabled } from "@/features/waiting-list/flag";
import { requireStaff } from "@/lib/auth";
import { can, checkPageAccess, getBranchScope } from "@/lib/permissions";
import { ImportLinkButton } from "../students/import/import-link-button";
import { ClassesView } from "./classes-view";

// Classes (issue #37). Office staff screen, desktop-first, usable at 375 px. Every staff role
// sees the classes of the branches in the switcher's scope (a teacher: only their own); the
// owner, branch managers and sales create and edit them. No tuition figures here.
// Next-level proposals (#146, FEATURE_NEXT_LEVEL; owner, branch managers, sales): a count of the classes
// that need a proposal and the filter "Cần đề xuất lớp kế tiếp" (`?filter=next-level`).
export default function ClassesPage({ searchParams }: PageProps<"/staff/classes">) {
  return (
    <Suspense>
      <ClassesPageContent searchParams={searchParams} />
    </Suspense>
  );
}

async function ClassesPageContent({ searchParams }: Pick<PageProps<"/staff/classes">, "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("classes");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  if (!(await checkPageAccess(session, "read", "classes"))) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const scope = await getBranchScope();
  const wantsNextLevel = (await searchParams).filter === "next-level";
  const showNextLevel = nextLevelEnabled() && scope.branchIds.some((b) => can(session, "read", "next_level", b));
  const { classes, branches, options, due } = await withTenant(session.ctx, async (tx) => ({
    classes: await listClasses(tx, session, scope.branchIds),
    due: showNextLevel ? await listNextLevelDue(tx, session, {}) : null,
    // Names of the user's own branches only (owners: all).
    branches: session.branchIds.length
      ? await tx
          .select({ id: branch.id, name: branch.name })
          .from(branch)
          .where(and(eq(branch.tenantId, session.ctx.tenantId), inArray(branch.id, [...session.branchIds])))
          .orderBy(asc(branch.code))
      : [],
    // Choices for new and edited classes, at the branches in scope where the user plans classes.
    options: await listClassFormOptions(tx, session, scope.branchIds),
  }));
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {heading}
        <ImportLinkButton session={session} kind="classes" />
      </div>
      <p className="text-sm text-muted-foreground">{t(session.role === "teacher" ? "introTeacher" : "intro")}</p>
      <ClassesView classes={classes} branches={branches} options={options} showBranch={scope.branchIds.length > 1} showReadOnly={session.role !== "teacher"} scheduleLaterEnabled={waitingListsEnabled()}
        nextLevel={
          showNextLevel && due?.ok
            ? { dueIds: due.data.items.filter((i) => scope.branchIds.includes(i.branchId)).map((i) => i.classId), active: wantsNextLevel }
            : null
        }
      />
    </div>
  );
}
