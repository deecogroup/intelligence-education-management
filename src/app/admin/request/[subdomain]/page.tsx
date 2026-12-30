import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { SUPPORT_REASON_CODES, SUPPORT_VISIT_MINUTES } from "@/db/schema";
import { findCenter } from "@/features/support-access/admin/visits";
import { requireAdmin } from "@/lib/auth/admin/require";
import { ADMIN_PATH } from "@/lib/tenancy/routes";
import { adminSignOut } from "../../actions";
import { AdminShell } from "../../_components/admin-shell";
import { RequestForm } from "../../_components/request-form";

export default function RequestPage({ params }: PageProps<"/admin/request/[subdomain]">) {
  return (
    <Suspense>
      <Form params={params} />
    </Suspense>
  );
}

async function Form({ params }: { params: Promise<{ subdomain: string }> }) {
  const session = await requireAdmin();
  const { subdomain } = await params;
  const center = await findCenter(session, subdomain);
  const t = await getTranslations("supportAdmin");
  const access = await getTranslations("supportAccess");
  return (
    <AdminShell account={{ supportCode: session.supportCode, signOut: adminSignOut }}>
      <a href={ADMIN_PATH} className="text-sm underline underline-offset-4">
        {t("closed.back")}
      </a>
      <h1 className="text-2xl font-semibold">{t("form.title")}</h1>
      {center?.status === "active" ? (
        <>
          <p>
            <strong>{center.name}</strong> <span className="text-sm text-muted-foreground">{center.subdomain}</span>
          </p>
          <RequestForm
            tenantId={center.tenant_id}
            reasons={SUPPORT_REASON_CODES.map((value) => ({ value, label: access(`reason.${value}`) }))}
            lengths={SUPPORT_VISIT_MINUTES.map((value) => ({ value: String(value), label: access("minutes", { n: value }) }))}
          />
        </>
      ) : (
        <p role="status">{t("home.notFound")}</p>
      )}
    </AdminShell>
  );
}
