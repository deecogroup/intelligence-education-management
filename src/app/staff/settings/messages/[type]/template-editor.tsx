"use client";

import { useTranslations } from "next-intl";
import { useId, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import type { MessageTemplateChannel, MessageType } from "@/db/schema";
import type { ChannelText } from "@/features/message-templates/types";
import { checkTemplateBody, measureTemplate, normalizeTemplateBody, previewTemplate, ZALO_TEMPLATE_ID_PATTERN } from "@/features/message-templates/validate";
import type { AppError } from "@/lib/errors";
import type { TemplateParamName } from "@/lib/messaging/templates/params";
import { resetMessageTemplateAction, saveMessageTemplateAction } from "../actions";

/**
 * The editor of one channel's text (issue #130 AC1, AC2): the text, the parameters to insert, the
 * limit shown live at maximum parameter length, a preview with fake data, the Zalo template id for
 * Zalo, "Lưu" (a new version) and "Dùng mẫu có sẵn". The server checks the text again; its refusal is
 * shown under the field. Remount it (key) after a save so it starts from the new version.
 */
export function TemplateEditor({
  type,
  text,
  params,
  zaloOnly = false,
  replyOnly = false,
}: {
  type: MessageType;
  text: ChannelText;
  params: readonly TemplateParamName[];
  /** The type has no SMS text: without a Zalo template id nothing is sent. */
  zaloOnly?: boolean;
  /** A direct answer to a parent's Zalo message: no Zalo template id to enter. */
  replyOnly?: boolean;
}) {
  const channel: MessageTemplateChannel = text.channel;
  const t = useTranslations("messageSettings.editor");
  const tp = useTranslations("messageSettings.params");
  const te = useTranslations("errors");
  const [body, setBody] = useState(text.body);
  const [zaloId, setZaloId] = useState(text.zaloTemplateId ?? "");
  const [error, setError] = useState<AppError | null>(null);
  const [pending, start] = useTransition();
  const [confirmReset, setConfirmReset] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const bodyId = useId();
  const zaloIdId = useId();

  const normalized = normalizeTemplateBody(body);
  const problem = checkTemplateBody(type, channel, normalized);
  const length = measureTemplate(channel, normalized);
  const preview = previewTemplate(normalized);
  const wordingChanged = normalized !== text.body;
  const idTrimmed = zaloId.trim();
  const idInvalid = channel === "zalo" && idTrimmed !== "" && !ZALO_TEMPLATE_ID_PATTERN.test(idTrimmed);
  const idChanged = channel === "zalo" && idTrimmed !== (text.zaloTemplateId ?? "");
  // The server clears the old id when the text changes and the same id comes back (defaults row 352).
  const idWillClear = channel === "zalo" && wordingChanged && text.zaloTemplateId !== null && idTrimmed === text.zaloTemplateId;
  const dirty = wordingChanged || idChanged;
  const serverProblem = error && error.code !== "conflict.stale" && error.code !== "internal" ? error : null;
  const shown: { code: string; meta?: Record<string, string | number> } | null = problem ?? (serverProblem ? { code: serverProblem.code, meta: serverProblem.meta } : null);
  const channelLimitKey = channel === "zalo" ? "limitZalo" : "limitSms";

  const insert = (name: string) => {
    const el = area.current;
    const token = `{${name}}`;
    if (!el) return setBody((b) => b + token);
    const from = el.selectionStart ?? body.length;
    const to = el.selectionEnd ?? body.length;
    const next = body.slice(0, from) + token + body.slice(to);
    setBody(next);
    setError(null);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(from + token.length, from + token.length);
    });
  };

  const save = () =>
    start(async () => {
      setError(null);
      let result;
      try {
        result = await saveMessageTemplateAction({
          type,
          channel,
          body,
          ...(channel === "zalo" ? { zaloTemplateId: idTrimmed === "" ? null : idTrimmed } : {}),
          expectedRevision: text.overrideRevision,
        });
      } catch {
        result = { ok: false as const, error: { code: "internal" as const } };
      }
      if (!result.ok) return setError(result.error);
      toast.success(result.data.changed ? t("saved", { revision: result.data.revision ?? 0 }) : t("unchanged"));
    });

  const reset = () =>
    start(async () => {
      setError(null);
      if (text.overrideRevision === null) return;
      let result;
      try {
        result = await resetMessageTemplateAction({ type, channel, expectedRevision: text.overrideRevision });
      } catch {
        result = { ok: false as const, error: { code: "internal" as const } };
      }
      setConfirmReset(false);
      if (!result.ok) return setError(result.error);
      toast.success(t("resetDone"));
    });

  return (
    <section className="flex flex-col gap-4 rounded-lg border p-4" data-testid={`editor-${channel}`} aria-labelledby={`${bodyId}-h`}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h2 id={`${bodyId}-h`} className="text-lg font-semibold">
          {t(`channel.${channel}`)}
        </h2>
        <span className="text-sm text-muted-foreground" data-testid="editor-source" data-source={text.source}>
          {text.source === "override" ? t("sourceOverride", { revision: text.revision }) : t("sourceBuiltin")}
        </span>
      </header>

      <div className="flex flex-col gap-1.5">
        <Label htmlFor={bodyId}>{t("body")}</Label>
        <Textarea
          id={bodyId}
          ref={area}
          value={body}
          rows={channel === "zalo" ? 9 : 5}
          onChange={(e) => {
            setBody(e.target.value);
            setError(null);
          }}
          aria-invalid={shown ? true : undefined}
          aria-describedby={`${bodyId}-limit ${bodyId}-err`}
          disabled={pending}
          data-testid="editor-body"
        />
        <p id={`${bodyId}-limit`} className={`text-sm tabular-nums ${length.over ? "font-medium text-destructive" : "text-muted-foreground"}`} data-testid="editor-length" data-over={length.over}>
          {t(channelLimitKey, { used: length.used, limit: length.limit })}
        </p>
        <p id={`${bodyId}-err`} role={shown ? "alert" : undefined} className="text-sm text-destructive empty:hidden" data-testid="editor-error">
          {shown ? te(shown.code as never, (shown.meta ?? {}) as never) : null}
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <p className="text-sm font-medium">{t("params")}</p>
        <p className="text-sm text-muted-foreground">{t("paramsHint")}</p>
        <ul className="flex flex-wrap gap-2" data-testid="editor-params">
          {params
            .filter((p) => !(channel === "sms" && (p === "lien_ket" || p === "lien_ket_zalo")))
            .map((p) => (
              <li key={p}>
                <Button type="button" variant="outline" className="h-touch max-w-full font-mono text-xs md:h-9" onClick={() => insert(p)} disabled={pending} title={tp(p)} aria-label={t("insertParam", { name: `{${p}}`, label: tp(p) })} data-testid={`param-${p}`}>
                  {`{${p}}`}
                </Button>
              </li>
            ))}
        </ul>
        <details className="text-sm">
          <summary className="flex min-h-touch cursor-pointer items-center md:min-h-8">{t("paramsMeaning")}</summary>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 pt-1">
            {params.map((p) => (
              <div key={p} className="contents">
                <dt className="font-mono text-xs">{`{${p}}`}</dt>
                <dd className="text-muted-foreground">{tp(p)}</dd>
              </div>
            ))}
          </dl>
        </details>
        {channel === "sms" ? <p className="text-sm text-muted-foreground">{t("noLinkInSms")}</p> : null}
      </div>

      {replyOnly ? (
        <p className="text-sm text-muted-foreground" data-testid="editor-reply-only">
          {t("replyOnlyNote")}
        </p>
      ) : channel === "zalo" ? (
        <div className="flex flex-col gap-1.5">
          <Label htmlFor={zaloIdId}>{t("zaloId")}</Label>
          <Input id={zaloIdId} value={zaloId} onChange={(e) => setZaloId(e.target.value)} disabled={pending} maxLength={64} autoComplete="off" aria-invalid={idInvalid ? true : undefined} data-testid="editor-zalo-id" />
          <p className="text-sm text-muted-foreground">{t(zaloOnly ? "zaloIdHintZaloOnly" : "zaloIdHint")}</p>
          {zaloOnly ? (
            <p className="text-sm text-muted-foreground" data-testid="editor-zalo-only">
              {t("zaloOnlyNote")}
            </p>
          ) : null}
          {idInvalid ? (
            <p role="alert" className="text-sm text-destructive">
              {te("template.invalid_zalo_id")}
            </p>
          ) : null}
          {idWillClear ? (
            <p className="rounded-md bg-warning p-2 text-sm text-warning-foreground" data-testid="editor-zalo-id-clears">
              {t("zaloIdWillClear")}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-col gap-1.5">
        <p className="text-sm font-medium">{t("preview")}</p>
        <p className="rounded-md bg-muted p-3 text-sm break-words whitespace-pre-wrap" data-testid="editor-preview">
          {preview ?? t("previewNone")}
        </p>
        <p className="text-xs text-muted-foreground">{t("previewNote")}</p>
      </div>

      {error && (error.code === "conflict.stale" || error.code === "internal") ? (
        <p role="alert" className="text-sm text-destructive" data-testid="editor-stale">
          {te(error.code)}
        </p>
      ) : null}

      <div className="flex flex-wrap gap-2">
        <Button type="button" className="h-touch md:h-10" onClick={save} disabled={pending || !dirty || problem !== null || idInvalid} data-testid="editor-save">
          {pending ? t("saving") : t("save")}
        </Button>
        {text.source === "override" ? (
          <Button type="button" variant="outline" className="h-touch md:h-10" onClick={() => setConfirmReset(true)} disabled={pending} data-testid="editor-reset">
            {t("reset")}
          </Button>
        ) : null}
        {dirty ? (
          <Button
            type="button"
            variant="ghost"
            className="h-touch md:h-10"
            onClick={() => {
              setBody(text.body);
              setZaloId(text.zaloTemplateId ?? "");
              setError(null);
            }}
            disabled={pending}
          >
            {t("discard")}
          </Button>
        ) : null}
      </div>

      <Dialog open={confirmReset} onOpenChange={(o) => !pending && setConfirmReset(o)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("reset")}</DialogTitle>
            <DialogDescription>{t("resetConfirm")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" className="h-touch md:h-10" onClick={() => setConfirmReset(false)} disabled={pending}>
              {t("resetNo")}
            </Button>
            <Button type="button" className="h-touch md:h-10" onClick={reset} disabled={pending} data-testid="editor-reset-confirm">
              {t("reset")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}
