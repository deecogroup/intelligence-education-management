import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";

// Month and branch picker: a plain GET form, so it works before JavaScript loads.
const nativeSelect =
  "flex h-touch w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none md:h-10 md:text-sm";

export function StatementFilters({ month, months, branchId, branches }: { month: string; months: string[]; branchId: string | null; branches: { id: string; name: string }[] }) {
  const t = useTranslations("commissionStatements");
  return (
    <form method="get" action="/staff/commission/statements" role="search" aria-label={t("list.filtersLabel")} className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="statement-filters">
      <div className="col-span-2 flex flex-col gap-1.5 lg:col-span-1">
        <Label htmlFor="statement-month">{t("list.month")}</Label>
        <select id="statement-month" name="month" defaultValue={month} className={nativeSelect}>
          {months.map((m) => (
            <option key={m} value={m}>
              {t("monthOption", { month: m.slice(5), year: m.slice(0, 4) })}
            </option>
          ))}
        </select>
      </div>
      {branches.length > 1 ? (
        <div className="col-span-2 flex flex-col gap-1.5 lg:col-span-1">
          <Label htmlFor="statement-branch">{t("list.branch")}</Label>
          <select id="statement-branch" name="branch" defaultValue={branchId ?? ""} className={nativeSelect}>
            <option value="">{t("list.branchAny")}</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      <div className="col-span-2 flex items-end lg:col-span-1">
        <Button type="submit">{t("list.apply")}</Button>
      </div>
    </form>
  );
}
