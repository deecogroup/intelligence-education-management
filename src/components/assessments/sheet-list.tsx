"use client";

import { ChevronRightIcon, PlusIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { formatDecimal } from "@/features/assessments/score";
import type { SheetItem } from "@/features/assessments/service";
import { formatDate } from "@/lib/format/date";
import { SheetFormDialog } from "./sheet-form-dialog";

// A class's test sheets, newest first (issue #173 AC1): one card per test with its kind, day, scale
// and how many students have a score, linking to the score entry. Cards are one column on a phone
// and a table-like row on desktop. "Thêm bài kiểm tra" opens the add dialog and, once saved, the
// score entry of the new sheet (phone-first: add the test, then type the scores). `entryBase` is the
// route prefix of the entry screens (the staff class page or the teacher shell).
export function SheetList({
  classId,
  sheets,
  canAdd,
  today,
  entryBase,
}: {
  classId: string;
  sheets: SheetItem[];
  canAdd: boolean;
  today: string;
  entryBase: string;
}) {
  const t = useTranslations("assessments");
  const tk = useTranslations("assessments.kind");
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  return (
    <div className="flex flex-col gap-4" data-testid="assessment-list">
      {canAdd && (
        <div className="flex">
          <Button type="button" className="h-touch w-full md:h-10 md:w-auto" onClick={() => setAdding(true)} data-testid="assessment-add">
            <PlusIcon aria-hidden />
            {t("list.add")}
          </Button>
        </div>
      )}
      {sheets.length === 0 ? (
        <EmptyState title={t("list.empty")} description={canAdd ? t("list.emptyBody") : t("list.emptyReadOnly")} />
      ) : (
        <ul className="flex flex-col gap-3" aria-label={t("list.label")}>
          {sheets.map((s) => (
            <li key={s.id}>
              <Link
                href={`${entryBase}/${s.id}`}
                className="flex min-h-touch items-center gap-3 rounded-lg border bg-card p-3 transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none md:px-4"
                data-testid="assessment-card"
                data-assessment-id={s.id}
              >
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{tk(s.kind)}</span>
                    <span className="text-sm text-muted-foreground tabular-nums">{t("list.date", { date: formatDate(s.assessedOn) })}</span>
                  </span>
                  <span className="text-sm break-words text-muted-foreground">{t("list.scale", { scale: s.scale, max: formatDecimal(s.maxScore) })}</span>
                </span>
                <Badge variant={s.resultCount > 0 ? "success" : "outline"} className="shrink-0">
                  {s.resultCount > 0 ? t("list.results", { count: s.resultCount }) : t("list.noResults")}
                </Badge>
                <span className="hidden shrink-0 text-sm text-primary-text md:inline">{canAdd ? t("list.enter") : t("list.view")}</span>
                <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              </Link>
            </li>
          ))}
        </ul>
      )}
      {adding && (
        <SheetFormDialog
          classId={classId}
          open
          onOpenChange={(o) => !o && setAdding(false)}
          sheet={null}
          today={today}
          onSaved={(id) => router.push(`${entryBase}/${id}`)}
        />
      )}
    </div>
  );
}
