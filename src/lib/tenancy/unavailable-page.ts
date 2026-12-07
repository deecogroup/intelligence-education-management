// Branded "temporarily unavailable" page for a suspended center, answered by proxy.ts itself.
//
// Why not a React page: with Cache Components, Next.js sends a page's prerendered shell with
// status 200, and a status passed to NextResponse.rewrite() is not applied to app routes. To
// answer with 503 the proxy has to produce the body. The page is static HTML with no script,
// form or cookie, so nobody can sign in from it.
import { createTranslator } from "next-intl";
import type { ResolvedTenant } from "@/db";
import { defaultLocale } from "@/i18n/config";
import messages from "../../../messages/vi.json";
import { safeBrandColor } from "./brand";

/** Temporary: the center is suspended, not gone. Search engines and monitors read it so. */
export const UNAVAILABLE_STATUS = 503;

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ESCAPES[c]);
}

/** Only http(s) logo URLs are rendered; anything else is dropped. */
function safeLogoUrl(url: string | null): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : null;
  } catch {
    return null;
  }
}

type BrandingOnly = Pick<ResolvedTenant, "name" | "logoUrl" | "primaryColor">;

export function renderUnavailablePage(tenant: BrandingOnly): string {
  const t = createTranslator({ locale: defaultLocale, messages });
  const name = escapeHtml(tenant.name);
  const color = safeBrandColor(tenant.primaryColor) ?? "#171717";
  const logo = safeLogoUrl(tenant.logoUrl);
  const logoTag = logo
    ? `<img src="${escapeHtml(logo)}" alt="${escapeHtml(t("tenant.logoAlt", { name: tenant.name }))}">`
    : "";
  return `<!DOCTYPE html>
<html lang="${defaultLocale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(t("unavailable.title"))} – ${name}</title>
<style>
body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#171717;background:#fff;-webkit-font-smoothing:antialiased}
main{box-sizing:border-box;max-width:36rem;min-height:100vh;margin:0 auto;padding:1.5rem;display:flex;flex-direction:column;justify-content:center;gap:1rem}
.brand{display:flex;align-items:center;gap:.75rem}
.brand img{width:3rem;height:3rem;object-fit:contain;border-radius:.25rem;flex-shrink:0}
h1{margin:0;font-size:1.5rem;font-weight:600;color:${color}}
h2{margin:0;font-size:1.25rem;font-weight:600}
p{margin:0;font-size:1rem;line-height:1.5;color:#525252}
@media (min-width:640px){h1{font-size:1.875rem}}
</style>
</head>
<body>
<main>
<div class="brand">${logoTag}<h1>${name}</h1></div>
<h2>${escapeHtml(t("unavailable.title"))}</h2>
<p>${escapeHtml(t("unavailable.description"))}</p>
</main>
</body>
</html>
`;
}
