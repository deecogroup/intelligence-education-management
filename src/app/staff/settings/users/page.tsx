import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { withTenant } from "@/db";
import { listUsers } from "@/features/users/service";
import { requireStaff } from "@/lib/auth";
import { staffInvitationValidity } from "@/lib/messaging/email/template";
import { checkPageAccess } from "@/lib/permissions";
import { tenantToday } from "@/lib/tenancy/today";
import { UsersView } from "./users-view";

// Settings → Users (issue #77, ADR 0004 §10). Owner only: every other role gets the refusal (403,
// audited) before anything is read. Desktop-first (a table), cards at phone width.
export default function UsersPage() {
  return (
    <Suspense>
      <UsersPageContent />
    </Suspense>
  );
}

async function UsersPageContent() {
  const session = await requireStaff();
  const t = await getTranslations("users");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  const refused = (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
      {heading}
      <ForbiddenState />
    </div>
  );
  if (!(await checkPageAccess(session, "read", "users"))) return refused;
  const data = await withTenant(session.ctx, async (tx) => {
    const { timeZone } = await tenantToday({ tx }, session.ctx.tenantId);
    return { timeZone, result: await listUsers({ tx }, session) };
  });
  if (!data.result.ok) return refused;
  return (
    <div className="mx-auto flex w-full max-w-7xl flex-col gap-6">
      {heading}
      <p className="text-sm text-muted-foreground">{t("intro", { validity: staffInvitationValidity() })}</p>
      <UsersView screen={data.result.data} timeZone={data.timeZone} validity={staffInvitationValidity()} />
    </div>
  );
}
