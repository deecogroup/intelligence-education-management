import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { headers } from "next/headers";
import { branchNames, importBranches, importHistoryRows, importWizardEnabled, paymentImportBranches, scheduleImportBranches, syllabusImportCourses } from "@/features/import/runtime";
import { requireStaff } from "@/lib/auth";
import { can, checkPageAccess, getBranchScope } from "@/lib/permissions";
import { parseImportKind } from "@/features/import/link";
import { ImportHistory } from "./import-history";
import { ImportWizard } from "./import-wizard";

// Office staff screen (desktop-first, works at 375 px). Behind FEATURE_IMPORT_WIZARD.
// Owner, branch managers and sales, for their own branches (issue #6); the accountant for payment
// history only (#87); HR for teacher files only (#177); others see a refusal.
export default function ImportPage({ searchParams }: PageProps<"/staff/students/import">) {
  return (
    <Suspense>
      <ImportPageContent searchParams={searchParams} />
    </Suspense>
  );
}

async function ImportPageContent({ searchParams }: Pick<PageProps<"/staff/students/import">, "searchParams">) {
  const session = await requireStaff();
  if (!importWizardEnabled()) notFound();
  const t = await getTranslations("import");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  // Payment imports (#87) need tuition rights, not the import right: the accountant has those only.
  // Teacher files (#177): HR has the teachers right and no import right; the server limits every route to the kinds it may use.
  if (!can(session, "write", "tuition") && !can(session, "write", "teachers") && !(await checkPageAccess(session, "write", "import"))) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  // Active branches where the role may import (permission map), for the picker.
  // Names of every branch, to name the branch of an existing student in the check step.
  // Courses whose syllabus the user may import (#91); the kind is offered only when there is one.
  const [branches, paymentBranches, roomBranches, teacherBranches, classBranches, scope, names, history, courses] = await Promise.all([
    importBranches(session),
    paymentImportBranches(session),
    scheduleImportBranches(session, "rooms"),
    scheduleImportBranches(session, "teachers"),
    scheduleImportBranches(session, "classes"),
    getBranchScope(),
    branchNames(session.ctx),
    importHistoryRows(session, await headers()),
    syllabusImportCourses(session),
  ]);
  // Start on the branch chosen in the switcher, when one is chosen and offered here.
  const scheduleBranches = { rooms: roomBranches, teachers: teacherBranches, classes: classBranches };
  const defaultBranchId =
    scope.selected && [...branches, ...paymentBranches, ...roomBranches, ...teacherBranches, ...classBranches].some((b) => b.id === scope.selected)
      ? scope.selected
      : undefined;
  // ?kind= only preselects (#646); the wizard ignores a kind this role may not import, and the routes check every right again.
  const initialKind = parseImportKind((await searchParams).kind);
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      {heading}
      <ImportWizard initialKind={initialKind} branches={branches} paymentBranches={paymentBranches} scheduleBranches={scheduleBranches} defaultBranchId={defaultBranchId} branchNames={names} courses={courses} />
      <ImportHistory items={history} branchNames={names} />
    </div>
  );
}
