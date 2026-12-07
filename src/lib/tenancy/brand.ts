// The one rule for rendering tenant-supplied branding (logo URL, primary color). Used by the
// theme (src/lib/theme/tenant-theme.ts, so every shell and brand component) and by the static
// "temporarily unavailable" page. Pure functions, safe to import anywhere.
import { isHexColor } from "@/lib/theme/contrast";

/**
 * The center's primary color if it is "#" plus six hex digits (the database's own check),
 * otherwise undefined. Never raw CSS.
 */
export function safeBrandColor(color: string | null | undefined): string | undefined {
  return isHexColor(color) ? color.trim().toLowerCase() : undefined;
}

// Placeholder origin for parsing same-origin paths; never appears in a result.
const LOCAL_ORIGIN = "https://same-origin.invalid";

/**
 * The center's logo URL if it is safe to put in `<img src>`, otherwise undefined:
 *
 * - an absolute `https:` URL (normalised), or
 * - a same-origin path starting with a single "/" (e.g. `/sample/logo.svg`).
 *
 * Logos are tenant-supplied, so `javascript:`, `data:`, `http:` (mixed content), protocol-relative
 * (`//host`, `/\host`) and other relative URLs are never rendered.
 */
export function safeLogoUrl(url: string | null | undefined): string | undefined {
  const value = url?.trim();
  if (!value) return undefined;
  try {
    if (value.startsWith("/")) {
      // Browsers read "/\host" as "//host": resolve first, then require it stayed same-origin.
      const u = new URL(value, LOCAL_ORIGIN);
      return u.origin === LOCAL_ORIGIN ? `${u.pathname}${u.search}${u.hash}` : undefined;
    }
    const u = new URL(value);
    return u.protocol === "https:" ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}
