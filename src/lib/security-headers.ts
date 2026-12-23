// Response headers for every page and route (issue #187 finding). No Content-Security-Policy yet:
// script-src needs a decision, because nonces do not work with Partial Prerendering (issue #573);
// these are the headers that are safe without it. Used by next.config.ts, so no provider or proxy setting is involved.
export const SECURITY_HEADERS: ReadonlyArray<{ key: string; value: string }> = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  // Nobody frames the app (clickjacking). The CSP frame-ancestors equivalent comes with the CSP.
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
  // One year; no includeSubDomains/preload while the hosting and domain decisions are open.
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
];
