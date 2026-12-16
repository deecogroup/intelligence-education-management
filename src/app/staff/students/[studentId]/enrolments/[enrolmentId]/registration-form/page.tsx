import { ArrowLeftIcon } from "lucide-react";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { z } from "zod";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Badge } from "@/components/ui/badge";
import { ErrorState } from "@/components/ui/error-state";
import { withTenant } from "@/db";
import { vouchersEnabled } from "@/features/vouchers/flag";
import { listEnrolmentGifts } from "@/features/vouchers/gifts";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { formatDate } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { checkPageAccess } from "@/lib/permissions";
import { formatVnPhone } from "@/lib/phone";
import { safeLogoUrl } from "@/lib/tenancy/brand";
import { getRegistrationForm, policyBlocks, recordRegistrationFormPrint } from "@/modules/records";
import { PrintButton } from "./print-button";

// Registration form (issue #88): an A4 print page with the center, student, parents, course,
// start date, sessions or months bought, list and agreed price with the discount line, the payment
// schedule, the center's policy text (or a marked placeholder) and signature lines. Owner, branch
// managers, accountants and sales of the enrolment's branch (tuition); HR and teachers get a
// refusal (403, audited) before anything is looked up. Another branch, center or student, a
// missing enrolment or an id that is not a UUID is a 404. Opening the page is one print and writes
// registration_form.printed in the same transaction; a form that cannot be printed (no agreed
// price, schedule not adding up) shows the reason and writes nothing. Links use prefetch={false};
// connection() keeps any prefetch render from reaching the audit write.
export default function RegistrationFormPage({
  params,
}: PageProps<"/staff/students/[studentId]/enrolments/[enrolmentId]/registration-form">) {
  return (
    <Suspense>
      <RegistrationFormView params={params} />
    </Suspense>
  );
}

async function RegistrationFormView({
  params,
}: Pick<PageProps<"/staff/students/[studentId]/enrolments/[enrolmentId]/registration-form">, "params">) {
  const session = await requireStaff();
  const t = await getTranslations("registrationForm");
  const te = await getTranslations("errors");
  if (!(await checkPageAccess(session, "read", "tuition"))) {
    return (
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
        <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>
        <ForbiddenState />
      </div>
    );
  }
  const p = await params;
  const studentId = z.uuid().safeParse(p.studentId);
  const enrolmentId = z.uuid().safeParse(p.enrolmentId);
  if (!studentId.success || !enrolmentId.success) notFound();
  await connection();
  const request = auditRequestFromHeaders(await headers());
  const loaded = await withTenant(session.ctx, async (tx) => {
    const f = await getRegistrationForm(tx, enrolmentId.data.toLowerCase());
    if (!f || f.student.id !== studentId.data.toLowerCase()) return null;
    if (!f.blockedBy) await recordRegistrationFormPrint(tx, f, request);
    // Issue #148 AC3: the gifts promised or given with the enrolment (behind FEATURE_VOUCHERS), read under row security.
    const gifts = vouchersEnabled() ? ((await listEnrolmentGifts(tx, session, [f.enrolmentId])).get(f.enrolmentId) ?? []) : [];
    return { form: f, gifts };
  });
  if (!loaded) notFound();
  const { form, gifts } = loaded;
  const back = `/staff/students/${form.student.id}/enrolments/${form.enrolmentId}`;
  const backLink = (
    <Link
      href={back}
      className="inline-flex min-h-touch items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground md:min-h-0"
    >
      <ArrowLeftIcon aria-hidden className="size-4" />
      {t("back")}
    </Link>
  );
  if (form.blockedBy) {
    return (
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-4" data-testid="registration-form-blocked">
        {backLink}
        <ErrorState title={t("blocked.title")} description={te(form.blockedBy)} />
      </div>
    );
  }
  const price = form.price!;
  const logo = safeLogoUrl(form.center.logoUrl);
  const unitCount =
    form.quantity.unit === "months" ? t("monthsCount", { count: form.quantity.count }) : t("sessionsCount", { count: form.quantity.count });
  const rows: { key: string; label: string; value: string }[] = [
    { key: "branch", label: t("fields.branch"), value: form.branch.name },
    { key: "course", label: t("fields.course"), value: form.course.level ? t("courseWithLevel", { name: form.course.name, level: form.course.level }) : form.course.name },
    { key: "startDate", label: t("fields.startDate"), value: formatDate(form.startDate) },
    { key: "quantity", label: form.quantity.unit === "months" ? t("fields.months") : t("fields.sessions"), value: unitCount },
    ...(form.salespersonName ? [{ key: "salesperson", label: t("fields.salesperson"), value: form.salespersonName }] : []),
  ];
  const priceRows: { key: string; label: string; value: string; strong?: boolean }[] = [
    ...(price.discountVnd !== null && price.listPriceVnd !== null
      ? [
          { key: "listPrice", label: t("fields.listPrice"), value: formatVnd(price.listPriceVnd) },
          { key: "discount", label: t("fields.discount"), value: t("discountValue", { amount: formatVnd(price.discountVnd) }) },
        ]
      : []),
    { key: "agreedPrice", label: t("fields.agreedPrice"), value: formatVnd(price.agreedPriceVnd), strong: true },
  ];
  const blocks = policyBlocks(form.policy.isPlaceholder ? t("policyPlaceholder") : form.policy.text);
  const count = form.schedule.instalments.length;
  const sectionTitle = "text-sm font-semibold uppercase tracking-wide";
  const muted = "text-muted-foreground print:text-black";

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 print:max-w-none print:gap-0" data-testid="registration-form-page">
      {/* A4 on paper; the staff shell's header and menu are hidden by print:hidden. */}
      <style>{"@page { size: A4; margin: 15mm; }"}</style>
      <div className="flex flex-col gap-2 print:hidden">
        {backLink}
        <h1 className="text-xl font-semibold lg:text-2xl">{t("heading", { name: form.student.fullName })}</h1>
        <div className="flex flex-wrap items-center gap-2">
          <PrintButton label={t("print")} />
          {form.policy.isPlaceholder ? (
            <Badge variant="warning" data-testid="registration-form-placeholder-mark">
              {t("placeholderMark")}
            </Badge>
          ) : null}
        </div>
        {form.policy.isPlaceholder ? <p className="text-sm text-muted-foreground">{t("placeholderNote")}</p> : null}
        {form.status !== "active" ? (
          <p className="text-sm text-warning-foreground" role="status" data-testid="registration-form-status-warning">
            <span className="rounded-sm bg-warning px-1.5 py-0.5">{t("statusWarning", { status: form.status })}</span>
          </p>
        ) : null}
      </div>

      <article
        className="flex flex-col gap-5 rounded-lg border bg-card p-4 text-card-foreground sm:p-6 print:rounded-none print:border-0 print:bg-white print:p-0 print:text-black"
        data-testid="registration-form-paper"
        aria-label={t("title")}
      >
        <header className="flex items-start gap-3">
          {logo ? (
            // Tenant logos come from arbitrary https hosts; next/image would need each host configured.
            // eslint-disable-next-line @next/next/no-img-element
            <img src={logo} alt="" className="size-14 shrink-0 rounded-md object-contain" />
          ) : null}
          <div className="min-w-0">
            <p className="text-base font-semibold break-words">{form.center.name}</p>
            <p className={`text-sm break-words ${muted}`}>{form.branch.name}</p>
            {form.branch.address ? <p className={`text-sm break-words ${muted}`}>{form.branch.address}</p> : null}
          </div>
        </header>

        <div className="flex flex-col items-center gap-1 text-center">
          <h2 className="text-xl font-semibold tracking-wide uppercase" data-testid="registration-form-title">
            {t("title")}
          </h2>
          <p className={`text-sm tabular-nums ${muted}`}>{t("printedOn", { date: formatDate(form.printedOn) })}</p>
        </div>

        <section className="flex flex-col gap-2 break-inside-avoid" aria-label={t("sections.student")}>
          <h3 className={sectionTitle}>{t("sections.student")}</h3>
          <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-[11rem_1fr]">
            <dt className={muted}>{t("fields.studentName")}</dt>
            <dd className="font-medium break-words" data-testid="registration-form-student">
              {form.student.fullName}
            </dd>
            <dt className={muted}>{t("fields.studentCode")}</dt>
            <dd className="tabular-nums">{form.student.code}</dd>
          </dl>
        </section>

        <section className="flex flex-col gap-2 break-inside-avoid" aria-label={t("sections.parents")}>
          <h3 className={sectionTitle}>{t("sections.parents")}</h3>
          {form.guardians.length === 0 ? (
            <p className={`text-sm ${muted}`}>{t("noGuardians")}</p>
          ) : (
            <ul className="flex flex-col gap-1 text-sm" data-testid="registration-form-guardians">
              {form.guardians.map((g) => (
                <li key={g.id} className="break-words">
                  {t(g.isPrimary ? "guardianLinePrimary" : "guardianLine", { relationship: t(`relationship.${g.relationship}`), name: g.fullName, phone: formatVnPhone(g.phone) })}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="flex flex-col gap-2 break-inside-avoid" aria-label={t("sections.enrolment")}>
          <h3 className={sectionTitle}>{t("sections.enrolment")}</h3>
          <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-[11rem_1fr]">
            {rows.map((r) => (
              <div key={r.key} className="contents" data-testid={`registration-form-${r.key}`}>
                <dt className={muted}>{r.label}</dt>
                <dd className="break-words tabular-nums">{r.value}</dd>
              </div>
            ))}
          </dl>
        </section>

        <section className="flex flex-col gap-2 break-inside-avoid" aria-label={t("sections.tuition")}>
          <h3 className={sectionTitle}>{t("sections.tuition")}</h3>
          <dl className="grid grid-cols-1 gap-x-4 gap-y-1 text-sm sm:grid-cols-[11rem_1fr]">
            {priceRows.map((r) => (
              <div key={r.key} className="contents" data-testid={`registration-form-${r.key}`}>
                <dt className={muted}>{r.label}</dt>
                <dd className={`tabular-nums ${r.strong ? "text-base font-semibold" : ""}`}>{r.value}</dd>
              </div>
            ))}
          </dl>
        </section>

        {gifts.length > 0 ? (
          <section className="flex flex-col gap-2 break-inside-avoid" aria-label={t("sections.gifts")} data-testid="registration-form-gifts">
            <h3 className={sectionTitle}>{t("sections.gifts")}</h3>
            <ul className="list-disc ps-5 text-sm">
              {gifts.map((g) => (
                <li key={g.id} className="break-words" data-testid="registration-form-gift">
                  {g.description}
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        <section className="flex flex-col gap-2 break-inside-avoid" aria-label={t("sections.schedule")}>
          <h3 className={sectionTitle}>{t("sections.schedule")}</h3>
          {form.schedule.isDefault ? (
            <p className={`text-sm ${muted}`} data-testid="registration-form-schedule-default">
              {t("defaultSchedule")}
            </p>
          ) : null}
          <div className="overflow-x-auto">
            <table className="w-full text-sm" data-testid="registration-form-schedule">
              <thead>
                <tr className="border-b text-left print:border-black">
                  <th scope="col" className="py-1 pe-3 font-medium">
                    {t("columns.instalment")}
                  </th>
                  <th scope="col" className="py-1 pe-3 font-medium">
                    {t("columns.dueDate")}
                  </th>
                  <th scope="col" className="py-1 text-right font-medium">
                    {t("columns.amount")}
                  </th>
                </tr>
              </thead>
              <tbody>
                {form.schedule.instalments.map((i) => (
                  <tr key={i.sequence} className="border-b last:border-0 print:border-black">
                    <td className="py-1 pe-3">{t("instalmentOf", { n: i.sequence, count })}</td>
                    <td className="py-1 pe-3 tabular-nums">{formatDate(i.dueDate)}</td>
                    <td className="py-1 text-right tabular-nums">{formatVnd(i.amountVnd)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="flex flex-col gap-2" aria-label={t("sections.policy")}>
          <h3 className={sectionTitle}>{t("sections.policy")}</h3>
          <div className="flex flex-col gap-2 text-sm" data-testid="registration-form-policy">
            {blocks.map((b, i) =>
              b.type === "list" ? (
                <ul key={i} className="list-disc ps-5">
                  {b.items.map((item, j) => (
                    <li key={j} className="break-words">
                      {item}
                    </li>
                  ))}
                </ul>
              ) : (
                <p key={i} className="break-words">
                  {b.lines.map((line, j) => (
                    <span key={j} className="whitespace-pre-wrap">
                      {j > 0 ? <br /> : null}
                      {line}
                    </span>
                  ))}
                </p>
              ),
            )}
          </div>
        </section>

        <section className="mt-4 grid grid-cols-1 gap-10 text-center text-sm break-inside-avoid sm:grid-cols-2" data-testid="registration-form-signatures">
          <div className="flex flex-col gap-16">
            <p className="font-medium">{t("signatures.parent")}</p>
            <p className="border-t border-current pt-1 text-xs">{t("signatures.date")}</p>
          </div>
          <div className="flex flex-col gap-16">
            <p className="font-medium">{t("signatures.center")}</p>
            <p className="border-t border-current pt-1 text-xs">{t("signatures.date")}</p>
          </div>
        </section>
      </article>
    </div>
  );
}
