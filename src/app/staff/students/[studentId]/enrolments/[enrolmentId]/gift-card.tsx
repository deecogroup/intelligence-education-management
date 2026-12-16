"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toaster";
import type { GiftItem } from "@/features/vouchers/gifts";
import type { AppError, Result } from "@/lib/errors";
import { formatDate } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { markGiftGivenAction, recordGiftAction, removeGiftAction } from "../../../gift-actions";

// Gifts of an enrolment (issue #148 AC3): free text ("Sách giáo trình"), recorded with the enrolment, marked
// given once handed over, removed while not given (owner and branch manager). No stock tracking. Rendered only
// for users who read tuition and only while FEATURE_VOUCHERS is on (the page checks both).
export function GiftCard({ enrolmentId, gifts, canRecord }: { enrolmentId: string; gifts: GiftItem[]; canRecord: boolean }) {
  const t = useTranslations("students.gifts");
  const te = useTranslations("errors");
  const router = useRouter();
  const ids = useId();
  const [pending, startTransition] = useTransition();
  const [description, setDescription] = useState("");
  const [value, setValue] = useState("");
  const [error, setError] = useState<AppError | null>(null);
  const fieldError = (key: string) => error?.fields?.[key];

  function run(call: () => Promise<Result<unknown>>, done: string, after?: () => void) {
    setError(null);
    startTransition(async () => {
      let result: Result<unknown>;
      try {
        result = await call();
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) {
        setError(result.error);
        router.refresh();
        return;
      }
      toast.success(t(done as never));
      after?.();
      router.refresh();
    });
  }

  return (
    <Card data-testid="enrolment-gifts">
      <CardHeader>
        <CardTitle>
          <h2 className="text-base font-semibold">{t("title")}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">{t("intro")}</p>
        {gifts.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="gift-empty">
            {t("empty")}
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {gifts.map((g) => (
              <li key={g.id} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border p-3" data-testid="gift-item" data-given={g.givenAt ? "true" : "false"}>
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="break-words font-medium" data-testid="gift-description">
                    {g.description}
                  </span>
                  {g.valueVnd !== null && <span className="text-xs text-muted-foreground tabular-nums">{t("valueLine", { amount: formatVnd(g.valueVnd) })}</span>}
                  {g.givenAt && <span className="text-xs text-muted-foreground tabular-nums">{t("givenOn", { date: formatDate(g.givenAt.slice(0, 10)) })}</span>}
                </div>
                <Badge variant={g.givenAt ? "success" : "outline"} data-testid="gift-status">
                  {g.givenAt ? t("given") : t("notGiven")}
                </Badge>
                {g.canMarkGiven && (
                  <Button type="button" size="sm" variant="outline" className="min-h-touch md:min-h-0" disabled={pending} data-testid="gift-mark-given" onClick={() => run(() => markGiftGivenAction({ giftId: g.id, version: g.version }), "markedGiven")}>
                    {t("markGiven")}
                  </Button>
                )}
                {g.canRemove && (
                  <Button type="button" size="sm" variant="ghost" className="min-h-touch md:min-h-0" disabled={pending} data-testid="gift-remove" onClick={() => run(() => removeGiftAction({ giftId: g.id, version: g.version }), "removed")}>
                    {t("remove")}
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        {canRecord && (
          <form
            noValidate
            className="grid gap-3 sm:grid-cols-[1fr_12rem_auto] sm:items-end"
            onSubmit={(e) => {
              e.preventDefault();
              run(
                () => recordGiftAction({ enrolmentId, description, ...(value.trim() !== "" ? { valueVnd: value } : {}) }),
                "recorded",
                () => {
                  setDescription("");
                  setValue("");
                },
              );
            }}
          >
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-gift`}>{t("description")}</Label>
              <Input id={`${ids}-gift`} data-testid="gift-input" autoComplete="off" maxLength={250} value={description} onChange={(e) => setDescription(e.target.value)} aria-invalid={fieldError("description") ? true : undefined} />
              {fieldError("description") ? <p className="text-xs text-destructive">{te(fieldError("description") as never)}</p> : <p className="text-xs text-muted-foreground">{t("descriptionHint")}</p>}
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-value`}>{t("value")}</Label>
              <Input id={`${ids}-value`} data-testid="gift-value" inputMode="numeric" autoComplete="off" value={value} onChange={(e) => setValue(e.target.value)} aria-invalid={fieldError("valueVnd") ? true : undefined} />
              {fieldError("valueVnd") && <p className="text-xs text-destructive">{te(fieldError("valueVnd") as never)}</p>}
            </div>
            <Button type="submit" className="min-h-touch md:min-h-10" disabled={pending || description.trim() === ""} data-testid="gift-add">
              {t("add")}
            </Button>
          </form>
        )}
        {error && !error.fields && (
          <p role="alert" className="text-sm text-destructive" data-testid="gift-error">
            {te(error.code as never)}
          </p>
        )}
      </CardContent>
    </Card>
  );
}
