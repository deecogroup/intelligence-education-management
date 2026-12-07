const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/** The center's primary color if it is a plain hex color, otherwise undefined (never raw CSS). */
export function safeBrandColor(color: string | null | undefined): string | undefined {
  return color && HEX_COLOR.test(color) ? color : undefined;
}
