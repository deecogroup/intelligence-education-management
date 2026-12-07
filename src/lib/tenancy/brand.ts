const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/** The center's primary color if it is a plain hex color, otherwise undefined (never raw CSS). */
export function safeBrandColor(color: string | null | undefined): string | undefined {
  return color && HEX_COLOR.test(color) ? color : undefined;
}

/**
 * The center's logo URL if it is an absolute http(s) URL, otherwise undefined.
 * Logos are tenant-supplied, so `javascript:`, `data:` and relative URLs are never rendered.
 * Used by every place that shows a logo (React and the static unavailable page).
 */
export function safeLogoUrl(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}
