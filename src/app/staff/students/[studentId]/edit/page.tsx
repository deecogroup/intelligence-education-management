import { ArrowLeftIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { z } from "zod";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { withTenant } from "@/db";
import { loadStudentForEdit } from "@/features/students/service";
import { tenantToday } from "@/lib/tenancy/today";
import { auditPageView, beginPageView } from "@/lib/audit";
import { studentFieldsEnabled } from "@/features/student-fields/flag";
import { studentFieldFormValues, studentFormFields } from "@/features/student-fields/service";
import { requireStaff } from "@/lib/auth";
import { formatDateTime } from "@/lib/format/date";
import { authorize, checkPageAccess } from "@/lib/permissions";
import { formatVnPhone } from "@/lib/phone";
import { StudentForm } from "../../student-form";
import { ConsentPanel, GuardiansPanel } from "./panels";

// Edit a student, their parents and consent (issue #33). Owner, branch managers and sales in
// their branches; the accountant, HR and teachers see a refusal (403, audited); a student of
// another branch or tenant is a 404. Desktop-first, sections stack on phones.
export default function EditStudentPage({ params }: PageProps<"/staff/students/[studentId]/edit">) {
  return (
    <Suspense>
      <EditStudent params={params} />
    </Suspense>
  );
}

async function EditStudent({ params }: Pick<PageProps<"/staff/students/[studentId]/edit">, "params">) {
  const session = await requireStaff();
  const t = await getTranslations("students");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("form.editTitle")}</h1>;
  if (!(await checkPageAccess(session, "write", "students"))) {
    return (
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const id = z.uuid().safeParse((await params).studentId);
  if (!id.success) notFound();
  const request = await beginPageView();
  const data = await withTenant(session.ctx, async (tx) => {
    const s = await loadStudentForEdit({ tx }, session, id.data.toLowerCase());
    if (!s) return null;
    // The row is visible, so it is in the user's branches; the write right is per branch.
    authorize(session, "write", "students", s.branchId, { entity: { type: "student", id: s.id } });
    // The edit page shows the student's personal data, so opening it is a view (#32 AC8).
    await auditPageView(tx, request, {
      action: "student.viewed",
      entityType: "student",
      entityId: s.id,
      branchId: s.branchId,
      metadata: { tuitionShown: false },
    });
    const { today, timeZone } = await tenantToday({ tx }, session.ctx.tenantId);
    // The center's own fields (#172), behind FEATURE_STUDENT_FIELDS.
    const on = studentFieldsEnabled();
    const customFields = on ? await studentFormFields(tx) : [];
    const customValues = on ? await studentFieldFormValues(tx, s.id) : {};
    return { s, timeZone, today, customFields, customValues };
  });
  if (!data) notFound();
  const { s, timeZone, today, customFields, customValues } = data;
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link href={`/staff/students/${s.id}`} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeftIcon aria-hidden className="size-4" />
          {s.fullName}
        </Link>
        {heading}
        <p className="text-sm text-muted-foreground tabular-nums">{s.studentCode}</p>
      </div>
      <StudentForm
        values={{
          id: s.id,
          version: s.version,
          fullName: s.fullName,
          dateOfBirth: s.dateOfBirth ?? "",
          school: s.school ?? "",
          grade: s.grade ?? "",
          level: s.level ?? "",
          learningGoal: s.learningGoal ?? "",
          leadSource: s.leadSource ?? "",
          messageRecipient: s.messageRecipient,
          phone: s.phone ? formatVnPhone(s.phone) : "",
          status: s.status,
        }}
        customFields={customFields}
        customValues={customValues}
      />
      <GuardiansPanel studentId={s.id} guardians={s.guardians} />
      <ConsentPanel
        studentId={s.id}
        minor={s.minor}
        guardians={s.guardians.map((g) => ({ id: g.id, fullName: g.fullName }))}
        history={s.consent.map((c) => ({ ...c, occurredAt: formatDateTime(c.occurredAt, timeZone) }))}
        today={today}
      />
    </div>
  );
}
