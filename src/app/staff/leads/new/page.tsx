import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { branch, withTenant } from "@/db";
import { getLeadFormOptions } from "@/features/leads/service";
import { tenantToday } from "@/features/students/service";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess, getBranchScope } from "@/lib/permissions";
import { LeadForm } from "../lead-form";

// Add a lead (issue #108 AC1). Owner, branch managers and sales, in their branches; the
// accountant, HR and teachers see a refusal (403, audited).
export default function NewLeadPage() {
  return (
    <Suspense>
      <NewLead />
    </Suspense>
  );
}

async function NewLead() {
  const session = await requireStaff();
  const t = await getTranslations("leads");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("form.title")}</h1>;
  if (!(await checkPageAccess(session, "write", "leads"))) {
    return (
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const scope = await getBranchScope();
  const data = await withTenant(session.ctx, async (tx) => {
    const options = await getLeadFormOptions(tx, session);
    // Branch names are not restricted: used to name another branch's sibling or duplicate.
    const names = await tx.select({ id: branch.id, name: branch.name }).from(branch);
    const { today } = await tenantToday({ tx }, session.ctx.tenantId);
    return { options, names, today };
  });
  const { branches, sources } = data.options;
  const defaultBranchId = scope.selected && branches.some((b) => b.id === scope.selected) ? scope.selected : branches[0]?.id;
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
      {heading}
      <LeadForm branches={branches} sources={sources} defaultBranchId={defaultBranchId} branchNames={Object.fromEntries(data.names.map((b) => [b.id, b.name]))} today={data.today} salespeople={data.options.salespeople} assignmentMode={data.options.assignmentMode} isSales={session.role === "sales"} />
    </div>
  );
}
