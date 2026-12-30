import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { withTenant } from "@/db";
import { listMessageTypeSettings } from "@/features/message-templates/service";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess } from "@/lib/permissions";

// Settings → Messages (issue #130 AC1, AC3, AC5): one compact row per message type with its sending mode,
// on/off and whether the text is built-in or edited. Texts, previews, parameters, limits and the mode form
// are on the editor page of the type. The owner only; everyone else: 403 (audited).
export default function MessageSettingsPage() {
  return (
    <Suspense>
      <MessageSettingsPageContent />
    </Suspense>
  );
}

async function MessageSettingsPageContent() {
  const session = await requireStaff();
  const t = await getTranslations("messageSettings");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  if (!(await checkPageAccess(session, "read", "message_templates"))) {
    return (
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const [types, tTypes] = await Promise.all([
    withTenant(session.ctx, (tx) => listMessageTypeSettings(session, { tx })),
    getTranslations("messageTemplates.types"),
  ]);
  const edited = (m: (typeof types)[number]) => m.zalo.source === "override" || m.sms?.source === "override";

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
      {heading}
      <p className="text-sm text-muted-foreground">{t("intro")}</p>
      <p className="text-sm text-muted-foreground">{t("appliesFromNow")}</p>
      <ul className="flex flex-col gap-2" data-testid="message-types">
        {types.map((m) => (
          <li key={m.type} className="flex flex-col gap-2 rounded-lg border p-3 sm:flex-row sm:items-center sm:justify-between" data-testid={`type-${m.type}`}>
            <div className="flex min-w-0 flex-col gap-1.5">
              <h2 className="text-base font-semibold break-words">{tTypes(m.i18nKey as never)}</h2>
              <span className="flex flex-wrap gap-2">
                <Badge variant={m.sendingMode === "staff_approval" ? "warning" : "secondary"} data-testid="type-mode">
                  {t(`setting.${m.sendingMode}`)}
                </Badge>
                <Badge variant={m.enabled ? "success" : "outline"} data-testid="type-enabled">
                  {m.enabled ? t("setting.on") : t("setting.off")}
                </Badge>
                <Badge variant={edited(m) ? "secondary" : "outline"} data-testid="type-source" data-source={edited(m) ? "override" : "builtin"}>
                  {edited(m) ? t("sourceEdited") : t("sourceBuiltin")}
                </Badge>
                {m.sms === null ? (
                  <Badge variant="outline" data-testid="type-zalo-only">
                    {t("zaloOnly")}
                  </Badge>
                ) : null}
              </span>
            </div>
            <Button asChild variant="outline" className="h-touch shrink-0 md:h-10">
              <Link href={`/staff/settings/messages/${m.type}`} data-testid={`edit-${m.type}`} aria-label={t("editLabel", { name: tTypes(m.i18nKey as never) })}>
                {t("edit")}
              </Link>
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
