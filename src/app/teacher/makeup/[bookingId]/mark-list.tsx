"use client";

import { CheckIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { AppError, Result } from "@/lib/errors";
import { markMakeupBookingAction } from "../actions";

type Student = { creditId: string; studentId: string; name: string; status: "scheduled" | "used" };

// "Điểm danh học bù" (issue #126 AC4), phone-first: one card per booked student with two big
// buttons. Present marks the credit used; absent gives it back (the student leaves this list).
export function MakeupMarkList({ roomBookingId, students, canMark }: { roomBookingId: string; students: Student[]; canMark: boolean }) {
  const t = useTranslations("makeupScheduling.teacher");
  const te = useTranslations("errors");
  const [status, setStatus] = useState<Record<string, "scheduled" | "used" | "gone">>({});
  const [error, setError] = useState<AppError | null>(null);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [, startTransition] = useTransition();
  const inFlight = useRef(false);

  function mark(creditId: string, attended: boolean) {
    if (inFlight.current) return;
    inFlight.current = true;
    setError(null);
    setPendingId(creditId);
    startTransition(async () => {
      let result: Result<{ outcome: "used" | "unchanged" | "released" }>;
      try {
        result = await markMakeupBookingAction({ roomBookingId, creditId, attended });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      } finally {
        inFlight.current = false;
        setPendingId(null);
      }
      if (result.ok) {
        setStatus((s) => ({ ...s, [creditId]: attended ? "used" : "gone" }));
        toast.success(attended ? t("savedPresent") : t("savedAbsent"));
        return;
      }
      setError(result.error);
    });
  }

  const visible = students.filter((s) => status[s.creditId] !== "gone");
  if (visible.length === 0) {
    return (
      <p className="text-sm text-muted-foreground" data-testid="makeup-mark-empty">
        {t("empty")}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col gap-3" aria-label={t("listLabel")} data-testid="makeup-mark-list">
        {visible.map((s) => {
          const current = status[s.creditId] ?? s.status;
          return (
            <li key={s.creditId} className="flex flex-col gap-3 rounded-md border p-3" data-testid="makeup-mark-row" data-status={current}>
              <span className="flex flex-wrap items-center gap-2">
                <span className="font-medium break-words">{s.name}</span>
                {current === "used" && (
                  <Badge variant="success" data-testid="makeup-mark-present">
                    <CheckIcon aria-hidden className="size-3" />
                    {t("present")}
                  </Badge>
                )}
              </span>
              {canMark && (
                <span className="grid grid-cols-2 gap-2">
                  <Button
                    type="button"
                    variant={current === "used" ? "default" : "outline"}
                    className="h-touch"
                    disabled={pendingId !== null}
                    aria-pressed={current === "used"}
                    onClick={() => mark(s.creditId, true)}
                    data-testid="makeup-mark-yes"
                  >
                    {t("present")}
                  </Button>
                  <Button type="button" variant="outline" className="h-touch" disabled={pendingId !== null} onClick={() => mark(s.creditId, false)} data-testid="makeup-mark-no">
                    {t("absent")}
                  </Button>
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {error && (
        <p className="text-sm text-destructive" role="alert" data-testid="makeup-mark-error">
          {te(error.code as never)}
        </p>
      )}
    </div>
  );
}
