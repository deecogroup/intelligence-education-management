"use client";

import { PlusIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toaster";
import { parsePeriodDraft, type PeriodDraft } from "@/features/payroll/form";
import type { AppError, ErrorCode } from "@/lib/errors";
import { createPeriodAction } from "./actions";

// "Mở kỳ lương" (issue #142, defaults row 13): the form proposes the next calendar month; the server checks the dates
// and the overlap again.
export function OpenPeriodDialog({ proposed }: { proposed: PeriodDraft }) {
  const t = useTranslations("payroll.create");
  const te = useTranslations("errors");
  const router = useRouter();
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<PeriodDraft>(proposed);
  const [fieldErrors, setFieldErrors] = useState<Record<string, ErrorCode>>({});
  const [error, setError] = useState<AppError | null>(null);
  const [pending, startTransition] = useTransition();

  function onOpenChange(next: boolean) {
    setOpen(next);
    if (next) {
      setDraft(proposed);
      setFieldErrors({});
      setError(null);
    }
  }

  function save(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    const parsed = parsePeriodDraft(draft);
    if (!parsed.ok) {
      setFieldErrors(parsed.errors);
      return;
    }
    setFieldErrors({});
    startTransition(async () => {
      let result;
      try {
        result = await createPeriodAction(parsed.period);
      } catch {
        result = { ok: false as const, error: { code: "internal" as const } };
      }
      if (!result.ok) {
        const fields = result.error.fields as Record<string, ErrorCode> | undefined;
        if (fields && Object.keys(fields).length > 0) setFieldErrors(fields);
        else setError(result.error);
        return;
      }
      toast.success(t("created"));
      setOpen(false);
      router.refresh();
    });
  }

  const field = (key: "startsOn" | "endsOn", label: string) => (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={`${ids}-${key}`}>{label}</Label>
      <Input
        id={`${ids}-${key}`}
        type="date"
        className="max-w-56"
        data-testid={`period-${key}`}
        value={draft[key]}
        onChange={(e) => {
          setDraft((d) => ({ ...d, [key]: e.target.value }));
          setFieldErrors((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => k !== key)));
        }}
        aria-invalid={fieldErrors[key] ? true : undefined}
        aria-describedby={fieldErrors[key] ? `${ids}-${key}-error` : undefined}
      />
      {fieldErrors[key] && (
        <p id={`${ids}-${key}-error`} role="alert" className="text-sm text-destructive" data-testid={`period-${key}-error`}>
          {te(fieldErrors[key] as never)}
        </p>
      )}
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogTrigger asChild>
        <Button type="button" data-testid="period-open">
          <PlusIcon aria-hidden />
          {t("title")}
        </Button>
      </DialogTrigger>
      <DialogContent className="grid-cols-[minmax(0,1fr)]" data-testid="period-dialog">
        <form onSubmit={save} noValidate className="flex flex-col gap-4">
          <DialogHeader>
            <DialogTitle>{t("title")}</DialogTitle>
            <DialogDescription>{t("intro")}</DialogDescription>
          </DialogHeader>
          {field("startsOn", t("startsOn"))}
          {field("endsOn", t("endsOn"))}
          {error && (
            <p role="alert" className="text-sm text-destructive" data-testid="period-error">
              {te(error.code as never)}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" size="lg" className="md:h-10 md:px-4 md:text-sm" onClick={() => setOpen(false)}>
              {t("cancel")}
            </Button>
            <Button type="submit" size="lg" className="md:h-10 md:px-4 md:text-sm" disabled={pending} data-testid="period-save">
              {pending ? t("saving") : t("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
