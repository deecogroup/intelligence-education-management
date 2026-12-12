import { ClipboardCheckIcon, UserRoundXIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { ChildSwitcher } from "@/components/shells/child-switcher";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import type { PortalResult, PortalResults } from "@/features/portal-results/service";
import { formatDate } from "@/lib/format/date";
import { Tabs } from "./portal-lessons";

// Portal "Kết quả học tập" (issue #174), phone-first, one column, read-only: one card per saved
// class test, newest first, with the date, kind, class, score out of the maximum with the sheet's
// scale label, level and the teacher's comment. A parent with several children picks one with the
// switcher; a student sees only themself. Scores arrive already formatted (decimal comma).

type Ready = Extract<PortalResults, { status: "ok" }>;

export function PortalResultsView({ data }: { data: Ready }) {
  const t = useTranslations("portalResults");
  const name = data.child?.fullName ?? "";
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3">
        <h1 className="text-xl font-semibold break-words" data-testid="portal-results-title">
          {data.kind === "student" ? t("titleSelf") : data.showSwitcher ? t("titleMany") : t("titleChild", { name })}
        </h1>
        {data.showSwitcher && data.child && (
          <ChildSwitcher
            items={data.children.map((c) => ({ id: c.studentId, name: c.fullName }))}
            value={data.child.studentId}
            label={t("switcherLabel")}
          />
        )}
      </div>
      <Tabs active="results" h={data} />
      {!data.child ? (
        <NoChildren />
      ) : data.items.length === 0 ? (
        <EmptyState
          icon={<ClipboardCheckIcon aria-hidden />}
          title={t("empty.title")}
          description={data.kind === "student" ? t("empty.self") : t("empty.child")}
        />
      ) : (
        <ol className="flex flex-col gap-2">
          {data.items.map((item) => (
            <ResultCard key={item.id} item={item} />
          ))}
        </ol>
      )}
    </div>
  );
}

function NoChildren() {
  const t = useTranslations("portalHome.noChildren");
  return <EmptyState icon={<UserRoundXIcon aria-hidden />} title={t("title")} description={t("body")} />;
}

function ResultCard({ item }: { item: PortalResult }) {
  const t = useTranslations("portalResults");
  const tk = useTranslations("assessments.kind");
  return (
    <li className="flex flex-col gap-1.5 rounded-lg border bg-card p-3 text-card-foreground" data-testid="portal-result">
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <span className="font-semibold tabular-nums" data-testid="portal-result-date">
          {formatDate(item.date)}
        </span>
        <Badge variant="secondary">{item.kind ? tk(item.kind) : t("genericKind")}</Badge>
      </span>
      {item.className !== null && <span className="font-medium break-words">{item.className}</span>}
      {item.score !== null && (
        <span className="flex flex-wrap items-baseline gap-x-2 text-sm" data-testid="portal-result-score">
          <span className="text-muted-foreground">{t("score")}:</span>
          <span className="text-lg font-semibold tabular-nums">
            {item.maxScore !== null ? t("scoreOf", { score: item.score, max: item.maxScore }) : item.score}
          </span>
          {item.scale && <span className="break-words text-muted-foreground">({item.scale})</span>}
        </span>
      )}
      {item.level && (
        <span className="text-sm break-words" data-testid="portal-result-level">
          <span className="text-muted-foreground">{t("level")}: </span>
          <span className="font-medium">{item.level}</span>
        </span>
      )}
      {item.comment && (
        <p className="text-sm break-words whitespace-pre-line" data-testid="portal-result-comment">
          <span className="font-medium">{t("comment")}: </span>
          {item.comment}
        </p>
      )}
    </li>
  );
}
