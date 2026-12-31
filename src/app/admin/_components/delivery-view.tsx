import { useTranslations } from "next-intl";
import type { SupportDeliveryRow } from "@/features/support-access/types";
import { DataTable } from "./data-table";
import { Section } from "./overview-view";

export function DeliveryView({ rows, now }: { rows: SupportDeliveryRow[]; now: Date }) {
  const t = useTranslations("supportAdmin.delivery");
  const familyType = useTranslations("messageLog.type");
  const status = useTranslations("messageLog.status");
  // A code without a label yet is shown as it is.
  const typeLabel = (r: SupportDeliveryRow) => {
    if (r.audience === "family") return familyType.has(r.message_type as never) ? familyType(r.message_type as never) : r.message_type;
    const key = `staffType.${r.message_type}` as never;
    return t.has(key) ? t(key) : r.message_type;
  };
  const oldest = Math.min(...rows.flatMap((r) => (r.oldest_waiting_at ? [r.oldest_waiting_at.getTime()] : [])));
  const minutes = Math.max(0, Math.floor((now.getTime() - oldest) / 60_000));
  const columns = [t("type"), t("status"), t("errorCode"), t("count")];
  return (
    <>
      <p className="font-semibold">{t("title")}</p>
      <p className="text-sm">
        {t("oldest")}:{" "}
        <strong data-testid="oldest-waiting">
          {Number.isFinite(oldest) ? t("duration", { hours: Math.floor(minutes / 60), minutes: minutes % 60 }) : t("noneWaiting")}
        </strong>
      </p>
      {(["family", "staff"] as const).map((audience) => {
        const list = rows.filter((r) => r.audience === audience);
        return (
          <Section key={audience} title={t(audience)}>
            {list.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("empty")}</p>
            ) : (
              <DataTable
                caption={t(audience)}
                columns={columns}
                rows={list.map((r) => [
                  typeLabel(r),
                  status.has(r.status as never) ? status(r.status as never) : r.status,
                  r.error_code ?? "—",
                  r.message_count,
                ])}
              />
            )}
          </Section>
        );
      })}
      <p className="text-sm text-muted-foreground">{t("note")}</p>
    </>
  );
}
