import { getTranslations } from "next-intl/server";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatDecimal } from "@/features/assessments/score";
import type { StudentAssessment } from "@/features/assessments/service";
import { formatDate } from "@/lib/format/date";

// Student profile → Bài kiểm tra (issue #173 AC3): the student's placement, mid- and end-of-course
// results, newest first, for the student-records roles of the branch (the profile is refused to HR
// and teachers, and row security returns nothing to anyone else). A table from md up and cards on a
// phone. The score shows "7,5 / 10" with the scale's name under it.
export async function AssessmentsSection({ rows }: { rows: StudentAssessment[] }) {
  const t = await getTranslations("assessments");
  const tk = await getTranslations("assessments.kind");
  if (rows.length === 0) {
    return (
      <p className="text-sm text-muted-foreground" data-testid="profile-assessments-empty">
        {t("profile.empty")}
      </p>
    );
  }
  const score = (r: StudentAssessment) => (r.score === null ? "—" : r.maxScore ? t("profile.scoreValue", { score: formatDecimal(r.score), max: formatDecimal(r.maxScore) }) : formatDecimal(r.score));
  return (
    <div data-testid="profile-assessments">
      <div className="hidden md:block">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("profile.date")}</TableHead>
              <TableHead>{t("profile.kind")}</TableHead>
              <TableHead>{t("profile.class")}</TableHead>
              <TableHead>{t("profile.score")}</TableHead>
              <TableHead>{t("profile.level")}</TableHead>
              <TableHead>{t("profile.comment")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={r.id} data-testid="profile-assessment-row">
                <TableCell className="tabular-nums">{formatDate(r.assessedOn)}</TableCell>
                <TableCell>{tk(r.kind)}</TableCell>
                <TableCell className="tabular-nums">{r.classCode ?? "—"}</TableCell>
                <TableCell className="tabular-nums">
                  {score(r)}
                  {r.scale && <span className="block text-xs text-muted-foreground">{r.scale}</span>}
                </TableCell>
                <TableCell>{r.level ?? "—"}</TableCell>
                <TableCell className="max-w-sm break-words whitespace-normal">{r.comment ?? "—"}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <ul className="flex flex-col gap-3 md:hidden" aria-label={t("profile.label")}>
        {rows.map((r) => (
          <li key={r.id} className="flex flex-col gap-1 rounded-lg border bg-card p-3 text-sm" data-testid="profile-assessment-card">
            <span className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{tk(r.kind)}</span>
              <span className="text-muted-foreground tabular-nums">{formatDate(r.assessedOn)}</span>
              {r.classCode && <Badge variant="outline">{r.classCode}</Badge>}
            </span>
            <span className="tabular-nums">
              {t("profile.score")}: {score(r)}
              {r.scale && <span className="text-xs text-muted-foreground"> · {r.scale}</span>}
            </span>
            {r.level && (
              <span>
                {t("profile.level")}: {r.level}
              </span>
            )}
            {r.comment && <span className="break-words text-muted-foreground">{r.comment}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}
