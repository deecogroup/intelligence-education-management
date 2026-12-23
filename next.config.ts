import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";
import { SECURITY_HEADERS } from "./src/lib/security-headers";

// Build-time only, for the static design demo on GitHub Pages (ADR 0015): the demo is served under
// /<repo-name>. Unset in every real deployment, so production builds are unchanged.
const demoBasePath = process.env.DEMO_BASE_PATH?.trim();

const nextConfig: NextConfig = {
  ...(demoBasePath ? { basePath: demoBasePath } : {}),
  // Minimal self-contained server for the Docker image (portability rule).
  output: "standalone",
  cacheComponents: true,
  partialPrefetching: true,
  poweredByHeader: false,
  // The message queue (#80) only sends jobs from the app; keep pg-boss and its pg driver unbundled.
  serverExternalPackages: ["pg-boss", "pdfkit"],
  // PDF fonts (ADR 0012) are read from disk at run time: keep them in the standalone output.
  outputFileTracingIncludes: { "/**": ["./assets/fonts/**"] },
  async headers() {
    return [{ source: "/:path*", headers: [...SECURITY_HEADERS] }];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

export default withNextIntl(nextConfig);
