import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { withTenant } from "@/db";
import { studentFieldsEnabled } from "@/features/student-fields/flag";
import { listStudentFields } from "@/features/student-fields/service";
import { requireStaff } from "@/lib/auth";
import { tenantToday } from "@/lib/tenancy/today";
import { checkPageAccess } from "@/lib/permissions";
import { StudentFieldsView } from "./student-fields-view";

// Settings → Thông tin thêm của học viên (issue #172, ADR 0025, behind FEATURE_STUDENT_FIELDS): the owner adds,
// changes, orders, removes and restores the center's own student fields. Owner only (write student_fields);
// everyone else gets a refusal (403, audited). Desktop-first, usable at 375 px.
export default function StudentFieldsPage() {
  return (
    <Suspense>
      <StudentFieldsContent />
    </Suspense>
  );
}

async function StudentFieldsContent() {
  // requireStaff reads the request first, so the flag (a runtime value) is never read while building.
  const session = await requireStaff();
  if (!studentFieldsEnabled()) notFound();
  const t = await getTranslations("studentFields");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  if (!(await checkPageAccess(session, "write", "student_fields"))) {
    return (
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const { fields, timeZone } = await withTenant(session.ctx, async (tx) => ({
    fields: await listStudentFields({ tx }, session),
    timeZone: (await tenantToday({ tx }, session.ctx.tenantId)).timeZone,
  }));
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex max-w-prose flex-col gap-2">
          {heading}
          <p className="text-sm text-muted-foreground">{t("intro")}</p>
        </div>
      </div>
      <StudentFieldsView fields={fields} timeZone={timeZone} />
    </div>
  );
}
