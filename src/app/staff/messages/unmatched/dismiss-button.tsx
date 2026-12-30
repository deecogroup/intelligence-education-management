"use client";

import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toaster";
import { dismissUnmatchedMessageAction } from "./actions";

/** Marks one unmatched message handled. The action refreshes the list in the same round trip. */
export function DismissButton({ id, label }: { id: string; label: string }) {
  const t = useTranslations("unmatchedMessages");
  const [pending, start] = useTransition();
  const [problem, setProblem] = useState(false);
  return (
    <div className="flex flex-col gap-1">
      <Button
        type="button"
        variant="outline"
        className="h-touch self-start md:h-10"
        disabled={pending}
        aria-label={label}
        data-testid="unmatched-dismiss"
        onClick={() =>
          start(async () => {
            setProblem(false);
            const result = await dismissUnmatchedMessageAction({ id });
            if (!result.ok) return setProblem(true);
            if (result.data.done) toast.success(t("done"));
          })
        }
      >
        {pending ? t("working") : t("dismiss")}
      </Button>
      {problem ? (
        <p role="alert" className="text-sm text-destructive">
          {t("error")}
        </p>
      ) : null}
    </div>
  );
}
