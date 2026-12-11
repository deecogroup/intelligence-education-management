// "No access" pages answered by proxy.ts with HTTP 403 when someone signed in to the parent and
// student portal opens a staff page (issue #43, AC6), or someone signed in as staff only opens a
// portal page (issue #44, AC8). Produced by the proxy for the same
// reason as the 503 page (unavailable-page.ts): with Cache Components a page cannot set its
// status. Static HTML, no script, no form; a link back to the portal and one to the staff sign-in.
import { createTranslator } from "next-intl";
import { defaultLocale } from "@/i18n/config";
import messages from "../../../messages/vi.json";
import { escapeHtml } from "./unavailable-page";

export const FORBIDDEN_STATUS = 403;

export function renderPortalForbiddenPage(portalHome: string, staffLogin: string): string {
  const t = createTranslator({ locale: defaultLocale, messages, namespace: "portalForbidden" });
  return page(t("title"), t("description"), [
    [portalHome, t("backToPortal")],
    [staffLogin, t("staffSignIn")],
  ]);
}

/**
 * The reverse case (issue #44 AC8): someone signed in as staff only opens a portal page. A link
 * to the staff home and one to the portal sign-in (a staff member who is also a parent).
 */
export function renderStaffOnPortalForbiddenPage(staffHome: string, portalSignIn: string): string {
  const t = createTranslator({ locale: defaultLocale, messages, namespace: "staffOnPortalForbidden" });
  return page(t("title"), t("description"), [
    [staffHome, t("backToStaff")],
    [portalSignIn, t("portalSignIn")],
  ]);
}

function page(title: string, description: string, links: [href: string, label: string][]): string {
  return `<!DOCTYPE html>
<html lang="${defaultLocale}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
<style>
body{margin:0;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;color:#171717;background:#fff;-webkit-font-smoothing:antialiased}
main{box-sizing:border-box;max-width:36rem;min-height:100vh;margin:0 auto;padding:1.5rem;display:flex;flex-direction:column;justify-content:center;gap:1rem}
h1{margin:0;font-size:1.5rem;font-weight:600}
p{margin:0;font-size:1rem;line-height:1.5;color:#525252}
a{color:#171717;font-weight:600;min-height:44px;display:inline-flex;align-items:center;text-decoration:underline}
</style>
</head>
<body>
<main>
<h1>${escapeHtml(title)}</h1>
<p>${escapeHtml(description)}</p>
${links.map(([href, label]) => `<a href="${escapeHtml(href)}">${escapeHtml(label)}</a>`).join("\n")}
</main>
</body>
</html>
`;
}
