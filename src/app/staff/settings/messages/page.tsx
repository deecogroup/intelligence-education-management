import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { withTenant } from "@/db";
import { listMessageTypeSettings } from "@/features/message-templates/service";
import type { ChannelText } from "@/features/message-templates/types";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess } from "@/lib/permissions";
import { TUITION_REMINDER_TYPES } from "@/lib/settings";
import { SettingForm } from "./setting-form";

// Settings → Messages (issue #130 AC1, AC3, AC5): every message type with its sending mode and switch,
// the text in use for Zalo and SMS (built-in or edited), the parameters it may use, a preview with fake
// data and the length against the channel's limit. The owner only; everyone else: 403 (audited).
// Desktop-first, one column of cards at 375 px.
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
  const tl = await getTranslations("messageSettings.editor");

  const text = (c: ChannelText) => (
    <section className="flex flex-col gap-2 rounded-md border p-3" data-testid={`text-${c.channel}`}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{tl(`channel.${c.channel}`)}</h3>
        <Badge variant={c.source === "override" ? "secondary" : "outline"} data-testid="text-source" data-source={c.source}>
          {c.source === "override" ? tl("sourceOverrideShort", { revision: c.revision }) : tl("sourceBuiltin")}
        </Badge>
      </header>
      <p className="text-sm break-words whitespace-pre-wrap" data-testid="text-body">
        {c.body}
      </p>
      <div className="flex flex-col gap-1">
        <span className="text-xs font-medium text-muted-foreground">{tl("preview")}</span>
        <p className="rounded-md bg-muted p-2 text-sm break-words whitespace-pre-wrap" data-testid="text-preview">
          {c.preview ?? tl("previewNone")}
        </p>
      </div>
      <p className={`text-xs tabular-nums ${c.length.over ? "font-medium text-destructive" : "text-muted-foreground"}`} data-testid="text-length">
        {tl(c.channel === "zalo" ? "limitZalo" : "limitSms", { used: c.length.used, limit: c.length.limit })}
      </p>
      {c.channel === "zalo" ? (
        <p className="text-xs text-muted-foreground" data-testid="text-zalo-id">
          {c.zaloTemplateId ? tl("zaloIdShown", { id: c.zaloTemplateId }) : tl("zaloIdNone")}
        </p>
      ) : null}
    </section>
  );

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
      {heading}
      <p className="text-sm text-muted-foreground">{t("intro")}</p>
      <p className="text-sm text-muted-foreground">{t("appliesFromNow")}</p>
      <ul className="flex flex-col gap-4" data-testid="message-types">
        {types.map((m) => (
          <li key={m.type}>
            <Card data-testid={`type-${m.type}`}>
              <CardHeader>
                <CardTitle className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-base font-semibold">{tTypes(m.i18nKey as never)}</h2>
                  <span className="flex flex-wrap gap-2">
                    <Badge variant={m.sendingMode === "staff_approval" ? "warning" : "secondary"} data-testid="type-mode">
                      {t(`setting.${m.sendingMode}`)}
                    </Badge>
                    <Badge variant={m.enabled ? "success" : "outline"} data-testid="type-enabled">
                      {m.enabled ? t("setting.on") : t("setting.off")}
                    </Badge>
                  </span>
                </CardTitle>
              </CardHeader>
              <CardContent className="flex flex-col gap-4">
                <SettingForm type={m.type} sendingMode={m.sendingMode} enabled={m.enabled} version={m.version} />
                {(TUITION_REMINDER_TYPES as readonly string[]).includes(m.type) ? (
                  <p className="text-sm text-muted-foreground">{t("tuitionNote")}</p>
                ) : null}
                <div className="grid gap-3 lg:grid-cols-2">
                  {text(m.zalo)}
                  {text(m.sms)}
                </div>
                <p className="text-xs text-muted-foreground" data-testid="type-params">
                  {t("paramsLine", { params: m.params.map((p) => `{${p}}`).join(" ") })}
                </p>
                <div>
                  <Button asChild variant="outline" className="h-touch md:h-10">
                    <Link href={`/staff/settings/messages/${m.type}`} data-testid={`edit-${m.type}`}>
                      {t("edit")}
                    </Link>
                  </Button>
                </div>
              </CardContent>
            </Card>
          </li>
        ))}
      </ul>
    </div>
  );
}
