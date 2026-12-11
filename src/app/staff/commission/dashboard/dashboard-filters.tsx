import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";

// Month, branch and person picker: a plain GET form, so it works before JavaScript loads. The person
// picker is for managers only (a salesperson never gets one).
const nativeSelect =
  "flex h-touch w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none md:h-10 md:text-sm";

export function DashboardFilters({
  month,
  months,
  branchId,
  branches,
  salesUserId,
  people,
  hide,
}: {
  month: string;
  months: string[];
  branchId: string | null;
  branches: { id: string; name: string }[];
  salesUserId: string | null;
  /** Managers: the people the person picker offers; null hides it. */
  people: { id: string; name: string }[] | null;
  /** Series hidden through the legend; kept when the form is submitted. */
  hide: readonly string[];
}) {
  const t = useTranslations("salesDashboard");
  return (
    <form method="get" action="/staff/commission/dashboard" role="search" aria-label={t("filters.label")} className="grid grid-cols-2 gap-3 lg:grid-cols-5" data-testid="sd-filters">
      {hide.length ? <input type="hidden" name="hide" value={hide.join(",")} /> : null}
      <div className="col-span-2 flex flex-col gap-1.5 lg:col-span-1">
        <Label htmlFor="sd-month">{t("filters.month")}</Label>
        <select id="sd-month" name="month" defaultValue={month} className={nativeSelect}>
          {months.map((m) => (
            <option key={m} value={m}>
              {t("monthOption", { month: m.slice(5), year: m.slice(0, 4) })}
            </option>
          ))}
        </select>
      </div>
      {branches.length > 1 ? (
        <div className="col-span-2 flex flex-col gap-1.5 lg:col-span-1">
          <Label htmlFor="sd-branch">{t("filters.branch")}</Label>
          <select id="sd-branch" name="branch" defaultValue={branchId ?? ""} className={nativeSelect}>
            <option value="">{t("filters.branchAny")}</option>
            {branches.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      {people ? (
        <div className="col-span-2 flex flex-col gap-1.5 lg:col-span-1">
          <Label htmlFor="sd-person">{t("filters.person")}</Label>
          <select id="sd-person" name="salesUserId" defaultValue={salesUserId ?? ""} className={nativeSelect}>
            <option value="">{t("filters.personAny")}</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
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
