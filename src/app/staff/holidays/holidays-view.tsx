"use client";

import { ChevronLeftIcon, ChevronRightIcon, InfoIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toaster";
import type { HolidayView } from "@/features/holidays/service";
import { MAX_YEAR, MIN_YEAR, type PublicHolidaySuggestion } from "@/features/holidays/suggestions";
import type { AppError, Result } from "@/lib/errors";
import { daysInclusive, formatDate, formatDateRange } from "@/lib/format/date";
import { addSuggestedHolidaysAction, createHolidayAction, deleteHolidayAction, updateHolidayAction } from "./actions";
import { ImpactDialog, RestoreDialog, useRestoreCount, type RestoreScope } from "./replan-dialogs";
import { DateInput } from "@/components/ui/date-input";

type BranchOption = { id: string; name: string };
type Suggestion = PublicHolidaySuggestion & { added: boolean };
const CENTER = "center";
/** Row buttons: at least 44 x 44 px on phones (cards), compact in the desktop table. */
const ROW_BUTTON = "min-h-touch min-w-touch md:min-h-0 md:min-w-0";
/** Page actions: large below md (phones), default size on desktop. */
const PAGE_BUTTON = "md:h-10 md:px-4 md:text-sm";

// Holiday calendar (issue #35). Desktop: a table; below the md breakpoint each closure is a
// card. Edit and delete exist only for closures the server says the user may write. After a
// closure is added, changed or removed, the toast repeats that sessions are not moved yet (AC5).
export function HolidaysView({
  year,
  today,
  holidays,
  branches,
  addBranches,
  canWriteCenter,
  suggestions,
  replanEnabled = false,
}: {
  year: number;
  /** Today `YYYY-MM-DD` in the center's time zone. */
  today: string;
  holidays: HolidayView[];
  branches: BranchOption[];
  addBranches: BranchOption[];
  canWriteCenter: boolean;
  /** Owner only; empty for everyone else. */
  suggestions: Suggestion[];
  /** FEATURE_CLOSURE_REPLAN (#102): the impact preview after a save and the restore offer after a removal. */
  replanEnabled?: boolean;
}) {
  const t = useTranslations("holidays");
  const [editing, setEditing] = useState<HolidayView | "new" | null>(null);
  const [deleting, setDeleting] = useState<HolidayView | null>(null);
  const [suggesting, setSuggesting] = useState(false);
  // #102: the impact preview of a closure (then, after an edit, the restore offer for its old dates).
  const [impact, setImpact] = useState<{ holidayId: string; then: RestoreScope | null } | null>(null);
  const [restore, setRestore] = useState<RestoreScope | null>(null);
  const branchName = new Map(branches.map((b) => [b.id, b.name]));
  const scopeText = (h: HolidayView) => (h.branchId === null ? t("scope.center") : (branchName.get(h.branchId) ?? "—"));
  const canAdd = canWriteCenter || addBranches.length > 0;
  const hasButtons = canAdd || suggestions.length > 0;
  const buttons = hasButtons ? (
    <div className="flex flex-wrap gap-2">
      {suggestions.length > 0 && (
        <Button type="button" variant="outline" size="lg" className={PAGE_BUTTON} onClick={() => setSuggesting(true)}>
          {t("suggest")}
        </Button>
      )}
      {canAdd && (
        <Button type="button" size="lg" className={PAGE_BUTTON} onClick={() => setEditing("new")}>
          {t("add")}
        </Button>
      )}
    </div>
  ) : null;
  // A branch manager sees center-wide closures without edit buttons: say who manages them.
  const centerReadOnly = canAdd && !canWriteCenter && holidays.some((h) => h.branchId === null);
  const actions = (h: HolidayView, className?: string) =>
    h.canEdit && (
      <div className={className}>
        <Button type="button" variant="outline" size="sm" className={ROW_BUTTON} aria-label={t("editLabel", { name: h.name })} onClick={() => setEditing(h)}>
          {t("edit")}
        </Button>
        {replanEnabled && h.pendingCount !== null && h.pendingCount > 0 && (
          <Button type="button" variant="outline" size="sm" className={ROW_BUTTON} aria-label={t("replan.pendingActionLabel", { name: h.name })} onClick={() => setImpact({ holidayId: h.id, then: null })} data-testid="replan-open">
            {t("replan.pendingAction")}
          </Button>
        )}
        <Button type="button" variant="ghost" size="sm" className={ROW_BUTTON} aria-label={t("deleteLabel", { name: h.name })} onClick={() => setDeleting(h)}>
          <span className="md:hidden">{t("deleteShort")}</span>
          <span className="hidden md:inline">{t("delete")}</span>
        </Button>
      </div>
    );

  // A pending closure: sessions still on its days (#102).
  const pendingBadge = (h: HolidayView) =>
    replanEnabled && h.pendingCount !== null && h.pendingCount > 0 ? (
      <Badge variant="warning" data-testid="holiday-pending">
        {t("replan.pending", { count: h.pendingCount })}
      </Badge>
    ) : null;

  return (
    <div className="flex flex-col gap-4">
      <p className="flex items-start gap-2 rounded-md border bg-muted/40 p-3 text-sm" role="note">
        <InfoIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
        {replanEnabled ? t("replan.note") : t("notMoved")}
      </p>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav className="flex items-center gap-1" aria-label={t("year", { year })}>
          {year > MIN_YEAR ? (
            <Button asChild variant="ghost" size="icon-touch">
              <Link href={`?year=${year - 1}`} aria-label={t("prevYear")}>
                <ChevronLeftIcon aria-hidden />
              </Link>
            </Button>
          ) : (
            <span className="size-touch" aria-hidden />
          )}
          <h2 className="min-w-24 text-center text-lg font-semibold" aria-live="polite">
            {t("year", { year })}
          </h2>
          {year < MAX_YEAR ? (
            <Button asChild variant="ghost" size="icon-touch">
              <Link href={`?year=${year + 1}`} aria-label={t("nextYear")}>
                <ChevronRightIcon aria-hidden />
              </Link>
            </Button>
          ) : (
            <span className="size-touch" aria-hidden />
          )}
        </nav>
        {holidays.length > 0 && buttons}
      </div>
      {centerReadOnly && (
        <p className="text-sm text-muted-foreground" data-testid="holidays-center-read-only">
          {t("centerReadOnly")}
        </p>
      )}
      {holidays.length === 0 ? (
        <EmptyState title={t("empty.title", { year })} description={canAdd ? t("empty.body") : undefined} action={buttons} />
      ) : (
        <>
          <div className="hidden md:block">
            <Table>
              <TableCaption className="sr-only">{t("table.caption", { year })}</TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("table.name")}</TableHead>
                  <TableHead>{t("table.dates")}</TableHead>
                  <TableHead className="text-right">{t("table.days")}</TableHead>
                  <TableHead>{t("table.scope")}</TableHead>
                  <TableHead>
                    <span className="sr-only">{t("edit")}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {holidays.map((h) => (
                  <TableRow key={h.id} data-holiday={h.name}>
                    <TableCell className="font-medium">
                      <span className="flex flex-wrap items-center gap-2">
                        {h.name}
                        {pendingBadge(h)}
                      </span>
                    </TableCell>
                    <TableCell className="tabular-nums">{formatDateRange(h.startDate, h.endDate)}</TableCell>
                    <TableCell className="text-right tabular-nums">{t("daysValue", { count: daysInclusive(h.startDate, h.endDate) })}</TableCell>
                    <TableCell>
                      <Badge variant={h.branchId === null ? "default" : "outline"}>{scopeText(h)}</Badge>
                    </TableCell>
                    <TableCell className="text-right">{actions(h, "flex justify-end gap-1")}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <ul className="flex flex-col gap-3 md:hidden" aria-label={t("table.caption", { year })}>
            {holidays.map((h) => (
              <li key={h.id} className="flex flex-col gap-1 rounded-md border p-3 text-sm" data-holiday-card={h.name}>
                <div className="flex items-start justify-between gap-2">
                  <span className="font-medium">{h.name}</span>
                  <Badge variant={h.branchId === null ? "default" : "outline"}>{scopeText(h)}</Badge>
                </div>
                {pendingBadge(h)}
                <span className="text-muted-foreground tabular-nums">
                  {formatDateRange(h.startDate, h.endDate)} · {t("daysValue", { count: daysInclusive(h.startDate, h.endDate) })}
                </span>
                {actions(h, "flex gap-2 pt-1")}
              </li>
            ))}
          </ul>
        </>
      )}
      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        {editing !== null && (
          <HolidayForm
            key={editing === "new" ? "new" : editing.id}
            holiday={editing === "new" ? null : editing}
            year={year}
            today={today}
            canWriteCenter={canWriteCenter}
            branches={addBranches}
            branchName={branchName}
            replanEnabled={replanEnabled}
            onDone={() => setEditing(null)}
            onSaved={(id, before) => setImpact({ holidayId: id, then: before })}
          />
        )}
      </Dialog>
      <Dialog open={deleting !== null} onOpenChange={(open) => !open && setDeleting(null)}>
        {deleting !== null && (
          <DeleteHoliday
            key={deleting.id}
            holiday={deleting}
            replanEnabled={replanEnabled}
            onDone={() => setDeleting(null)}
            onDeleted={(before) => setRestore(before)}
          />
        )}
      </Dialog>
      {impact && (
        <ImpactDialog
          key={impact.holidayId}
          holidayId={impact.holidayId}
          onClose={() => {
            const next = impact.then;
            setImpact(null);
            // After an edit: the sessions the old dates moved that could come back.
            if (next) setRestore(next);
          }}
        />
      )}
      {restore && <RestoreDialog key={restore.holidayId} scope={restore} onClose={() => setRestore(null)} />}
      <Dialog open={suggesting} onOpenChange={setSuggesting}>
        {suggesting && <SuggestionsForm year={year} suggestions={suggestions} onDone={() => setSuggesting(false)} />}
      </Dialog>
    </div>
  );
}

function useErrorText() {
  const t = useTranslations("holidays");
  const te = useTranslations("errors");
  return (field: string, code: string) => {
    if (code === "validation.invalid" && field === "name") return t("form.nameError");
    if (code === "validation.invalid" && (field === "startDate" || field === "endDate")) return t("form.dateError");
    return te(code as never);
  };
}

function ErrorBox({ text }: { text: string }) {
  return (
    <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
      {text}
    </p>
  );
}

function HolidayForm({
  holiday,
  year,
  today,
  canWriteCenter,
  branches,
  branchName,
  replanEnabled,
  onDone,
  onSaved,
}: {
  holiday: HolidayView | null;
  year: number;
  today: string;
  canWriteCenter: boolean;
  branches: BranchOption[];
  branchName: Map<string, string>;
  replanEnabled: boolean;
  onDone: () => void;
  onSaved: (id: string, before: RestoreScope | null) => void;
}) {
  const t = useTranslations("holidays");
  const errorText = useErrorText();
  const ids = useId();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  // Scope options: the whole center (owner) and the branches the user may write; an edited
  // closure keeps its own branch in the list.
  const options = [
    ...(canWriteCenter ? [{ id: CENTER, name: t("scope.center") }] : []),
    ...branches,
    ...(holiday?.branchId && !branches.some((b) => b.id === holiday.branchId)
      ? [{ id: holiday.branchId, name: branchName.get(holiday.branchId) ?? "—" }]
      : []),
  ];
  const [scope, setScope] = useState(holiday ? (holiday.branchId ?? CENTER) : (options[0]?.id ?? CENTER));
  const [error, setError] = useState<AppError | null>(null);
  const fieldError = (field: string) => error?.fields?.[field];
  // Fields this form shows; an error on any other field (or none) goes to the general box.
  const shown = new Set(["name", "startDate", "endDate", "branchId"]);
  const generalError = error && (!error.fields || Object.keys(error.fields).some((f) => !shown.has(f)));
  // A new closure starts today when viewing this year; other years start empty.
  const defaultDay = today.startsWith(`${year}-`) ? today : "";

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const startDate = String(form.get("startDate") ?? "");
    const input = {
      name: String(form.get("name") ?? ""),
      startDate,
      // An empty last day means a one-day closure.
      endDate: String(form.get("endDate") ?? "") || startDate,
      branchId: scope === CENTER ? null : scope,
    };
    setError(null);
    startTransition(async () => {
      let result: Result<{ id: string }>;
      try {
        result = holiday ? await updateHolidayAction({ ...input, id: holiday.id, version: holiday.version }) : await createHolidayAction(input);
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) return setError(result.error);
      if (replanEnabled) {
        toast.success(t("form.saved"));
        onDone();
        router.refresh();
        // The values before the change: the restore offer is about the days the closure no longer covers.
        onSaved(result.data.id, holiday ? { holidayId: holiday.id, branchId: holiday.branchId, startDate: holiday.startDate, endDate: holiday.endDate } : null);
        return;
      }
      toast.success(t("form.saved"), { description: t("notMoved") });
      onDone();
      router.refresh();
    });
  }

  const field = (name: string, label: string, input: React.ReactNode, hint?: string) => (
    <div className="flex flex-col gap-2">
      <Label htmlFor={`${ids}-${name}`}>{label}</Label>
      {input}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      {fieldError(name) && (
        <p className="text-xs text-destructive" id={`${ids}-${name}-error`}>
          {errorText(name, fieldError(name)!)}
        </p>
      )}
    </div>
  );
  const invalid = (name: string) => (fieldError(name) ? { "aria-invalid": true, "aria-describedby": `${ids}-${name}-error` } : {});

  return (
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>{holiday ? t("form.editTitle") : t("form.addTitle")}</DialogTitle>
        <DialogDescription>{replanEnabled ? t("replan.note") : t("notMoved")}</DialogDescription>
      </DialogHeader>
      <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
        {field(
          "name",
          t("form.name"),
          <Input id={`${ids}-name`} name="name" required maxLength={120} defaultValue={holiday?.name} {...invalid("name")} />,
          t("form.nameHint"),
        )}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {field(
            "startDate",
            t("form.startDate"),
            <DateInput id={`${ids}-startDate`} name="startDate" required defaultValue={holiday?.startDate ?? defaultDay} {...invalid("startDate")} />,
          )}
          {field(
            "endDate",
            t("form.endDate"),
            <DateInput id={`${ids}-endDate`} name="endDate" required defaultValue={holiday?.endDate ?? defaultDay} {...invalid("endDate")} />,
            t("form.endHint"),
          )}
        </div>
        {field(
          "branchId",
          t("form.scope"),
          <Select value={scope} onValueChange={setScope}>
            <SelectTrigger id={`${ids}-branchId`} {...invalid("branchId")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {options.map((o) => (
                <SelectItem key={o.id} value={o.id}>
                  {o.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>,
          canWriteCenter ? undefined : t("form.centerOwnerOnly"),
        )}
        {error && generalError && <ErrorBox text={errorText("form", error.code)} />}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onDone} disabled={pending}>
            {t("form.cancel")}
          </Button>
          <Button type="submit" disabled={pending}>
            {pending ? t("form.saving") : t("form.save")}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}

function DeleteHoliday({
  holiday,
  replanEnabled,
  onDone,
  onDeleted,
}: {
  holiday: HolidayView;
  replanEnabled: boolean;
  onDone: () => void;
  onDeleted: (before: RestoreScope) => void;
}) {
  const t = useTranslations("holidays");
  // Say how many moved sessions could come back (the restore offer follows the delete).
  const restorable = useRestoreCount(
    { branchId: holiday.branchId, startDate: holiday.startDate, endDate: holiday.endDate, ignoreHolidayId: holiday.id },
    replanEnabled,
  );
  const errorText = useErrorText();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<AppError | null>(null);

  function confirm() {
    setError(null);
    startTransition(async () => {
      let result: Result<{ id: string }>;
      try {
        result = await deleteHolidayAction({ id: holiday.id, version: holiday.version });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) return setError(result.error);
      if (replanEnabled) {
        toast.success(t("deleteDialog.done"));
        onDone();
        router.refresh();
        onDeleted({ holidayId: holiday.id, branchId: holiday.branchId, startDate: holiday.startDate, endDate: holiday.endDate });
        return;
      }
      toast.success(t("deleteDialog.done"), { description: t("notMoved") });
      onDone();
      router.refresh();
    });
  }

  return (
    <DialogContent className="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>{t("deleteDialog.title", { name: holiday.name })}</DialogTitle>
        <DialogDescription>{t("deleteDialog.body")}</DialogDescription>
      </DialogHeader>
      <p className="text-sm text-muted-foreground">{replanEnabled ? t("replan.note") : t("notMoved")}</p>
      {replanEnabled && restorable !== null && restorable > 0 && (
        <p className="text-sm" data-testid="delete-restore-hint">
          {t("replan.restore.deleteHint", { count: restorable })}
        </p>
      )}
      {error && <ErrorBox text={errorText("form", error.code)} />}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone} disabled={pending}>
          {t("deleteDialog.cancel")}
        </Button>
        <Button type="button" variant="destructive" onClick={confirm} disabled={pending}>
          {pending ? t("deleteDialog.deleting") : t("deleteDialog.confirm")}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

function SuggestionsForm({ year, suggestions, onDone }: { year: number; suggestions: Suggestion[]; onDone: () => void }) {
  const t = useTranslations("holidays");
  const errorText = useErrorText();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [selected, setSelected] = useState(() => new Set(suggestions.filter((s) => s.preselected && !s.added).map((s) => s.key)));
  const [error, setError] = useState<AppError | null>(null);

  function confirm() {
    setError(null);
    startTransition(async () => {
      let result: Result<{ added: number; skipped: number }>;
      try {
        result = await addSuggestedHolidaysAction({ year, keys: [...selected] });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) return setError(result.error);
      const { added, skipped } = result.data;
      toast.success(skipped ? t("suggestions.doneSkipped", { added, skipped }) : t("suggestions.done", { added }), {
        description: t("notMoved"),
      });
      onDone();
      router.refresh();
    });
  }

  return (
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>{t("suggestions.title", { year })}</DialogTitle>
        <DialogDescription>{t("suggestions.description")}</DialogDescription>
      </DialogHeader>
      <fieldset className="flex flex-col gap-3">
        <legend className="sr-only">{t("suggestions.title", { year })}</legend>
        {suggestions.map((s) => (
          <label key={s.key} className="flex min-h-touch items-center gap-3 text-sm" data-suggestion={s.key}>
            <input
              type="checkbox"
              className="size-4"
              checked={s.added || selected.has(s.key)}
              disabled={s.added || pending}
              onChange={(e) =>
                setSelected((prev) => {
                  const next = new Set(prev);
                  if (e.target.checked) next.add(s.key);
                  else next.delete(s.key);
                  return next;
                })
              }
            />
            <span className="flex-1">
              {t(`suggestions.names.${s.key}`)}
              <span className="block text-xs text-muted-foreground tabular-nums">{formatDate(s.startDate)}</span>
            </span>
            {s.added && <Badge variant="secondary">{t("suggestions.already")}</Badge>}
          </label>
        ))}
        <p className="text-xs text-muted-foreground">{t("suggestions.nationalDayHint")}</p>
      </fieldset>
      {selected.size === 0 && <p className="text-sm text-muted-foreground">{t("suggestions.noneSelected")}</p>}
      {error && <ErrorBox text={errorText("form", error.code)} />}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone} disabled={pending}>
          {t("suggestions.cancel")}
        </Button>
        <Button type="button" onClick={confirm} disabled={pending || selected.size === 0}>
          {pending ? t("suggestions.adding") : t("suggestions.confirm")}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}
