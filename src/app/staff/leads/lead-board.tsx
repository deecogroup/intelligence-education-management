"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import type { LeadStage } from "@/db/schema";
import { leadListQuery, type LeadListParams } from "@/features/leads/form";
import type { LeadBoardColumn } from "@/features/leads/types";
import { cn } from "@/lib/utils";
import { LeadCard, type LeadViewContext } from "./lead-card";

// The pipeline board (issue #108 AC2): a column per stage on desktop; at phone width a strip of
// stage tabs shows one column at a time.

export function LeadBoardView({ columns, view, params }: { columns: LeadBoardColumn[]; view: LeadViewContext; params: LeadListParams }) {
  const t = useTranslations("leads");
  const ids = useId();
  const [selected, setSelected] = useState<LeadStage>(columns[0]?.stage ?? "enquiry");
  const active = columns.some((c) => c.stage === selected) ? selected : (columns[0]?.stage ?? selected);
  return (
    <div className="flex flex-col gap-3" data-testid="lead-board">
      <div role="tablist" aria-label={t("board.tabs")} className="flex gap-1 overflow-x-auto border-b lg:hidden" data-testid="lead-stage-tabs">
        {columns.map((c) => (
          <button
            key={c.stage}
            type="button"
            role="tab"
            id={`${ids}-tab-${c.stage}`}
            aria-selected={c.stage === active}
            aria-controls={`${ids}-panel-${c.stage}`}
            onClick={() => setSelected(c.stage)}
            data-testid={`lead-tab-${c.stage}`}
            className={cn(
              "inline-flex h-touch shrink-0 items-center gap-2 border-b-2 px-3 text-sm font-medium whitespace-nowrap focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none",
              c.stage === active ? "border-primary text-primary-text" : "border-transparent text-muted-foreground",
            )}
          >
            {t(`stages.${c.stage}`)}
            <span className="rounded-full bg-muted px-2 text-xs tabular-nums">{c.count}</span>
          </button>
        ))}
      </div>
      <div className="grid gap-4 lg:auto-cols-[17rem] lg:grid-flow-col lg:overflow-x-auto lg:pb-2">
        {columns.map((c) => (
          <section
            key={c.stage}
            id={`${ids}-panel-${c.stage}`}
            role="tabpanel"
            aria-labelledby={`${ids}-tab-${c.stage}`}
            className={cn("flex-col gap-3 rounded-lg bg-muted/40 p-3 lg:flex", c.stage === active ? "flex" : "hidden")}
            data-testid={`lead-column-${c.stage}`}
          >
            <h2 className="hidden items-center justify-between gap-2 text-sm font-semibold lg:flex">
              <span>{t(`stages.${c.stage}`)}</span>
              <span className="rounded-full bg-background px-2 py-0.5 text-xs tabular-nums" data-testid={`lead-count-${c.stage}`}>
                {c.count}
              </span>
            </h2>
            {!c.enabled ? <p className="text-xs text-muted-foreground">{t("board.unused")}</p> : null}
            {c.stage === "enrolled" || c.stage === "lost" ? <p className="text-xs text-muted-foreground">{t("board.closedHint")}</p> : null}
            {c.items.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("board.empty")}</p>
            ) : (
              <ul className="flex flex-col gap-3">
                {c.items.map((row) => (
                  <LeadCard key={row.studentId} row={row} view={view} />
                ))}
              </ul>
            )}
            {c.count > c.items.length ? (
              <p className="text-xs text-muted-foreground">
                {t("board.more", { shown: c.items.length, count: c.count })}{" "}
                <Link href={`/staff/leads${leadListQuery({ ...params, view: "list", stage: c.stage, page: 1 })}`} className="text-primary-text underline-offset-4 hover:underline">
                  {t("board.seeList")}
                </Link>
              </p>
            ) : null}
          </section>
        ))}
      </div>
    </div>
  );
}
