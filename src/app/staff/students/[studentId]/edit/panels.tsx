"use client";

import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { CONSENT_NOTE_MAX_LENGTH, CONSENT_SCOPES, GUARDIAN_RELATIONSHIPS } from "@/db/schema";
import type { AppError, Result } from "@/lib/errors";
import { formatVnPhone } from "@/lib/phone";
import {
  addGuardianAction,
  recordConsentAction,
  removeGuardianAction,
  updateGuardianAction,
  updateGuardianLinkAction,
} from "../../actions";
import { nativeSelect, useFieldErrors } from "../../student-form";
import { DateInput } from "@/components/ui/date-input";

// Parents and consent panels of the student edit screen (issue #33 AC2, AC4, AC5).

type Guardian = {
  id: string;
  version: number;
  fullName: string;
  phone: string;
  email: string | null;
  relationship: (typeof GUARDIAN_RELATIONSHIPS)[number];
  isPrimary: boolean;
};

/** Runs an action, toasts success, refreshes the page; returns the error for the form. */
function useCommand() {
  const t = useTranslations("students");
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<AppError | null>(null);
  const run = (action: () => Promise<Result<unknown>>, onOk?: () => void) => {
    setError(null);
    startTransition(async () => {
      let result: Result<unknown>;
      try {
        result = await action();
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) return setError(result.error);
      toast.success(t("form.saved"));
      onOk?.();
    });
  };
  return { pending, error, setError, run };
}

function FormError({ error }: { error: AppError | null }) {
  const te = useTranslations("errors");
  if (!error) return null;
  return (
    <p role="alert" className="text-sm text-destructive">
      {te((error.fields ? "validation.invalid" : error.code) as never)}
    </p>
  );
}

export function GuardiansPanel({ studentId, guardians }: { studentId: string; guardians: Guardian[] }) {
  const t = useTranslations("students");
  const [adding, setAdding] = useState(false);
  return (
    <section className="flex flex-col gap-4 rounded-lg border p-4" aria-labelledby="guardians-heading" data-testid="guardians-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="guardians-heading" className="text-base font-semibold">
          {t("guardians.title")}
        </h2>
        {!adding && (
          <Button type="button" variant="outline" onClick={() => setAdding(true)}>
            {t("guardians.add")}
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">{t("guardians.siblingsNote")}</p>
      <ul className="flex flex-col gap-4">
        {guardians.map((g) => (
          <GuardianRow key={`${g.id}-${g.version}-${g.relationship}-${g.isPrimary}`} studentId={studentId} guardian={g} />
        ))}
      </ul>
      {adding && <AddGuardian studentId={studentId} onDone={() => setAdding(false)} />}
    </section>
  );
}

function GuardianRow({ studentId, guardian: g }: { studentId: string; guardian: Guardian }) {
  const t = useTranslations("students");
  const { pending, error, run } = useCommand();
  const [editing, setEditing] = useState(false);
  const { ids, field, invalid } = useFieldErrors(error);
  const [relationship, setRelationship] = useState(g.relationship);

  return (
    <li className="flex flex-col gap-3 rounded-md border p-3" data-testid="guardian-row">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{g.fullName}</span>
        <span className="text-sm tabular-nums">{formatVnPhone(g.phone)}</span>
        {g.isPrimary && <Badge variant="secondary">{t("guardians.primary")}</Badge>}
      </div>
      <div className="flex flex-wrap items-end gap-2">
        <div className="flex min-w-40 flex-col gap-1.5">
          <label htmlFor={`${ids}-rel`} className="text-sm font-medium">
            {t("form.relationship")}
          </label>
          <select
            id={`${ids}-rel`}
            className={nativeSelect}
            value={relationship}
            disabled={pending}
            onChange={(e) => {
              const next = e.target.value as Guardian["relationship"];
              setRelationship(next);
              run(() => updateGuardianLinkAction({ studentId, guardianId: g.id, relationship: next, primary: g.isPrimary }));
            }}
          >
            {GUARDIAN_RELATIONSHIPS.map((r) => (
              <option key={r} value={r}>
                {t(`profile.relationship.${r}`)}
              </option>
            ))}
          </select>
        </div>
        {!g.isPrimary && (
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            onClick={() => run(() => updateGuardianLinkAction({ studentId, guardianId: g.id, relationship, primary: true }))}
          >
            {t("guardians.makePrimary")}
          </Button>
        )}
        <Button type="button" variant="outline" disabled={pending} onClick={() => setEditing((v) => !v)}>
          {t("guardians.editDetails")}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={pending}
          onClick={() => {
            if (window.confirm(t("guardians.removeConfirm", { name: g.fullName }))) {
              run(() => removeGuardianAction({ studentId, guardianId: g.id }));
            }
          }}
        >
          {t("guardians.remove")}
        </Button>
      </div>
      {editing && (
        <form
          className="grid gap-3 lg:grid-cols-3"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            run(
              () =>
                updateGuardianAction({
                  studentId,
                  guardianId: g.id,
                  version: g.version,
                  fullName: String(f.get("fullName") ?? ""),
                  phone: String(f.get("phone") ?? ""),
                  email: String(f.get("email") ?? ""),
                }),
              () => setEditing(false),
            );
          }}
        >
          {field("fullName", t("form.parentName"), <Input id={`${ids}-fullName`} name="fullName" defaultValue={g.fullName} {...invalid("fullName")} />)}
          {field("phone", t("form.parentPhone"), <Input id={`${ids}-phone`} name="phone" type="tel" inputMode="tel" defaultValue={formatVnPhone(g.phone)} {...invalid("phone")} />)}
          {field("email", t("guardians.email"), <Input id={`${ids}-email`} name="email" type="email" defaultValue={g.email ?? ""} {...invalid("email")} />)}
          <div className="flex gap-2 lg:col-span-3">
            <Button type="submit" disabled={pending}>
              {pending ? t("form.saving") : t("form.save")}
            </Button>
            <Button type="button" variant="outline" onClick={() => setEditing(false)}>
              {t("form.cancel")}
            </Button>
          </div>
        </form>
      )}
      <FormError error={error} />
    </li>
  );
}

function AddGuardian({ studentId, onDone }: { studentId: string; onDone: () => void }) {
  const t = useTranslations("students");
  const { pending, error, run } = useCommand();
  const { ids, field, invalid } = useFieldErrors(error);
  return (
    <form
      className="grid gap-3 rounded-md border border-dashed p-3 lg:grid-cols-2"
      noValidate
      data-testid="add-guardian"
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        run(
          () =>
            addGuardianAction({
              studentId,
              fullName: String(f.get("fullName") ?? ""),
              phone: String(f.get("phone") ?? ""),
              relationship: String(f.get("relationship") ?? ""),
              primary: f.get("primary") === "on",
            }),
          onDone,
        );
      }}
    >
      {field("phone", t("form.parentPhone"), <Input id={`${ids}-phone`} name="phone" type="tel" inputMode="tel" {...invalid("phone")} />)}
      {field("fullName", t("form.parentName"), <Input id={`${ids}-fullName`} name="fullName" {...invalid("fullName")} />)}
      {field(
        "relationship",
        t("form.relationship"),
        <select id={`${ids}-relationship`} name="relationship" defaultValue="father" className={nativeSelect}>
          {GUARDIAN_RELATIONSHIPS.map((r) => (
            <option key={r} value={r}>
              {t(`profile.relationship.${r}`)}
            </option>
          ))}
        </select>,
      )}
      <label className="flex items-center gap-2 self-end text-sm">
        <input type="checkbox" name="primary" className="size-4" />
        {t("guardians.makePrimary")}
      </label>
      <div className="flex gap-2 lg:col-span-2">
        <Button type="submit" disabled={pending}>
          {pending ? t("form.saving") : t("form.save")}
        </Button>
        <Button type="button" variant="outline" onClick={onDone}>
          {t("form.cancel")}
        </Button>
      </div>
      <div className="lg:col-span-2">
        <FormError error={error} />
      </div>
    </form>
  );
}

type ConsentItem = {
  id: string;
  scope: (typeof CONSENT_SCOPES)[number];
  decision: "granted" | "withdrawn";
  source: "staff" | "portal" | "zalo";
  occurredAt: string;
  guardianName: string | null;
  recordedByName: string | null;
  note: string | null;
};

export function ConsentPanel({
  studentId,
  minor,
  guardians,
  history,
  today,
}: {
  studentId: string;
  minor: boolean;
  guardians: { id: string; fullName: string }[];
  history: ConsentItem[];
  /** Today in the tenant's time zone, `YYYY-MM-DD`. */
  today: string;
}) {
  const t = useTranslations("students");
  const { pending, error, run } = useCommand();
  const { ids, field, invalid, message } = useFieldErrors(error);
  const [formKey, setFormKey] = useState(0);
  return (
    <section className="flex flex-col gap-4 rounded-lg border p-4" aria-labelledby="consent-heading" data-testid="consent-panel">
      <h2 id="consent-heading" className="text-base font-semibold">
        {t("consent.title")}
      </h2>
      <form
        key={formKey}
        className="grid gap-3 lg:grid-cols-2"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const who = String(f.get("guardianId") ?? "");
          run(
            () =>
              recordConsentAction({
                studentId,
                guardianId: who === "" ? null : who,
                scopes: f.getAll("scopes").map(String),
                decision: String(f.get("decision") ?? ""),
                date: String(f.get("date") ?? ""),
                note: String(f.get("note") ?? "").trim() || null,
              }),
            () => setFormKey((k) => k + 1),
          );
        }}
      >
        <fieldset className="flex flex-col gap-1.5" {...invalid("scopes")}>
          <legend className="text-sm font-medium">{t("consent.scopes")}</legend>
          {CONSENT_SCOPES.map((s) => (
            <label key={s} className="flex items-center gap-2 text-sm">
              <input type="checkbox" name="scopes" value={s} className="size-4" />
              {t(`profile.consentScope.${s}`)}
            </label>
          ))}
          {error?.fields?.scopes && (
            <p className="text-sm text-destructive" id={`${ids}-scopes-error`}>
              {message(error.fields.scopes)}
            </p>
          )}
        </fieldset>
        <fieldset className="flex flex-col gap-1.5" {...invalid("decision")}>
          <legend className="text-sm font-medium">{t("consent.decision")}</legend>
          {(["granted", "withdrawn"] as const).map((d) => (
            <label key={d} className="flex items-center gap-2 text-sm">
              <input type="radio" name="decision" value={d} className="size-4" required />
              {t(`consent.${d}`)}
            </label>
          ))}
          {error?.fields?.decision && (
            <p className="text-sm text-destructive" id={`${ids}-decision-error`}>
              {message(error.fields.decision)}
            </p>
          )}
        </fieldset>
        {field(
          "guardianId",
          t("consent.givenBy"),
          <select id={`${ids}-guardianId`} name="guardianId" className={nativeSelect} defaultValue={guardians[0]?.id ?? ""} {...invalid("guardianId")}>
            {guardians.map((g) => (
              <option key={g.id} value={g.id}>
                {g.fullName}
              </option>
            ))}
            {!minor && <option value="">{t("consent.studentSelf")}</option>}
          </select>,
        )}
        {field("date", t("consent.date"), <DateInput id={`${ids}-date`} name="date" max={today} defaultValue={today} {...invalid("date")} />)}
        {field(
          "note",
          t("consent.note"),
          <Textarea id={`${ids}-note`} name="note" rows={2} maxLength={CONSENT_NOTE_MAX_LENGTH} {...invalid("note")} />,
          t("consent.noteHint"),
        )}
        <div className="flex flex-col gap-2 lg:col-span-2">
          <div>
            <Button type="submit" disabled={pending}>
              {pending ? t("form.saving") : t("consent.record")}
            </Button>
          </div>
          <FormError error={error} />
        </div>
      </form>
      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold">{t("consent.history")}</h3>
        <p className="text-xs text-muted-foreground">{t("consent.historyNote")}</p>
        {history.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("consent.noHistory")}</p>
        ) : (
          <ul className="flex flex-col gap-2" data-testid="consent-history">
            {history.map((h) => (
              <li key={h.id} className="flex flex-col gap-0.5 rounded-md border p-2 text-sm">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{t(`profile.consentScope.${h.scope}`)}</span>
                  <Badge variant={h.decision === "granted" ? "success" : "warning"}>{t(`profile.consentDecision.${h.decision}`)}</Badge>
                  <span className="text-muted-foreground tabular-nums">{h.occurredAt}</span>
                </span>
                <span className="text-muted-foreground">
                  {[h.guardianName, t(`consent.source.${h.source}`), h.recordedByName ? t("consent.recordedBy", { name: h.recordedByName }) : null]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
                {h.note ? <span className="text-muted-foreground">{h.note}</span> : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
