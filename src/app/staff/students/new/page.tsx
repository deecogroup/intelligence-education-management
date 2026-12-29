import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { branch, withTenant } from "@/db";
import { studentFieldsEnabled } from "@/features/student-fields/flag";
import { studentFormFields } from "@/features/student-fields/service";
import { requireStaff } from "@/lib/auth";
import { allowedBranchIdsFor, checkPageAccess, getBranchScope, listAllowedBranches } from "@/lib/permissions";
import { StudentForm } from "../student-form";

// Add a student by hand (issue #33). Owner, branch managers and sales, in their branches; the
// accountant, HR and teachers see a refusal (403, audited).
export default function NewStudentPage() {
  return (
    <Suspense>
      <NewStudent />
    </Suspense>
  );
}

async function NewStudent() {
  const session = await requireStaff();
  const t = await getTranslations("students");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("form.addTitle")}</h1>;
  if (!(await checkPageAccess(session, "write", "students"))) {
    return (
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const writable = new Set(allowedBranchIdsFor(session, "write", "students"));
  const [allowed, scope, names, customFields] = await Promise.all([
    listAllowedBranches(session),
    getBranchScope(),
    // Branch names are not restricted: used to name another branch's sibling or duplicate.
    withTenant(session.ctx, (tx) => tx.select({ id: branch.id, name: branch.name }).from(branch)),
    // The center's own fields (#172), behind FEATURE_STUDENT_FIELDS.
    studentFieldsEnabled() ? withTenant(session.ctx, (tx) => studentFormFields(tx)) : Promise.resolve([]),
  ]);
  const branches = allowed.filter((b) => writable.has(b.id));
  const defaultBranchId = scope.selected && writable.has(scope.selected) ? scope.selected : branches[0]?.id;
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
      {heading}
      <StudentForm branches={branches} defaultBranchId={defaultBranchId} branchNames={Object.fromEntries(names.map((b) => [b.id, b.name]))} customFields={customFields} />
    </div>
  );
}
