import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { TenantBrand } from "@/components/tenant-brand";
import { getCurrentSite } from "@/lib/tenancy/current";

// `<center>.<domain>/`: the center's name (staff login follows in #5).
// Root domain `/`: a neutral product page with no center data.
export default function HomePage() {
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center gap-3 p-6">
      <Suspense>
        <Home />
      </Suspense>
    </main>
  );
}

async function Home() {
  const site = await getCurrentSite();
  if (site.kind === "tenant") {
    const t = await getTranslations("tenantHome");
    return (
      <>
        <TenantBrand tenant={site.tenant} />
        <p className="text-base text-neutral-600">{t("placeholder")}</p>
      </>
    );
  }
  // proxy.ts answers unknown and suspended hosts before this page renders.
  if (site.kind !== "apex") notFound();
  const t = await getTranslations("home");
  return (
    <>
      <h1 className="text-2xl font-semibold sm:text-3xl">{t("title")}</h1>
      <p className="text-base text-neutral-600">{t("status")}</p>
    </>
  );
}
