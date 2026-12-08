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
