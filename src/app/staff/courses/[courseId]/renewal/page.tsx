import { ArrowLeftIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { z } from "zod";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { withTenant } from "@/db";
import { getRenewalRules } from "@/features/renewals/rules";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess } from "@/lib/permissions";
import { RenewalRuleEditor } from "./renewal-rule-editor";

// Renewal rule of a course (issue #127 AC1; course detail -> "Renewal rule"). Owner, branch
// managers, sales and the accountant read the rule of the branches they work at; the owner and a
// branch manager set it (one rule per branch; several branches can be saved together). HR and
// teachers see a refusal (403, audited). A course not offered at any of the user's branches is
// not found. Desktop-first, usable at 375 px.
export default function CourseRenewalRulePage({ params }: PageProps<"/staff/courses/[courseId]/renewal">) {
  return (
    <Suspense>
      <CourseRenewalRule params={params} />
    </Suspense>
  );
}

async function CourseRenewalRule({ params }: Pick<PageProps<"/staff/courses/[courseId]/renewal">, "params">) {
  const session = await requireStaff();
  const t = await getTranslations("courses.renewalRule");
  if (!(await checkPageAccess(session, "read", "renewal_rules"))) {
    return (
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
        <h1 className="text-xl font-semibold lg:text-2xl">{t("link")}</h1>
        <ForbiddenState />
      </div>
    );
  }
  const id = z.uuid().safeParse((await params).courseId);
  if (!id.success) notFound();
  const view = await withTenant(session.ctx, (tx) => getRenewalRules(tx, session, id.data.toLowerCase()));
  if (!view) notFound();
  const canEditAny = view.branches.some((b) => b.canEdit);
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link href="/staff/courses" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeftIcon aria-hidden className="size-4" />
          {t("back")}
        </Link>
        <h1 className="text-xl font-semibold lg:text-2xl">{t("title", { name: view.courseName })}</h1>
        <p className="text-sm text-muted-foreground">{t("intro")}</p>
        {!canEditAny && <p className="text-sm text-muted-foreground" data-testid="renewal-rule-read-only">{t("readOnly")}</p>}
      </div>
      <RenewalRuleEditor view={view} />
    </div>
  );
}
