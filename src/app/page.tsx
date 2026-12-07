import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { AuthShell } from "@/components/shells/auth-shell";
import { Button } from "@/components/ui/button";
import { getCurrentSite } from "@/lib/tenancy/current";
import { getTenantTheme } from "@/lib/theme/get-tenant-theme";

// `<center>.<domain>/`: the center's branded page with a link to the staff sign-in.
// Root domain `/`: a neutral product page with no center data.
// Both depend on the request's host, so they render inside <Suspense> (cacheComponents).
export default function HomePage() {
  return (
    <Suspense>
      <Home />
    </Suspense>
  );
}

async function Home() {
  const site = await getCurrentSite();
  if (site.kind === "tenant") {
    const [theme, t] = await Promise.all([getTenantTheme(), getTranslations("tenantHome")]);
    return (
      <AuthShell theme={theme}>
        <div className="flex flex-col gap-3">
          <h1 className="text-2xl font-semibold sm:text-3xl">{site.tenant.name}</h1>
          <p className="text-base text-muted-foreground">{t("placeholder")}</p>
          <Button asChild size="lg" className="w-full sm:w-auto">
            <Link href="/login">{t("signIn")}</Link>
          </Button>
        </div>
      </AuthShell>
    );
  }
  // proxy.ts answers unknown and suspended hosts before this page renders.
  if (site.kind !== "apex") notFound();
  const t = await getTranslations("home");
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col justify-center gap-3 p-6">
      <h1 className="text-2xl font-semibold sm:text-3xl">{t("title")}</h1>
      <p className="text-base text-neutral-600">{t("status")}</p>
    </main>
  );
}
