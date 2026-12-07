import { getTranslations } from "next-intl/server";
import type { ResolvedTenant } from "@/db";
import { safeBrandColor, safeLogoUrl } from "@/lib/tenancy/brand";

/** Center logo (if any) and name, as on its public pages. Server component. */
export async function TenantBrand({ tenant }: { tenant: ResolvedTenant }) {
  const t = await getTranslations("tenant");
  const logoUrl = safeLogoUrl(tenant.logoUrl);
  return (
    <div className="flex items-center gap-3">
      {logoUrl ? (
        // Logos are tenant-supplied http(s) URLs on arbitrary hosts, so next/image is not used.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={logoUrl}
          alt={t("logoAlt", { name: tenant.name })}
          className="h-12 w-12 shrink-0 rounded object-contain"
        />
      ) : null}
      <h1 className="text-2xl font-semibold sm:text-3xl" style={{ color: safeBrandColor(tenant.primaryColor) }}>
        {tenant.name}
      </h1>
    </div>
  );
}
