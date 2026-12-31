import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { startSetup } from "@/features/support-access/admin/setup";
import { requireAdminHost } from "@/lib/auth/admin/require";
import { AdminShell } from "../../_components/admin-shell";
import { SetupExpired } from "./setup-expired";
import { AdminSetupForm } from "./setup-form";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("supportAdmin.setup");
  return { title: t("title"), referrer: "no-referrer" };
}

export default function AdminSetupPage({ params }: PageProps<"/admin/setup/[token]">) {
  return (
    <Suspense>
      <Setup params={params} />
    </Suspense>
  );
}

// Reading the link changes nothing: it is used up only by the form below, with a correct code.
async function Setup({ params }: Pick<PageProps<"/admin/setup/[token]">, "params">) {
  await requireAdminHost();
  const [{ token }, t] = await Promise.all([params, getTranslations("supportAdmin")]);
  const secret = await startSetup(token, t("title"));
  return (
    <AdminShell>
      {secret ? <AdminSetupForm token={token} initial={secret} /> : <SetupExpired title={t("setup.expiredTitle")} body={t("setup.expiredBody")} />}
    </AdminShell>
  );
}
