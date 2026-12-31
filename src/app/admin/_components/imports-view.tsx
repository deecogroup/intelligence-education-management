import { useTranslations } from "next-intl";
import type { SupportImportRow } from "@/features/support-access/types";
import { formatDateTime } from "@/lib/format/date";
import { DataTable } from "./data-table";
import { ADMIN_TIME_ZONE } from "./format";
import { Section } from "./overview-view";

export function ImportsView({ rows }: { rows: SupportImportRow[] }) {
  const t = useTranslations("supportAdmin.imports");
  const kinds = useTranslations("import.upload.kinds");
  const at = (v: Date | null) => (v ? formatDateTime(v, ADMIN_TIME_ZONE) : "—");
  return (
    <>
      <Section title={t("title")}>
        {rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("empty")}</p>
        ) : (
          <DataTable
            caption={t("title")}
            columns={[t("kind"), t("branch"), t("status"), t("started"), t("finished"), t("rows")]}
            rows={rows.map((r) => [
              kinds.has(r.kind as never) ? kinds(r.kind as never) : r.kind,
              r.branch_code,
              t.has(`state.${r.status}` as never) ? t(`state.${r.status}` as never) : r.status,
              at(r.created_at),
              at(r.undone_at ?? r.committed_at),
              r.total_rows,
            ])}
          />
        )}
      </Section>
      <p className="text-sm text-muted-foreground">{t("note")}</p>
    </>
  );
}
