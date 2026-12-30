"use client";

import { CircleCheckIcon, InfoIcon, TriangleAlertIcon } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useId, useRef, useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { MergeChoice, MergeConflict } from "@/features/record-merge/types";
import type { AppError, Result } from "@/lib/errors";
import { mergeGuardiansAction, mergeStudentsAction } from "../../merge-actions";

// The side-by-side view of two records and the confirm step (issue #171 AC1, AC3). One radio per differing row
// (the kept record's value preselected; the parents' phone has no preselection and must be chosen), identical
// rows collapsed, the conflicts listed before the button (a block disables it and says why), a dialog naming
// what cannot be undone, then the result. Phone first: rows stack, desktop: three columns.

export type CompareRow = { field: string; label: string; keptText: string | null; mergedText: string | null; same: boolean };
export type CountRow = { key: string; label: string; kept: number; merged: number };
export type ChildRow = { studentId: string; name: string };

type Props = {
  kind: "student" | "guardian";
  keptId: string;
  mergedId: string;
  keptVersion: number;
  mergedVersion: number;
  keptName: string;
  mergedName: string;
  rows: CompareRow[];
  counts: CountRow[] | null;
  /** The children of each parent (parent merge); null for a student merge. */
  kids: { kept: ChildRow[]; merged: ChildRow[] } | null;
  conflicts: MergeConflict[];
  canConfirm: boolean;
  /** Where the result links: the kept student's profile (for a parent: the student the user came from). */
  profileHref: string;
};

type Done = { fromMerged: number; moved: Record<string, number> };

export function MergeCompare(p: Props) {
  const t = useTranslations("recordMerge");
  const te = useTranslations("errors");
  const ids = useId();
  const differing = p.rows.filter((r) => !r.same);
  const identical = p.rows.filter((r) => r.same);
  // The parents' phone must be chosen by the user; every other differing row starts on the kept record's value.
  const mustChoose = p.kind === "guardian" ? new Set(["phone"]) : new Set<string>();
  const [choices, setChoices] = useState<Record<string, MergeChoice>>(() => Object.fromEntries(differing.filter((r) => !mustChoose.has(r.field)).map((r) => [r.field, "kept" as MergeChoice])));
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const [done, setDone] = useState<Done | null>(null);
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);

  const phoneMissing = differing.some((r) => mustChoose.has(r.field) && !choices[r.field]);
  const blocks = p.conflicts.filter((c) => c.severity === "block");
  const chooses = p.conflicts.filter((c) => c.severity === "choose");
  const notices = p.conflicts.filter((c) => c.severity === "notice");
  const blockedReason = blocks.length > 0 ? t(`conflicts.${p.kind}.${blocks[0].code}` as never) : phoneMissing ? t("confirm.phoneRequired") : null;

  function submit() {
    if (inFlight.current) return;
    inFlight.current = true;
    setError(null);
    startTransition(async () => {
      let result: Result<{ fieldsFromMerged: string[]; moved: Record<string, number> }>;
      try {
        const input = { keptId: p.keptId, mergedId: p.mergedId, keptVersion: p.keptVersion, mergedVersion: p.mergedVersion, choices };
        result = p.kind === "student" ? await mergeStudentsAction(input) : await mergeGuardiansAction(input);
      } catch {
        result = { ok: false, error: { code: "internal" } };
      } finally {
        inFlight.current = false;
      }
      if (result.ok) {
        setOpen(false);
        setDone({ fromMerged: result.data.fieldsFromMerged.length, moved: result.data.moved });
        return;
      }
      setError(result.error);
    });
  }

  const errorText = (e: AppError): string => {
    const phone = e.fields?.phone;
    if (phone) return te(phone as never);
    return te(e.code as never);
  };

  if (done) {
    const moved = Object.entries(done.moved).filter(([, n]) => n > 0);
    return (
      <Card data-testid="merge-result">
        <CardHeader>
          <CardTitle>
            <h2 className="flex items-center gap-2 text-base font-semibold">
              <CircleCheckIcon aria-hidden className="size-5 text-success" />
              {t("result.title")}
            </h2>
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <p className="text-sm">{t("result.description")}</p>
          <p className="text-sm text-muted-foreground">{t("result.fromMerged", { count: done.fromMerged })}</p>
          {moved.length > 0 ? (
            <div>
              <h3 className="text-sm font-semibold">{t("result.movedHeading")}</h3>
              <ul className="mt-1 flex flex-col gap-0.5 text-sm">
                {moved.map(([table, n]) => (
                  <li key={table} className="flex justify-between gap-4 tabular-nums">
                    <span>{t.has(`moved.${table}`) ? t(`moved.${table}` as never) : table}</span>
                    <span>{n}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <Button asChild className="h-touch self-start md:h-10">
            <Link href={p.profileHref} data-testid="merge-result-open">
              {t("result.open")}
            </Link>
          </Button>
        </CardContent>
      </Card>
    );
  }

  const conflictText = (c: MergeConflict) => t(`conflicts.${p.kind}.${c.code}` as never);
  const conflictList = (items: MergeConflict[], tone: "block" | "choose" | "notice", heading: string, testId: string) =>
    items.length === 0 ? null : (
      <div data-testid={testId} className={tone === "block" ? "rounded-md border border-destructive/40 bg-destructive/5 p-3" : tone === "choose" ? "rounded-md border border-warning/60 bg-warning/10 p-3" : "rounded-md border bg-muted/40 p-3"}>
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          {tone !== "notice" ? <TriangleAlertIcon aria-hidden className="size-4" /> : null}
          {heading}
        </h3>
        <ul className="mt-1 flex list-disc flex-col gap-1 pl-5 text-sm">
          {items.map((c, i) => (
            <li key={`${c.code}-${c.refId ?? i}`}>{conflictText(c)}</li>
          ))}
        </ul>
      </div>
    );

  return (
    <div className="flex flex-col gap-6" data-testid="merge-compare">
      <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
        <div className="rounded-lg border p-3">
          <Badge variant="success">{t("keptRecord")}</Badge>
          <p className="mt-1 font-medium">{p.keptName}</p>
        </div>
        <div className="rounded-lg border p-3">
          <Badge variant="secondary">{t("mergedRecord")}</Badge>
          <p className="mt-1 font-medium">{p.mergedName}</p>
        </div>
      </div>

      {conflictList(blocks, "block", t("conflicts.blockHeading"), "merge-conflicts-block")}
      {conflictList(chooses, "choose", t("conflicts.chooseHeading"), "merge-conflicts-choose")}

      <section className="flex flex-col gap-3" aria-labelledby={`${ids}-diff`}>
        <h2 id={`${ids}-diff`} className="text-base font-semibold">
          {t("compare.differences")}
        </h2>
        {differing.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("compare.noDifferences")}</p>
        ) : (
          <div className="flex flex-col divide-y rounded-lg border" data-testid="merge-rows">
            <div className="hidden grid-cols-[12rem_1fr_1fr] gap-4 bg-muted px-3 py-2 text-sm font-medium md:grid">
              <span>{t("compare.field")}</span>
              <span>{t("compare.keep")}</span>
              <span>{t("compare.take")}</span>
            </div>
            {differing.map((r) => (
              <fieldset key={r.field} className="flex flex-col gap-2 px-3 py-3 md:grid md:grid-cols-[12rem_1fr_1fr] md:gap-4" data-testid={`merge-row-${r.field}`}>
                <legend className="sr-only">{r.label}</legend>
                <span aria-hidden className="text-sm font-medium">
                  {r.label}
                  {mustChoose.has(r.field) && !choices[r.field] ? <span className="ml-2 text-xs font-normal text-destructive">{t("compare.pickOne")}</span> : null}
                </span>
                {(["kept", "merged"] as const).map((side) => {
                  const text = side === "kept" ? r.keptText : r.mergedText;
                  const on = choices[r.field] === side;
                  return (
                    <label key={side} className={`flex min-h-touch cursor-pointer items-center gap-3 rounded-md border px-3 py-2 text-sm md:min-h-10 ${on ? "border-primary bg-primary/5" : ""}`}>
                      <input
                        type="radio"
                        className="size-4 shrink-0 accent-primary"
                        name={`${ids}-${r.field}`}
                        checked={on}
                        onChange={() => setChoices((c) => ({ ...c, [r.field]: side }))}
                        data-testid={`merge-choice-${r.field}-${side}`}
                        aria-label={`${r.label}: ${text ?? t("compare.empty")}`}
                      />
                      <span className={`min-w-0 break-words ${text ? "" : "text-muted-foreground"}`}>{text ?? t("compare.empty")}</span>
                    </label>
                  );
                })}
                {r.field === "custom_fields" ? (
                  <p className="flex items-start gap-2 rounded-md border border-primary/30 bg-primary/5 px-3 py-2 text-sm md:col-start-2 md:col-end-4" role="note" data-testid="merge-custom-hint">
                    <InfoIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
                    <span>{t("compare.customHint")}</span>
                  </p>
                ) : null}
              </fieldset>
            ))}
          </div>
        )}
        {identical.length > 0 ? (
          <details className="rounded-lg border px-3 py-2 text-sm" data-testid="merge-same">
            <summary className="min-h-touch cursor-pointer py-2 md:min-h-0 md:py-0">{t("compare.same", { count: identical.length })}</summary>
            <dl className="mt-2 grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-[12rem_1fr]">
              {identical.map((r) => (
                <div key={r.field} className="contents">
                  <dt className="text-muted-foreground">{r.label}</dt>
                  <dd className="break-words">{r.keptText ?? t("compare.empty")}</dd>
                </div>
              ))}
            </dl>
          </details>
        ) : null}
      </section>

      {p.counts ? (
        <section className="flex flex-col gap-2" data-testid="merge-counts">
          <h2 className="text-base font-semibold">{t("counts.title")}</h2>
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full text-sm tabular-nums">
              <thead className="bg-muted text-left">
                <tr>
                  <th className="p-2 font-medium" />
                  <th className="p-2 text-right font-medium">{t("counts.kept")}</th>
                  <th className="p-2 text-right font-medium">{t("counts.merged")}</th>
                </tr>
              </thead>
              <tbody>
                {p.counts.map((c) => (
                  <tr key={c.key} className="border-t">
                    <td className="p-2">{c.label}</td>
                    <td className="p-2 text-right">{c.kept}</td>
                    <td className="p-2 text-right">{c.merged}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {p.kids ? (
        <section className="flex flex-col gap-2" data-testid="merge-children">
          <h2 className="text-base font-semibold">{t("children.title")}</h2>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {(["kept", "merged"] as const).map((side) => (
              <div key={side} className="rounded-lg border p-3">
                <h3 className="text-sm font-medium text-muted-foreground">{t(`children.${side}`)}</h3>
                {p.kids![side].length === 0 ? (
                  <p className="mt-1 text-sm text-muted-foreground">{t("children.none")}</p>
                ) : (
                  <ul className="mt-1 flex flex-col gap-0.5 text-sm">
                    {p.kids![side].map((c) => (
                      <li key={c.studentId}>{c.name}</li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {conflictList(notices, "notice", t("conflicts.noticeHeading"), "merge-conflicts-notice")}

      <div className="flex flex-col gap-2">
        {blockedReason ? (
          <p className="text-sm text-destructive" role="status" data-testid="merge-blocked-reason">
            {blockedReason}
          </p>
        ) : null}
        <Button type="button" className="h-touch self-start md:h-10" disabled={blockedReason !== null} onClick={() => { setError(null); setOpen(true); }} data-testid="merge-confirm-open">
          {blockedReason ? t("confirm.buttonBlocked") : t("confirm.button")}
        </Button>
      </div>

      <Dialog open={open} onOpenChange={(next) => { if (!pending) setOpen(next); }}>
        <DialogContent data-testid="merge-confirm-dialog" onInteractOutside={(e) => pending && e.preventDefault()}>
          <DialogHeader>
            <DialogTitle>{t("confirm.title")}</DialogTitle>
            <DialogDescription>{t("confirm.description", { merged: p.mergedName, kept: p.keptName })}</DialogDescription>
          </DialogHeader>
          <p className="text-sm font-semibold">{t("confirm.irreversible")}</p>
          {error ? (
            <p className="text-sm text-destructive" role="alert" data-testid="merge-error">
              {errorText(error)}
            </p>
          ) : null}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" className="h-touch md:h-10" disabled={pending} onClick={() => setOpen(false)}>
              {t("confirm.cancel")}
            </Button>
            <Button type="button" variant="destructive" className="h-touch md:h-10" disabled={pending} onClick={submit} data-testid="merge-confirm-submit">
              {pending ? t("confirm.pending") : t("confirm.submit")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
