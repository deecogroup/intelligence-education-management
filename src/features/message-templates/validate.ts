// Message template text checks (issue #130 AC2), pure so the editor shows the same limits live and
// the service refuses the same texts. Contract: architecture.md "Migrated: message templates, sending
// modes and the approval queue", ADR 0011 §3i. The catalog fixes which parameters a type may use
// (params.ts); the limits are the channel limits of limits.ts, measured with every parameter at its
// longest (defaults row 351).
import { MESSAGE_TEXT_MAX, type MessageTemplateChannel, type MessageType } from "@/db/schema";
import { MESSAGE_TEMPLATE_SOURCES, hasSmsText } from "@/lib/messaging/templates/catalog";
import { SMS_MAX_SEGMENTS, smsSegments, ZNS_MAX_BODY_CHARS, ZNS_MAX_BUTTON_LABEL_CHARS, znsChars, znsParts } from "@/lib/messaging/templates/limits";
import { TEMPLATE_PARAMS, type TemplateParamName } from "@/lib/messaging/templates/params";
import { placeholders, renderAtMaxLength, renderExample, strayBraces } from "@/lib/messaging/templates/render";
import type { ErrorCode } from "@/lib/errors";

/** The pattern of a Zalo ZNS template id (message_template_zalo_template_id_check, 0030). */
export const ZALO_TEMPLATE_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** NFC, line breaks as `\n`, trimmed: what is stored and compared. */
export function normalizeTemplateBody(raw: string): string {
  return raw.normalize("NFC").replace(/\r\n?/g, "\n").trim();
}

/** The parameters a type's texts may use (catalog order). */
export function allowedParams(type: MessageType): readonly TemplateParamName[] {
  return MESSAGE_TEMPLATE_SOURCES.find((s) => s.type === type)?.params ?? [];
}

/**
 * Parameters a type's text cannot do without. A parent gets the invitation to follow on Zalo once (#137, ADR 0029
 * §7): without the link that one message is wasted.
 */
export const REQUIRED_PARAMS: Partial<Record<MessageType, readonly TemplateParamName[]>> = {
  zalo_follow_invite: ["lien_ket_zalo"],
};

export type TemplateLength = {
  /** `zns_chars`: characters of the Zalo body (a "label: {lien_ket}" or "label: {lien_ket_zalo}" line is the button, not body); `sms_segments`: UCS-2 segments. */
  unit: "zns_chars" | "sms_segments";
  /** The text at the maximum length of every parameter. */
  used: number;
  limit: number;
  over: boolean;
};

/** The length of a body at maximum parameter length against the channel's limit. */
export function measureTemplate(channel: MessageTemplateChannel, body: string): TemplateLength {
  if (channel === "zalo") {
    // The button line ("label: {lien_ket}") is split off before the parameters are filled in: the link
    // is the button's URL, not body text (limits.ts). Same order as catalog.test.ts.
    const used = znsChars(renderAtMaxLength(znsParts(body).body));
    return { unit: "zns_chars", used, limit: ZNS_MAX_BODY_CHARS, over: used > ZNS_MAX_BODY_CHARS };
  }
  const used = smsSegments(renderAtMaxLength(body));
  return { unit: "sms_segments", used, limit: SMS_MAX_SEGMENTS, over: used > SMS_MAX_SEGMENTS };
}

/** The body with the fake example values, or null when it cannot be rendered. */
export function previewTemplate(body: string): string | null {
  try {
    return renderExample(body);
  } catch {
    return null;
  }
}

export type TemplateProblem = { code: ErrorCode; meta?: Record<string, string | number> };

/**
 * The first problem of a template text, or null. Order: empty, longer than the stored maximum,
 * a parameter the type does not offer, a stray brace, a required parameter left out, a link in an SMS, over the
 * channel's limit.
 */
export function checkTemplateBody(type: MessageType, channel: MessageTemplateChannel, body: string): TemplateProblem | null {
  if (channel === "sms" && !hasSmsText(type)) return { code: "validation.invalid" };
  if (body === "") return { code: "validation.required" };
  if ([...body].length > MESSAGE_TEXT_MAX) return { code: "validation.too_long" };
  const allowed = new Set<string>(allowedParams(type));
  const unknown = placeholders(body).filter((p) => !allowed.has(p));
  if (unknown.length > 0) return { code: "template.unknown_param", meta: { names: unknown.map((n) => `{${n}}`).join(", ") } };
  if (strayBraces(body).length > 0) return { code: "template.stray_brace" };
  const used = new Set<string>(placeholders(body));
  const missing = (REQUIRED_PARAMS[type] ?? []).filter((p) => !used.has(p));
  if (missing.length > 0) return { code: "template.missing_param", meta: { names: missing.map((n) => `{${n}}`).join(", ") } };
  if (channel === "sms" && placeholders(body).some((p) => TEMPLATE_PARAMS[p as TemplateParamName]?.kind === "link")) return { code: "template.link_in_sms" };
  const length = measureTemplate(channel, body);
  if (channel === "zalo") {
    const label = znsParts(body).buttonLabel;
    const labelChars = label === null ? 0 : znsChars(renderAtMaxLength(label));
    if (labelChars > ZNS_MAX_BUTTON_LABEL_CHARS) return { code: "template.too_long", meta: { used: labelChars, limit: ZNS_MAX_BUTTON_LABEL_CHARS } };
  }
  if (length.over) return { code: "template.too_long", meta: { used: length.used, limit: length.limit } };
  return null;
}

/** Vietnamese help for the parameter list is in messages/vi.json `messageSettings.params`. */
export const PARAM_NAMES = Object.keys(TEMPLATE_PARAMS) as TemplateParamName[];
