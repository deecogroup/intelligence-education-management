import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { z } from "zod";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { withTenant } from "@/db";
import { AUTOMATIC_ONLY_MESSAGE_TYPES, MESSAGE_TYPES, type MessageType } from "@/db/schema";
import { getMessageTypeSettings, listTemplateRevisions } from "@/features/message-templates/service";
import { requireStaff } from "@/lib/auth";
import { formatDateTime } from "@/lib/format/date";
import { isZaloReplyOnly } from "@/lib/messaging/templates/catalog";
import { checkPageAccess } from "@/lib/permissions";
import { TUITION_REMINDER_TYPES } from "@/lib/settings";
import { tenantToday } from "@/lib/tenancy/today";
import { SettingForm } from "../setting-form";
import { TemplateEditor } from "./template-editor";

// Settings → Messages → one type (issue #130 AC1, AC2): the editor of its Zalo and SMS texts (parameters
// to insert, the limit shown live, a preview with fake data, the Zalo template id), its sending mode and
// switch, and the history of the center's own versions. Owner only; everyone else: 403 (audited).
export default function MessageTypeSettingsPage({ params }: PageProps<"/staff/settings/messages/[type]">) {
  return (
    <Suspense>
      <MessageTypeSettingsPageContent params={params} />
    </Suspense>
  );
}

async function MessageTypeSettingsPageContent({ params }: Pick<PageProps<"/staff/settings/messages/[type]">, "params">) {
  const session = await requireStaff();
  const t = await getTranslations("messageSettings");
  if (!(await checkPageAccess(session, "read", "message_templates"))) {
    return (
      <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
        <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>
        <ForbiddenState />
      </div>
    );
  }
  const type = z.enum(MESSAGE_TYPES).safeParse((await params).type);
  if (!type.success) notFound();
  const data = await withTenant(session.ctx, async (tx) => {
    const settings = await getMessageTypeSettings(session, type.data, { tx });
    if (!settings) return null;
    const [history, { timeZone }] = await Promise.all([listTemplateRevisions(session, type.data, { tx }), tenantToday({ tx }, session.ctx.tenantId)]);
    return { settings, history, timeZone };
  });
  if (!data) notFound();
  const { settings: m, history, timeZone } = data;
  const [tTypes, tl] = await Promise.all([getTranslations("messageTemplates.types"), getTranslations("messageSettings.editor")]);

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link href="/staff/settings/messages" className="text-sm text-primary-text underline-offset-4 hover:underline" data-testid="type-back">
          {t("back")}
        </Link>
        <h1 className="text-xl font-semibold lg:text-2xl" data-testid="type-title">
          {tTypes(m.i18nKey as never)}
        </h1>
        {m.type === "zalo_follow_invite" ? (
          <p className="text-sm text-muted-foreground" data-testid="invite-note">
            {t("inviteNote")}
          </p>
        ) : null}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>
            <h2 className="text-base font-semibold">{t("setting.title")}</h2>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <SettingForm key={m.version ?? 0} type={m.type} sendingMode={m.sendingMode} enabled={m.enabled} version={m.version} automaticOnly={(AUTOMATIC_ONLY_MESSAGE_TYPES as readonly MessageType[]).includes(m.type)} />
          {(TUITION_REMINDER_TYPES as readonly string[]).includes(m.type) ? <p className="mt-3 text-sm text-muted-foreground">{t("tuitionNote")}</p> : null}
        </CardContent>
      </Card>

      <div className="grid gap-4 xl:grid-cols-2">
        <TemplateEditor key={`zalo-${m.zalo.overrideRevision ?? 0}`} type={m.type} text={m.zalo} params={m.params} zaloOnly={m.sms === null} replyOnly={isZaloReplyOnly(m.type)} />
        {m.sms ? <TemplateEditor key={`sms-${m.sms.overrideRevision ?? 0}`} type={m.type} text={m.sms} params={m.params} /> : null}
      </div>

      <Card>
        <CardHeader>
          <CardTitle>
            <h2 className="text-base font-semibold">{t("history.title")}</h2>
          </CardTitle>
        </CardHeader>
        <CardContent>
          {history.length === 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="history-empty">
              {t("history.empty")}
            </p>
          ) : (
            <ul className="flex flex-col gap-3" data-testid="history">
              {history.map((h) => (
                <li key={`${h.channel}-${h.revision}`} className="flex flex-col gap-1 rounded-md border p-3 text-sm" data-testid="history-row" data-channel={h.channel} data-revision={h.revision}>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{t("history.version", { channel: tl(`channel.${h.channel}`), revision: h.revision })}</span>
                    {h.active ? <Badge variant="success">{t("history.active")}</Badge> : null}
                    <span className="text-muted-foreground tabular-nums">
                      {formatDateTime(h.createdAt, timeZone)}
                      {h.createdByName ? ` · ${h.createdByName}` : ""}
                    </span>
                  </div>
                  <p className="break-words whitespace-pre-wrap text-muted-foreground">{h.body}</p>
                  {h.channel === "zalo" && !isZaloReplyOnly(m.type) ? <p className="text-xs text-muted-foreground">{h.zaloTemplateId ? tl("zaloIdShown", { id: h.zaloTemplateId }) : tl("zaloIdNone")}</p> : null}
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
