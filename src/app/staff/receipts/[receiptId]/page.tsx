import { ArrowLeftIcon, DownloadIcon } from "lucide-react";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { z } from "zod";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { withTenant } from "@/db";
import { receiptDisplay } from "@/features/receipts/display";
import { makeReceiptLabels } from "@/features/receipts/labels";
import { auditRequestFromHeaders, writeAudit } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess } from "@/lib/permissions";
import { safeLogoUrl } from "@/lib/tenancy/brand";
import { getReceipt } from "@/modules/records";
import { PrintButton } from "./print-button";

// A receipt (issue #85 AC2-AC5): the center, branch, number, date, student, course, amount in
// figures and words, method, who recorded it and the balance after it; a voided one is marked
// "Đã hủy" and keeps its number. Owner, branch managers, accountants and sales of the receipt's
// branch (tuition); HR and teachers get a refusal (403, audited) before anything is looked up; a
// receipt of another branch or center, a missing one or an id that is not a UUID is a 404.
// The page is also the A5 print layout (browser print is not audited, opening the page writes student.viewed); the PDF is
// /api/receipts/<id>/pdf. Desktop-first, one column on phones.
export default function ReceiptPage({ params }: PageProps<"/staff/receipts/[receiptId]">) {
  return (
    <Suspense>
      <Receipt params={params} />
    </Suspense>
  );
}

async function Receipt({ params }: Pick<PageProps<"/staff/receipts/[receiptId]">, "params">) {
  const session = await requireStaff();
  const t = await getTranslations("receipt");
  const tp = await getTranslations("payments");
  if (!(await checkPageAccess(session, "read", "tuition"))) {
    return (
      <div className="mx-auto flex w-full max-w-2xl flex-col gap-6">
        <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>
        <ForbiddenState />
      </div>
    );
  }
  const receiptId = z.uuid().safeParse((await params).receiptId);
  if (!receiptId.success) notFound();
  const request = auditRequestFromHeaders(await headers());
  const view = await withTenant(session.ctx, async (tx) => {
    const v = await getReceipt(tx, receiptId.data.toLowerCase());
    if (!v) return null;
    // The page shows the student's name and tuition figures: audited like the enrolment page (ADR 0007).
    await writeAudit(tx, {
      action: "student.viewed",
      entityType: "student",
      entityId: v.student.id,
      branchId: v.branch.id,
      metadata: { tuitionShown: true },
      request,
    });
    return v;
  });
  if (!view) notFound();
  const d = receiptDisplay(
    view,
    makeReceiptLabels(
      (k, v) => t(k as never, v as never),
      (k) => tp(k as never),
    ),
  );
  const logo = safeLogoUrl(view.center.logoUrl);

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-4 print:max-w-none print:gap-0" data-testid="receipt-page">
      {/* A5 on paper; the staff shell's header and menu are hidden by print:hidden. */}
      <style>{"@page { size: A5; margin: 10mm; }"}</style>
      <div className="flex flex-col gap-2 print:hidden">
        <Link
          href={`/staff/students/${view.student.id}/enrolments/${view.enrolmentId}`}
          className="inline-flex min-h-touch items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground md:min-h-0"
        >
          <ArrowLeftIcon aria-hidden className="size-4" />
          {t("back")}
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-xl font-semibold lg:text-2xl">{t("heading", { number: d.number })}</h1>
          {d.voided ? <Badge variant="destructive">{d.voided.mark}</Badge> : null}
        </div>
        <div className="flex flex-wrap gap-2">
          <PrintButton label={t("print")} />
          <Button asChild className="h-touch md:h-10" data-testid="receipt-download">
            <a href={`/api/receipts/${view.receiptId}/pdf`} download>
              <DownloadIcon aria-hidden className="size-4" />
              {t("download")}
            </a>
          </Button>
        </div>
      </div>

      <article
        className="flex flex-col gap-4 rounded-lg border bg-card p-4 text-card-foreground sm:p-6 print:rounded-none print:border-0 print:p-0 print:text-black"
        data-testid="receipt-paper"
        aria-label={d.numberText}
      >
        <header className="flex items-start gap-3">
          {logo ? (
            // Tenant logos come from arbitrary https hosts; next/image would need each host configured.
            // eslint-disable-next-line @next/next/no-img-element
            <img src={logo} alt="" className="size-12 shrink-0 rounded-md object-contain" data-testid="receipt-logo" />
          ) : null}
          <div className="min-w-0">
            <p className="text-base font-semibold break-words" data-testid="receipt-center">
              {d.centerName}
            </p>
            <p className="text-sm break-words text-muted-foreground print:text-black">{d.branchName}</p>
            {d.branchAddress ? <p className="text-sm break-words text-muted-foreground print:text-black">{d.branchAddress}</p> : null}
          </div>
        </header>

        <div className="flex flex-col items-center gap-1 text-center">
          <p className="text-xl font-semibold tracking-wide uppercase" data-testid="receipt-title">
            {d.title}
          </p>
          <p className="text-sm tabular-nums text-muted-foreground print:text-black" data-testid="receipt-number">
            {d.numberText}
          </p>
          {d.voided ? (
            <div className="flex flex-col items-center gap-0.5 text-sm text-destructive print:text-black" data-testid="receipt-voided">
              <p className="rounded-md border-2 border-current px-3 py-1 text-lg font-semibold uppercase">{d.voided.mark}</p>
              {d.voided.lines.map((line) => (
                <p key={line} className="break-words">
                  {line}
                </p>
              ))}
            </div>
          ) : null}
        </div>

        <dl className="grid grid-cols-1 gap-x-4 gap-y-2 border-y py-4 text-sm sm:grid-cols-[10rem_1fr]">
          {d.rows.map((r) => (
            <div key={r.key} className="contents" data-testid={`receipt-${r.key}`}>
              <dt className="text-muted-foreground print:text-black">{r.label}</dt>
              <dd className="break-words tabular-nums">{r.value}</dd>
            </div>
          ))}
        </dl>

        <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm sm:grid-cols-[10rem_1fr]">
          <dt className="text-muted-foreground print:text-black">{d.amount.label}</dt>
          <dd className={`text-xl font-semibold tabular-nums ${d.voided ? "line-through" : ""}`} data-testid="receipt-amount">
            {d.amount.figures}
          </dd>
          <dt className="text-muted-foreground print:text-black">{d.amount.wordsLabel}</dt>
          <dd data-testid="receipt-words">{d.amount.words}</dd>
        </dl>
      </article>
    </div>
  );
}
