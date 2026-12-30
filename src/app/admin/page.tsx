import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { requireAdmin } from "@/lib/auth/admin/require";
import { adminSignOut } from "./actions";
import { AdminShell } from "./_components/admin-shell";

// The support home. Finding a center and the list of requests come with ADR 0027 §13, PR 8.
export default function AdminHomePage() {
  return (
    <Suspense>
      <Home />
    </Suspense>
  );
}

async function Home() {
  const session = await requireAdmin();
  const t = await getTranslations("supportAdmin.home");
  return (
    <AdminShell account={{ supportCode: session.supportCode, signOut: adminSignOut }}>
      <h1 className="text-2xl font-semibold">{t("title")}</h1>
      <p className="text-sm text-muted-foreground">{t("approvalRule")}</p>
    </AdminShell>
  );
}
