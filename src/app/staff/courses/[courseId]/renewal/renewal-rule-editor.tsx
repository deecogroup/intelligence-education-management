"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useRef, useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toaster";
import type { RenewalRuleBranch, RenewalRulesView } from "@/features/renewals/types";
import type { AppError, Result } from "@/lib/errors";
import { deleteRenewalRuleAction, saveRenewalRuleAction } from "../../actions";

const nativeSelect =
  "flex h-touch w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none aria-invalid:border-destructive md:h-10 md:text-sm";
const ANY = "";

/**
 * One card per branch of the course the user reads (issue #127 AC1). A branch the user may edit
 * has a form: days before the end date (months courses), sessions left (sessions courses, with an
 * optional date), the next course offered at the branch. The same rule can be saved for several
 * branches at once (each is its own row, each checked on the server); the screen sends the row
 * versions it showed, so a change made by someone else answers `conflict.stale`.
 */
export function RenewalRuleEditor({ view }: { view: RenewalRulesView }) {
  return (
    <ul className="flex flex-col gap-4" data-testid="renewal-rule-branches">
      {view.branches.map((b) => (
        <li key={b.branchId}>
          <BranchRule view={view} branch={b} others={view.branches.filter((o) => o.canEdit && o.branchId !== b.branchId)} />
        </li>
      ))}
    </ul>
  );
}

function BranchRule({ view, branch, others }: { view: RenewalRulesView; branch: RenewalRuleBranch; others: RenewalRuleBranch[] }) {
  const t = useTranslations("courses.renewalRule");
  const te = useTranslations("errors");
  const router = useRouter();
  const ids = useId();
  const inFlight = useRef(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<AppError | null>(null);
  const [days, setDays] = useState(branch.rule?.daysBeforeEnd?.toString() ?? "");
  const [left, setLeft] = useState(branch.rule?.sessionsLeftThreshold?.toString() ?? "");
  const [next, setNext] = useState(branch.rule?.nextCourseId ?? ANY);
  const [also, setAlso] = useState<string[]>([]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const months = view.billingUnit === "months";
  const num = (s: string) => (s.trim() === "" ? null : Number(s));

  function run<T>(call: () => Promise<Result<T>>, done: string, after?: () => void) {
    if (inFlight.current) return;
    inFlight.current = true;
    setError(null);
    startTransition(async () => {
      let result: Result<T>;
      try {
        result = await call();
      } catch {
        result = { ok: false, error: { code: "internal" } };
      } finally {
        inFlight.current = false;
      }
      if (result.ok) {
        toast.success(done);
        after?.();
        router.refresh();
        return;
      }
      setError(result.error);
    });
  }

  function save() {
    const branchIds = [branch.branchId, ...also];
    const versions: Record<string, number> = {};
    for (const id of branchIds) {
      const v = id === branch.branchId ? branch.rule?.version : others.find((o) => o.branchId === id)?.rule?.version;
      if (v !== undefined) versions[id] = v;
    }
    run(
      () =>
        saveRenewalRuleAction({
          courseId: view.courseId,
          branchIds,
          daysBeforeEnd: num(days),
          sessionsLeftThreshold: months ? null : num(left),
          nextCourseId: next === ANY ? null : next,
          versions,
        }),
      t("saved"),
      () => setAlso([]),
    );
  }

  const fieldCode = (f: string) => error?.fields?.[f];
  const message = error
    ? error.meta?.branch
      ? t("errorBranch", { branch: String(error.meta.branch), message: te((fieldCode("nextCourseId") ?? error.code) as never) })
      : te(error.code as never)
    : null;
  const triggerField = months ? "daysBeforeEnd" : "sessionsLeftThreshold";

  return (
    <section className="flex flex-col gap-4 rounded-lg border p-4" aria-labelledby={`${ids}-h`} data-testid="renewal-rule-branch" data-branch={branch.branchId}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={`${ids}-h`} className="text-lg font-semibold">
          {t("branchHeading", { name: branch.branchName })}
        </h2>
        <Badge variant={branch.rule ? "success" : "outline"}>{branch.rule ? t("hasRule") : t("noRule")}</Badge>
      </header>

      {branch.canEdit ? (
        <form
          className="flex flex-col gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <div className="grid gap-4 sm:grid-cols-2">
            {months ? (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${ids}-days`}>{t("months.label")}</Label>
                <Input id={`${ids}-days`} type="number" inputMode="numeric" min={1} max={365} value={days} onChange={(e) => setDays(e.target.value)} aria-describedby={`${ids}-days-hint`} aria-invalid={fieldCode(triggerField) ? true : undefined} data-testid="rule-days" />
                <p className="text-xs text-muted-foreground" id={`${ids}-days-hint`}>
                  {t("months.hint")}
                </p>
              </div>
            ) : (
              <>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`${ids}-left`}>{t("sessions.label")}</Label>
                  <Input id={`${ids}-left`} type="number" inputMode="numeric" min={1} max={200} value={left} onChange={(e) => setLeft(e.target.value)} aria-describedby={`${ids}-left-hint`} aria-invalid={fieldCode(triggerField) ? true : undefined} data-testid="rule-left" />
                  <p className="text-xs text-muted-foreground" id={`${ids}-left-hint`}>
                    {t("sessions.hint")}
                  </p>
                </div>
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`${ids}-days`}>{t("daysOptional.label")}</Label>
                  <Input id={`${ids}-days`} type="number" inputMode="numeric" min={1} max={365} value={days} onChange={(e) => setDays(e.target.value)} aria-describedby={`${ids}-days-hint`} data-testid="rule-days" />
                  <p className="text-xs text-muted-foreground" id={`${ids}-days-hint`}>
                    {t("daysOptional.hint")}
                  </p>
                </div>
              </>
            )}
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-next`}>{t("nextCourse")}</Label>
              <select id={`${ids}-next`} className={nativeSelect} value={next} onChange={(e) => setNext(e.target.value)} aria-describedby={`${ids}-next-hint`} aria-invalid={fieldCode("nextCourseId") ? true : undefined} data-testid="rule-next-course">
                <option value={ANY}>{t("nextCourseAny")}</option>
                {branch.nextCourseOptions.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <p className="text-xs text-muted-foreground" id={`${ids}-next-hint`}>
                {t("nextCourseHint")}
              </p>
            </div>
          </div>

          {others.length > 0 ? (
            <fieldset className="flex flex-col gap-2">
              <legend className="text-sm font-medium">{t("applyTo")}</legend>
              <p className="text-xs text-muted-foreground">{t("applyToHint")}</p>
              {others.map((o) => (
                <label key={o.branchId} className="flex min-h-touch items-center gap-2 text-sm md:min-h-0">
                  <input
                    type="checkbox"
                    className="size-4"
                    checked={also.includes(o.branchId)}
                    onChange={(e) => setAlso(e.target.checked ? [...also, o.branchId] : also.filter((x) => x !== o.branchId))}
                    data-testid="rule-also-branch"
                  />
                  {o.branchName}
                </label>
              ))}
            </fieldset>
          ) : null}

          {message ? (
            <p className="text-sm text-destructive" role="alert" data-testid="rule-error">
              {message}
            </p>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" className="h-touch md:h-10" disabled={pending} data-testid="rule-save">
              {pending ? t("saving") : t("save")}
            </Button>
            {branch.rule ? (
              <Button type="button" variant="outline" className="h-touch md:h-10" disabled={pending} onClick={() => setConfirmDelete(true)} aria-label={t("deleteLabel", { name: branch.branchName })} data-testid="rule-delete">
                {t("delete")}
              </Button>
            ) : null}
          </div>
        </form>
      ) : (
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm" data-testid="rule-read-only">
          {branch.rule ? (
            <>
              {branch.rule.daysBeforeEnd !== null ? (
                <>
                  <dt className="text-muted-foreground">{months ? t("months.label") : t("daysOptional.label")}</dt>
                  <dd className="text-right tabular-nums">{branch.rule.daysBeforeEnd}</dd>
                </>
              ) : null}
              {branch.rule.sessionsLeftThreshold !== null ? (
                <>
                  <dt className="text-muted-foreground">{t("sessions.label")}</dt>
                  <dd className="text-right tabular-nums">{branch.rule.sessionsLeftThreshold}</dd>
                </>
              ) : null}
              <dt className="text-muted-foreground">{t("nextCourse")}</dt>
              <dd className="text-right break-words">{branch.nextCourseOptions.find((c) => c.id === branch.rule!.nextCourseId)?.name ?? t("nextCourseAny")}</dd>
            </>
          ) : (
            <dd className="col-span-2 text-muted-foreground">{t("noRule")}</dd>
          )}
        </dl>
      )}

      {branch.rule ? (
        <Dialog open={confirmDelete} onOpenChange={(o) => !pending && setConfirmDelete(o)}>
          <DialogContent className="sm:max-w-md" data-testid="rule-delete-dialog">
            <DialogHeader>
              <DialogTitle>{t("deleteTitle")}</DialogTitle>
              <DialogDescription>{t("deleteBody")}</DialogDescription>
            </DialogHeader>
            {message && confirmDelete ? (
              <p className="text-sm text-destructive" role="alert">
                {message}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="outline" className="h-touch md:h-10" disabled={pending} onClick={() => setConfirmDelete(false)}>
                {t("cancel")}
              </Button>
              <Button
                type="button"
                variant="destructive"
                className="h-touch md:h-10"
                disabled={pending}
                data-testid="rule-delete-confirm"
                onClick={() =>
                  run(
                    () => deleteRenewalRuleAction({ courseId: view.courseId, branchId: branch.branchId, version: branch.rule!.version }),
                    t("deleted"),
                    () => setConfirmDelete(false),
                  )
                }
              >
                {t("deleteConfirm")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </section>
  );
}
