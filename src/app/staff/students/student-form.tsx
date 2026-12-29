"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useEffect, useId, useState, useTransition, type ReactNode } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CustomFieldInputs, customFieldInputName } from "./custom-field-inputs";
import type { StudentFormField } from "@/features/student-fields/types";
import { GUARDIAN_RELATIONSHIPS, MESSAGE_RECIPIENTS, STUDENT_STATUSES } from "@/db/schema";
import type { AppError, Result } from "@/lib/errors";
import { normalizeVnPhone } from "@/lib/phone";
import { createStudentAction, lookupParentPhoneAction, updateStudentAction } from "./actions";
import { DateInput } from "@/components/ui/date-input";
import { nativeSelect } from "@/components/ui/native-select";

// Add / edit student form (issue #33). Desktop-first two columns, one column on phones.
// Errors are codes from the server, shown next to their fields in Vietnamese (AC7).

export function isRedirect(e: unknown): boolean {
  const digest = typeof e === "object" && e !== null && "digest" in e ? (e as { digest: unknown }).digest : undefined;
  return typeof digest === "string" && digest.startsWith("NEXT_REDIRECT");
}

export { nativeSelect };

export type StudentFormValues = {
  id?: string;
  version?: number;
  fullName: string;
  dateOfBirth: string;
  school: string;
  grade: string;
  level: string;
  learningGoal: string;
  leadSource: string;
  messageRecipient: (typeof MESSAGE_RECIPIENTS)[number];
  phone: string;
  status?: (typeof STUDENT_STATUSES)[number];
};

type Lookup = {
  guardian: { id: string; fullName: string } | null;
  children: { id: string | null; fullName: string | null; studentCode: string; branchId: string }[];
};

/** Field error text and aria wiring for a form; `fields` are server error codes. */
export function useFieldErrors(error: AppError | null) {
  const te = useTranslations("errors");
  const ids = useId();
  const code = (field: string) => error?.fields?.[field];
  return {
    ids,
    message: (c: string) => te(c as never),
    invalid: (field: string) => (code(field) ? { "aria-invalid": true, "aria-describedby": `${ids}-${field}-error` } : {}),
    field: (name: string, label: ReactNode, input: ReactNode, hint?: string) => (
      <div className="flex flex-col gap-1.5">
        <Label htmlFor={`${ids}-${name}`}>{label}</Label>
        {input}
        {hint && (
          <p className="text-xs text-muted-foreground" id={`${ids}-${name}-hint`}>
            {hint}
          </p>
        )}
        {code(name) && (
          <p className="text-sm text-destructive" id={`${ids}-${name}-error`}>
            {te(code(name)! as never)}
          </p>
        )}
      </div>
    ),
  };
}

export function StudentForm({
  values,
  branches,
  defaultBranchId,
  branchNames = {},
  customFields = [],
  customValues = {},
}: {
  values?: StudentFormValues;
  /** The center's own fields in use (#172, behind FEATURE_STUDENT_FIELDS); none = no section. */
  customFields?: StudentFormField[];
  /** The student's values by field id, for an edit. */
  customValues?: Record<string, string>;
  /** Branches where the user may add students (create only). */
  branches?: { id: string; name: string }[];
  defaultBranchId?: string;
  /** Names of every branch of the center, to name another branch's sibling or duplicate. */
  branchNames?: Record<string, string>;
}) {
  const t = useTranslations("students");
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<AppError | null>(null);
  const [overrideDuplicate, setOverrideDuplicate] = useState(false);
  const [parentPhone, setParentPhone] = useState("");
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const { ids, field, invalid, message } = useFieldErrors(error);
  const editing = Boolean(values?.id);
  const branchName = new Map(Object.entries(branchNames));

  // AC2: look the parent phone up once it is a whole number.
  const normalized = normalizeVnPhone(parentPhone);
  useEffect(() => {
    if (editing || !normalized) return;
    let current = true;
    lookupParentPhoneAction(normalized)
      .then((r) => {
        if (current) setLookup(r.ok ? r.data : null);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [editing, normalized]);
  const shownLookup = normalized ? lookup : null;

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (k: string) => String(form.get(k) ?? "");
    const base = {
      fullName: text("fullName"),
      dateOfBirth: text("dateOfBirth"),
      school: text("school"),
      grade: text("grade"),
      level: text("level"),
      learningGoal: text("learningGoal"),
      leadSource: text("leadSource"),
      messageRecipient: text("messageRecipient"),
      phone: text("phone"),
    };
    // The center's own fields (#172). On an edit, a field empty before and still empty is not sent, so a required
    // field an older student never had does not block saving other changes.
    const custom: Record<string, string> = {};
    for (const f of customFields) {
      const v = text(customFieldInputName(f.id));
      if (!editing || v !== "" || (customValues[f.id] ?? "") !== "") custom[f.id] = v;
    }
    const withCustom = customFields.length > 0 ? { customFields: custom } : {};
    setError(null);
    startTransition(async () => {
      let result: Result<{ id: string }>;
      try {
        result = editing
          ? await updateStudentAction({ ...base, ...withCustom, id: values!.id, version: values!.version, status: text("status") })
          : await createStudentAction({
              ...base,
              ...withCustom,
              branchId: text("branchId"),
              guardian: { fullName: text("parentName"), phone: text("parentPhone"), relationship: text("relationship") },
              overrideDuplicate,
            });
      } catch (e) {
        // A saved student is opened by the action's own redirect (see saveAndOpen in ./actions); Next
        // has already started that navigation, so only the message is left to show.
        if (isRedirect(e)) {
          toast.success(t("form.saved"));
          return;
        }
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) {
        setError(result.error);
        return;
      }
      toast.success(t("form.saved"));
    });
  }

  const duplicate = error?.code === "students.likely_duplicate" ? error.meta : undefined;

  return (
    <form className="flex flex-col gap-6" onSubmit={submit} noValidate>
      <fieldset className="grid gap-4 rounded-lg border p-4 lg:grid-cols-2">
        <legend className="px-1 text-base font-semibold">{t("form.studentSection")}</legend>
        {field("fullName", t("form.fullName"), <Input id={`${ids}-fullName`} name="fullName" autoComplete="off" required maxLength={120} defaultValue={values?.fullName} {...invalid("fullName")} />)}
        {field("dateOfBirth", t("form.dateOfBirth"), <DateInput id={`${ids}-dateOfBirth`} name="dateOfBirth" defaultValue={values?.dateOfBirth} {...invalid("dateOfBirth")} />)}
        {field("school", t("form.school"), <Input id={`${ids}-school`} name="school" maxLength={120} defaultValue={values?.school} {...invalid("school")} />)}
        {field("grade", t("form.grade"), <Input id={`${ids}-grade`} name="grade" maxLength={30} defaultValue={values?.grade} {...invalid("grade")} />)}
        {field("level", t("form.level"), <Input id={`${ids}-level`} name="level" maxLength={60} defaultValue={values?.level} {...invalid("level")} />)}
        {field("leadSource", t("form.leadSource"), <Input id={`${ids}-leadSource`} name="leadSource" maxLength={120} defaultValue={values?.leadSource} {...invalid("leadSource")} />, t("form.leadSourceHint"))}
        <div className="lg:col-span-2">
          {field(
            "learningGoal",
            t("form.learningGoal"),
            <textarea
              id={`${ids}-learningGoal`}
              name="learningGoal"
              maxLength={500}
              rows={2}
              defaultValue={values?.learningGoal}
              className="w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none md:text-sm"
              {...invalid("learningGoal")}
            />,
          )}
        </div>
        {!editing &&
          field(
            "branchId",
            t("form.branch"),
            <select id={`${ids}-branchId`} name="branchId" defaultValue={defaultBranchId ?? branches?.[0]?.id} className={nativeSelect} {...invalid("branchId")}>
              {(branches ?? []).map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>,
          )}
        {field(
          "messageRecipient",
          t("form.messageRecipient"),
          <select id={`${ids}-messageRecipient`} name="messageRecipient" aria-describedby={`${ids}-messageRecipient-hint`} defaultValue={values?.messageRecipient ?? "parent"} className={nativeSelect}>
            {MESSAGE_RECIPIENTS.map((r) => (
              <option key={r} value={r}>
                {t(`profile.messageRecipient.${r}`)}
              </option>
            ))}
          </select>,
          t("form.messageRecipientHint"),
        )}
        {field("phone", t("form.phone"), <Input id={`${ids}-phone`} name="phone" type="tel" inputMode="tel" autoComplete="off" defaultValue={values?.phone} {...invalid("phone")} />)}
        {editing &&
          field(
            "status",
            t("form.status"),
            <select id={`${ids}-status`} name="status" defaultValue={values?.status} className={nativeSelect}>
              {STUDENT_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {t(`status.${s}`)}
                </option>
              ))}
            </select>,
          )}
      </fieldset>

      {customFields.length > 0 && (
        <fieldset className="flex flex-col gap-4 rounded-lg border p-4" data-testid="custom-fields-section">
          <legend className="px-1 text-base font-semibold">{t("form.extraSection")}</legend>
          <p className="text-sm text-muted-foreground">{t("form.extraHint")}</p>
          <div className="grid gap-4 lg:grid-cols-2">
            <CustomFieldInputs fields={customFields} values={customValues} inputId={(name) => `${ids}-${name}`} invalid={invalid} field={field} />
          </div>
        </fieldset>
      )}

      {!editing && (
        <fieldset className="grid gap-4 rounded-lg border p-4 lg:grid-cols-2">
          <legend className="px-1 text-base font-semibold">{t("form.parentSection")}</legend>
          {field(
            "guardian.phone",
            t("form.parentPhone"),
            <Input
              id={`${ids}-guardian.phone`}
              name="parentPhone"
              type="tel"
              inputMode="tel"
              autoComplete="off"
              required
              value={parentPhone}
              onChange={(e) => setParentPhone(e.target.value)}
              {...invalid("guardian.phone")}
            />,
          )}
          {field(
            "guardian.fullName",
            t("form.parentName"),
            // An existing parent is reused as is (AC2): show their name and do not let it be retyped.
            shownLookup?.guardian ? (
              <Input key="existing" id={`${ids}-guardian.fullName`} name="parentName" value={shownLookup.guardian.fullName} readOnly aria-readonly />
            ) : (
              <Input key="new" id={`${ids}-guardian.fullName`} name="parentName" autoComplete="off" required maxLength={120} {...invalid("guardian.fullName")} />
            ),
          )}
          {field(
            "guardian.relationship",
            t("form.relationship"),
            <select id={`${ids}-guardian.relationship`} name="relationship" defaultValue="mother" className={nativeSelect}>
              {GUARDIAN_RELATIONSHIPS.map((r) => (
                <option key={r} value={r}>
                  {t(`profile.relationship.${r}`)}
                </option>
              ))}
            </select>,
          )}
          {shownLookup?.guardian && (
            <div className="rounded-md border border-primary/30 bg-primary/5 p-3 text-sm lg:col-span-2" role="status" data-testid="existing-parent">
              <p>{t("form.existingParent", { name: shownLookup.guardian.fullName })}</p>
              {shownLookup.children.length > 0 && (
                <>
                  <p className="mt-2 font-medium">{t("form.existingChildren")}</p>
                  <ul className="mt-1 flex flex-col gap-1">
                    {shownLookup.children.map((c) => (
                      <li key={c.studentCode}>
                        {c.id ? (
                          <Link href={`/staff/students/${c.id}`} className="text-primary underline-offset-4 hover:underline" target="_blank">
                            {c.fullName} · {c.studentCode}
                          </Link>
                        ) : (
                          t("form.otherBranchChild", { code: c.studentCode, branch: branchName.get(c.branchId) ?? "—" })
                        )}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          )}
        </fieldset>
      )}

      {duplicate && (
        <div role="alert" className="flex flex-col gap-2 rounded-md border border-warning/50 bg-warning/10 p-3 text-sm" data-testid="duplicate-warning">
          <p className="font-medium">{t("form.duplicateTitle")}</p>
          <p>{message("students.likely_duplicate")}</p>
          {duplicate.studentId ? (
            <Link href={`/staff/students/${duplicate.studentId}`} target="_blank" className="text-primary underline-offset-4 hover:underline">
              {t("form.duplicateOpen", { code: String(duplicate.studentCode) })}
            </Link>
          ) : (
            <p>{t("form.duplicateOther", { code: String(duplicate.studentCode), branch: branchName.get(String(duplicate.branchId)) ?? "—" })}</p>
          )}
          <label className="flex items-center gap-2">
            <input type="checkbox" className="size-4" checked={overrideDuplicate} onChange={(e) => setOverrideDuplicate(e.target.checked)} />
            {t("form.duplicateConfirm")}
          </label>
        </div>
      )}
      {error && !error.fields && error.code !== "students.likely_duplicate" && (
        <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
          {message(error.code)}
        </p>
      )}
      {error?.fields && (
        <p role="alert" className="text-sm text-destructive">
          {message("validation.invalid")}
        </p>
      )}

      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending}>
          {pending ? t("form.saving") : t("form.save")}
        </Button>
        <Button asChild variant="outline">
          <Link href={values?.id ? `/staff/students/${values.id}` : "/staff/students"}>{t("form.cancel")}</Link>
        </Button>
      </div>
    </form>
  );
}
