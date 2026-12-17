"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useRef, useState, useTransition } from "react";
import { RewardSummary } from "@/components/referrals/reward-summary";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toaster";
import type { LeadReferral, ReferrerOption } from "@/features/referrals/types";
import type { AppError, Result } from "@/lib/errors";
import { changeReferringGuardianAction, recordReferralAction, removeReferralAction, searchReferrersAction } from "@/app/staff/promotions/referral-actions";

// A lead's "Người giới thiệu" card (issue #149): who referred the lead, the status and the reward the job gave.
// Writers search a parent by phone or name, record or change the referrer, and the owner or a branch manager
// removes a mistaken one. Phone first on every width: the search form and the results stack.
export function LeadReferralCard({ studentId, view }: { studentId: string; view: LeadReferral }) {
  const t = useTranslations("referrals");
  const te = useTranslations("errors");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<ReferrerOption[] | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const [removing, setRemoving] = useState(false);
  const inFlight = useRef(false);
  const queryId = useId();
  const r = view.referral;

  async function call<T>(fn: () => Promise<Result<T>>): Promise<Result<T>> {
    try {
      return await fn();
    } catch {
      return { ok: false, error: { code: "internal" } };
    } finally {
      inFlight.current = false;
    }
  }

  function search() {
    if (inFlight.current || query.trim().length < 2) return;
    inFlight.current = true;
    setError(null);
    startTransition(async () => {
      const result = await call(() => searchReferrersAction({ studentId, query }));
      if (result.ok) setResults(result.data);
      else {
        setResults(null);
        setError(result.error);
      }
    });
  }

  function choose(option: ReferrerOption) {
    if (inFlight.current) return;
    inFlight.current = true;
    setError(null);
    startTransition(async () => {
      const result = r
        ? await call(() => changeReferringGuardianAction({ referralId: r.id, referringGuardianId: option.guardianId, version: r.version }))
        : await call(() => recordReferralAction({ studentId, referringGuardianId: option.guardianId }));
      if (!result.ok) return setError(result.error);
      toast.success(r ? t("card.changed") : t("card.recorded"));
      setSearching(false);
      setQuery("");
      setResults(null);
      router.refresh();
    });
  }

  function remove() {
    if (!r || inFlight.current) return;
    inFlight.current = true;
    setError(null);
    startTransition(async () => {
      const result = await call(() => removeReferralAction({ referralId: r.id, version: r.version }));
      if (!result.ok) return setError(result.error);
      toast.success(t("card.removed"));
      setRemoving(false);
      router.refresh();
    });
  }

  const message = error ? te(error.code as never) : null;
  const canSearch = r ? r.canChangeGuardian : view.canRecord;

  return (
    <div className="flex flex-col gap-3" data-testid="lead-referral">
      {r ? (
        <div className="flex flex-col gap-3 rounded-md border p-3" data-testid="lead-referral-current" data-status={r.status}>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <span className="min-w-0 break-words font-medium" data-testid="lead-referral-referrer">
              {r.referrer.fullName ?? <span className="text-muted-foreground">{t("referrerHidden")}</span>}
            </span>
            <Badge variant={r.status === "rewarded" ? "success" : "secondary"} data-testid="lead-referral-status">
              {t(`status.${r.status}`)}
            </Badge>
          </div>
          {r.status === "rewarded" ? <RewardSummary reward={r.reward} assignee={{ name: r.taskAssigneeName }} /> : <p className="text-sm text-muted-foreground">{t("card.waiting")}</p>}
          {(r.canChangeGuardian || r.canRemove) && (
            <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
              {r.canChangeGuardian && (
                <Button type="button" variant="outline" className="h-touch md:h-10" onClick={() => setSearching((v) => !v)} data-testid="lead-referral-change">
                  {t("card.change")}
                </Button>
              )}
              {r.canRemove && (
                <Button type="button" variant="ghost" className="h-touch md:h-10" onClick={() => { setError(null); setRemoving(true); }} data-testid="lead-referral-remove">
                  {t("card.remove")}
                </Button>
              )}
            </div>
          )}
        </div>
      ) : (
        <>
          <p className="text-sm text-muted-foreground" data-testid="lead-referral-none">
            {view.studentHasPaid ? t("card.paid") : t("card.none")}
          </p>
          {view.canRecord && !searching && (
            <div>
              <Button type="button" className="h-touch md:h-10" onClick={() => setSearching(true)} data-testid="lead-referral-record">
                {t("card.record")}
              </Button>
            </div>
          )}
        </>
      )}

      {canSearch && searching && (
        <form
          className="flex flex-col gap-3 rounded-md border p-3"
          onSubmit={(e) => {
            e.preventDefault();
            search();
          }}
          data-testid="lead-referral-search"
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={queryId}>{t("card.searchLabel")}</Label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input id={queryId} value={query} onChange={(e) => setQuery(e.target.value)} maxLength={100} inputMode="search" autoComplete="off" disabled={pending} className="min-w-0 flex-1" data-testid="lead-referral-query" />
              <Button type="submit" disabled={pending || query.trim().length < 2} className="h-touch md:h-10" data-testid="lead-referral-search-button">
                {pending ? t("card.searching") : t("card.search")}
              </Button>
              <Button type="button" variant="outline" className="h-touch md:h-10" onClick={() => { setSearching(false); setResults(null); setError(null); }}>
                {t("card.close")}
              </Button>
            </div>
            <p className="text-xs text-muted-foreground">{t("card.searchHint")}</p>
          </div>
          {results !== null &&
            (results.length === 0 ? (
              <p className="text-sm text-muted-foreground" data-testid="lead-referral-no-results">
                {t("card.noResults")}
              </p>
            ) : (
              <ul className="flex flex-col gap-2" data-testid="lead-referral-results">
                {results.map((o) => (
                  <li key={o.guardianId} className="flex flex-col gap-2 rounded-md border p-3 sm:flex-row sm:items-center sm:justify-between" data-testid="lead-referral-option">
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="break-words font-medium">{o.fullName}</span>
                      <span className="break-words text-sm text-muted-foreground">
                        {o.children.length === 0 ? t("card.noChildren") : t("card.children", { list: o.children.map((c) => (c.fullName ? `${c.fullName} (${c.studentCode})` : c.studentCode)).join(", ") })}
                      </span>
                    </span>
                    <Button type="button" variant="outline" className="h-touch md:h-10" disabled={pending} onClick={() => choose(o)} data-testid="lead-referral-choose">
                      {t("card.choose")}
                    </Button>
                  </li>
                ))}
              </ul>
            ))}
        </form>
      )}

      {message && !removing && (
        <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" data-testid="lead-referral-error">
          {message}
        </p>
      )}

      <Dialog open={removing} onOpenChange={(open) => !open && !inFlight.current && setRemoving(false)}>
        <DialogContent data-testid="lead-referral-remove-dialog">
          <DialogHeader>
            <DialogTitle>{t("card.removeTitle")}</DialogTitle>
            <DialogDescription>{t("card.removeBody")}</DialogDescription>
          </DialogHeader>
          {message && (
            <p role="alert" className="text-sm text-destructive">
              {message}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" className="h-touch md:h-10" disabled={pending} onClick={() => setRemoving(false)}>
              {t("card.cancel")}
            </Button>
            <Button type="button" className="h-touch md:h-10" disabled={pending} onClick={remove} data-testid="lead-referral-remove-confirm">
              {pending ? t("card.working") : t("card.remove")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
