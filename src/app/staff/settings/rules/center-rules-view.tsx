"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/components/ui/toaster";
import type { AppError, Result } from "@/lib/errors";
import { formatVnd } from "@/lib/format/money";
import { sameSettingValue, type SettingDefinition } from "@/lib/settings/registry";
import type { CenterRule, CenterRulesSaved, CenterRulesView as View } from "@/lib/settings/service";
import { saveCenterRulesAction } from "./actions";
import { draftOf, formatValue, minuteToTime, wireOf, type Draft } from "./draft";

/** Row buttons: at least 44 px on phones, compact on desktop. */
const SMALL_BUTTON = "min-h-touch min-w-touch md:min-h-0 md:min-w-0";

// Settings → Center rules (issue #78, ADR 0013). One form per group; each saves only the settings
// that changed, with the version it loaded. Inputs by kind: number (+ "no limit"), time, select,
// switch, role checkboxes, day chips, text. The server validates (registry types and cross-setting
// rules); its field errors are shown next to the field. Branch managers get the same screen with
// disabled inputs and no buttons.
export function CenterRulesView({ view }: { view: View }) {
  const t = useTranslations("centerRules");
  const anyNotApplied = view.groups.some((g) => g.rules.some((r) => !r.inUse));
  return (
    <div className="flex flex-col gap-6">
      {anyNotApplied && (
        <p className="text-sm text-muted-foreground" data-testid="center-rules-not-applied-note">
          <strong className="font-medium text-foreground">{t("badge.notApplied")}:</strong> {t("notAppliedHint")}
        </p>
      )}
      {view.groups.map(({ group, rules }) => (
        // Remounts with fresh drafts after a save or a reload (new versions, new values).
        <GroupForm
          key={`${group}:${rules.map((r) => `${r.version}/${JSON.stringify(r.value)}`).join("|")}`}
          group={group}
          rules={rules}
          editable={view.editable}
        />
      ))}
    </div>
  );
}

function GroupForm({ group, rules, editable }: { group: string; rules: CenterRule[]; editable: boolean }) {
  const t = useTranslations("centerRules");
  const te = useTranslations("errors");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [drafts, setDrafts] = useState<Record<string, Draft>>(() => Object.fromEntries(rules.map((r) => [r.key, draftOf(r)])));
  const [error, setError] = useState<AppError | null>(null);
  const headingId = useId();

  const dirty = rules.filter((r) => !sameSettingValue(wireOf(r, drafts[r.key]), r.value));
  const fieldError = (key: string) => error?.fields?.[key];
  const known = new Set(rules.map((r) => r.key as string));
  const generalError = error && (!error.fields || Object.keys(error.fields).some((f) => !known.has(f)));
  const stale = error?.code === "conflict.stale";

  function run(changes: unknown[], done: string) {
    setError(null);
    startTransition(async () => {
      let result: Result<CenterRulesSaved>;
      try {
        result = await saveCenterRulesAction({ changes });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) return setError(result.error);
      toast.success(done);
      router.refresh();
    });
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (dirty.length === 0) return setError(null);
    run(
      dirty.map((r) => ({ key: r.key, version: r.version, value: wireOf(r, drafts[r.key]) })),
      t("saved"),
    );
  }

  return (
    <Card data-group={group}>
      <section aria-labelledby={headingId}>
        <CardHeader>
          <CardTitle>
            <h2 id={headingId}>{t(`groups.${group}` as never)}</h2>
          </CardTitle>
        </CardHeader>
        <form onSubmit={submit} noValidate>
          <CardContent className="flex flex-col">
            {rules.map((rule) => (
              <RuleField
                key={rule.key}
                rule={rule}
                draft={drafts[rule.key]}
                editable={editable}
                busy={pending}
                error={fieldError(rule.key)}
                onChange={(d) => setDrafts((all) => ({ ...all, [rule.key]: d }))}
                onReset={() => run([{ key: rule.key, version: rule.version, useDefault: true }], t("resetDone"))}
              />
            ))}
          </CardContent>
          {editable && (
            <CardFooter className="flex flex-col items-stretch gap-3 border-t p-4 md:flex-row md:items-center md:p-6">
              <Button type="submit" size="lg" className="md:h-10 md:px-4 md:text-sm" disabled={pending || dirty.length === 0}>
                {pending ? t("saving") : t("save")}
              </Button>
              {stale && (
                <Button type="button" variant="outline" size="lg" className="md:h-10 md:px-4 md:text-sm" onClick={() => router.refresh()}>
                  {t("reload")}
                </Button>
              )}
              {(generalError || stale) && (
                <p role="alert" className="text-sm text-destructive">
                  {stale ? te("conflict.stale") : te((error!.code === "validation.invalid" ? "validation.invalid" : error!.code) as never)}
                </p>
              )}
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
  const tRoot = useTranslations();
  const ids = useId();
  const def: SettingDefinition = rule.definition;
  const name = t(`${rule.key}.label` as never);
  const inputId = `${ids}-input`;
  const errorId = `${ids}-error`;
  const disabled = !editable || busy;
  const described = [`${ids}-help`, error ? errorId : null].filter(Boolean).join(" ");
  const invalid = error ? { "aria-invalid": true } : {};
  const optionLabel = (value: string) => t(`${rule.key}.options.${value}` as never);
  const roleLabel = (role: string) => tRoot(`shell.roles.${role}` as never);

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
                type="number"
                inputMode="numeric"
                step={1}
                className="max-w-32"
                disabled={disabled || draft === null}
                value={typeof draft === "string" ? draft : ""}
                onChange={(e) => onChange(e.target.value)}
                aria-describedby={described}
                {...invalid}
              />
              {unitText && <span className="text-sm text-muted-foreground">{unitText}</span>}
            </div>
            {def.nullable && (
              <label className="flex min-h-touch items-center gap-2 text-sm md:min-h-0">
                <input
                  type="checkbox"
                  className="size-5 accent-primary md:size-4"
                  disabled={disabled}
                  checked={draft === null}
                  onChange={(e) => onChange(e.target.checked ? null : String(def.min))}
                />
                {t("noLimit")}
              </label>
            )}
            <p className="text-xs text-muted-foreground">{unitText ? t("rangeUnit", { min: def.min, max: def.max, unit: unitText }) : t("range", { min: def.min, max: def.max })}</p>
          </div>
        );
      }
      case "minute_of_day":
        return (
          <Input
            id={inputId}
            type="time"
            className="max-w-40"
            disabled={disabled}
            value={typeof draft === "string" ? draft : minuteToTime(def.default)}
            onChange={(e) => onChange(e.target.value)}
            aria-describedby={described}
            {...invalid}
          />
        );
      case "vnd":
        return (
          <Select value={String(draft)} onValueChange={(v) => onChange(v)} disabled={disabled}>
            <SelectTrigger id={inputId} className="max-w-48" aria-describedby={described} {...invalid}>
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
          <Select value={String(draft)} onValueChange={(v) => onChange(v)} disabled={disabled}>
            <SelectTrigger id={inputId} className="max-w-48" aria-describedby={described} {...invalid}>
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
              className="size-5 accent-primary"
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
          <fieldset className="flex flex-col" aria-describedby={described} {...invalid}>
            <legend className="sr-only">{name}</legend>
            {def.options.map((role) => (
              <label key={role} className="flex min-h-touch items-center gap-2 text-sm md:min-h-8">
                <input
                  type="checkbox"
                  className="size-5 accent-primary md:size-4"
                  disabled={disabled}
                  checked={chosen.includes(role)}
                  onChange={(e) => onChange(e.target.checked ? [...chosen, role] : chosen.filter((r) => r !== role))}
                />
                {roleLabel(role)}
              </label>
            ))}
          </fieldset>
        );
      }
      case "integer_list":
        return <DayChips id={inputId} def={def} days={Array.isArray(draft) ? (draft as number[]) : []} disabled={disabled} described={described} invalid={!!error} onChange={onChange} />;
      case "text":
        return (
          <Input
            id={inputId}
            type="text"
            maxLength={def.maxLength}
            className="max-w-72"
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

  const defaultText = formatValue(rule.definition, rule.defaultValue, { t: t as never, roleLabel, optionLabel });
  const multi = def.kind === "role_list" || def.kind === "integer_list";
  return (
    <div data-rule={rule.key} className="grid gap-3 border-t py-4 first:border-t-0 first:pt-0 md:grid-cols-[minmax(0,1fr)_minmax(0,20rem)] md:gap-8">
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2">
          {multi ? <span className="text-sm font-medium">{name}</span> : <Label htmlFor={inputId}>{name}</Label>}
          {rule.isDefault ? <Badge variant="secondary">{t("badge.default")}</Badge> : <Badge variant="outline">{t("badge.changed")}</Badge>}
          {!rule.inUse && (
            <Badge variant="outline" title={t("notAppliedHint")}>
              {t("badge.notApplied")}
            </Badge>
          )}
        </div>
        <p id={`${ids}-help`} className="text-sm text-muted-foreground">
          {t(`${rule.key}.help` as never)}
        </p>
        {rule.storedInvalid && (
          <p role="status" className="text-sm text-warning-foreground">
            <span className="rounded-sm bg-warning px-1.5 py-0.5">{t("storedInvalid")}</span>
          </p>
        )}
      </div>
      <div className="flex flex-col gap-2">
        {control}
        {error && (
          <p id={errorId} role="alert" className="text-sm text-destructive">
            {te(error as never)}
          </p>
        )}
        {(!rule.isDefault || rule.version !== null) && (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-muted-foreground">{t("currentDefault", { value: defaultText })}</span>
            {editable && (rule.version !== null || rule.storedInvalid) && (
              <Button type="button" variant="outline" size="sm" className={SMALL_BUTTON} disabled={busy} aria-label={t("useDefaultLabel", { name })} onClick={onReset}>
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
        <ul className="flex flex-wrap gap-2" aria-label={t("days.chip", { days: "…" })}>
          {sorted.map((d) => (
            <li key={d}>
              <Badge variant="secondary" className="gap-1 py-1 text-sm" data-chip={d}>
                {t("days.chip", { days: d })}
                {!disabled && (
                  <button type="button" className="inline-flex size-6 items-center justify-center rounded-full hover:bg-background/60 md:size-5" aria-label={t("days.remove", { days: d })} onClick={() => onChange(days.filter((x) => x !== d))}>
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
            className="max-w-28"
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
          <Button type="button" variant="outline" size="sm" className={SMALL_BUTTON} onClick={add}>
            {t("days.addButton")}
          </Button>
        </div>
      )}
      <p className="text-xs text-muted-foreground">{t("days.limit", { maxItems: def.maxItems, min: def.min, max: def.max })}</p>
    </div>
  );
}
