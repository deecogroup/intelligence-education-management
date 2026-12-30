// The code that links a parent's Zalo user (ADR 0029 §2). Pure: no database, no "server-only", so the QR
// dialog, the page /zalo, the event parser and the worker read and write a code the same way.
import { createHash, randomBytes } from "node:crypto";
import { ZALO_LINK_CODE_PATTERN } from "@/db/schema";

/** 32 characters: no 0, O, 1 or I. */
const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
/** The public page of a center that shows a code; the code is behind `#`, so it never reaches the server. */
export const ZALO_LINK_PATH = "/zalo";

const format = (chars: string) => `LK-${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8, 12)}`;

/** A new code, `LK-7K3M-9QWT-4HXP`: 60 random bits. Shown once, never stored or logged. */
export function generateLinkCode(): string {
  return format([...randomBytes(12)].map((b) => ALPHABET[b & 31]).join(""));
}

const WHOLE_CODE = /^LK([2-9A-HJ-NP-Z]{12})$/;

/** The code when the text is, as a whole, a code (any case, with or without separators), else null. */
export function parseLinkCode(text: string): string | null {
  const m = WHOLE_CODE.exec(text.replace(/[\s-]+/g, "").toUpperCase());
  return m ? format(m[1]) : null;
}

/** sha256 of a code as generateLinkCode or parseLinkCode returns it: the only form the database sees. */
export function hashLinkCode(code: string): string {
  return createHash("sha256").update(code).digest("hex");
}

/** The address in the QR code and in `{lien_ket_zalo}`. `origin` is the center's own (portalOrigin). */
export function zaloLinkUrl(origin: string, code: string): string {
  return `${origin}${ZALO_LINK_PATH}#${code}`;
}

const CODES_IN_TEXT = new RegExp(ZALO_LINK_CODE_PATTERN, "g");
// Every other form parseLinkCode accepts (any case, spaces or dashes anywhere or nowhere), inside a longer text.
// It must not be part of a longer word, so that ordinary writing is left alone.
const LOOSE_CODES_IN_TEXT = /(?<![\p{L}\p{N}])L[\s-]*K(?:[\s-]*[2-9A-HJ-NP-Z]){12}(?![\p{L}\p{N}])/giu;

/**
 * For every stored text, sent (`message.rendered_text`: `/zalo#***`; the database refuses a stored text that
 * holds a code) or received (`inbound_message.body`): no stored text keeps a code that still works.
 */
export function redactLinkCodes(text: string): string {
  return text.replace(CODES_IN_TEXT, "***").replace(LOOSE_CODES_IN_TEXT, "***");
}
