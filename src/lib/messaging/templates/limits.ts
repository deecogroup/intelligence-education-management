// Channel length limits the built-in templates are checked against (issue #82). Every text is
// measured with each parameter at its declared maximum length (renderAtMaxLength).
//
// These are ASSUMPTIONS, chosen on the safe side from Zalo's and carriers' published rules as
// known when written; they were not re-checked against the live Zalo documentation. The Zalo
// channel story confirms them when the first template is registered (docs/content/messages/README.md).

/** Zalo ZNS: the text of a template (all lines, parameters at their maximum) in characters. */
export const ZNS_MAX_BODY_CHARS = 400;
/** Zalo ZNS: a text parameter value (names, labels). Dates, times and amounts are shorter. */
export const ZNS_MAX_PARAM_CHARS = 30;
/** Zalo ZNS: a URL value (sent as the button URL when the template is registered). */
export const ZNS_MAX_URL_CHARS = 200;
/** Zalo ZNS: the label of the call-to-action button ("Xem lịch học"). */
export const ZNS_MAX_BUTTON_LABEL_CHARS = 30;

const LINK_LINE = /^(.*): \{lien_ket(?:_zalo)?\}$/;

/**
 * A Zalo text as ZNS registers it: the line "<label>: {lien_ket}" (or {lien_ket_zalo}) becomes the call-to-action
 * button (label + URL), so it is not part of the template's body text and its URL does not
 * count against ZNS_MAX_BODY_CHARS (it is checked against ZNS_MAX_URL_CHARS instead). Assumption
 * like the limits above; a link anywhere else stays in the body.
 */
export function znsParts(text: string): { body: string; buttonLabel: string | null } {
  const lines = text.split("\n");
  const i = lines.findIndex((l) => LINK_LINE.test(l));
  if (i < 0) return { body: text, buttonLabel: null };
  const buttonLabel = LINK_LINE.exec(lines[i])![1];
  return { body: lines.filter((_, j) => j !== i).join("\n"), buttonLabel };
}

/**
 * SMS with Vietnamese diacritics is UCS-2: 70 characters in one segment, 67 per segment when
 * split. Built-in texts stay within 4 segments (268 characters) at maximum parameter length.
 */
export const SMS_UCS2_SINGLE = 70;
export const SMS_UCS2_PART = 67;
export const SMS_MAX_SEGMENTS = 4;
export const SMS_MAX_CHARS = SMS_UCS2_PART * SMS_MAX_SEGMENTS;

/** SMS segments a text takes with UCS-2 (UTF-16 code units; Vietnamese letters are one each). */
export function smsSegments(text: string): number {
  const units = text.length;
  if (units <= SMS_UCS2_SINGLE) return 1;
  return Math.ceil(units / SMS_UCS2_PART);
}

/** Characters as Zalo counts them (code points). */
export function znsChars(text: string): number {
  return [...text].length;
}
