"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import type { AppError, Result } from "@/lib/errors";
import { formatVnd } from "@/lib/format/money";
import {
  sameSettingValue,
  type SettingDefinition,
} from "@/lib/settings/registry";
import type {
  CenterRule,
  CenterRulesSaved,
  CenterRulesView as View,
} from "@/lib/settings/service";
import { saveCenterRulesAction, setTuitionRemindersAction } from "./actions";
import {
  draftOf,
  formatIntegerValue,
  formatValue,
  minuteChoices,
  splitTime,
  wireOf,
  type Draft,
} from "./draft";

/** Row buttons: at least 44 px on phones, compact on desktop. */
const SMALL_BUTTON = "min-h-touch min-w-touch md:min-h-0 md:min-w-0";
/** A focused field scrolls clear of the sticky header (3.5 rem), the group chips and the phone save bar. */
const FOCUS_MARGIN = "scroll-mt-32 scroll-mb-24";

// Settings → Center rules (issue #78, ADR 0013). One form per group; each saves only the settings
// that changed, with the version and value it loaded. Inputs by kind: number (+ "no limit"), 24-hour
// time (hour and minute selects), select, switch, role checkboxes, day chips, text. The server
// validates (registry types and cross-setting rules); its field errors are shown next to the
// field. Branch managers get the same screen as plain text rows without buttons.
export function CenterRulesView({ view, tuitionReminders, hideGroupNav = false }: { view: View; tuitionReminders: boolean; hideGroupNav?: boolean }) {
  const t = useTranslations("centerRules");
  const anyNotApplied = view.groups.some((g) => g.rules.some((r) => !r.inUse));
  return (
    <div className="flex flex-col gap-6">
      {anyNotApplied && (
        <p
          className="text-sm text-muted-foreground"
          data-testid="center-rules-not-applied-note"
        >
          {t("notAppliedHint")}
        </p>
      )}
      {!hideGroupNav && <nav
        aria-label={t("groupNav")}
        data-testid="center-rules-groups"
        className="sticky top-14 z-30 -mx-4 flex gap-2 overflow-x-auto border-b bg-background/95 px-4 py-2 backdrop-blur lg:-mx-6 lg:px-6"
      >
        {view.groups.map(({ group }) => (
          <a
            key={group}
            href={`#group-${group}`}
            className="inline-flex min-h-touch shrink-0 items-center rounded-full border px-4 text-sm font-medium hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none md:min-h-9"
          >
            {t(`groups.${group}` as never)}
          </a>
        ))}
      </nav>}
      {view.groups.map(({ group, rules }) => (
        <div key={group} className="flex flex-col gap-6">
          {group === "messages" && (
            <TuitionRemindersSwitch enabled={tuitionReminders} editable={view.editable} />
          )}
          <GroupForm group={group} rules={rules} editable={view.editable} />
        </div>
      ))}
    </div>
  );
}

// "Nhắc học phí" (issue #119, defaults row 333): one on/off for both tuition reminder messages
// (before the due date, and once when overdue). It saves at once (no save bar): the owner flips it
// and the state is announced; everyone else reads the state without the control.
function TuitionRemindersSwitch({ enabled, editable }: { enabled: boolean; editable: boolean }) {
  const t = useTranslations("centerRules.tuitionReminders");
  const te = useTranslations("errors");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<AppError | null>(null);
  const [status, setStatus] = useState("");
  const headingId = useId();
  const hintId = useId();

  function toggle(next: boolean) {
    setError(null);
    setStatus("");
    startTransition(async () => {
      let result: Result<{ enabled: boolean; changed: number }>;
      try {
        result = await setTuitionRemindersAction({ enabled: next });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) return setError(result.error);
      const done = next ? t("savedOn") : t("savedOff");
      toast.success(done);
      setStatus(done);
      router.refresh();
    });
  }

  return (
    <Card data-testid="tuition-reminders" data-enabled={enabled}>
      <CardHeader>
        <CardTitle>
          <h2 id={headingId}>{t("label")}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        <p id={hintId} className="text-sm text-muted-foreground">
          {t("hint")}
        </p>
        {editable ? (
          <label className="flex min-h-touch items-center gap-3 text-sm md:min-h-0">
            <input
              type="checkbox"
              role="switch"
              data-testid="tuition-reminders-switch"
              className="size-5 accent-primary"
              checked={enabled}
              disabled={pending}
              onChange={(e) => toggle(e.target.checked)}
              aria-labelledby={headingId}
              aria-describedby={hintId}
            />
            {enabled ? t("on") : t("off")}
          </label>
        ) : (
          <p className="text-sm font-medium" data-testid="tuition-reminders-state">
            {enabled ? t("on") : t("off")}
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {te(error.code as never)}
          </p>
        )}
        <p role="status" aria-live="polite" className="text-sm text-muted-foreground empty:hidden">
          {status}
        </p>
      </CardContent>
    </Card>
  );
}

const signature = (r: CenterRule) => `${r.version}/${JSON.stringify(r.value)}`;
const draftsOf = (rules: CenterRule[]) =>
  new Map<string, Draft>(rules.map((r) => [r.key, draftOf(r)]));

function GroupForm({
  group,
  rules,
  editable,
}: {
  group: string;
  rules: CenterRule[];
  editable: boolean;
}) {
  const t = useTranslations("centerRules");
  const te = useTranslations("errors");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [drafts, setDrafts] = useState<Map<string, Draft>>(() =>
    draftsOf(rules),
  );
  const [seen, setSeen] = useState(rules);
  const [error, setError] = useState<AppError | null>(null);
  const [status, setStatus] = useState("");
  const headingId = useId();
  const hintId = useId();
  const formRef = useRef<HTMLFormElement>(null);
  const summaryRef = useRef<HTMLParagraphElement>(null);
  const focusedFor = useRef<AppError | null>(null);

  // After a save, a reset or a reload the server sends new versions and values: take them for the
  // settings that changed and keep what was typed into the others.
  if (seen !== rules) {
    setSeen(rules);
    const fresh = new Map(drafts);
    for (const r of rules) {
      const old = seen.find((o) => o.key === r.key);
      if (!old || signature(old) !== signature(r)) fresh.set(r.key, draftOf(r));
    }
    setDrafts(fresh);
  }

  const draftOfKey = (r: CenterRule) => drafts.get(r.key) ?? draftOf(r);
  const dirty = rules.filter(
    (r) => !sameSettingValue(wireOf(r, draftOfKey(r)), r.value),
  );
  const fieldError = (key: string) =>
    error?.fields && Object.hasOwn(error.fields, key)
      ? error.fields[key]
      : undefined;
  const known = new Set(rules.map((r) => r.key as string));
  const hasFieldErrors =
    !!error?.fields && Object.keys(error.fields).some((f) => known.has(f));
  const generalError =
    error &&
    (!error.fields || Object.keys(error.fields).some((f) => !known.has(f)));
  const stale = error?.code === "conflict.stale";

  // A failed save moves focus to the first field that reports an error (or to the summary).
  useEffect(() => {
    if (!error || pending || focusedFor.current === error) return;
    focusedFor.current = error;
    const invalid = formRef.current?.querySelector<HTMLElement>(
      '[aria-invalid="true"]',
    );
    const target = invalid?.matches("fieldset")
      ? invalid.querySelector<HTMLElement>("input, button, [role=combobox]")
      : invalid;
    (target ?? summaryRef.current)?.focus();
  }, [error, pending]);

  function run(changes: unknown[], done: string) {
    setError(null);
    setStatus("");
    startTransition(async () => {
      let result: Result<CenterRulesSaved>;
      try {
        result = await saveCenterRulesAction({ changes });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) return setError(result.error);
      toast.success(done);
      setStatus(done);
      router.refresh();
    });
  }

  function change(key: string, d: Draft) {
    setStatus("");
    setDrafts((all) => new Map(all).set(key, d));
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (dirty.length === 0) return setError(null);
    run(
      dirty.map((r) => ({
        key: r.key,
        version: r.version,
        loadedValue: r.value,
        value: wireOf(r, draftOfKey(r)),
      })),
      t("saved"),
    );
  }

  return (
    <Card id={`group-${group}`} data-group={group} className="scroll-mt-28">
      <section aria-labelledby={headingId}>
        <CardHeader className="flex-row flex-wrap items-baseline gap-x-3">
          <CardTitle>
            <h2 id={headingId}>{t(`groups.${group}` as never)}</h2>
          </CardTitle>
          {editable && dirty.length > 0 && (
            <p
              className="text-sm text-warning-foreground"
              data-testid="unsaved"
            >
              <span className="rounded-sm bg-warning px-1.5 py-0.5">
                {t("unsaved")}
              </span>
            </p>
          )}
        </CardHeader>
        <form ref={formRef} onSubmit={submit} noValidate>
          <CardContent className="flex flex-col">
            {rules.map((rule) => (
              <RuleField
                key={rule.key}
                rule={rule}
                draft={draftOfKey(rule)}
                editable={editable}
                busy={pending}
                error={fieldError(rule.key)}
                onChange={(d) => change(rule.key, d)}
                onReset={() =>
                  run(
                    [
                      {
                        key: rule.key,
                        version: rule.version,
                        loadedValue: rule.value,
                        useDefault: true,
                      },
                    ],
                    t("resetDone"),
                  )
                }
              />
            ))}
          </CardContent>
          {editable && (
            <CardFooter className="sticky bottom-0 z-20 flex flex-col items-stretch gap-2 rounded-b-lg border-t bg-card p-4 md:static md:flex-row md:flex-wrap md:items-center md:gap-3 md:p-6">
              <Button
                type="submit"
                size="lg"
                className="md:h-10 md:px-4 md:text-sm"
                disabled={pending || dirty.length === 0}
                aria-describedby={dirty.length === 0 ? hintId : undefined}
              >
                {pending ? t("saving") : t("save")}
              </Button>
              {dirty.length === 0 && (
                <p id={hintId} className="text-sm text-muted-foreground">
                  {t("nothingToSave")}
                </p>
              )}
              {stale && (
                <Button
                  type="button"
                  variant="outline"
                  size="lg"
                  className="md:h-10 md:px-4 md:text-sm"
                  onClick={() => router.refresh()}
                >
                  {t("reload")}
                </Button>
              )}
              {error && (
                <p
                  ref={summaryRef}
                  tabIndex={-1}
                  role="alert"
                  className="text-sm text-destructive outline-none"
                >
                  {stale
                    ? t("staleHint")
                    : generalError
                      ? te(error.code as never)
                      : hasFieldErrors
                        ? t("errorSummary")
                        : te("validation.invalid")}
                </p>
              )}
              <p
                role="status"
                aria-live="polite"
                className="text-sm text-muted-foreground empty:hidden"
              >
                {status}
              </p>
            </CardFooter>
          )}
        </form>
      </section>
    </Card>
  );
}

function RuleField({
  rule,
  draft,
  editable,
  busy,
  error,
  onChange,
  onReset,
}: {
  rule: CenterRule;
  draft: Draft;
  editable: boolean;
  busy: boolean;
  error: string | undefined;
  onChange: (draft: Draft) => void;
  onReset: () => void;
}) {
  const t = useTranslations("centerRules");
  const te = useTranslations("errors");
  const tRoles = useTranslations("shell.roles");
  const ids = useId();
  const def: SettingDefinition = rule.definition;
  const name = t(`${rule.key}.label` as never);
  const inputId = `${ids}-input`;
  const errorId = `${ids}-error`;
  const disabled = busy;
  const described = [`${ids}-help`, error ? errorId : null]
    .filter(Boolean)
    .join(" ");
  const invalid = error ? { "aria-invalid": true } : {};
  const optionLabel = (value: string) =>
    t(`${rule.key}.options.${value}` as never);
  const roleLabel = (role: string) => tRoles(role as never);
  const labels = { t: t as never, roleLabel, optionLabel };

  const unit = (u: string) => (u === "count" ? "" : t(`units.${u}` as never));
  const control = (() => {
    switch (def.kind) {
      case "integer": {
        const unitText = unit(def.unit);
        return (
          <div className="flex flex-col gap-2">
            <div className="flex items-center gap-2">
              <Input
                id={inputId}
                // A number input reports "" for unreadable text such as "3-5", which would pass for
                // "empty" (= not set) and clear the stored rule. A text input keeps what was typed,
                // so the server refuses it and the approved error shows (#638).
                type={def.blankIsUnset ? "text" : "number"}
                inputMode="numeric"
                step={def.blankIsUnset ? undefined : 1}
                className={`max-w-32 ${FOCUS_MARGIN}`}
                disabled={disabled || draft === null}
                placeholder={
                  def.blankIsUnset
                    ? t(`${rule.key}.placeholder` as never)
                    : undefined
                }
                value={typeof draft === "string" ? draft : ""}
                onChange={(e) => onChange(e.target.value)}
                aria-describedby={described}
                {...invalid}
              />
              {unitText && (
                <span className="text-sm text-muted-foreground">
                  {unitText}
                </span>
              )}
            </div>
            {def.nullable && !def.blankIsUnset && (
              <label className="flex min-h-touch items-center gap-2 text-sm md:min-h-0">
                <input
                  type="checkbox"
                  className="size-5 accent-primary md:size-4"
                  disabled={disabled}
                  checked={draft === null}
                  onChange={(e) =>
                    onChange(e.target.checked ? null : String(def.min))
                  }
                />
                {t("noLimit")}
              </label>
            )}
            <p className="text-xs text-muted-foreground">
              {def.blankIsUnset
                ? t("rangeWhole", { min: def.min, max: def.max })
                : unitText
                ? t("rangeUnit", { min: formatIntegerValue(def, def.min), max: formatIntegerValue(def, def.max), unit: unitText })
                : t("range", { min: def.min, max: def.max })}
            </p>
          </div>
        );
      }
      case "minute_of_day": {
        const { hour, minute } = splitTime(
          typeof draft === "string" ? draft : "",
          def.default,
        );
        const hours = Array.from({ length: 24 }, (_, i) =>
          String(i).padStart(2, "0"),
        );
        const minutes = minuteChoices(rule.value as number);
        const pick = (
          label: string,
          id: string,
          value: string,
          options: string[],
          set: (v: string) => void,
        ) => (
          <div className="flex flex-col gap-1">
            <Label htmlFor={id} className="text-xs">
              {label}
            </Label>
            <Select value={value} onValueChange={set} disabled={disabled}>
              <SelectTrigger
                id={id}
                className={`w-24 ${FOCUS_MARGIN}`}
                aria-describedby={described}
                {...invalid}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {options.map((o) => (
                  <SelectItem key={o} value={o}>
                    {o}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        );
        return (
          <fieldset
            className="flex flex-col gap-2"
            aria-describedby={described}
            {...invalid}
          >
            <legend className="sr-only">{name}</legend>
            <div className="flex items-end gap-3">
              {pick(t("hour"), inputId, hour, hours, (v) =>
                onChange(`${v}:${minute}`),
              )}
              <span aria-hidden className="pb-2.5 text-base md:pb-2">
                :
              </span>
              {pick(t("minute"), `${ids}-minute`, minute, minutes, (v) =>
                onChange(`${hour}:${v}`),
              )}
            </div>
            <p className="text-xs text-muted-foreground">{t("timeHint")}</p>
          </fieldset>
        );
      }
      case "vnd":
        return (
          <Select
            value={String(draft)}
            onValueChange={(v) => onChange(v)}
            disabled={disabled}
          >
            <SelectTrigger
              id={inputId}
              className={`max-w-48 ${FOCUS_MARGIN}`}
              aria-describedby={described}
              {...invalid}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {def.options.map((o) => (
                <SelectItem key={o} value={String(o)}>
                  {formatVnd(o)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        );
      case "enum":
        return (
          <Select
            value={String(draft)}
            onValueChange={(v) => onChange(v)}
            disabled={disabled}
          >
            <SelectTrigger
              id={inputId}
              className={`max-w-64 ${FOCUS_MARGIN}`}
              aria-describedby={described}
              {...invalid}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {def.options.map((o) => (
                <SelectItem key={o} value={o}>
                  {optionLabel(o)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        );
      case "boolean":
        return (
          <label className="flex min-h-touch items-center gap-3 text-sm md:min-h-0">
            <input
              id={inputId}
              type="checkbox"
              role="switch"
              className={`size-5 accent-primary ${FOCUS_MARGIN}`}
              disabled={disabled}
              checked={draft === true}
              onChange={(e) => onChange(e.target.checked)}
              aria-describedby={described}
            />
            {draft === true ? t("on") : t("off")}
          </label>
        );
      case "role_list": {
        const chosen = Array.isArray(draft) ? (draft as string[]) : [];
        return (
          <fieldset
            className="flex flex-col"
            aria-describedby={described}
            {...invalid}
          >
            <legend className="sr-only">{name}</legend>
            {def.options.map((role) => (
              <label
                key={role}
                className="flex min-h-touch items-center gap-2 text-sm md:min-h-8"
              >
                <input
                  type="checkbox"
                  className={`size-5 accent-primary md:size-4 ${FOCUS_MARGIN}`}
                  disabled={disabled}
                  checked={chosen.includes(role)}
                  onChange={(e) =>
                    onChange(
                      e.target.checked
                        ? [...chosen, role]
                        : chosen.filter((r) => r !== role),
                    )
                  }
                />
                {roleLabel(role)}
              </label>
            ))}
          </fieldset>
        );
      }
      case "integer_list":
        return (
          <DayChips
            id={inputId}
            def={def}
            days={Array.isArray(draft) ? (draft as number[]) : []}
            disabled={disabled}
            described={described}
            invalid={!!error}
            onChange={onChange}
          />
        );
      case "text":
        if (def.format === "policy_text") {
          const text = typeof draft === "string" ? draft : "";
          const over = [...text.normalize("NFC")].length > def.maxLength!;
          return (
            <div className="flex flex-col gap-1">
              <Textarea
                id={inputId}
                rows={12}
                className={`${FOCUS_MARGIN}`}
                disabled={disabled}
                value={text}
                onChange={(e) => onChange(e.target.value)}
                aria-describedby={described}
                {...invalid}
              />
              <p
                className={`text-xs tabular-nums ${over ? "font-medium text-destructive" : "text-muted-foreground"}`}
                data-testid="policy-text-count"
                data-over={over ? "true" : undefined}
              >
                {t("textCount", {
                  count: [...text.normalize("NFC")].length,
                  max: def.maxLength,
                })}
                {over ? ` ${t("textOverLimit")}` : ""}
              </p>
            </div>
          );
        }
        return (
          <Input
            id={inputId}
            type="text"
            maxLength={def.maxLength}
            className={`max-w-72 ${FOCUS_MARGIN}`}
            disabled={disabled}
            value={typeof draft === "string" ? draft : ""}
            onChange={(e) => onChange(e.target.value)}
            aria-describedby={described}
            autoComplete="off"
            {...invalid}
          />
        );
    }
  })();

  const defaultText = formatValue(def, rule.defaultValue, labels);
  const wide = def.kind === "text" && def.format === "policy_text";
  const multi =
    def.kind === "role_list" ||
    def.kind === "integer_list" ||
    def.kind === "minute_of_day";
  return (
    <div
      data-rule={rule.key}
      className={`grid gap-3 border-t py-4 first:border-t-0 first:pt-0 md:gap-8 ${wide ? "" : "md:grid-cols-[minmax(0,1fr)_minmax(0,20rem)]"}`}
    >
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2">
          {multi || !editable ? (
            <span className="text-sm font-medium leading-relaxed">{name}</span>
          ) : (
            <Label htmlFor={inputId} className="leading-relaxed">
              {name}
            </Label>
          )}
          {!rule.isDefault && (
            <Badge variant="outline">{t("badge.changed")}</Badge>
          )}
        </div>
        <p id={`${ids}-help`} className="text-sm text-muted-foreground">
          {t(`${rule.key}.help` as never)}
        </p>
        {!rule.inUse && (
          <p
            className="text-xs text-muted-foreground"
            data-testid="not-applied"
          >
            {t("badge.notApplied")}
          </p>
        )}
        {rule.storedInvalid && (
          <p role="status" className="text-sm text-warning-foreground">
            <span className="rounded-sm bg-warning px-1.5 py-0.5">
              {t("storedInvalid")}
            </span>
          </p>
        )}
      </div>
      <div className="flex flex-col gap-2">
        {editable ? (
          control
        ) : (
          <p
            className="text-sm font-medium whitespace-pre-wrap break-words"
            data-testid="rule-value"
          >
            {formatValue(def, rule.value, labels)}
          </p>
        )}
        {editable && error && (
          <p id={errorId} role="alert" className="text-sm text-destructive">
            {error === "conflict.stale"
              ? t("staleHint")
              : def.kind === "integer" &&
                  def.blankIsUnset &&
                  (error === "settings.invalid_value" ||
                    error === "settings.out_of_range")
                ? t(`${rule.key}.error` as never)
                : te(error as never)}
          </p>
        )}
        {(!rule.isDefault || rule.version !== null) && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-muted-foreground">
              {t("currentDefault", { value: defaultText })}
            </span>
            {editable && (rule.version !== null || rule.storedInvalid) && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className={SMALL_BUTTON}
                disabled={busy}
                aria-label={t("useDefaultLabel", { name })}
                onClick={onReset}
              >
                {t("useDefault")}
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function DayChips({
  id,
  def,
  days,
  disabled,
  described,
  invalid,
  onChange,
}: {
  id: string;
  def: Extract<SettingDefinition, { kind: "integer_list" }>;
  days: number[];
  disabled: boolean;
  described: string;
  invalid: boolean;
  onChange: (draft: Draft) => void;
}) {
  const t = useTranslations("centerRules");
  const [text, setText] = useState("");
  const sorted = [...days].sort((a, b) => b - a);
  function add() {
    const n = Number(text);
    if (text.trim() === "" || !Number.isFinite(n)) return;
    onChange([...days.filter((d) => d !== n), n]);
    setText("");
  }
  return (
    <div className="flex flex-col gap-2">
      {sorted.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("days.none")}</p>
      ) : (
        <ul className="flex flex-wrap gap-2" aria-label={t("days.listLabel")}>
          {sorted.map((d) => (
            <li key={d}>
              <Badge
                variant="secondary"
                className="gap-1 py-0 ps-3 pe-0 text-sm md:py-1 md:pe-1"
                data-chip={d}
              >
                {t("days.chip", { days: d })}
                {!disabled && (
                  <button
                    type="button"
                    className="inline-flex size-touch items-center justify-center rounded-full hover:bg-background/60 md:size-6"
                    aria-label={t("days.remove", { days: d })}
                    onClick={() => onChange(days.filter((x) => x !== d))}
                  >
                    <span aria-hidden>×</span>
                  </button>
                )}
              </Badge>
            </li>
          ))}
        </ul>
      )}
      {!disabled && (
        <div className="flex items-center gap-2">
          <Input
            id={id}
            type="number"
            inputMode="numeric"
            className={`max-w-28 ${FOCUS_MARGIN}`}
            value={text}
            placeholder={t("days.add")}
            aria-label={t("days.add")}
            aria-describedby={described}
            aria-invalid={invalid || undefined}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                add();
              }
            }}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            className={SMALL_BUTTON}
            onClick={add}
          >
            {t("days.addButton")}
          </Button>
        </div>
      )}
      <p className="text-xs text-muted-foreground">
        {t("days.limit", {
          maxItems: def.maxItems,
          min: def.min,
          max: def.max,
        })}
      </p>
    </div>
  );
}
