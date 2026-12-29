"use client";

import { ArrowDownIcon, ArrowUpIcon, PlusIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toaster";
import { CUSTOM_FIELD_LIMITS, CUSTOM_FIELD_TYPES, type CustomFieldType } from "@/db/schema";
import type { StudentFieldDefinition } from "@/features/student-fields/types";
import type { AppError, Result } from "@/lib/errors";
import { createStudentFieldAction, updateStudentFieldAction } from "./actions";

type OptionDraft = { key: number; id?: string; label: string; archived: boolean };

/** Add (field null) or edit one field (issue #172). The type cannot change after creation; a removed option is kept for the students who have it. */
export function FieldDialog({ field, open, onClose }: { field: StudentFieldDefinition | null; open: boolean; onClose: () => void }) {
  const t = useTranslations("studentFields");
  const te = useTranslations("errors");
  const router = useRouter();
  const ids = useId();
  const editing = field !== null;
  const [pending, startTransition] = useTransition();
  const [label, setLabel] = useState(field?.label ?? "");
  const [type, setType] = useState<CustomFieldType>(field?.type ?? "text");
  const [required, setRequired] = useState(field?.required ?? false);
  const [teachers, setTeachers] = useState(field?.visibleToTeachers ?? false);
  const [hr, setHr] = useState(field?.visibleToHr ?? false);
  const [nextKey, setNextKey] = useState(100);
  const [options, setOptions] = useState<OptionDraft[]>(() =>
    field && field.type === "list"
      ? field.options.map((o, i) => ({ key: i, id: o.id, label: o.label, archived: o.archived }))
      : [
          { key: 0, label: "", archived: false },
          { key: 1, label: "", archived: false },
        ],
  );
  const [error, setError] = useState<AppError | null>(null);
  // Two refusals come without a field: the name is taken (shown at the name) and a list without options (at the options).
  const code = (name: string) =>
    error?.fields?.[name] ??
    (name === "label" && error?.code === "student_fields.label_taken" ? error.code : undefined) ??
    (name === "options" && error?.code === "student_fields.options_required" ? error.code : undefined);
  const wholeError = error && !error.fields && !code("label") && !code("options") ? error : null;

  const live = options.filter((o) => !o.archived);
  const move = (index: number, by: -1 | 1) =>
    setOptions((prev) => {
      const liveIdx = prev.map((o, i) => (o.archived ? -1 : i)).filter((i) => i >= 0);
      const at = liveIdx.indexOf(index);
      const target = liveIdx[at + by];
      if (target === undefined) return prev;
      const next = [...prev];
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  const patch = (index: number, p: Partial<OptionDraft>) => setOptions((prev) => prev.map((o, i) => (i === index ? { ...o, ...p } : o)));

  function submit(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    const kept = options.filter((o) => !o.archived);
    startTransition(async () => {
      let result: Result<{ id: string }>;
      try {
        result = editing
          ? await updateStudentFieldAction({
              id: field.id,
              version: field.version,
              label,
              ...(field.type === "list" ? { options: kept.map((o) => ({ ...(o.id ? { id: o.id } : {}), label: o.label })) } : {}),
              required,
              visibleToTeachers: teachers,
              visibleToHr: hr,
            })
          : await createStudentFieldAction({
              label,
              type,
              ...(type === "list" ? { options: kept.map((o) => o.label) } : {}),
              required,
              visibleToTeachers: teachers,
              visibleToHr: hr,
            });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) return setError(result.error);
      toast.success(t("dialog.saved"));
      onClose();
      router.refresh();
    });
  }

  const labelError = code("label");
  const optionsError = code("options");
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !pending && onClose()}>
      <DialogContent className="max-w-xl" data-testid="field-dialog">
        <DialogHeader>
          <DialogTitle>{editing ? t("dialog.editTitle") : t("dialog.addTitle")}</DialogTitle>
          <DialogDescription className="sr-only">{t("intro")}</DialogDescription>
        </DialogHeader>
        <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-label`}>
              {t("dialog.label")} <span aria-hidden>*</span>
            </Label>
            <Input
              id={`${ids}-label`}
              name="label"
              value={label}
              maxLength={CUSTOM_FIELD_LIMITS.labelLength}
              onChange={(e) => setLabel(e.target.value)}
              aria-invalid={labelError ? true : undefined}
              aria-describedby={labelError ? `${ids}-label-error` : `${ids}-label-hint`}
              autoComplete="off"
              required
            />
            {labelError ? (
              <p className="text-sm text-destructive" id={`${ids}-label-error`}>
                {te(labelError as never)}
              </p>
            ) : (
              <p className="text-xs text-muted-foreground" id={`${ids}-label-hint`}>
                {t("dialog.labelHint")}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-type`}>{t("dialog.type")}</Label>
            {editing ? (
              <p className="text-sm" id={`${ids}-type`} data-testid="field-type-readonly">
                {t(`types.${field.type === "list" ? "list" : field.type}` as never)}
              </p>
            ) : (
              <select
                id={`${ids}-type`}
                name="type"
                value={type}
                onChange={(e) => setType(e.target.value as CustomFieldType)}
                className="flex h-touch w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none md:h-10 md:text-sm"
              >
                {CUSTOM_FIELD_TYPES.map((x) => (
                  <option key={x} value={x}>
                    {t(`types.${x}` as never)}
                  </option>
                ))}
              </select>
            )}
            <p className="text-xs text-muted-foreground">{t("dialog.typeHint")}</p>
          </div>

          {(editing ? field.type : type) === "list" && (
            <fieldset className="flex flex-col gap-2" aria-describedby={`${ids}-options-hint`}>
              <legend className="text-sm font-medium">{t("dialog.options")}</legend>
              <ul className="flex flex-col gap-2">
                {options.map((o, i) => {
                  const liveIndex = live.findIndex((x) => x.key === o.key);
                  return (
                    <li key={o.key} className="grid grid-cols-[1fr_auto] items-center gap-2 sm:grid-cols-[1fr_auto_auto_auto]" data-testid="option-row" data-archived={o.archived ? "true" : undefined}>
                      <Input
                        aria-label={t("dialog.optionN", { n: o.archived ? i + 1 : liveIndex + 1 })}
                        value={o.label}
                        maxLength={CUSTOM_FIELD_LIMITS.labelLength}
                        readOnly={o.archived}
                        onChange={(e) => patch(i, { label: e.target.value })}
                        className={o.archived ? "bg-muted text-muted-foreground" : undefined}
                      />
                      {o.archived ? (
                        <>
                          <Badge variant="secondary" className="justify-self-start">
                            {t("dialog.optionRemovedChip")}
                          </Badge>
                          <Button type="button" variant="outline" size="sm" onClick={() => patch(i, { archived: false })}>
                            {t("dialog.optionRestore")}
                          </Button>
                          <span />
                        </>
                      ) : (
                        <div className="col-span-2 flex flex-wrap items-center gap-1 sm:col-span-3 sm:contents">
                          <Button type="button" variant="outline" size="icon" aria-label={`${t("moveUp")}: ${o.label || liveIndex + 1}`} disabled={liveIndex === 0} onClick={() => move(i, -1)}>
                            <ArrowUpIcon aria-hidden />
                          </Button>
                          <Button type="button" variant="outline" size="icon" aria-label={`${t("moveDown")}: ${o.label || liveIndex + 1}`} disabled={liveIndex === live.length - 1} onClick={() => move(i, 1)}>
                            <ArrowDownIcon aria-hidden />
                          </Button>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={live.length <= 1}
                            onClick={() => (o.id ? patch(i, { archived: true }) : setOptions((prev) => prev.filter((_, k) => k !== i)))}
                          >
                            {t("dialog.removeOption")}
                          </Button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
              <div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={options.length >= CUSTOM_FIELD_LIMITS.options}
                  onClick={() => {
                    setOptions((prev) => [...prev, { key: nextKey, label: "", archived: false }]);
                    setNextKey((k) => k + 1);
                  }}
                >
                  <PlusIcon aria-hidden />
                  {t("dialog.addOption")}
                </Button>
              </div>
              <p className="text-xs text-muted-foreground" id={`${ids}-options-hint`}>
                {t("dialog.optionsHint")}
              </p>
              {editing && options.some((o) => o.archived) && <p className="text-xs text-muted-foreground">{t("dialog.optionRemovedNote")}</p>}
              {optionsError && (
                <p className="text-sm text-destructive" role="alert">
                  {te(optionsError as never)}
                </p>
              )}
            </fieldset>
          )}

          <div className="flex flex-col gap-1">
            <label className="flex min-h-touch items-center gap-2 text-sm md:min-h-0">
              <input type="checkbox" className="size-5 accent-primary md:size-4" name="required" checked={required} onChange={(e) => setRequired(e.target.checked)} aria-describedby={`${ids}-required-hint`} />
              {t("required")}
            </label>
            <p className="pl-7 text-xs text-muted-foreground" id={`${ids}-required-hint`}>
              {t("dialog.requiredHint")}
            </p>
          </div>

          <fieldset className="flex flex-col gap-2 rounded-md border p-3">
            <legend className="px-1 text-sm font-medium">{t("dialog.visibleTitle")}</legend>
            <p className="text-xs text-muted-foreground">{t("dialog.visibleHint")}</p>
            <label className="flex min-h-touch items-center gap-2 text-sm md:min-h-0">
              <input type="checkbox" className="size-5 accent-primary md:size-4" name="visibleToTeachers" checked={teachers} onChange={(e) => setTeachers(e.target.checked)} aria-describedby={`${ids}-teachers-hint`} />
              {t("teachersSee")}
            </label>
            <p className="pl-7 text-xs text-muted-foreground" id={`${ids}-teachers-hint`}>
              {t("dialog.teachersHint")}
            </p>
            <label className="flex min-h-touch items-center gap-2 text-sm md:min-h-0">
              <input type="checkbox" className="size-5 accent-primary md:size-4" name="visibleToHr" checked={hr} onChange={(e) => setHr(e.target.checked)} aria-describedby={`${ids}-hr-hint`} />
              {t("hrSee")}
            </label>
            <p className="pl-7 text-xs text-muted-foreground" id={`${ids}-hr-hint`}>
              {t("dialog.hrHint")}
            </p>
          </fieldset>

          {wholeError && (
            <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
              {te(wholeError.code as never)}
            </p>
          )}
          {error?.fields && !labelError && !optionsError && (
            <p role="alert" className="text-sm text-destructive">
              {te("validation.invalid")}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
              {t("dialog.cancel")}
            </Button>
            <Button type="submit" disabled={pending}>
              {pending ? t("dialog.saving") : t("dialog.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
