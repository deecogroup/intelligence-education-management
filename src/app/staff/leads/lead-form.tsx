"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { GUARDIAN_RELATIONSHIPS, LEAD_NOTE_MAX } from "@/db/schema";
import { salespeopleAt, type LeadFormOptions, type LeadSourceRef } from "@/features/leads/types";
import type { AppError, Result } from "@/lib/errors";
import { normalizeVnPhone } from "@/lib/phone";
import { useFieldErrors, nativeSelect } from "../students/student-form";
import { lookupParentPhoneAction } from "../students/actions";
import { createLeadAction } from "./actions";
import { DateInput } from "@/components/ui/date-input";

// Lead form (issue #108 AC1): the quick enquiry form. Desktop-first two columns, one column on
// phones. A phone that belongs to a parent of the center links the lead as a sibling (defaults
// row 38); a matching student is shown as a possible duplicate (defaults row 16).

type Lookup = {
  guardian: { id: string; fullName: string } | null;
  children: { id: string | null; fullName: string | null; studentCode: string; branchId: string }[];
};

export function LeadForm({
  branches,
  sources,
  defaultBranchId,
  branchNames,
  today,
  salespeople,
  assignmentMode,
  isSales,
}: {
  branches: { id: string; name: string }[];
  sources: LeadSourceRef[];
  defaultBranchId?: string;
  /** Names of every branch of the center, to name another branch's sibling or duplicate. */
  branchNames: Record<string, string>;
  today: string;
  /** Users eligible as the salesperson, with the branches where each is (issue #109). */
  salespeople: LeadFormOptions["salespeople"];
  assignmentMode: LeadFormOptions["assignmentMode"];
  /** Sales choose "me" or auto-assign; the owner and branch managers pick a salesperson. */
  isSales: boolean;
}) {
  const t = useTranslations("leads");
  const ts = useTranslations("students");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<AppError | null>(null);
  const [overrideDuplicate, setOverrideDuplicate] = useState(false);
  const [parentPhone, setParentPhone] = useState("");
  const [lookup, setLookup] = useState<Lookup | null>(null);
  const [branchId, setBranchId] = useState(defaultBranchId ?? branches[0]?.id ?? "");
  const roundRobin = assignmentMode === "round_robin";
  const { ids, field, invalid, message } = useFieldErrors(error);
  const sourceLabel = (s: LeadSourceRef) => s.name ?? (s.systemKey ? t(`sources.${s.systemKey}`) : "");

  const normalized = normalizeVnPhone(parentPhone);
  useEffect(() => {
    if (!normalized) return;
    let current = true;
    lookupParentPhoneAction(normalized)
      .then((r) => {
        if (current) setLookup(r.ok ? r.data : null);
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [normalized]);
  const shownLookup = normalized ? lookup : null;

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const text = (k: string) => String(form.get(k) ?? "");
    setError(null);
    startTransition(async () => {
      let result: Result<{ studentId: string; autoAssignEmpty: boolean }>;
      try {
        result = await createLeadAction({
          studentFullName: text("studentFullName"),
          guardian: { fullName: text("parentName"), phone: text("parentPhone"), relationship: text("relationship") },
          branchId: text("branchId"),
          leadSourceId: text("leadSourceId"),
          learningGoal: text("learningGoal"),
          note: text("note"),
          nextFollowUpDate: text("nextFollowUpDate"),
          overrideDuplicate,
          // Omitted = the role's default: sales themselves, managers "auto" (or nobody in manual mode).
          ...(text("assignee") && text("assignee") !== "me" ? { assignee: text("assignee") } : {}),
        });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) {
        setError(result.error);
        return;
      }
      if (result.data.autoAssignEmpty) toast.warning(t("form.autoAssignEmpty"));
      else toast.success(t("form.saved"));
      router.push("/staff/leads");
    });
  }

  const duplicate = error?.code === "leads.possible_duplicate" ? error.meta : undefined;

  return (
    <form className="flex flex-col gap-6" onSubmit={submit} noValidate data-testid="lead-form">
      <fieldset className="grid gap-4 rounded-lg border p-4 lg:grid-cols-2">
        <legend className="px-1 text-base font-semibold">{t("form.studentSection")}</legend>
        {field("studentFullName", t("form.studentName"), <Input id={`${ids}-studentFullName`} name="studentFullName" autoComplete="off" required maxLength={120} {...invalid("studentFullName")} />)}
        {field(
          "branchId",
          t("form.branch"),
          <select id={`${ids}-branchId`} name="branchId" value={branchId} onChange={(e) => setBranchId(e.target.value)} className={nativeSelect} {...invalid("branchId")}>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>,
        )}
        {field(
          "leadSourceId",
          t("form.source"),
          <select id={`${ids}-leadSourceId`} name="leadSourceId" defaultValue="" required className={nativeSelect} {...invalid("leadSourceId")}>
            <option value="">{t("form.sourcePlaceholder")}</option>
            {sources.map((s) => (
              <option key={s.id} value={s.id}>
                {sourceLabel(s)}
              </option>
            ))}
          </select>,
        )}
        {field(
          "assignee",
          t("form.assignee"),
          // key: the choices depend on the branch, so a branch change resets the pick.
          <select key={branchId} id={`${ids}-assignee`} name="assignee" defaultValue={isSales ? "me" : roundRobin ? "auto" : ""} className={nativeSelect} data-testid="lead-assignee" {...invalid("assignee")}>
            {isSales ? (
              <>
                <option value="me">{t("form.assigneeMe")}</option>
                {roundRobin ? <option value="auto">{t("form.assigneeAuto")}</option> : null}
              </>
            ) : (
              <>
                {roundRobin ? <option value="auto">{t("form.assigneeAuto")}</option> : <option value="">{t("form.assigneeNone")}</option>}
                {salespeopleAt(salespeople, branchId).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.fullName}
                  </option>
                ))}
              </>
            )}
          </select>,
          roundRobin ? t("form.assigneeHintAuto") : t("form.assigneeHintManual"),
        )}
        {field("nextFollowUpDate", t("form.nextFollowUp"), <DateInput id={`${ids}-nextFollowUpDate`} name="nextFollowUpDate" min={today} {...invalid("nextFollowUpDate")} />, t("form.nextFollowUpHint"))}
        <div className="lg:col-span-2">
          {field("learningGoal", t("form.learningGoal"), <Textarea id={`${ids}-learningGoal`} name="learningGoal" maxLength={500} rows={2} className="min-h-0" {...invalid("learningGoal")} />)}
        </div>
        <div className="lg:col-span-2">
          {field("note", t("form.note"), <Textarea id={`${ids}-note`} name="note" maxLength={LEAD_NOTE_MAX} rows={3} {...invalid("note")} />, t("form.noteHint"))}
        </div>
      </fieldset>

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
          // An existing parent is reused as is: show their name and do not let it be retyped.
          shownLookup?.guardian ? (
            <Input key="existing" id={`${ids}-guardian.fullName`} name="parentName" value={shownLookup.guardian.fullName} readOnly aria-readonly />
          ) : (
            <Input key="new" id={`${ids}-guardian.fullName`} name="parentName" autoComplete="off" required maxLength={120} {...invalid("guardian.fullName")} />
          ),
        )}
        {field(
          "guardian.relationship",
          t("form.relationship"),
          <select id={`${ids}-guardian.relationship`} name="relationship" defaultValue="" className={nativeSelect}>
            <option value="">{t("form.relationshipBlank")}</option>
            {GUARDIAN_RELATIONSHIPS.map((r) => (
              <option key={r} value={r}>
                {ts(`profile.relationship.${r}`)}
              </option>
            ))}
          </select>,
          t("form.relationshipHint"),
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
                        <Link href={`/staff/students/${c.id}`} className="text-primary-text underline-offset-4 hover:underline" target="_blank">
                          {c.fullName} · {c.studentCode}
                        </Link>
                      ) : (
                        t("form.otherBranchChild", { code: c.studentCode, branch: branchNames[c.branchId] ?? "—" })
                      )}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </div>
        )}
      </fieldset>

      {duplicate && (
        <div role="alert" className="flex flex-col gap-2 rounded-md border border-warning/50 bg-warning/10 p-3 text-sm" data-testid="duplicate-warning" data-match={String(duplicate.match)}>
          <p className="font-medium">{duplicate.match === "likely" ? t("form.duplicateLikelyTitle") : t("form.duplicatePossibleTitle")}</p>
          <p>{message("leads.possible_duplicate")}</p>
          {duplicate.studentId ? (
            <Link href={`/staff/students/${duplicate.studentId}`} target="_blank" className="text-primary-text underline-offset-4 hover:underline">
              {t("form.duplicateOpen", { code: String(duplicate.studentCode) })}
            </Link>
          ) : (
            <p>{t("form.duplicateOther", { code: String(duplicate.studentCode), branch: branchNames[String(duplicate.branchId)] ?? "—" })}</p>
          )}
          <label className="flex items-center gap-2">
            <input type="checkbox" className="size-4" checked={overrideDuplicate} onChange={(e) => setOverrideDuplicate(e.target.checked)} data-testid="duplicate-confirm" />
            {t("form.duplicateConfirm")}
          </label>
        </div>
      )}
      {error && !error.fields && error.code !== "leads.possible_duplicate" && (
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
        <Button type="submit" disabled={pending} data-testid="lead-save">
          {pending ? t("form.saving") : t("form.save")}
        </Button>
        <Button asChild variant="outline">
          <Link href="/staff/leads">{t("form.cancel")}</Link>
        </Button>
      </div>
    </form>
  );
}
