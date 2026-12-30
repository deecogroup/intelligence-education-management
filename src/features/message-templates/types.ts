// Message templates and sending modes (issue #130). Plain types, no I/O.
import type { MessageSendingMode, MessageTemplateChannel, MessageType } from "@/db/schema";
import type { TemplateParamName } from "@/lib/messaging/templates/params";
import type { TemplateLength } from "./validate";

export type ChannelText = {
  channel: MessageTemplateChannel;
  /** `override`: the center's own active revision; `builtin`: the active built-in text. */
  source: "override" | "builtin";
  /** The revision in use (the override's, or the built-in's). */
  revision: number;
  /** The active override's revision, or null when the built-in is in use: what `expectedRevision` carries. */
  overrideRevision: number | null;
  body: string;
  /** Zalo only; null for SMS and for a text without an id. */
  zaloTemplateId: string | null;
  /** The built-in text, for "Dùng mẫu có sẵn" and for comparing. */
  builtinBody: string;
  /** The text with fake example values; null when it cannot be rendered. */
  preview: string | null;
  length: TemplateLength;
};

export type MessageTypeSettings = {
  type: MessageType;
  /** i18n key under `messageTemplates.types`. */
  i18nKey: string;
  sendingMode: MessageSendingMode;
  enabled: boolean;
  /** The row's version; null while there is no row (the defaults apply). `expectedVersion` carries it. */
  version: number | null;
  /** The parameters this type's texts may use. */
  params: readonly TemplateParamName[];
  zalo: ChannelText;
  /** Null for a type that goes by Zalo only. */
  sms: ChannelText | null;
};

export type TemplateRevision = {
  channel: MessageTemplateChannel;
  revision: number;
  body: string;
  zaloTemplateId: string | null;
  active: boolean;
  createdAt: Date;
  createdByName: string | null;
};

export type SavedTemplate = { changed: boolean; revision: number | null };
export type SavedSetting = { changed: boolean; /** The row version after the save; null while no row exists (defaults still apply). */ version: number | null };
