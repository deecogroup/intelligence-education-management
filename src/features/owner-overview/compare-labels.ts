import type { CompareExportLabels } from "./compare-export";

type T = (key: string, values?: Record<string, string | number>) => string;

/** Export labels from the `ownerOverview.compare` i18n namespace (the route passes next-intl's translator). */
export function makeCompareExportLabels(t: T): CompareExportLabels {
  return {
    sheet: (by) => t(`export.sheet.${by}`),
    title: (m, by) => t(`export.title.${by}`, { month: Number(m.slice(5)), year: m.slice(0, 4) }),
    first: (by) => t(`export.first.${by}`),
    noLevel: t("noLevel"),
    best: t("export.best"),
    worst: t("export.worst"),
    figure: (key) => t(`figures.${key}`),
  };
}
