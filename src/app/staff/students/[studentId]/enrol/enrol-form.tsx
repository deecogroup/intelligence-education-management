"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import type { EnrolOptions } from "@/features/enrolments/service";
import { PRICE_OVERRIDE_REASON_CODES } from "@/lib/audit/actions";
import type { AppError, Result } from "@/lib/errors";
import { formatVnd } from "@/lib/format/money";
import { createEnrolmentAction } from "../../actions";
import { nativeSelect, useFieldErrors } from "../../student-form";

// Enrol form (issue #34). The course decides the sessions and the list price (AC2); only the
// owner may type another agreed price, with a reason code (AC3, defaults row 21). An active
// enrolment in the same course is a warning the user confirms (AC5).
export function EnrolForm({ options }: { options: EnrolOptions }) {
  const t = useTranslations("students.enrol");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<AppError | null>(null);
  const [courseId, setCourseId] = useState(options.courses.length === 1 ? options.courses[0].id : "");
  const [price, setPrice] = useState("");
  const [confirmDuplicate, setConfirmDuplicate] = useState(false);
  const { ids, field, invalid, message } = useFieldErrors(error);
  const selected = options.courses.find((c) => c.id === courseId);
  const s = options.student;

  if (options.courses.length === 0) {
    return <p className="text-sm text-muted-foreground">{t("noCourses")}</p>;
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (k: string) => String(form.get(k) ?? "");
    setError(null);
    startTransition(async () => {
      let result: Result<{ id: string; studentId: string }>;
      try {
        result = await createEnrolmentAction({
          studentId: s.id,
          courseId,
          startDate: text("startDate"),
          salespersonUserId: text("salespersonUserId"),
          ...(options.canChangePrice ? { agreedPriceVnd: price, reasonCode: text("reasonCode") } : {}),
          overrideDuplicate: confirmDuplicate,
        });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) {
        setError(result.error);
        if (result.error.code === "enrolments.already_enrolled") setConfirmDuplicate(true);
        return;
      }
      toast.success(t("saved"));
      router.push(`/staff/students/${s.id}`);
      router.refresh();
    });
  }

  const formError = error && !error.fields ? error.code : null;
  const duplicateWarning = Boolean(selected?.activeEnrolment) || error?.code === "enrolments.already_enrolled";
  const fee = selected?.feeVnd ?? null;
  const overriding = options.canChangePrice && fee !== null && price.trim() !== "";

  return (
    <form className="flex flex-col gap-6" onSubmit={submit} noValidate data-testid="enrol-form">
      <fieldset className="grid gap-4 rounded-lg border p-4 lg:grid-cols-2">
        <legend className="sr-only">{t("title")}</legend>
        <div className="lg:col-span-2">
          {field(
            "courseId",
            t("course"),
            <select
              id={`${ids}-courseId`}
              name="courseId"
              value={courseId}
              onChange={(e) => {
                setCourseId(e.target.value);
                setConfirmDuplicate(false);
                setError(null);
              }}
              className={nativeSelect}
              {...invalid("courseId")}
            >
              <option value="" disabled>
                {t("chooseCourse")}
              </option>
              {options.courses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                  {c.level ? ` · ${c.level}` : ""} · {t("length", { unit: c.billingUnit, count: c.length })}
                </option>
              ))}
            </select>,
          )}
        </div>
        {field("startDate", t("startDate"), <Input id={`${ids}-startDate`} name="startDate" type="date" required defaultValue={options.today} {...invalid("startDate")} />)}
        {field(
          "salespersonUserId",
          t("salesperson"),
          <select id={`${ids}-salespersonUserId`} name="salespersonUserId" defaultValue={options.defaultSalespersonId ?? ""} className={nativeSelect} {...invalid("salespersonUserId")}>
            <option value="">{t("noSalesperson")}</option>
            {options.salespeople.map((p) => (
              <option key={p.id} value={p.id}>
                {p.fullName}
              </option>
            ))}
          </select>,
        )}
        {selected && (
          <dl className="grid grid-cols-1 gap-x-4 gap-y-2 rounded-md bg-muted/50 p-3 text-sm sm:grid-cols-[auto_1fr] lg:col-span-2" data-testid="enrol-summary">
            <dt className="text-muted-foreground">{selected.billingUnit === "sessions" ? t("sessionsPurchased") : t("billedMonthly")}</dt>
            <dd className="tabular-nums">{selected.billingUnit === "sessions" ? t("length", { unit: "sessions", count: selected.length }) : t("sessionsMonths", { count: selected.length })}</dd>
            <dt className="text-muted-foreground">{t("listPrice")}</dt>
            <dd className="tabular-nums" data-testid="enrol-list-price">
              {fee !== null ? formatVnd(fee) : t("noFee")}
            </dd>
            {!options.canChangePrice && (
              <>
                <dt className="text-muted-foreground">{t("agreedPrice")}</dt>
                <dd className="tabular-nums" data-testid="enrol-agreed-price">
                  {fee !== null ? formatVnd(fee) : t("noFee")}
                  <span className="block text-xs text-muted-foreground">{t("agreedPriceReadOnly")}</span>
                </dd>
              </>
            )}
          </dl>
        )}
        {options.canChangePrice && selected && (
          <>
            {field(
              "agreedPriceVnd",
              t("agreedPrice"),
              <Input
                id={`${ids}-agreedPriceVnd`}
                name="agreedPriceVnd"
                inputMode="numeric"
                autoComplete="off"
                value={price}
                placeholder={fee !== null ? formatVnd(fee) : ""}
                onChange={(e) => setPrice(e.target.value)}
                {...invalid("agreedPriceVnd")}
              />,
              t("agreedPriceHint"),
            )}
            {overriding &&
              field(
                "reasonCode",
                t("reason"),
                <select id={`${ids}-reasonCode`} name="reasonCode" defaultValue="" className={nativeSelect} {...invalid("reasonCode")}>
                  <option value="" disabled>
                    {t("chooseReason")}
                  </option>
                  {PRICE_OVERRIDE_REASON_CODES.map((r) => (
                    <option key={r} value={r}>
                      {t(`reasons.${r}`)}
                    </option>
                  ))}
                </select>,
              )}
          </>
        )}
      </fieldset>

      {duplicateWarning && (
        <div className="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm" role="status" data-testid="enrol-duplicate">
          {error?.code === "enrolments.already_enrolled" ? message("enrolments.already_enrolled") : t("alreadyEnrolled")}
        </div>
      )}
      {formError && formError !== "enrolments.already_enrolled" && (
        <p className="text-sm text-destructive" role="alert">
          {message(formError)}
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" disabled={pending || !courseId}>
          {confirmDuplicate ? t("confirmDuplicate") : t("save")}
        </Button>
        <Button asChild variant="outline">
          <Link href={`/staff/students/${s.id}`}>{t("cancel")}</Link>
        </Button>
      </div>
    </form>
  );
}
