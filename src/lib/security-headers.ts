// Response headers for every page and route (issue #187 finding). The Content-Security-Policy here is part one
// of issue #573: only directives that cannot break scripts or styles. script-src, default-src and style-src are
// deliberately absent: script-src needs per-request nonces, which conflict with Partial Prerendering
// (cacheComponents), so that part is deferred and needs the owner's written acceptance.
// form-action is also left out on purpose: tenant subdomains and the undecided hosting/domain setup may
// redirect a form post to another host of ours, and form-action would block that redirect.
// Used by next.config.ts, so no provider or proxy setting is involved.
export const SECURITY_HEADERS: ReadonlyArray<{ key: string; value: string }> = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  // Nobody frames the app (clickjacking). Kept next to CSP frame-ancestors for older browsers.
  { key: "X-Frame-Options", value: "DENY" },
  // Enforced (not report-only): these three cannot affect scripts or styles.
  { key: "Content-Security-Policy", value: "frame-ancestors 'none'; object-src 'none'; base-uri 'self'" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=(), usb=()" },
  // One year; no includeSubDomains/preload while the hosting and domain decisions are open.
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
];
