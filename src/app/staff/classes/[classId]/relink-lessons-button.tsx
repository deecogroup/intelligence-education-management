"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useTransition } from "react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toaster";
import { relinkClassLessonsAction } from "./actions";

// Issue #99 AC2: planners link the class's untaught sessions to the syllabus lessons again,
// e.g. for a class generated before its course had a syllabus. Taught sessions never change.
export function RelinkLessonsButton({ classId }: { classId: string }) {
  const t = useTranslations("classes.detail.sessions");
  const te = useTranslations("errors");
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function relink() {
    startTransition(async () => {
      let result;
      try {
        result = await relinkClassLessonsAction({ classId });
      } catch {
        result = { ok: false as const, error: { code: "internal" as const } };
      }
      if (!result.ok) {
        toast.error(te(result.error.code as never));
        return;
      }
      toast.success(result.data.updated === 0 ? t("relinkNone") : t("relinkDone", { count: result.data.updated }));
      router.refresh();
    });
  }

  return (
    <Button type="button" variant="outline" disabled={pending} onClick={relink} data-testid="relink-lessons">
      {pending ? t("relinking") : t("relink")}
    </Button>
  );
}
