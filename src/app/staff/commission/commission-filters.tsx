import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";

// Month (and branch) picker: a plain GET form, so it works before JavaScript loads. `hidden` carries
// the other state (a drilled-down salesperson) through the form.
const nativeSelect =
  "flex h-touch w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none md:h-10 md:text-sm";

export function CommissionFilters({
  action,
  month,
  months,
  branchId,
  branches,
  hidden = {},
}: {
  action: string;
  month: string;
  months: string[];
  branchId: string | null;
  branches: { id: string; name: string }[];
  hidden?: Record<string, string>;
}) {
  const t = useTranslations("commission");
  const label = (m: string) => t("monthOption", { month: m.slice(5), year: m.slice(0, 4) });
  return (
    <form method="get" action={action} role="search" aria-label={t("filters.label")} className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="commission-filters">
      {Object.entries(hidden).map(([k, v]) => (
        <input key={k} type="hidden" name={k} value={v} />
      ))}
      <div className="col-span-2 flex flex-col gap-1.5 lg:col-span-1">
        <Label htmlFor="commission-month">{t("filters.month")}</Label>
        <select id="commission-month" name="month" defaultValue={month} className={nativeSelect}>
          {months.map((m) => (
            <option key={m} value={m}>
              {label(m)}
            </option>
          ))}
        </select>
      </div>
      {branches.length > 1 ? (
        <div className="col-span-2 flex flex-col gap-1.5 lg:col-span-1">
          <Label htmlFor="commission-branch">{t("filters.branch")}</Label>
          <select id="commission-branch" name="branch" defaultValue={branchId ?? ""} className={nativeSelect}>
            <option value="">{t("filters.branchAny")}</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      <div className="col-span-2 flex items-end lg:col-span-1">
        <Button type="submit">{t("filters.apply")}</Button>
      </div>
    </form>
  );
}
