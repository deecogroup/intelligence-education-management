// Placeholders and rendering of message template bodies (`{ten_hoc_vien}`), shared by the
// template checks, the docs generator and the queue worker (#80).
import { TEMPLATE_PARAMS, isTemplateParamName } from "./params";

const PLACEHOLDER = /\{([a-z][a-z0-9_]{0,39})\}/g;

/** Parameter names in a body, in order of first use, without duplicates. */
export function placeholders(body: string): string[] {
  const seen = new Set<string>();
  for (const m of body.matchAll(PLACEHOLDER)) seen.add(m[1]);
  return [...seen];
}

/** Braces that are not a well-formed placeholder (`{Ten}`, `{ten`, `}`): a typo in a body. */
export function strayBraces(body: string): string[] {
  return body.replace(PLACEHOLDER, "").match(/[{}]/g) ?? [];
}

export class TemplateRenderError extends Error {
  constructor(
    readonly code: "missing_param" | "value_too_long",
    readonly param: string,
  ) {
    super(`${code}: ${param}`);
  }
}

/** Runs of whitespace and control characters (line breaks, tabs, zero-width or bidi controls). */
const SPACE_OR_CONTROL = /[\s\p{Cc}\p{Cf}]+/gu;

/**
 * Fills a body with already formatted values. Every placeholder needs a value; values are
 * NFC-normalised, every run of whitespace or control characters becomes one space (a value can
 * never add a line, so a name typed with a line break cannot break the layout or forge a line
 * of the text) and the result is trimmed. No parameter kind needs a line break: the lines of a
 * text belong to the template. A name longer than its declared maximum is cut with "…" so the
 * text stays within the channel's limit; a date, amount or link that is too long is an error
 * (cutting it would change its meaning). Unknown parameters (a center's override may only use
 * declared ones) are rendered as given, without a length rule.
 */
export function renderTemplate(body: string, values: Readonly<Record<string, string>>): string {
  return body.replace(PLACEHOLDER, (_, name: string) => {
    const raw = Object.hasOwn(values, name) ? values[name] : undefined;
    if (typeof raw !== "string") throw new TemplateRenderError("missing_param", name);
    const value = raw.normalize("NFC").replace(SPACE_OR_CONTROL, " ").trim();
    if (!isTemplateParamName(name)) return value;
    const { kind, maxLength } = TEMPLATE_PARAMS[name];
    const chars = [...value];
    if (chars.length <= maxLength) return value;
    if (kind !== "name") throw new TemplateRenderError("value_too_long", name);
    return chars.slice(0, maxLength - 1).join("").trimEnd() + "…";
  });
}

/** The body with every declared parameter at its longest: the worst case for length checks. */
export function renderAtMaxLength(body: string): string {
  return body.replace(PLACEHOLDER, (whole, name: string) =>
    isTemplateParamName(name) ? "x".repeat(TEMPLATE_PARAMS[name].maxLength) : whole,
  );
}

/** The body with the declared examples (docs and tests). */
export function renderExample(body: string): string {
  const examples: Record<string, string> = {};
  for (const [name, p] of Object.entries(TEMPLATE_PARAMS)) examples[name] = p.example;
  return renderTemplate(body, examples);
}
